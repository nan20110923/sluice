//! Header planning for the upstream request and the client response.
//!
//! Two rules drive everything here:
//!
//! 1. Hop-by-hop headers never cross the proxy, and `content-length` /
//!    `content-encoding` / `transfer-encoding` must be stripped from responses
//!    because the body is re-streamed with an unknown length.
//! 2. `accept-encoding` is dropped on the way up so upstream returns plaintext.
//!    Probed: omitting it yields an uncompressed body with `content-length`;
//!    sending `gzip` yields `content-encoding: gzip`.

use http::header::{HeaderName, HeaderValue};
use http::{HeaderMap, Method};

/// Per-request values needed to expand header rules.
pub struct HeaderContext<'a> {
    pub session: &'a str,
    pub api_key: &'a str,
}

/// Request headers we never forward upstream.
pub const REQUEST_DROP: [&str; 12] = [
    "host",
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "trailers",
    "transfer-encoding",
    "upgrade",
    "content-length",
];

/// Response headers we never forward downstream.
pub const RESPONSE_DROP: [&str; 6] = [
    "content-encoding",
    "content-length",
    "transfer-encoding",
    "connection",
    "keep-alive",
    "trailer",
];

/// Expand `{{session}}` and `{{api_key}}` placeholders in a configured value.
pub fn expand(template: &str, ctx: &HeaderContext<'_>) -> String {
    template
        .replace("{{session}}", ctx.session)
        .replace("{{api_key}}", ctx.api_key)
}

/// Decide whether a client header should be copied upstream.
///
/// `accept-encoding` is dropped explicitly; every hop-by-hop name is dropped
/// case-insensitively (header names from `HeaderMap` are already lowercase).
pub fn keep_request_header(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if lower == "accept-encoding" {
        return false;
    }
    !REQUEST_DROP.contains(&lower.as_str())
}

/// Decide whether an upstream response header should be copied downstream.
pub fn keep_response_header(name: &str) -> bool {
    !RESPONSE_DROP.contains(&name.to_ascii_lowercase().as_str())
}

/// Build the upstream request headers.
///
/// Order matters: client headers are copied first, then the profile's rules are
/// applied so configuration always wins over client-supplied values.
pub fn build_upstream_headers(
    client: &HeaderMap,
    rules: &[crate::config::HeaderRule],
    ctx: &HeaderContext<'_>,
    upstream_host: &str,
) -> HeaderMap {
    let mut out = HeaderMap::new();

    for (name, value) in client {
        if !keep_request_header(name.as_str()) {
            continue;
        }
        if name == http::header::AUTHORIZATION {
            continue; // replaced below with the real key
        }
        out.append(name.clone(), value.clone());
    }

    // Clear any client Authorization and set the real one.
    out.remove(http::header::AUTHORIZATION);
    let bearer = format!("Bearer {}", ctx.api_key);
    if let Ok(v) = HeaderValue::from_str(&bearer) {
        out.insert(http::header::AUTHORIZATION, v);
    }

    // Hop-by-hop Host is re-derived from the upstream URL.
    if let Ok(v) = HeaderValue::from_str(upstream_host) {
        out.insert(http::header::HOST, v);
    }

    // Apply configured rules last so they override anything copied above.
    for rule in rules {
        let Ok(name) = HeaderName::from_bytes(rule.name.as_bytes()) else {
            continue;
        };
        let expanded = expand(&rule.value, ctx);
        let Ok(value) = HeaderValue::from_str(&expanded) else {
            continue;
        };
        out.insert(name, value);
    }

    out
}

/// True when a request method may carry a body we need to buffer for session
/// derivation.
pub fn has_body(method: &Method) -> bool {
    !matches!(*method, Method::GET | Method::HEAD)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::HeaderRule;

    fn ctx<'a>(session: &'a str, key: &'a str) -> HeaderContext<'a> {
        HeaderContext {
            session,
            api_key: key,
        }
    }

    #[test]
    fn drops_hop_by_hop_and_accept_encoding() {
        assert!(!keep_request_header("accept-encoding"));
        assert!(!keep_request_header("Connection"));
        assert!(!keep_request_header("transfer-encoding"));
        assert!(keep_request_header("content-type"));
        assert!(keep_request_header("user-agent"));
    }

    #[test]
    fn drops_body_framing_headers_from_responses() {
        assert!(!keep_response_header("content-encoding"));
        assert!(!keep_response_header("Content-Length"));
        assert!(!keep_response_header("transfer-encoding"));
        assert!(keep_response_header("content-type"));
        assert!(keep_response_header("server-timing"));
    }

    #[test]
    fn expands_placeholders() {
        let c = ctx("sess-1", "sk-real");
        assert_eq!(expand("{{session}}", &c), "sess-1");
        assert_eq!(expand("prefix-{{api_key}}", &c), "prefix-sk-real");
    }

    #[test]
    fn rules_override_client_headers() {
        let mut client = HeaderMap::new();
        client.insert(
            "x-opencode-session",
            HeaderValue::from_static("client-value"),
        );
        let rules = vec![HeaderRule {
            name: "x-opencode-session".into(),
            value: "{{session}}".into(),
        }];
        let out = build_upstream_headers(&client, &rules, &ctx("derived", "k"), "up.test");
        assert_eq!(out.get("x-opencode-session").unwrap(), "derived");
    }

    #[test]
    fn replaces_authorization_with_real_key() {
        let mut client = HeaderMap::new();
        client.insert(
            http::header::AUTHORIZATION,
            HeaderValue::from_static("Bearer sk-sluice-local"),
        );
        let out = build_upstream_headers(&client, &[], &ctx("s", "sk-real"), "up.test");
        assert_eq!(
            out.get(http::header::AUTHORIZATION).unwrap(),
            "Bearer sk-real"
        );
    }

    #[test]
    fn strips_accept_encoding_from_client() {
        let mut client = HeaderMap::new();
        client.insert("accept-encoding", HeaderValue::from_static("gzip"));
        let out = build_upstream_headers(&client, &[], &ctx("s", "k"), "up.test");
        assert!(out.get("accept-encoding").is_none());
    }

    #[test]
    fn sets_host_from_upstream() {
        let out = build_upstream_headers(&HeaderMap::new(), &[], &ctx("s", "k"), "opencode.ai");
        assert_eq!(out.get(http::header::HOST).unwrap(), "opencode.ai");
    }

    #[test]
    fn body_methods() {
        assert!(has_body(&Method::POST));
        assert!(has_body(&Method::PUT));
        assert!(!has_body(&Method::GET));
        assert!(!has_body(&Method::HEAD));
    }
}
