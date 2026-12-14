//! Tauri command surface.
//!
//! Everything the frontend can do goes through here; the proxy itself never
//! talks to the webview.

use serde::Serialize;
use serde_json::{json, Value};
use sluice_core::client_sync::{self, DriftKind};
use sluice_core::config::{
    GlobalConfig, HeaderRule, NetworkMode, PortMode, Profile, SessionStrategy,
};
use sluice_core::logging::{self, LogEntry};
use sluice_core::models_api::{self, DiscoveredModel};
use sluice_core::paths;
use tauri::State;

use crate::autostart;
use crate::state::{self, AppConfig, AppState, StatusSnapshot};

type CmdResult<T> = Result<T, String>;

#[tauri::command]
pub fn get_status(state: State<'_, AppState>) -> StatusSnapshot {
    state.snapshot()
}

#[tauri::command]
pub fn get_config(state: State<'_, AppState>) -> AppConfig {
    state.config()
}

#[tauri::command]
pub fn list_profiles(state: State<'_, AppState>) -> Vec<Profile> {
    state.config().global.profiles
}

/// Create or update a profile. Empty `id` means "create".
#[tauri::command]
pub fn save_profile(state: State<'_, AppState>, mut profile: Profile) -> CmdResult<Profile> {
    if profile.name.trim().is_empty() {
        return Err("profile name cannot be empty".into());
    }
    if profile.upstream_base.trim().is_empty() {
        return Err("upstream base URL cannot be empty".into());
    }
    if profile.session_strategy == Some(SessionStrategy::Fixed)
        && profile.fixed_session.as_deref().unwrap_or("").trim().is_empty()
    {
        // Upstream treats an empty session as missing (400 MissingSessionID).
        return Err("fixed session strategy needs a non-empty value".into());
    }
    for rule in &profile.headers {
        if rule.name.trim().is_empty() {
            return Err("header name cannot be empty".into());
        }
    }

    let mut cfg = state.config();
    profile.upstream_base = profile.upstream_base.trim_end_matches('/').to_string();

    if profile.id.trim().is_empty() {
        profile.id = format!("profile-{}", uuid::Uuid::new_v4().simple());
        cfg.global.profiles.push(profile.clone());
    } else {
        match cfg.global.profiles.iter_mut().find(|p| p.id == profile.id) {
            Some(existing) => *existing = profile.clone(),
            None => cfg.global.profiles.push(profile.clone()),
        }
    }

    if cfg.global.active_profile.is_none() {
        cfg.global.active_profile = Some(profile.id.clone());
    }

    state.update_config(cfg)?;
    Ok(profile)
}

#[tauri::command]
pub fn delete_profile(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    let mut cfg = state.config();
    let before = cfg.global.profiles.len();
    cfg.global.profiles.retain(|p| p.id != id);
    if cfg.global.profiles.len() == before {
        return Err(format!("no profile with id {id}"));
    }
    if cfg.global.active_profile.as_deref() == Some(id.as_str()) {
        cfg.global.active_profile = cfg.global.profiles.first().map(|p| p.id.clone());
    }
    state.update_config(cfg)
}

/// Switch the active upstream. New requests go to the new profile; streams
/// already in flight finish on the old one (design Q12).
#[tauri::command]
pub async fn set_active_profile(state: State<'_, AppState>, id: String) -> CmdResult<StatusSnapshot> {
    let mut cfg = state.config();
    if !cfg.global.profiles.iter().any(|p| p.id == id) {
        return Err(format!("no profile with id {id}"));
    }
    cfg.global.active_profile = Some(id);
    let auto_apply = cfg.auto_apply_on_switch;
    state.update_config(cfg)?;

    if state.is_running() {
        state.restart().await?;
    }

    if auto_apply {
        if let Some(port) = state.port() {
            let _ = state.sync_client(port);
        }
    }

    Ok(state.snapshot())
}

#[tauri::command]
pub async fn start_proxy(app: tauri::AppHandle, state: State<'_, AppState>) -> CmdResult<StatusSnapshot> {
    state.start().await?;
    crate::tray::refresh(&app);
    if let Some(port) = state.port() {
        let cfg = state.config();
        if cfg.auto_apply_on_switch {
            if let Err(e) = state.sync_client(port) {
                tracing::warn!(error = %e, "initial client sync failed");
            }
        }
    }
    Ok(state.snapshot())
}

#[tauri::command]
pub fn stop_proxy(app: tauri::AppHandle, state: State<'_, AppState>) -> StatusSnapshot {
    let _ = state.stop();
    crate::tray::refresh(&app);
    state.snapshot()
}

#[tauri::command]
pub fn get_port_config(state: State<'_, AppState>) -> Value {
    json!(state.config().global.port)
}

#[tauri::command]
pub async fn set_port_config(
    state: State<'_, AppState>,
    mode: String,
    value: Option<u16>,
    range: Option<(u16, u16)>,
) -> CmdResult<StatusSnapshot> {
    let mut cfg = state.config();
    let parsed = match mode.as_str() {
        "auto" => PortMode::Auto,
        "fixed" => PortMode::Fixed,
        other => return Err(format!("unknown port mode {other}")),
    };
    if parsed == PortMode::Fixed && value.is_none() {
        return Err("fixed mode requires a port number".into());
    }
    cfg.global.port.mode = parsed;
    cfg.global.port.value = value;
    if let Some(r) = range {
        if r.0 == 0 || r.0 > r.1 {
            return Err("invalid port range".into());
        }
        cfg.global.port.range = r;
    }
    state.update_config(cfg)?;

    if state.is_running() {
        state.restart().await?;
        if let Some(port) = state.port() {
            let _ = state.sync_client(port);
        }
    }
    Ok(state.snapshot())
}

#[tauri::command]
pub fn set_network_mode(state: State<'_, AppState>, mode: String) -> CmdResult<()> {
    let parsed = match mode.as_str() {
        "system" => NetworkMode::System,
        "direct" => NetworkMode::Direct,
        "custom" => NetworkMode::Custom,
        other => return Err(format!("unknown network mode {other}")),
    };
    let mut cfg = state.config();
    cfg.global.network_mode = parsed;
    state.update_config(cfg)
}

#[tauri::command]
pub fn set_session_defaults(
    state: State<'_, AppState>,
    strategy: String,
    prefix: Option<String>,
) -> CmdResult<()> {
    let parsed = parse_strategy(&strategy)?;
    let mut cfg = state.config();
    cfg.global.session_default_strategy = parsed;
    if let Some(p) = prefix {
        if p.trim().is_empty() {
            return Err("session prefix cannot be empty".into());
        }
        cfg.global.session_prefix = p;
    }
    state.update_config(cfg)
}

fn parse_strategy(raw: &str) -> CmdResult<SessionStrategy> {
    match raw {
        "content" => Ok(SessionStrategy::Content),
        "fixed" => Ok(SessionStrategy::Fixed),
        "passthrough" => Ok(SessionStrategy::Passthrough),
        other => Err(format!("unknown session strategy {other}")),
    }
}

#[tauri::command]
pub async fn refresh_models(state: State<'_, AppState>) -> CmdResult<Vec<DiscoveredModel>> {
    let cfg = state.config();
    let profile = cfg
        .active_profile()
        .ok_or_else(|| "no active profile".to_string())?
        .clone();

    if profile.api_key.trim().is_empty() {
        return Err("profile has no API key".into());
    }

    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;

    let models = models_api::fetch(&client, &profile.upstream_base, &profile.api_key)
        .await
        .map_err(|e| e.to_string())?;

    state.set_models(models.clone());

    // Cache so the UI can show models before a refresh after restart.
    if let Some(dir) = paths::app_data_dir() {
        let _ = sluice_core::store::write_json(&dir.join("models-cache.json"), &models);
    }

    Ok(models)
}

#[tauri::command]
pub fn load_cached_models() -> Vec<DiscoveredModel> {
    match paths::app_data_dir() {
        Some(dir) => sluice_core::store::read_json::<Vec<DiscoveredModel>>(
            &dir.join("models-cache.json"),
        )
        .ok()
        .flatten()
        .unwrap_or_default(),
        None => Vec::new(),
    }
}

#[tauri::command]
pub fn set_selected_models(state: State<'_, AppState>, ids: Vec<String>) -> CmdResult<()> {
    let mut cfg = state.config();
    let active = cfg
        .global
        .active_profile
        .clone()
        .ok_or_else(|| "no active profile".to_string())?;

    let profile = cfg
        .global
        .profiles
        .iter_mut()
        .find(|p| p.id == active)
        .ok_or_else(|| "active profile vanished".to_string())?;
    profile.selected_models = ids;
    state.update_config(cfg)
}

#[tauri::command]
pub fn get_logs(state: State<'_, AppState>, limit: usize) -> Vec<LogEntry> {
    state.logs.recent(limit)
}

#[tauri::command]
pub fn clear_logs(state: State<'_, AppState>) {
    state.logs.clear();
}

#[tauri::command]
pub fn export_logs(state: State<'_, AppState>, path: String) -> CmdResult<usize> {
    let entries = state.logs.all();
    let count = entries.len();
    logging::export_jsonl(&entries, std::path::Path::new(&path)).map_err(|e| e.to_string())?;
    Ok(count)
}

#[tauri::command]
pub fn sync_client_models(state: State<'_, AppState>) -> CmdResult<Value> {
    let port = state::require_port(&state)?;
    let report = state.sync_client(port)?;
    Ok(json!({
        "added": report.added,
        "updated": report.updated,
        "removed": report.removed,
        "preserved": report.preserved,
        "unchanged": report.unchanged,
        "duplicateIds": report
            .duplicate_ids
            .iter()
            .map(|(id, vendors)| json!({ "id": id, "vendors": vendors }))
            .collect::<Vec<_>>(),
    }))
}

#[derive(Serialize)]
pub struct DriftReport {
    pub kinds: Vec<String>,
    pub path: String,
}

#[tauri::command]
pub fn check_client_drift(state: State<'_, AppState>) -> CmdResult<DriftReport> {
    let cfg = state.config();
    let port = state.port().unwrap_or(0);
    let desired = cfg.desired_models(port, &state.models());
    let path = cfg
        .client_path()
        .ok_or_else(|| "no client path: the OS reports no home directory".to_string())?;

    let kinds = client_sync::drift(&path, &desired)
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|k| match k {
            DriftKind::Missing => "missing".to_string(),
            DriftKind::Extra => "extra".to_string(),
            DriftKind::StaleUrl => "stale_url".to_string(),
            DriftKind::StaleFields => "stale_fields".to_string(),
            DriftKind::Unparseable => "unparseable".to_string(),
            DriftKind::Duplicates => "duplicates".to_string(),
        })
        .collect();

    Ok(DriftReport { kinds, path: path.display().to_string() })
}

/// The effective client path, empty when it cannot be resolved.
#[tauri::command]
pub fn get_client_path(state: State<'_, AppState>) -> String {
    state
        .config()
        .client_path()
        .map(|p| p.display().to_string())
        .unwrap_or_default()
}

#[tauri::command]
pub fn set_client_path(state: State<'_, AppState>, path: String) -> CmdResult<()> {
    let mut cfg = state.config();
    cfg.client_models_path = client_sync::normalize_client_path(&path);
    state.update_config(cfg)
}

#[tauri::command]
pub fn set_auto_heal(state: State<'_, AppState>, enabled: bool) -> CmdResult<()> {
    let mut cfg = state.config();
    cfg.auto_heal = enabled;
    state.update_config(cfg)
}

#[tauri::command]
pub fn set_auto_apply(state: State<'_, AppState>, enabled: bool) -> CmdResult<()> {
    let mut cfg = state.config();
    cfg.auto_apply_on_switch = enabled;
    state.update_config(cfg)
}

#[tauri::command]
pub fn regenerate_token(state: State<'_, AppState>) -> CmdResult<String> {
    let mut cfg = state.config();
    cfg.token = sluice_core::auth::generate_token();
    let token = cfg.token.clone();
    state.update_config(cfg)?;

    // Rewrite managed entries so the client picks up the new token.
    if let Some(port) = state.port() {
        let _ = state.sync_client(port);
    }
    Ok(token)
}

#[tauri::command]
pub fn get_autostart_status() -> autostart::Status {
    autostart::status()
}

#[tauri::command]
pub fn set_autostart(state: State<'_, AppState>, enabled: bool) -> CmdResult<autostart::Status> {
    let status = if enabled { autostart::enable()? } else { autostart::disable()? };
    let mut cfg = state.config();
    cfg.autostart = enabled;
    state.update_config(cfg)?;
    Ok(status)
}

#[tauri::command]
pub fn get_user_agent(state: State<'_, AppState>) -> String {
    state.config().global.user_agent
}

#[tauri::command]
pub fn set_user_agent(state: State<'_, AppState>, value: String) -> CmdResult<()> {
    if value.trim().is_empty() {
        return Err("user agent cannot be empty".into());
    }
    let mut cfg = state.config();
    cfg.global.user_agent = value;
    state.update_config(cfg)
}

#[tauri::command]
pub fn get_app_paths() -> Value {
    // Empty strings when the OS reports no data directory; the frontend treats
    // them as "unavailable" rather than showing a path that does not exist.
    let show = |p: Option<std::path::PathBuf>| {
        p.map(|p| p.display().to_string()).unwrap_or_default()
    };
    json!({
        "config": show(paths::config_path()),
        "logs": show(paths::log_dir()),
        "backups": show(paths::backup_dir()),
    })
}

#[tauri::command]
pub fn default_header_rule() -> HeaderRule {
    HeaderRule { name: "x-opencode-session".into(), value: "{{session}}".into() }
}

/// Expose the global config for the settings page.
#[tauri::command]
pub fn get_global_config(state: State<'_, AppState>) -> GlobalConfig {
    state.config().global
}

/* ------------------------------------------------------------------ update */

#[tauri::command]
pub fn get_update_status(
    state: State<'_, AppState>,
    update: State<'_, crate::update::UpdateManager>,
) -> crate::update::UpdateStatus {
    update.status(state.config().auto_update_check)
}

#[tauri::command]
pub async fn check_for_update(
    app: tauri::AppHandle,
) -> crate::update::UpdateStatus {
    crate::update::check(&app, true).await
}

#[tauri::command]
pub async fn install_update(
    app: tauri::AppHandle,
) -> Result<crate::update::UpdateStatus, String> {
    crate::update::install(&app).await
}

#[tauri::command]
pub fn restart_for_update(app: tauri::AppHandle) {
    crate::update::restart(&app);
}

#[tauri::command]
pub fn set_auto_update_check(state: State<'_, AppState>, enabled: bool) -> CmdResult<()> {
    let mut cfg = state.config();
    cfg.auto_update_check = enabled;
    state.update_config(cfg)
}

#[tauri::command]
pub fn open_release_page(app: tauri::AppHandle) -> CmdResult<()> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url("https://github.com/nan20110923/sluice/releases", None::<&str>)
        .map_err(|e| e.to_string())
}
