//! Sluice core: local request-rewriting gateway.

pub mod auth;
pub mod client_sync;
pub mod config;
pub mod error;
pub mod headers;
pub mod listener;
pub mod logging;
pub mod models_api;
pub mod proxy;
pub mod session;
pub mod store;

pub use config::{
    GlobalConfig, HeaderRule, NetworkMode, PortConfig, PortMode, Profile, ResolvedProfile,
    SessionStrategy,
};
pub use error::ProxyError;
pub use session::{SessionOutcome, SessionSource};

/// Directories owned by the application.
///
/// One private folder per platform's local (non-roamed) app-data location:
/// `~/Library/Application Support` on macOS, `%LOCALAPPDATA%` on Windows,
/// `$XDG_DATA_HOME` elsewhere. The config holds upstream keys in plaintext, so
/// this must never resolve to a synced or roamed folder — Windows' `%APPDATA%`
/// is deliberately not used for that reason (ADR 0002).
pub mod paths {
    use std::path::PathBuf;

    /// `None` when the OS reports no home directory at all, which only happens
    /// in a broken environment; callers surface it rather than guessing `.`.
    pub fn app_data_dir() -> Option<PathBuf> {
        dirs::data_local_dir().map(|d| d.join("Sluice"))
    }

    pub fn config_path() -> Option<PathBuf> {
        app_data_dir().map(|d| d.join("config.json"))
    }

    pub fn log_dir() -> Option<PathBuf> {
        app_data_dir().map(|d| d.join("logs"))
    }

    pub fn backup_dir() -> Option<PathBuf> {
        app_data_dir().map(|d| d.join("backups"))
    }
}
