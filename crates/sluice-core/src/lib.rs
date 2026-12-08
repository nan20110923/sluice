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
pub mod paths {
    use std::path::PathBuf;

    pub fn app_data_dir() -> PathBuf {
        home().join("Library").join("Application Support").join("Sluice")
    }

    pub fn config_path() -> PathBuf {
        app_data_dir().join("config.json")
    }

    pub fn log_dir() -> PathBuf {
        app_data_dir().join("logs")
    }

    pub fn backup_dir() -> PathBuf {
        app_data_dir().join("backups")
    }

    fn home() -> PathBuf {
        std::env::var("HOME").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("."))
    }
}
