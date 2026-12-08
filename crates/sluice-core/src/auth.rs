//! Local token authentication.
//!
//! The real upstream key never leaves Sluice. `models.json` carries a local
//! token instead; the proxy validates it and substitutes the profile's key.
//!
//! Threat model (design Q18): this stops accidental and remote use. It does
//! **not** defend against a local process that can read `models.json`.

use http::HeaderMap;

use crate::error::ProxyError;
use crate::session::SESSION_ALIASES;

/// Generate a fresh local token with the documented `sk-sluice-<hex>` shape.
pub fn generate_token() -> String {
    let raw = uuid::Uuid::new_v4().simple().to_string();
    format!("sk-sluice-{raw}")
}

/// True when the header value is the expected token.
pub fn token_matches(expected: &str, presented: &str) -> bool {
    // Constant-time-ish comparison; tokens are not attacker-chosen secrets, but
    // avoid leaking length via an early return on the common path.
    if expected.len() != presented.len() {
        return false;
    }
    expected
        .as_bytes()
        .iter()
        .zip(presented.as_bytes())
        .fold(0u8, |acc, (a, b)| acc | (a ^ b))
        == 0
}

/// Validate the `Authorization` header against the local token.
pub fn check_authorization(headers: &HeaderMap, expected: &str) -> Result<(), ProxyError> {
    let Some(value) = headers.get(http::header::AUTHORIZATION) else {
        return Err(ProxyError::invalid_token());
    };
    let Ok(text) = value.to_str() else {
        return Err(ProxyError::invalid_token());
    };
    let Some(token) = text.strip_prefix("Bearer ").map(str::trim) else {
        return Err(ProxyError::invalid_token());
    };
    if token_matches(expected, token) {
        Ok(())
    } else {
        Err(ProxyError::invalid_token())
    }
}

/// True when `host` is an acceptable loopback authority for `port`.
///
/// Accepts `127.0.0.1:port`, `localhost:port`, and bare `localhost`; anything
/// else is refused so a DNS-rebound or proxy-chained request cannot borrow the
/// local token.
pub fn check_host(host: Option<&str>, port: u16) -> Result<(), ProxyError> {
    let Some(host) = host else {
        // HTTP/1.0 clients may omit Host; accept, since the socket is loopback-only.
        return Ok(());
    };
    let host = host.trim();
    let allowed = [
        format!("127.0.0.1:{port}"),
        format!("localhost:{port}"),
        "localhost".to_string(),
        "127.0.0.1".to_string(),
    ];
    if allowed.iter().any(|a| a == host) {
        Ok(())
    } else {
        Err(ProxyError::host_rejected(host))
    }
}

/// Find the first non-blank session alias value on an incoming request.
pub fn client_session(headers: &HeaderMap) -> Option<String> {
    SESSION_ALIASES.iter().find_map(|name| {
        headers
            .get(*name)
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use http::HeaderValue;

    #[test]
    fn generated_token_has_documented_prefix() {
        let t = generate_token();
        assert!(t.starts_with("sk-sluice-"));
        assert_eq!(t.len(), "sk-sluice-".len() + 32);
    }

    #[test]
    fn authorization_accepts_matching_bearer() {
        let mut h = HeaderMap::new();
        h.insert(
            http::header::AUTHORIZATION,
            HeaderValue::from_static("Bearer sk-sluice-abc"),
        );
        assert!(check_authorization(&h, "sk-sluice-abc").is_ok());
    }

    #[test]
    fn authorization_rejects_wrong_bearer() {
        let mut h = HeaderMap::new();
        h.insert(
            http::header::AUTHORIZATION,
            HeaderValue::from_static("Bearer sk-sluice-xyz"),
        );
        assert!(check_authorization(&h, "sk-sluice-abc").is_err());
    }

    #[test]
    fn authorization_rejects_missing_header() {
        assert!(check_authorization(&HeaderMap::new(), "sk-sluice-abc").is_err());
    }

    #[test]
    fn authorization_rejects_other_schemes() {
        let mut h = HeaderMap::new();
        h.insert(
            http::header::AUTHORIZATION,
            HeaderValue::from_static("Basic abc"),
        );
        assert!(check_authorization(&h, "sk-sluice-abc").is_err());
    }

    #[test]
    fn host_accepts_loopback_variants() {
        assert!(check_host(Some("127.0.0.1:8800"), 8800).is_ok());
        assert!(check_host(Some("localhost:8800"), 8800).is_ok());
        assert!(check_host(Some("localhost"), 8800).is_ok());
        assert!(check_host(None, 8800).is_ok());
    }

    #[test]
    fn host_rejects_other_origins() {
        assert!(check_host(Some("evil.example:8800"), 8800).is_err());
        assert!(check_host(Some("127.0.0.1:9999"), 8800).is_err());
    }

    #[test]
    fn session_alias_priority() {
        let mut h = HeaderMap::new();
        h.insert("x-conversation-id", HeaderValue::from_static("low"));
        h.insert("x-opencode-session", HeaderValue::from_static("high"));
        assert_eq!(client_session(&h).as_deref(), Some("high"));
    }

    #[test]
    fn blank_alias_is_skipped() {
        let mut h = HeaderMap::new();
        h.insert("x-opencode-session", HeaderValue::from_static("   "));
        h.insert("session-id", HeaderValue::from_static("ok"));
        assert_eq!(client_session(&h).as_deref(), Some("ok"));
    }
}
