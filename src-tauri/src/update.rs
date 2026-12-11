//! In-app updates.
//!
//! The updater verifies a minisign signature that ships alongside the
//! `.app.tar.gz`; Apple code signing is deliberately out of scope for v0.2
//! (see `docs/adr/0001-in-app-updates.md`). Debug builds never touch the
//! network: their version number means nothing to the release feed.

use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::state::AppState;

/// How long after launch the silent check runs. Long enough that the window
/// is painted and the proxy is up; the check is invisible unless it succeeds.
const STARTUP_DELAY: std::time::Duration = std::time::Duration::from_secs(5);

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum Stage {
    /// Never checked in this launch.
    #[default]
    Idle,
    /// A check is in flight.
    Checking,
    /// The feed answered with the running version or older.
    UpToDate,
    /// A newer version is known; `version` and `notes` are filled.
    Available,
    /// The archive is being downloaded; `downloaded`/`total` are live.
    Downloading,
    /// The archive is installed in place; a restart applies it.
    Ready,
    /// The last check or download failed; `error` explains it.
    Failed,
    /// Debug build: updates are not checked at all.
    Dev,
}

/// What the settings card renders. `pending` deliberately never crosses the
/// bridge: the frontend asks for an action, not for a download URL.
#[derive(Debug, Clone, Serialize)]
pub struct UpdateStatus {
    pub stage: Stage,
    pub current_version: String,
    pub version: Option<String>,
    pub notes: Option<String>,
    pub date: Option<String>,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub error: Option<String>,
    pub auto_check: bool,
    /// Whether this build can update itself at all.
    pub supported: bool,
}

/// Shared update state, owned by Tauri.
#[derive(Clone)]
pub struct UpdateManager {
    inner: Arc<Mutex<Inner>>,
    current_version: String,
}

struct Inner {
    stage: Stage,
    pending: Option<Update>,
    downloaded: u64,
    total: Option<u64>,
    error: Option<String>,
}

impl UpdateManager {
    pub fn new(current_version: String) -> Self {
        Self {
            inner: Arc::new(Mutex::new(Inner {
                stage: Stage::default(),
                pending: None,
                downloaded: 0,
                total: None,
                error: None,
            })),
            current_version,
        }
    }

    /// A debug build shares the release feed's version space but is not part of
    /// it; comparing the two would report nonsense updates to a developer.
    fn supported() -> bool {
        !cfg!(debug_assertions)
    }

    pub fn status(&self, auto_check: bool) -> UpdateStatus {
        let inner = self.inner.lock().unwrap();
        let (version, notes, date) = match &inner.pending {
            Some(update) => (
                Some(update.version.clone()),
                update.body.clone(),
                update.date.map(|d| d.to_string()),
            ),
            None => (None, None, None),
        };

        UpdateStatus {
            stage: if Self::supported() { inner.stage.clone() } else { Stage::Dev },
            current_version: self.current_version.clone(),
            version,
            notes,
            date,
            downloaded: inner.downloaded,
            total: inner.total,
            error: inner.error.clone(),
            auto_check,
            supported: Self::supported(),
        }
    }

    fn set(&self, f: impl FnOnce(&mut Inner)) {
        f(&mut self.inner.lock().unwrap());
    }
}

fn emit_status(app: &AppHandle) {
    let Some(manager) = app.try_state::<UpdateManager>() else { return };
    let auto = app
        .try_state::<AppState>()
        .map(|s| s.config().auto_update_check)
        .unwrap_or(true);
    let _ = app.emit("update-status", manager.status(auto));
}

/// Check the feed. `manual` only controls what a failure looks like: a manual
/// press must answer, while the startup check stays silent (log only).
pub async fn check(app: &AppHandle, manual: bool) -> UpdateStatus {
    let manager = app.state::<UpdateManager>();
    let auto = app
        .try_state::<AppState>()
        .map(|s| s.config().auto_update_check)
        .unwrap_or(true);

    if !UpdateManager::supported() {
        return manager.status(auto);
    }

    {
        manager.set(|i| {
            i.stage = Stage::Checking;
            i.error = None;
        });
        emit_status(app);
    }

    let result = run_check(app).await;
    match result {
        Ok(Some(update)) => {
            manager.set(|i| {
                i.pending = Some(update);
                i.stage = Stage::Available;
                i.downloaded = 0;
                i.total = None;
            });
        }
        Ok(None) => {
            manager.set(|i| {
                i.pending = None;
                i.stage = Stage::UpToDate;
            });
        }
        Err(e) => {
            tracing::warn!(error = %e, manual, "update check failed");
            manager.set(|i| {
                // Drop any previously announced update: a failed check must not
                // leave an install path that the card no longer offers.
                i.pending = None;
                i.stage = Stage::Failed;
                i.error = Some(e);
            });
        }
    }

    let status = manager.status(auto);
    emit_status(app);
    status
}

async fn run_check(app: &AppHandle) -> Result<Option<Update>, String> {
    let updater = build_updater(app)?;
    updater.check().await.map_err(describe)
}

fn build_updater(app: &AppHandle) -> Result<tauri_plugin_updater::Updater, String> {
    let builder = app.updater_builder();

    // "Direct" means "do not use the Mac's proxy settings" everywhere else in
    // the app; the update check must follow the same rule or it would be the
    // one connection that ignores the setting.
    let direct = app
        .try_state::<AppState>()
        .map(|s| s.config().global.network_mode == sluice_core::config::NetworkMode::Direct)
        .unwrap_or(false);

    let builder = if direct { builder.no_proxy() } else { builder };
    builder.build().map_err(describe)
}

/// Tauri's error type carries a lot of `Debug` noise; the card shows one line.
fn describe(err: impl std::fmt::Display) -> String {
    err.to_string()
}

/// Download the pending archive and install it.
///
/// The platforms differ in what "installed" means, and the state machine has to
/// follow, not paper over it:
///
/// * **macOS** swaps the bundle in place and returns; the process keeps running
///   and the UI shows `Ready` until the user presses restart.
/// * **Windows** runs the NSIS installer and then calls `exit(0)` from inside
///   `download_and_install`. The `Ok(())` arm is therefore unreachable there,
///   and a `Ready` state would never be seen. The proxy is stopped before the
///   handoff so in-flight SSE drains and the installer can replace the binary.
pub async fn install(app: &AppHandle) -> Result<UpdateStatus, String> {
    let manager = app.state::<UpdateManager>();
    let auto = app
        .try_state::<AppState>()
        .map(|s| s.config().auto_update_check)
        .unwrap_or(true);

    let update = {
        let inner = manager.inner.lock().unwrap();
        match (&inner.stage, &inner.pending) {
            (Stage::Available, Some(update)) => update.clone(),
            _ => return Err("没有可安装的更新".into()),
        }
    };

    manager.set(|i| {
        i.stage = Stage::Downloading;
        i.downloaded = 0;
        i.total = None;
        i.error = None;
    });
    emit_status(app);

    // Stop the listener before the installer runs: on Windows the process is
    // terminated from inside the install, and a bound port would outlive it.
    #[cfg(windows)]
    if let Some(state) = app.try_state::<AppState>() {
        let _ = state.stop();
    }

    let app_for_progress = app.clone();
    let mut last_pct: i64 = -1;
    let result = update
        .download_and_install(
            move |chunk, total| {
                let manager = app_for_progress.state::<UpdateManager>();
                manager.set(|i| {
                    i.downloaded += chunk as u64;
                    if total.is_some() {
                        i.total = total;
                    }
                });
                // Emit once per percentage point, not once per chunk: a 15 MB
                // archive arrives in hundreds of chunks and every emit crosses
                // the IPC boundary into the webview.
                let (downloaded, total) = {
                    let inner = manager.inner.lock().unwrap();
                    (inner.downloaded, inner.total)
                };
                let pct = match total {
                    Some(t) if t > 0 => (downloaded * 100 / t) as i64,
                    _ => -1,
                };
                if pct != last_pct {
                    last_pct = pct;
                    emit_status(&app_for_progress);
                }
            },
            || {},
        )
        .await;

    match result {
        Ok(()) => {
            manager.set(|i| {
                i.stage = Stage::Ready;
                i.error = None;
            });
            emit_status(app);
            Ok(manager.status(auto))
        }
        Err(e) => {
            let message = describe(e);
            tracing::warn!(error = %message, "update install failed");
            manager.set(|i| {
                i.stage = Stage::Failed;
                i.error = Some(message.clone());
            });
            emit_status(app);
            Err(message)
        }
    }
}

/// Restart so the freshly installed bundle actually runs. `request_restart`
/// goes through `ExitRequested`, which is where the proxy is stopped.
pub fn restart(app: &AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        let _ = state.stop();
    }
    app.request_restart();
}

/// The silent startup check. Every outcome is a log line, never a toast.
pub fn spawn_startup_check(app: AppHandle) {
    if !UpdateManager::supported() {
        return;
    }
    let enabled = app
        .try_state::<AppState>()
        .map(|s| s.config().auto_update_check)
        .unwrap_or(true);
    if !enabled {
        return;
    }

    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(STARTUP_DELAY).await;
        if let Some(state) = app.try_state::<AppState>() {
            // The user may have turned it off while the timer ran.
            if !state.config().auto_update_check {
                return;
            }
        }
        let status = check(&app, false).await;
        tracing::info!(stage = ?status.stage, version = ?status.version, "startup update check");
    });
}
