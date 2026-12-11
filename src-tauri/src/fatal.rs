//! Fatal startup failures.
//!
//! On macOS the binary is normally launched from a terminal or `open`, and the
//! message lands in the system log. On Windows a release build runs under
//! `windows_subsystem = "windows"`, so there is no console at all: `eprintln!`
//! goes nowhere and a double-click that fails looks like nothing happened.
//! Every fatal path therefore goes through `report`, which always writes to the
//! log and raises a native dialog on Windows.

use std::path::PathBuf;

/// Print, log, and (on Windows) show a blocking native message box.
pub fn report(message: &str, detail: &str) {
    let text = format!("{message}\n\n{detail}");
    eprintln!("{text}");
    tracing::error!(%message, %detail, "fatal startup error");

    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK, MessageBoxW};

        fn wide(s: &str) -> Vec<u16> {
            s.encode_utf16().chain(std::iter::once(0)).collect()
        }

        let title = wide("Sluice 无法启动");
        let body = wide(&text);
        // SAFETY: both buffers are NUL-terminated and outlive the call; a null
        // owner window makes it the foreground modal for the desktop.
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                body.as_ptr(),
                title.as_ptr(),
                MB_OK | MB_ICONERROR,
            );
        }
    }
}

/// The path of the rotating run log, for the dialog and the log layer.
pub fn log_file() -> Option<PathBuf> {
    sluice_core::paths::log_dir().map(|dir| dir.join("sluice.log"))
}
