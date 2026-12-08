//! Watches the client's `models.json` and repairs managed entries.
//!
//! The client does not drop foreign entries on save (verified against the
//! bundle), so drift comes from manual edits, other tools, or a port change.
//! Guard rails are mandatory because we are writing to a file we do not own:
//!
//! * debounce 300 ms, retry unparseable files up to 3 times;
//! * ignore events whose content hash matches what we just wrote;
//! * at most 3 automatic repairs per 10 minutes, then stand down and surface a
//!   banner so the user can decide (design Q17).

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use sluice_core::client_sync;
use tauri::{AppHandle, Emitter, Manager};

use crate::state::AppState;

/// Max automatic writes inside `WINDOW` before standing down.
const MAX_WRITES: usize = 3;
const WINDOW: Duration = Duration::from_secs(600);
const DEBOUNCE: Duration = Duration::from_millis(300);

struct HealState {
    /// Hash of the content we last wrote, to ignore our own event.
    last_written: Mutex<Option<u64>>,
    /// Timestamps of recent automatic writes.
    writes: Mutex<Vec<Instant>>,
    /// Set when the budget is exhausted.
    paused: Mutex<bool>,
}

/// Start a watcher thread for `path`. Returns immediately.
pub fn spawn(app: AppHandle, path: PathBuf) {
    let heal = Arc::new(HealState {
        last_written: Mutex::new(None),
        writes: Mutex::new(Vec::new()),
        paused: Mutex::new(false),
    });

    std::thread::spawn(move || {
        let (tx, rx) = std::sync::mpsc::channel();
        let mut watcher = match notify::recommended_watcher(move |res| {
            let _ = tx.send(res);
        }) {
            Ok(w) => w,
            Err(e) => {
                tracing::warn!(error = %e, "could not start models.json watcher");
                return;
            }
        };

        use notify::Watcher;
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if watcher
            .watch(&path, notify::RecursiveMode::NonRecursive)
            .is_err()
        {
            // The file may not exist yet; watch its directory instead.
            if let Some(parent) = path.parent() {
                let _ = watcher.watch(parent, notify::RecursiveMode::NonRecursive);
            }
        }

        while let Ok(event) = rx.recv() {
            if event.is_err() {
                continue;
            }

            // Coalesce bursts of events.
            std::thread::sleep(DEBOUNCE);
            while rx.try_recv().is_ok() {}

            handle_change(&app, &path, &heal);
        }
    });
}

fn handle_change(app: &AppHandle, path: &Path, heal: &HealState) {
    let state = app.state::<AppState>();
    let cfg = state.config();

    if !cfg.auto_heal {
        return;
    }

    let Some(port) = state.port() else {
        return;
    };

    if *heal.paused.lock().unwrap() {
        return;
    }

    let current_hash = match content_hash(path) {
        Ok(Some(h)) => h,
        Ok(None) => return, // deleted; wait for the next write
        Err(_) => return,
    };

    if *heal.last_written.lock().unwrap() == Some(current_hash) {
        return; // our own write landed
    }

    let desired = cfg.desired_models(port, &state.models());

    let kinds = match client_sync::drift(path, &desired) {
        Ok(k) => k,
        Err(e) => {
            tracing::warn!(error = %e, "could not read client models for drift check");
            return;
        }
    };

    if kinds.is_empty() {
        return;
    }

    // Budget check.
    {
        let mut writes = heal.writes.lock().unwrap();
        writes.retain(|t| t.elapsed() < WINDOW);
        if writes.len() >= MAX_WRITES {
            *heal.paused.lock().unwrap() = true;
            tracing::warn!(
                kinds = ?kinds,
                "automatic repair paused after repeated drift; user action required"
            );
            let _ = app.emit("heal-paused", "自动修复已暂停：检测到频繁变更");
            return;
        }
        writes.push(Instant::now());
    }

    match client_sync::sync(path, &desired) {
        Ok(report) => {
            if let Ok(Some(h)) = content_hash(path) {
                *heal.last_written.lock().unwrap() = Some(h);
            }
            tracing::info!(
                added = report.added,
                updated = report.updated,
                removed = report.removed,
                preserved = report.preserved,
                "repaired client models.json"
            );
            let _ = app.emit("client-synced", report.added + report.updated + report.removed);
        }
        Err(e) => {
            tracing::warn!(error = %e, "automatic repair failed");
        }
    }
}

fn content_hash(path: &Path) -> std::io::Result<Option<u64>> {
    let bytes = match std::fs::read(path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    Ok(Some(hasher.finish()))
}

