//! Application state: persisted config, the running proxy, and log buffer.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use sluice_core::client_sync::{self, ManagedModel};
use sluice_core::config::{GlobalConfig, Profile, ResolvedProfile, SessionStrategy};
use sluice_core::logging::LogBuffer;
use sluice_core::models_api::DiscoveredModel;
use sluice_core::{auth, listener, paths, proxy, store};

/// On-disk application config.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    #[serde(default)]
    pub global: GlobalConfig,
    /// Local token clients must present.
    #[serde(default)]
    pub token: String,
    /// Path to the client's `models.json`.
    #[serde(default)]
    pub client_models_path: Option<PathBuf>,
    #[serde(default = "default_true")]
    pub auto_apply_on_switch: bool,
    /// Heal managed entries when they disappear or drift.
    #[serde(default = "default_true")]
    pub auto_heal: bool,
    /// Ask the release feed for a newer version shortly after launch.
    #[serde(default = "default_true")]
    pub auto_update_check: bool,
    #[serde(default)]
    pub autostart: bool,
}

fn default_true() -> bool {
    true
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            global: GlobalConfig::default(),
            token: auth::generate_token(),
            client_models_path: None,
            auto_apply_on_switch: true,
            auto_heal: true,
            auto_update_check: true,
            autostart: false,
        }
    }
}

impl AppConfig {
    pub fn load(path: &Path) -> Result<Self, String> {
        match store::read_json::<AppConfig>(path) {
            Ok(Some(mut cfg)) => {
                if cfg.token.trim().is_empty() {
                    cfg.token = auth::generate_token();
                }
                Ok(cfg)
            }
            Ok(None) => Ok(Self::default()),
            Err(e) => Err(e.to_string()),
        }
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        store::write_json(path, self).map_err(|e| e.to_string())
    }

    /// The resolved client target, or `None` when the user never set a path and
    /// the OS reports no home directory. Callers that need a path surface that
    /// absence to the user instead of writing somewhere arbitrary.
    pub fn client_path(&self) -> Option<PathBuf> {
        self.client_models_path
            .clone()
            .or_else(client_sync::default_client_path)
    }

    pub fn active_profile(&self) -> Option<&Profile> {
        self.global.active()
    }

    /// Desired managed entries for the active profile.
    pub fn desired_models(&self, port: u16, models: &[DiscoveredModel]) -> Vec<ManagedModel> {
        let Some(profile) = self.active_profile() else {
            return Vec::new();
        };
        let url = profile.client_url.replace("{port}", &port.to_string());
        models
            .iter()
            .filter(|m| m.chat_capable && profile.selected_models.contains(&m.id))
            .map(|m| m.to_managed(&url, &self.token))
            .collect()
    }
}

/// Handle to the running proxy.
struct RunningProxy {
    port: u16,
    shutdown: tokio::sync::oneshot::Sender<()>,
}

/// Shared app state owned by Tauri.
#[derive(Clone)]
pub struct AppState {
    pub config_path: PathBuf,
    pub config: Arc<Mutex<AppConfig>>,
    pub logs: LogBuffer,
    pub models: Arc<Mutex<Vec<DiscoveredModel>>>,
    running: Arc<Mutex<Option<RunningProxy>>>,
}

/// Snapshot sent to the frontend.
#[derive(Debug, Clone, Serialize)]
pub struct StatusSnapshot {
    pub running: bool,
    pub port: Option<u16>,
    pub active_profile: Option<String>,
    pub active_profile_name: Option<String>,
    pub token_prefix: String,
    pub models_json_path: String,
    pub managed_count: usize,
    pub autostart: bool,
    /// Running build's version, so the window and the tray never disagree.
    pub version: String,
}

impl AppState {
    pub fn load() -> Result<Self, String> {
        let config_path = paths::config_path()
            .ok_or_else(|| "the OS reports no local app-data directory".to_string())?;
        let log_dir = paths::log_dir()
            .ok_or_else(|| "the OS reports no local app-data directory".to_string())?;
        if let Some(dir) = config_path.parent() {
            store::ensure_private_dir(dir).map_err(|e| e.to_string())?;
        }
        store::ensure_private_dir(&log_dir).map_err(|e| e.to_string())?;

        let config = AppConfig::load(&config_path)?;

        // Load the cached model metadata before anything can need it: the
        // startup sync and the drift watcher both resolve `selected_models`
        // through it, and without the cache those would silently write nothing.
        let cached_models = store::read_json::<Vec<sluice_core::models_api::DiscoveredModel>>(
            &paths::app_data_dir()
                .ok_or_else(|| "the OS reports no local app-data directory".to_string())?
                .join("models-cache.json"),
        )
        .ok()
        .flatten()
        .unwrap_or_default();

        let logs = LogBuffer::with_file(1000, log_dir.join("proxy.log"), 2 * 1024 * 1024, 5);

        Ok(Self {
            config_path,
            config: Arc::new(Mutex::new(config)),
            logs,
            models: Arc::new(Mutex::new(cached_models)),
            running: Arc::new(Mutex::new(None)),
        })
    }

    pub fn config(&self) -> AppConfig {
        self.config.lock().unwrap().clone()
    }

    pub fn update_config(&self, next: AppConfig) -> Result<(), String> {
        next.save(&self.config_path)?;
        *self.config.lock().unwrap() = next;
        Ok(())
    }

    pub fn port(&self) -> Option<u16> {
        self.running.lock().unwrap().as_ref().map(|r| r.port)
    }

    pub fn is_running(&self) -> bool {
        self.running.lock().unwrap().is_some()
    }

    pub fn snapshot(&self) -> StatusSnapshot {
        let cfg = self.config();
        let port = self.port();
        let managed = self.managed_count();
        let active = cfg.active_profile();

        StatusSnapshot {
            running: self.is_running(),
            port,
            active_profile: active.map(|p| p.id.clone()),
            active_profile_name: active.map(|p| p.name.clone()),
            token_prefix: cfg.token.chars().take(16).collect(),
            models_json_path: cfg
                .client_path()
                .map(|p| p.display().to_string())
                .unwrap_or_default(),
            managed_count: managed,
            autostart: cfg.autostart,
            version: env!("CARGO_PKG_VERSION").to_string(),
        }
    }

    fn managed_count(&self) -> usize {
        let cfg = self.config();
        let models = self.models.lock().unwrap();
        match self.port() {
            Some(port) => cfg.desired_models(port, &models).len(),
            None => 0,
        }
    }

    /// Start the proxy on the configured port.
    pub async fn start(&self) -> Result<u16, String> {
        if self.is_running() {
            return Err("proxy is already running".into());
        }

        let cfg = self.config();
        let profile = cfg
            .active_profile()
            .ok_or_else(|| "no active upstream profile; add one in the Upstreams tab".to_string())?;

        if profile.upstream_base.trim().is_empty() {
            return Err("active profile has no upstream base URL".into());
        }
        if profile.api_key.trim().is_empty() {
            return Err("active profile has no API key".into());
        }
        if profile.session_strategy.unwrap_or(cfg.global.session_default_strategy)
            == SessionStrategy::Fixed
            && profile.fixed_session.as_deref().unwrap_or("").trim().is_empty()
        {
            return Err("fixed session strategy requires a non-empty session value".into());
        }

        let bound = listener::bind(&cfg.global.port).await.map_err(|e| e.to_string())?;
        let port = bound.port;

        let resolved: ResolvedProfile = cfg.global.resolve(profile);
        let state = proxy::ProxyState::with_logs(
            resolved,
            cfg.token.clone(),
            cfg.global.session_prefix.clone(),
            port,
            Some(self.logs.clone()),
        );
        let app = proxy::router(state);

        let (tx, rx) = tokio::sync::oneshot::channel();

        tokio::spawn(async move {
            let server = axum::serve(bound.listener, app)
                .with_graceful_shutdown(async {
                    let _ = rx.await;
                });
            if let Err(e) = server.await {
                tracing::error!(error = %e, "proxy server stopped");
            }
        });

        // Remember the port so `auto` reuses it next launch.
        {
            let mut next = cfg.clone();
            next.global.port.last_success = Some(port);
            let _ = self.update_config(next);
        }

        *self.running.lock().unwrap() = Some(RunningProxy { port, shutdown: tx });
        Ok(port)
    }

    pub fn stop(&self) -> Result<(), String> {
        if let Some(running) = self.running.lock().unwrap().take() {
            let _ = running.shutdown.send(());
        }
        Ok(())
    }

    /// Restart to apply a config change (port, profile, strategy).
    pub async fn restart(&self) -> Result<Option<u16>, String> {
        let was_running = self.is_running();
        self.stop()?;
        if was_running {
            tokio::time::sleep(std::time::Duration::from_millis(120)).await;
            return Ok(Some(self.start().await?));
        }
        Ok(None)
    }

    /// Apply the desired managed entries to the client's `models.json`.
    pub fn sync_client(&self, port: u16) -> Result<client_sync::SyncReport, String> {
        let (path, desired) = self.resolve_client_sync(port)?;
        client_sync::sync(&path, &desired).map_err(|e| e.to_string())
    }

    /// The target path and the entries a sync should produce, or an error when
    /// writing would be wrong.
    ///
    /// Refuses when models are selected but none of them resolve locally:
    /// `desired` comes from the selected ids intersected with the cached model
    /// list, so an empty cache looks exactly like "the user unselected
    /// everything" and a sync would delete entries that are still wanted.
    /// Kept in one place so the watcher and the UI command cannot disagree
    /// about when writing is safe.
    pub fn resolve_client_sync(
        &self,
        port: u16,
    ) -> Result<(std::path::PathBuf, Vec<ManagedModel>), String> {
        let cfg = self.config();
        let selected = cfg
            .active_profile()
            .map(|p| p.selected_models.len())
            .unwrap_or(0);
        let models = self.models.lock().unwrap();
        let desired = cfg.desired_models(port, &models);
        if desired.is_empty() && selected > 0 {
            return Err("已勾选的模型还没有本地元数据，请先在「上游」页从上游拉取，再同步".into());
        }
        let path = cfg
            .client_path()
            .ok_or_else(|| "no client path: the OS reports no home directory".to_string())?;
        Ok((path, desired))
    }

    pub fn set_models(&self, models: Vec<DiscoveredModel>) {
        *self.models.lock().unwrap() = models;
    }

    pub fn models(&self) -> Vec<DiscoveredModel> {
        self.models.lock().unwrap().clone()
    }
}

/// Build the default OpenCode Go profile for first-run.
pub fn default_profile() -> Profile {
    Profile {
        id: "opencode-go".into(),
        name: "OpenCode Go".into(),
        upstream_base: "https://opencode.ai/inference/go".into(),
        client_url: "http://127.0.0.1:{port}/v1/chat/completions".into(),
        api_key: String::new(),
        headers: vec![sluice_core::HeaderRule {
            name: "x-opencode-session".into(),
            value: "{{session}}".into(),
        }],
        session_strategy: None,
        fixed_session: None,
        user_agent: None,
        network_mode: None,
        selected_models: Vec::new(),
    }
}

/// Ensure a first-run config has one usable profile.
pub fn bootstrap_config(cfg: &mut AppConfig) {
    if cfg.global.profiles.is_empty() {
        cfg.global.profiles.push(default_profile());
    }
    if cfg.global.active_profile.is_none() {
        cfg.global.active_profile = cfg.global.profiles.first().map(|p| p.id.clone());
    }
}

/// Convenience for commands that need a port or a clear error.
pub fn require_port(state: &AppState) -> Result<u16, String> {
    state.port().ok_or_else(|| "proxy is not running".to_string())
}
