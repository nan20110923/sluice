//! Login-autostart management.
//!
//! Two mechanisms behind one interface, because the platforms differ in what
//! they can promise:
//!
//! * **macOS** writes a LaunchAgent. Chosen over `tauri-plugin-autostart`
//!   (design Q22) because the plugin only writes a plist without calling
//!   `launchctl`, cannot respawn on crash, and labels the agent with the app
//!   name instead of the bundle id. `SuccessfulExit = false` is essential:
//!   without it, dismissing the app from the tray would be undone by launchd
//!   immediately.
//! * **Windows** writes the per-user `Run` registry value. It launches the app
//!   once at login and has no keep-alive: there is no launchd equivalent short
//!   of Task Scheduler, whose failure-restart semantics bring more failure
//!   modes than the feature is worth (ADR 0002). The UI copy says "starts at
//!   login", not "restarts after a crash".

use serde::Serialize;

/// Bundle identifier; also the LaunchAgent label and the Windows Run value name.
pub const LABEL: &str = "com.longpp.sluice";

/// Product name as Windows shows it in Task Manager's startup tab.
#[cfg(windows)]
const RUN_VALUE_NAME: &str = "Sluice";

#[derive(Debug, Serialize)]
pub struct Status {
    pub enabled: bool,
    /// Where the platform records the entry: a plist path on macOS, a registry
    /// key path on Windows. Shown in the UI's advanced section.
    pub entry_path: String,
    pub executable: String,
    pub executable_exists: bool,
    /// Whether this platform also respawns the app after a crash.
    pub keeps_alive: bool,
}

fn current_executable() -> std::path::PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.canonicalize().ok())
        .unwrap_or_else(|| std::path::PathBuf::from("."))
}

pub fn status() -> Status {
    let executable = current_executable();
    Status {
        enabled: imp::is_enabled(),
        entry_path: imp::entry_path(),
        executable_exists: executable.exists(),
        executable: executable.display().to_string(),
        keeps_alive: cfg!(target_os = "macos"),
    }
}

/// Install or repair the entry. Idempotent: rewrites only when it differs, so a
/// moved app repairs itself on the next launch.
pub fn enable() -> Result<Status, String> {
    imp::enable()?;
    Ok(status())
}

pub fn disable() -> Result<Status, String> {
    imp::disable()?;
    Ok(status())
}

/* ------------------------------------------------------------------ macOS */

#[cfg(target_os = "macos")]
mod imp {
    use std::path::{Path, PathBuf};

    use super::{LABEL, current_executable};

    pub(super) fn launch_agent_path() -> PathBuf {
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("Library")
            .join("LaunchAgents")
            .join(format!("{LABEL}.plist"))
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

    pub(super) fn entry_path() -> String {
        launch_agent_path().display().to_string()
    }

    pub(super) fn is_enabled() -> bool {
        launch_agent_path().exists()
    }

    pub(super) fn enable() -> Result<(), String> {
        let path = launch_agent_path();
        let body = plist_body(&current_executable());

        let needs_write = std::fs::read_to_string(&path)
            .map(|existing| existing != body)
            .unwrap_or(true);

        if needs_write {
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            std::fs::write(&path, body).map_err(|e| e.to_string())?;
        }

        // Reload so launchd picks up a changed path. Bootstrap is the modern
        // verb; bootout first avoids "service already loaded".
        let _ = std::process::Command::new("launchctl")
            .args(["bootout", &format!("gui/{}", uid()), LABEL])
            .output();
        let _ = std::process::Command::new("launchctl")
            .args(["bootstrap", &format!("gui/{}", uid()), &path.display().to_string()])
            .output();
        Ok(())
    }

    pub(super) fn disable() -> Result<(), String> {
        let path = launch_agent_path();
        let _ = std::process::Command::new("launchctl")
            .args(["bootout", &format!("gui/{}", uid()), LABEL])
            .output();
        if path.exists() {
            std::fs::remove_file(&path).map_err(|e| e.to_string())?;
        }
        Ok(())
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
}

/* ---------------------------------------------------------------- Windows */

#[cfg(windows)]
mod imp {
    use super::{RUN_VALUE_NAME, current_executable};

    const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";

    pub(super) fn entry_path() -> String {
        format!(r"HKCU\{RUN_KEY}\{RUN_VALUE_NAME}")
    }

    fn read_value() -> Option<String> {
        winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
            .open_subkey(RUN_KEY)
            .ok()?
            .get_value::<String, _>(RUN_VALUE_NAME)
            .ok()
    }

    pub(super) fn is_enabled() -> bool {
        // Existence only: a stale value pointing at a moved executable still
        // counts as enabled, and `enable()` rewrites it on next launch.
        read_value().is_some()
    }

    /// The exact command line Windows should run at login.
    fn command_line() -> String {
        // Quoted because the install path contains spaces ("Program Files").
        format!("\"{}\" --hidden", current_executable().display())
    }

    pub(super) fn enable() -> Result<(), String> {
        let want = command_line();
        if read_value().as_deref() == Some(want.as_str()) {
            return Ok(());
        }
        winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
            .open_subkey_with_flags(RUN_KEY, winreg::enums::KEY_SET_VALUE)
            .map_err(|e| e.to_string())?
            .set_value(RUN_VALUE_NAME, &want)
            .map_err(|e| e.to_string())
    }

    pub(super) fn disable() -> Result<(), String> {
        let key = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
            .open_subkey_with_flags(RUN_KEY, winreg::enums::KEY_SET_VALUE);
        match key {
            // A missing key means nothing to remove.
            Err(_) => Ok(()),
            Ok(key) => match key.delete_value(RUN_VALUE_NAME) {
                Ok(()) => Ok(()),
                // Already absent.
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(e.to_string()),
            },
        }
    }
}

/* ------------------------------------------------------------ other Unixes */

#[cfg(not(any(target_os = "macos", windows)))]
mod imp {
    pub(super) fn entry_path() -> String {
        String::new()
    }

    pub(super) fn is_enabled() -> bool {
        false
    }

    pub(super) fn enable() -> Result<(), String> {
        Err("autostart is not implemented on this platform".to_string())
    }

    pub(super) fn disable() -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
mod integration_tests {
    #[cfg(target_os = "macos")]
    #[test]
    fn enable_then_disable_roundtrip() {
        use super::*;

        // Touches only a temp LaunchAgents directory, never the real one.
        let temp = std::env::temp_dir().join(format!("sluice-autostart-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(temp.join("Library/LaunchAgents")).unwrap();

        let saved = std::env::var("HOME").ok();
        // SAFETY: single-threaded test process region; restored below.
        unsafe { std::env::set_var("HOME", &temp) };

        let status = enable().expect("enable");
        assert!(status.enabled);
        assert!(status.entry_path.contains("com.longpp.sluice.plist"));
        assert!(status.keeps_alive);

        let body = std::fs::read_to_string(&status.entry_path).unwrap();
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
