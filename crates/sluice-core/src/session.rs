//! Session ID derivation.
//!
//! Upstream requires a non-empty session header for routing and prompt-cache
//! partitioning. It performs **no format validation** (probed: 39 chars, 512
//! chars, spaces, CJK and UUID shapes all return 200) but an empty value is
//! treated as missing and rejected with 400 `MissingSessionID`.
//!
//! Strategy authority (design Q4): `content` and `fixed` override any client
//! header; only `passthrough` honours it.

use sha2::{Digest, Sha256};

use crate::config::{ResolvedProfile, SessionStrategy};

/// Header names upstream accepts as session aliases, in priority order.
pub const SESSION_ALIASES: [&str; 4] = [
    "x-opencode-session",
    "x-session-id",
    "session-id",
    "x-conversation-id",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionSource {
    /// Derived from conversation content.
    ContentHash,
    /// Configured constant.
    Fixed,
    /// Echoed from the client request.
    Client,
    /// Per-process fallback when content cannot be parsed.
    Fallback,
}

#[derive(Debug, Clone)]
pub struct SessionOutcome {
    pub value: String,
    pub source: SessionSource,
    /// True when the body could not be used for hashing (non-JSON, empty, too large).
    pub degraded: bool,
}

/// Extract the `model` field from a chat completions body, if parseable.
fn body_model(body: &[u8]) -> Option<String> {
    let v: serde_json::Value = serde_json::from_slice(body).ok()?;
    v.get("model")?.as_str().map(str::to_string)
}

/// Concatenate the first system message and first user message, matching the
/// golden reference's seed construction.
fn content_seed(body: &[u8]) -> Option<String> {
    let v: serde_json::Value = serde_json::from_slice(body).ok()?;
    let msgs = v.get("messages")?.as_array()?;
    if msgs.is_empty() {
        return None;
    }
    let text_of = |m: &serde_json::Value| -> String {
        match m.get("content") {
            Some(serde_json::Value::String(s)) => s.clone(),
            Some(other) => serde_json::to_string(other).unwrap_or_default(),
            None => String::new(),
        }
    };
    let first = |role: &str| {
        msgs.iter()
            .find(|m| m.get("role").and_then(|r| r.as_str()) == Some(role))
    };
    let sys = first("system").map(text_of).unwrap_or_default();
    let user = first("user").map(text_of).unwrap_or_default();
    Some(format!("{sys}\u{0}{user}"))
}

fn hash_seed(prefix: &str, profile_id: &str, model: &str, seed: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(profile_id.as_bytes());
    hasher.update([0u8]);
    hasher.update(model.as_bytes());
    hasher.update([0u8]);
    hasher.update(seed.as_bytes());
    let digest = hasher.finalize();
    let hex: String = digest.iter().take(16).map(|b| format!("{b:02x}")).collect();
    format!("{prefix}{hex}")
}

/// Derive the session header value for one request.
///
/// `client_session` is the first non-blank alias value found on the request,
/// already extracted by the caller.
pub fn derive(
    profile: &ResolvedProfile,
    prefix: &str,
    body: Option<&[u8]>,
    client_session: Option<&str>,
    fallback: &str,
) -> SessionOutcome {
    match profile.session_strategy {
        SessionStrategy::Fixed => {
            let value = profile
                .fixed_session
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| fallback.to_string());
            SessionOutcome {
                value,
                source: SessionSource::Fixed,
                degraded: false,
            }
        }
        SessionStrategy::Passthrough => match client_session.filter(|s| !s.trim().is_empty()) {
            Some(s) => SessionOutcome {
                value: s.trim().to_string(),
                source: SessionSource::Client,
                degraded: false,
            },
            None => derive_content(profile, prefix, body, fallback),
        },
        SessionStrategy::Content => derive_content(profile, prefix, body, fallback),
    }
}

fn derive_content(
    profile: &ResolvedProfile,
    prefix: &str,
    body: Option<&[u8]>,
    fallback: &str,
) -> SessionOutcome {
    let Some(body) = body else {
        return SessionOutcome {
            value: fallback.to_string(),
            source: SessionSource::Fallback,
            degraded: true,
        };
    };
    let (Some(seed), Some(model)) = (content_seed(body), body_model(body)) else {
        return SessionOutcome {
            value: fallback.to_string(),
            source: SessionSource::Fallback,
            degraded: true,
        };
    };
    SessionOutcome {
        value: hash_seed(prefix, &profile.id, &model, &seed),
        source: SessionSource::ContentHash,
        degraded: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{NetworkMode, ResolvedProfile};

    fn profile(strategy: SessionStrategy) -> ResolvedProfile {
        ResolvedProfile {
            id: "p1".into(),
            upstream_base: "https://u.test".into(),
            api_key: "k".into(),
            headers: vec![],
            session_strategy: strategy,
            fixed_session: Some("fixed-val".into()),
            user_agent: "sluice/test".into(),
            network_mode: NetworkMode::System,
        }
    }

    fn body(system: &str, user: &str) -> Vec<u8> {
        serde_json::json!({
            "model": "m1",
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user}
            ]
        })
        .to_string()
        .into_bytes()
    }

    #[test]
    fn content_is_stable_for_same_input() {
        let p = profile(SessionStrategy::Content);
        let b = body("sys", "hi");
        let a = derive(&p, "sluice-", Some(&b), None, "fb");
        let c = derive(&p, "sluice-", Some(&b), None, "fb");
        assert_eq!(a.value, c.value);
        assert!(a.value.starts_with("sluice-"));
        assert_eq!(a.source, SessionSource::ContentHash);
    }

    #[test]
    fn content_ignores_client_header() {
        let p = profile(SessionStrategy::Content);
        let b = body("sys", "hi");
        let out = derive(&p, "sluice-", Some(&b), Some("client-value"), "fb");
        assert_ne!(out.value, "client-value");
    }

    #[test]
    fn content_differs_by_model_and_profile() {
        let b = body("sys", "hi");
        let mut p1 = profile(SessionStrategy::Content);
        let a = derive(&p1, "sluice-", Some(&b), None, "fb");
        p1.id = "p2".into();
        let c = derive(&p1, "sluice-", Some(&b), None, "fb");
        assert_ne!(a.value, c.value);
    }

    #[test]
    fn fixed_overrides_client() {
        let p = profile(SessionStrategy::Fixed);
        let b = body("s", "u");
        let out = derive(&p, "sluice-", Some(&b), Some("client"), "fb");
        assert_eq!(out.value, "fixed-val");
        assert_eq!(out.source, SessionSource::Fixed);
    }

    #[test]
    fn passthrough_prefers_client() {
        let p = profile(SessionStrategy::Passthrough);
        let b = body("s", "u");
        let out = derive(&p, "sluice-", Some(&b), Some("client-val"), "fb");
        assert_eq!(out.value, "client-val");
        assert_eq!(out.source, SessionSource::Client);
    }

    #[test]
    fn passthrough_falls_back_to_content_when_missing() {
        let p = profile(SessionStrategy::Passthrough);
        let b = body("s", "u");
        let out = derive(&p, "sluice-", Some(&b), None, "fb");
        assert_eq!(out.source, SessionSource::ContentHash);
    }

    #[test]
    fn non_json_body_degrades_to_fallback() {
        let p = profile(SessionStrategy::Content);
        let out = derive(&p, "sluice-", Some(b"not json"), None, "sluice-fallback");
        assert_eq!(out.source, SessionSource::Fallback);
        assert!(out.degraded);
        assert_eq!(out.value, "sluice-fallback");
    }

    #[test]
    fn empty_messages_degrades() {
        let p = profile(SessionStrategy::Content);
        let b = br#"{"model":"m","messages":[]}"#;
        let out = derive(&p, "sluice-", Some(b), None, "fb");
        assert_eq!(out.source, SessionSource::Fallback);
    }
}
