//! LaunchAgent management for login startup.
//!
//! Chosen over `tauri-plugin-autostart` (design Q22) because the plugin only
//! writes a plist without calling `launchctl`, cannot respawn on crash, and
//! labels the agent with the app name instead of the bundle id.
//!
//! `SuccessfulExit = false` is essential: without it, dismissing the app from
//! the tray would be undone by launchd immediately.

use std::path::{Path, PathBuf};

use serde::Serialize;

/// Bundle identifier; also the LaunchAgent label.
pub const LABEL: &str = "com.longpp.sluice";

#[derive(Debug, Serialize)]
pub struct Status {
    pub enabled: bool,
    pub plist_path: String,
    pub executable: String,
    pub executable_exists: bool,
}

fn launch_agent_path() -> PathBuf {
    std::env::var("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("Library")
        .join("LaunchAgents")
        .join(format!("{LABEL}.plist"))
}

/// The running executable, canonicalised. Under `tauri dev` this is a build
/// artifact, which is why autostart must be validated from a bundled `.app`.
fn current_executable() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.canonicalize().ok())
        .unwrap_or_else(|| PathBuf::from("."))
}

fn plist_body(executable: &Path) -> String {
    let exe = executable.display();
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{exe}</string>
    <string>--hidden</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>ProcessType</key>
  <string>Background</string>
</dict>
</plist>
"#
    )
}

pub fn status() -> Status {
    let plist_path = launch_agent_path();
    let executable = current_executable();
    Status {
        enabled: plist_path.exists(),
        plist_path: plist_path.display().to_string(),
        executable_exists: executable.exists(),
        executable: executable.display().to_string(),
    }
}

/// Install or repair the agent. Idempotent: rewrites only when the content
/// differs, so a moved `.app` repairs itself on next launch.
pub fn enable() -> Result<Status, String> {
    let path = launch_agent_path();
    let exe = current_executable();
    let body = plist_body(&exe);

    let needs_write = std::fs::read_to_string(&path)
        .map(|existing| existing != body)
        .unwrap_or(true);

    if needs_write {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(&path, body).map_err(|e| e.to_string())?;
    }

    // Reload so launchd picks up a changed path. Bootstrap is the modern verb;
    // bootout first avoids "service already loaded".
    let _ = std::process::Command::new("launchctl")
        .args(["bootout", &format!("gui/{}", uid()), LABEL])
        .output();
    let _ = std::process::Command::new("launchctl")
        .args(["bootstrap", &format!("gui/{}", uid()), &path.display().to_string()])
        .output();

    Ok(status())
}

pub fn disable() -> Result<Status, String> {
    let path = launch_agent_path();
    let _ = std::process::Command::new("launchctl")
        .args(["bootout", &format!("gui/{}", uid()), LABEL])
        .output();
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    Ok(status())
}

fn uid() -> String {
    // `id -u` avoids a libc dependency for one call.
    std::process::Command::new("id")
        .arg("-u")
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| "501".to_string())
}

#[cfg(test)]
mod integration_tests {
    use super::*;

    #[test]
    fn enable_then_disable_roundtrip() {
        // Only touches a temp HOME, never the real LaunchAgents directory.
        let temp = std::env::temp_dir().join(format!("sluice-autostart-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(temp.join("Library/LaunchAgents")).unwrap();

        let saved = std::env::var("HOME").ok();
        // SAFETY: single-threaded test process region; restored below.
        unsafe { std::env::set_var("HOME", &temp) };

        let status = enable().expect("enable");
        assert!(status.enabled);
        assert!(status.plist_path.contains("com.longpp.sluice.plist"));

        let body = std::fs::read_to_string(&status.plist_path).unwrap();
        assert!(body.contains("SuccessfulExit"));
        assert!(body.contains("--hidden"));

        let after = disable().expect("disable");
        assert!(!after.enabled);

        match saved {
            Some(h) => unsafe { std::env::set_var("HOME", h) },
            None => unsafe { std::env::remove_var("HOME") },
        }
        std::fs::remove_dir_all(temp).ok();
    }
}
