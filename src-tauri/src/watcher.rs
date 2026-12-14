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
/// How long the watcher waits for a file event before checking anyway.
///
/// A missing or unreadable target generates no events, so without this tick an
/// unconfigured machine would sit idle forever instead of being set up.
const IDLE_TICK: Duration = Duration::from_secs(5);

struct HealState {
    /// Hash of the content we last wrote, to ignore our own event.
    last_written: Mutex<Option<u64>>,
    /// Timestamps of recent automatic writes.
    writes: Mutex<Vec<Instant>>,
    /// Set when the budget is exhausted.
    paused: Mutex<bool>,
}

/// Start the watcher thread. Returns immediately.
///
/// The target path is re-resolved from the config on every event instead of
/// being captured once, so changing it in Settings takes effect without a
/// restart. The thread re-binds its notify watcher when the parent directory
/// changes.
pub fn spawn(app: AppHandle) {
    let heal = Arc::new(HealState {
        last_written: Mutex::new(None),
        writes: Mutex::new(Vec::new()),
        paused: Mutex::new(false),
    });

    std::thread::spawn(move || {
        loop {
            let Some(path) = resolve(&app) else {
                // No client path: nothing to watch. Re-check later in case the
                // user sets one.
                std::thread::sleep(Duration::from_secs(10));
                continue;
            };

            // Watch the parent directory rather than the file: the client
            // replaces the file on save, and a file watch dies with the inode.
            let Some(parent) = path.parent().map(Path::to_path_buf) else {
                std::thread::sleep(Duration::from_secs(10));
                continue;
            };

            let (tx, rx) = std::sync::mpsc::channel();
            let mut watcher = match notify::recommended_watcher(move |res| {
                let _ = tx.send(res);
            }) {
                Ok(w) => w,
                Err(e) => {
                    tracing::warn!(error = %e, "could not start models.json watcher");
                    std::thread::sleep(Duration::from_secs(10));
                    continue;
                }
            };

            use notify::Watcher;
            let watched = watcher.watch(&parent, notify::RecursiveMode::NonRecursive).is_ok();
            if !watched {
                // The directory may not exist yet — the normal state on a
                // machine that has never run the client's custom-model flow.
                // Settle the target first (that is what creates it), then come
                // back for a real watch. No stray tree is left behind when
                // there is nothing to write.
                tracing::debug!(dir = %parent.display(), "client dir not watchable yet");
                handle_change(&app, &path, &heal);
                std::thread::sleep(Duration::from_secs(5));
                continue;
            }

            // Heal once on bind: an absent file produces no events, so an
            // event-driven repair alone would never configure a fresh machine.
            // This also covers a path just changed in Settings.
            handle_change(&app, &path, &heal);

            loop {
                match rx.recv_timeout(IDLE_TICK) {
                    Ok(Ok(_)) => {
                        // Coalesce bursts of events.
                        std::thread::sleep(DEBOUNCE);
                        while rx.try_recv().is_ok() {}
                    }
                    Ok(Err(_)) => continue,
                    // Nothing happened for a while. Check anyway: the file can
                    // be deleted or unreadable without any event reaching us.
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                    Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                }

                let Some(current) = resolve(&app) else {
                    break;
                };
                if current != path {
                    // Path changed in Settings: drop this watcher and re-bind.
                    break;
                }

                handle_change(&app, &current, &heal);
            }
        }
    });
}

/// The client path the config resolves to right now.
fn resolve(app: &AppHandle) -> Option<PathBuf> {
    app.try_state::<AppState>().and_then(|s| s.config().client_path())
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

    // A missing file is not a reason to stand still: that is exactly the state
    // a machine is in before its first sync, and drift already treats it as
    // "nothing to repair". Only our own just-written content is skipped.
    if let Ok(Some(h)) = content_hash(path) {
        if *heal.last_written.lock().unwrap() == Some(h) {
            return; // our own write landed
        }
    }

    // Same guard as the UI's sync: when nothing selected resolves locally,
    // writing would delete entries the user still wants.
    let desired = match state.resolve_client_sync(port) {
        Ok((_, desired)) => desired,
        Err(e) => {
            tracing::debug!(reason = %e, "skipping automatic repair");
            return;
        }
    };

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

