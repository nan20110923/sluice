//! The streaming reverse proxy.
//!
//! Responsibilities: route every path transparently, inject the session header
//! and real key, and stream the response back chunk by chunk.
//!
//! Body handling is deliberately split:
//!
//! * `/v1/chat/completions` POST bodies are buffered (bounded) so a content
//!   hash can be derived. This is the only path that needs the body.
//! * Every other request streams through untouched.

use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::{Request, State};
use axum::response::{IntoResponse, Response};
use bytes::Bytes;
use futures_util::StreamExt;
use http::{HeaderMap, Method, StatusCode, Uri};

use crate::auth;
use crate::config::ResolvedProfile;
use crate::error::ProxyError;
use crate::headers::{self, HeaderContext};
use crate::session::{self, SessionOutcome};

/// Upper bound on a buffered request body, per design Q19.
pub const MAX_BUFFERED_BODY: usize = 32 * 1024 * 1024;

/// Idle timeout: no upstream chunk for this long aborts the stream.
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(120);

/// Connect timeout for the upstream request.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// Shared state for the router.
#[derive(Clone)]
pub struct ProxyState {
    pub client: reqwest::Client,
    pub profile: Arc<ResolvedProfile>,
    pub token: String,
    pub session_prefix: String,
    pub fallback_session: String,
    /// Port this listener bound; used for Host validation and URL expansion.
    pub port: u16,
    /// Optional sink so the desktop app can surface request metadata.
    pub logs: Option<crate::logging::LogBuffer>,
}

impl ProxyState {
    pub fn new(profile: ResolvedProfile, token: String, session_prefix: String, port: u16) -> Self {
        Self::with_logs(profile, token, session_prefix, port, None)
    }

    pub fn with_logs(
        profile: ResolvedProfile,
        token: String,
        session_prefix: String,
        port: u16,
        logs: Option<crate::logging::LogBuffer>,
    ) -> Self {
        let mut builder = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none());

        // Never proxy loopback upstreams. A developer shell exporting
        // HTTP_PROXY would otherwise route `127.0.0.1:<fake upstream>` through
        // the proxy and fail; the same applies to a local test double.
        let loopback_upstream = reqwest::Url::parse(&profile.upstream_base)
            .ok()
            .and_then(|u| u.host_str().map(str::to_string))
            .map(|h| is_loopback_host(&h))
            .unwrap_or(false);

        if profile.network_mode == crate::config::NetworkMode::Direct || loopback_upstream {
            builder = builder.no_proxy();
        }

        let client = builder.build().expect("reqwest client");

        Self {
            client,
            profile: Arc::new(profile),
            token,
            session_prefix,
            fallback_session: format!("sluice-{}", uuid::Uuid::new_v4()),
            port,
            logs,
        }
    }
}

/// True for hostnames that can never be reached through a forward proxy.
fn is_loopback_host(host: &str) -> bool {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    host == "localhost"
        || host
            .parse::<std::net::IpAddr>()
            .map(|ip| ip.is_loopback())
            .unwrap_or(false)
}

/// Build the axum router. One catch-all route keeps every upstream path working
/// (`/v1/models`, `/v1/responses`, …), per design Q10.
pub fn router(state: ProxyState) -> axum::Router {
    axum::Router::new().fallback(handle).with_state(state)
}

/// True when this path needs its body buffered for session derivation.
fn needs_body_buffer(path: &str) -> bool {
    path.ends_with("/chat/completions")
}

async fn handle(State(state): State<ProxyState>, req: Request) -> Response {
    match forward(state, req).await {
        Ok(resp) => resp,
        Err(err) => err.into_response(),
    }
}

async fn forward(state: ProxyState, req: Request) -> Result<Response, ProxyError> {
    let started = Instant::now();
    let (parts, body) = req.into_parts();
    let method = parts.method.clone();
    let uri = parts.uri.clone();

    auth::check_host(
        parts
            .headers
            .get(http::header::HOST)
            .and_then(|v| v.to_str().ok()),
        state.port,
    )?;
    auth::check_authorization(&parts.headers, &state.token)?;

    let client_session = auth::client_session(&parts.headers);

    // ---- body handling -------------------------------------------------
    // Buffer only when a content hash is needed. If the body overflows the
    // limit we keep what we read and stream the remainder, so oversized
    // payloads still forward correctly (design Q19).
    let mut buffered: Option<Bytes> = None;
    let mut passthrough: Option<OutboundStream> = None;

    let data_stream = body
        .into_data_stream()
        .map(|item| item.map_err(|e| std::io::Error::other(e.to_string())));

    if headers::has_body(&method) {
        if needs_body_buffer(uri.path()) {
            match read_bounded(data_stream, MAX_BUFFERED_BODY).await? {
                BodyBuffer::Complete(bytes) => buffered = Some(bytes),
                BodyBuffer::Overflow { prefix, rest } => {
                    let head =
                        futures_util::stream::once(
                            async move { Ok::<Bytes, std::io::Error>(prefix) },
                        );
                    passthrough = Some(Box::pin(head.chain(rest)));
                }
            }
        } else {
            passthrough = Some(Box::pin(data_stream));
        }
    }

    let outcome: SessionOutcome = session::derive(
        &state.profile,
        &state.session_prefix,
        buffered.as_deref(),
        client_session.as_deref(),
        &state.fallback_session,
    );

    let upstream_url = build_upstream_url(&state.profile.upstream_base, &uri)?;
    let upstream_host = upstream_url
        .host_str()
        .ok_or_else(|| ProxyError::bad_request("upstream URL has no host"))?
        .to_string();

    let ctx = HeaderContext {
        session: &outcome.value,
        api_key: &state.profile.api_key,
    };
    let mut out_headers = headers::build_upstream_headers(
        &parts.headers,
        &state.profile.headers,
        &ctx,
        &upstream_host,
    );

    if let Ok(v) = http::HeaderValue::from_str(&state.profile.user_agent) {
        out_headers.insert(http::header::USER_AGENT, v);
    }

    // ---- send upstream -------------------------------------------------
    let mut builder = state.client.request(method.clone(), upstream_url.clone());
    builder = builder.headers(reqwest_headers(out_headers));

    let request_bytes = buffered.as_ref().map(|b| b.len() as u64).unwrap_or(0);
    let model = buffered.as_deref().and_then(extract_model);

    let resp = if let Some(bytes) = buffered {
        builder.body(bytes).send().await
    } else if let Some(stream) = passthrough {
        builder
            .body(reqwest::Body::wrap_stream(stream))
            .send()
            .await
    } else {
        builder.send().await
    };

    let upstream = match resp {
        Ok(r) => r,
        Err(e) => {
            let err = classify_reqwest(&e);
            if let Some(logs) = &state.logs {
                logs.push(crate::logging::LogEntry {
                    at: crate::logging::now_iso(),
                    level: "error".into(),
                    method: method.to_string(),
                    path: uri.path().to_string(),
                    status: err.status.as_u16(),
                    elapsed_ms: started.elapsed().as_millis() as u64,
                    profile_id: state.profile.id.clone(),
                    model: model.clone(),
                    session_prefix: truncate(&outcome.value, 8),
                    request_bytes,
                    response_bytes: None,
                    error: Some(err.type_string()),
                });
            }
            return Err(err);
        }
    };

    let status = upstream.status();
    let resp_headers = filter_response_headers(upstream.headers());
    let response_bytes = resp_headers
        .get(http::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());

    let stream = upstream.bytes_stream().map(move |chunk| match chunk {
        Ok(b) => Ok::<Bytes, std::io::Error>(b),
        Err(e) => Err(std::io::Error::other(e.to_string())),
    });

    let elapsed = started.elapsed().as_millis() as u64;

    if let Some(logs) = &state.logs {
        logs.push(crate::logging::LogEntry {
            at: crate::logging::now_iso(),
            level: if status.is_server_error() { "error" } else { "info" }.into(),
            method: method.to_string(),
            path: uri.path().to_string(),
            status: status.as_u16(),
            elapsed_ms: elapsed,
            profile_id: state.profile.id.clone(),
            model,
            session_prefix: truncate(&outcome.value, 8),
            request_bytes,
            response_bytes,
            error: None,
        });
    }

    tracing::info!(
        status = status.as_u16(),
        method = %method,
        path = uri.path(),
        session = %truncate(&outcome.value, 8),
        degraded = outcome.degraded,
        elapsed_ms = elapsed,
        "proxied"
    );

    let mut resp = Response::new(Body::from_stream(stream));
    *resp.status_mut() = status;
    *resp.headers_mut() = resp_headers;
    Ok(resp)
}

fn truncate(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

/// Pull the `model` field out of a JSON request body for log display.
fn extract_model(body: &[u8]) -> Option<String> {
    let v: serde_json::Value = serde_json::from_slice(body).ok()?;
    v.get("model").and_then(|m| m.as_str()).map(str::to_string)
}

/// Concatenate the upstream base with the client's path and query.
fn build_upstream_url(base: &str, uri: &Uri) -> Result<reqwest::Url, ProxyError> {
    let path = uri.path();
    let full = match uri.query() {
        Some(q) => format!("{base}{path}?{q}"),
        None => format!("{base}{path}"),
    };
    reqwest::Url::parse(&full)
        .map_err(|e| ProxyError::bad_request(format!("bad upstream URL: {e}")))
}

fn reqwest_headers(map: HeaderMap) -> reqwest::header::HeaderMap {
    let mut out = reqwest::header::HeaderMap::new();
    for (k, v) in map {
        if let Some(name) = k {
            out.append(name, v);
        }
    }
    out
}

fn filter_response_headers(src: &reqwest::header::HeaderMap) -> HeaderMap {
    let mut out = HeaderMap::new();
    for (name, value) in src {
        if !headers::keep_response_header(name.as_str()) {
            continue;
        }
        if let Ok(h) = http::HeaderName::from_bytes(name.as_str().as_bytes()) {
            out.append(h, value.clone());
        }
    }
    out
}

/// Boxed stream of body chunks handed to reqwest.
type OutboundStream =
    std::pin::Pin<Box<dyn futures_util::Stream<Item = Result<Bytes, std::io::Error>> + Send>>;

/// Outcome of a bounded read.
enum BodyBuffer {
    /// The whole body fits; hash it.
    Complete(Bytes),
    /// The body exceeded the limit. `prefix` holds the bytes read so far and
    /// `rest` continues the stream, so nothing is lost.
    Overflow { prefix: Bytes, rest: OutboundStream },
}

/// Read at most `limit` bytes.
///
/// Returns `Overflow` rather than an error when the body is larger: the design
/// requires such requests to still be forwarded, falling back to the process
/// session instead of the content hash.
async fn read_bounded(
    stream: impl futures_util::Stream<Item = Result<Bytes, std::io::Error>> + Send + Unpin + 'static,
    limit: usize,
) -> Result<BodyBuffer, ProxyError> {
    let mut stream = stream;
    let mut buf = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| ProxyError::bad_request(format!("read body: {e}")))?;
        if buf.len() + chunk.len() > limit {
            tracing::warn!(
                limit,
                "request body exceeds buffer limit; forwarding without content hash"
            );
            // Keep the chunk that crossed the limit: dropping it would silently
            // truncate the forwarded body.
            buf.extend_from_slice(&chunk);
            let prefix = Bytes::from(buf);
            return Ok(BodyBuffer::Overflow {
                prefix,
                rest: Box::pin(stream),
            });
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(BodyBuffer::Complete(Bytes::from(buf)))
}

/// Map reqwest failures onto the documented network layer.
fn classify_reqwest(err: &reqwest::Error) -> ProxyError {
    if err.is_timeout() {
        ProxyError::new(
            crate::error::ErrorLayer::Network,
            "timeout",
            StatusCode::GATEWAY_TIMEOUT,
            format!("upstream timeout: {err}"),
        )
    } else if err.is_connect() {
        ProxyError::connect(format!("upstream connect failed: {err}"))
    } else if err.is_redirect() {
        ProxyError::connect(format!("upstream redirect not followed: {err}"))
    } else {
        ProxyError::connect(format!("upstream request failed: {err}"))
    }
}

/// Re-export for tests that need the Method type without another import.
pub use http::Method as HttpMethod;

#[allow(dead_code)]
fn _assert_method(_: &Method) {}
