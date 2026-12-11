//! Configuration schema for profiles and global settings.
//!
//! Mirrors docs/design.md §6.7. Profile-level fields fall back to global
//! defaults when `None`, which keeps the UI simple: a fresh profile only needs
//! a base URL and a key.

use std::net::SocketAddr;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PortMode {
    /// Reuse the last successful port, else scan the configured range.
    #[default]
    Auto,
    /// Bind exactly this port; fail loudly if taken.
    Fixed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortConfig {
    #[serde(default)]
    pub mode: PortMode,
    /// Only meaningful for `Fixed`.
    #[serde(default)]
    pub value: Option<u16>,
    /// Last port that bound successfully; used as the first candidate in `Auto`.
    #[serde(default)]
    pub last_success: Option<u16>,
    /// Inclusive range scanned by `Auto`.
    #[serde(default = "default_range")]
    pub range: (u16, u16),
}

fn default_range() -> (u16, u16) {
    (8800, 8999)
}

impl Default for PortConfig {
    fn default() -> Self {
        Self {
            mode: PortMode::Auto,
            value: None,
            last_success: None,
            range: default_range(),
        }
    }
}

impl PortConfig {
    /// Ordered candidate ports to try. `Fixed` yields exactly one.
    pub fn candidates(&self) -> Vec<u16> {
        match self.mode {
            PortMode::Fixed => self.value.into_iter().collect(),
            PortMode::Auto => {
                let (lo, hi) = self.range;
                let mut out = Vec::new();
                if let Some(p) = self.last_success {
                    if (lo..=hi).contains(&p) {
                        out.push(p);
                    }
                }
                let seen: Vec<u16> = out.clone();
                out.extend((lo..=hi).filter(|p| !seen.contains(p)));
                out
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NetworkMode {
    /// Follow the OS: its proxy settings plus proxy env vars.
    #[default]
    System,
    Direct,
    /// Not offered in the UI yet. Kept so a config written by an earlier build
    /// still deserializes; `#[serde(other)]` would instead absorb every future
    /// typo and every future legitimate value (ADR 0002). Behaves like `System`
    /// until a per-profile proxy URL exists.
    Custom,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HeaderRule {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionStrategy {
    /// sha256 of profile + model + first system + first user message.
    #[default]
    Content,
    /// A user-chosen constant; ignores any client header.
    Fixed,
    /// Forward the client's own session header when present, else content hash.
    Passthrough,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Profile {
    pub id: String,
    pub name: String,
    /// Upstream prefix, e.g. `https://opencode.ai/inference/go`.
    pub upstream_base: String,
    /// URL template written into the client's models.json. `{port}` is substituted.
    #[serde(default = "default_client_url")]
    pub client_url: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub headers: Vec<HeaderRule>,
    #[serde(default)]
    pub session_strategy: Option<SessionStrategy>,
    #[serde(default)]
    pub fixed_session: Option<String>,
    #[serde(default)]
    pub user_agent: Option<String>,
    #[serde(default)]
    pub network_mode: Option<NetworkMode>,
    #[serde(default)]
    pub selected_models: Vec<String>,
}

fn default_client_url() -> String {
    "http://127.0.0.1:{port}/v1/chat/completions".to_string()
}

/// A profile with all inheritance already applied.
#[derive(Debug, Clone)]
pub struct ResolvedProfile {
    pub id: String,
    pub upstream_base: String,
    pub api_key: String,
    pub headers: Vec<HeaderRule>,
    pub session_strategy: SessionStrategy,
    pub fixed_session: Option<String>,
    pub user_agent: String,
    pub network_mode: NetworkMode,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GlobalConfig {
    #[serde(default)]
    pub port: PortConfig,
    #[serde(default)]
    pub session_default_strategy: SessionStrategy,
    #[serde(default = "default_prefix")]
    pub session_prefix: String,
    #[serde(default = "default_user_agent")]
    pub user_agent: String,
    #[serde(default)]
    pub network_mode: NetworkMode,
    #[serde(default)]
    pub active_profile: Option<String>,
    #[serde(default)]
    pub profiles: Vec<Profile>,
}

fn default_prefix() -> String {
    "sluice-".to_string()
}

fn default_user_agent() -> String {
    format!("sluice/{}", env!("CARGO_PKG_VERSION"))
}

impl Default for GlobalConfig {
    fn default() -> Self {
        Self {
            port: PortConfig::default(),
            session_default_strategy: SessionStrategy::default(),
            session_prefix: default_prefix(),
            user_agent: default_user_agent(),
            network_mode: NetworkMode::default(),
            active_profile: None,
            profiles: Vec::new(),
        }
    }
}

impl GlobalConfig {
    pub fn active(&self) -> Option<&Profile> {
        let id = self.active_profile.as_ref()?;
        self.profiles.iter().find(|p| &p.id == id)
    }

    pub fn resolve(&self, profile: &Profile) -> ResolvedProfile {
        ResolvedProfile {
            id: profile.id.clone(),
            upstream_base: profile.upstream_base.trim_end_matches('/').to_string(),
            api_key: profile.api_key.clone(),
            headers: profile.headers.clone(),
            session_strategy: profile
                .session_strategy
                .unwrap_or(self.session_default_strategy),
            fixed_session: profile.fixed_session.clone(),
            user_agent: profile
                .user_agent
                .clone()
                .unwrap_or_else(|| self.user_agent.clone()),
            network_mode: profile.network_mode.unwrap_or(self.network_mode),
        }
    }
}

/// Parse a `127.0.0.1:port` style address; the listener is always loopback.
pub fn loopback_addr(port: u16) -> SocketAddr {
    SocketAddr::from(([127, 0, 0, 1], port))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_prefers_last_success_then_scans_range() {
        let cfg = PortConfig {
            mode: PortMode::Auto,
            value: None,
            last_success: Some(8810),
            range: (8800, 8802),
        };
        // last_success outside range is ignored, range scanned in order
        assert_eq!(cfg.candidates(), vec![8800, 8801, 8802]);
    }

    #[test]
    fn auto_puts_last_success_first() {
        let cfg = PortConfig {
            mode: PortMode::Auto,
            value: None,
            last_success: Some(8801),
            range: (8800, 8802),
        };
        assert_eq!(cfg.candidates(), vec![8801, 8800, 8802]);
    }

    #[test]
    fn fixed_yields_single_candidate() {
        let cfg = PortConfig {
            mode: PortMode::Fixed,
            value: Some(8920),
            last_success: None,
            range: (8800, 8999),
        };
        assert_eq!(cfg.candidates(), vec![8920]);
    }

    #[test]
    fn profile_inherits_global_defaults() {
        let g = GlobalConfig {
            session_default_strategy: SessionStrategy::Content,
            user_agent: "sluice/test".into(),
            ..Default::default()
        };
        let p = Profile {
            id: "p".into(),
            name: "P".into(),
            upstream_base: "https://example.test/go/".into(),
            client_url: default_client_url(),
            api_key: "k".into(),
            headers: vec![],
            session_strategy: None,
            fixed_session: None,
            user_agent: None,
            network_mode: None,
            selected_models: vec![],
        };
        let r = g.resolve(&p);
        assert_eq!(r.session_strategy, SessionStrategy::Content);
        assert_eq!(r.user_agent, "sluice/test");
        assert_eq!(r.upstream_base, "https://example.test/go");
    }
}
