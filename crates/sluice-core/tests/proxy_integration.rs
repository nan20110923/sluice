//! Integration tests for the proxy kernel: the five M0 acceptance scenarios.
//!
//! Each test starts a fake upstream, points a real proxy listener at it, and
//! drives it over TCP so the whole stack is exercised — axum routing, header
//! planning, session derivation, and streaming.

mod support;

use std::time::Duration;

use bytes::Bytes;
use futures_util::StreamExt;
use sluice_core::config::{HeaderRule, NetworkMode, ResolvedProfile, SessionStrategy};
use sluice_core::proxy::{self, ProxyState};
use support::fake_upstream::{Behavior, FakeUpstream};
use tokio::net::TcpListener;

const TOKEN: &str = "sk-sluice-testtoken";

struct Harness {
    base: String,
    upstream: FakeUpstream,
}

async fn start(behavior: Behavior, strategy: SessionStrategy) -> Harness {
    let upstream = FakeUpstream::start(behavior).await;

    let profile = ResolvedProfile {
        id: "test".into(),
        upstream_base: upstream.url.clone(),
        api_key: "sk-real-upstream".into(),
        headers: vec![HeaderRule {
            name: "x-opencode-session".into(),
            value: "{{session}}".into(),
        }],
        session_strategy: strategy,
        fixed_session: Some("fixed-session-value".into()),
        user_agent: "sluice/test".into(),
        network_mode: NetworkMode::Direct,
    };

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let state = ProxyState::new(profile, TOKEN.to_string(), "sluice-".to_string(), port);
    let app = proxy::router(state);

    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    Harness {
        base: format!("http://127.0.0.1:{port}"),
        upstream,
    }
}

fn chat_body(model: &str, text: &str) -> Vec<u8> {
    serde_json::json!({
        "model": model,
        "messages": [
            {"role": "system", "content": "be brief"},
            {"role": "user", "content": text}
        ]
    })
    .to_string()
    .into_bytes()
}

/// Scenario 1: non-streaming JSON request and response.
#[tokio::test]
async fn non_streaming_json_roundtrip() {
    let h = start(Behavior::Json, SessionStrategy::Content).await;

    let resp = reqwest::Client::new()
        .post(format!("{}/v1/chat/completions", h.base))
        .bearer_auth(TOKEN)
        .json(&serde_json::json!({
            "model": "m1",
            "messages": [{"role": "user", "content": "hi"}]
        }))
        .send()
        .await
        .unwrap();

    assert_eq!(resp.status(), 200);
    assert!(resp.headers().get("content-length").is_none());

    let body: serde_json::Value = resp.json().await.unwrap();
    assert_eq!(body["object"], "chat.completion");

    let seen = h.upstream.last();
    assert_eq!(seen.method, reqwest::Method::POST);
    assert_eq!(seen.uri.path(), "/v1/chat/completions");
    assert_eq!(
        seen.headers.get("authorization").unwrap(),
        "Bearer sk-real-upstream",
        "real key must replace the local token"
    );
    assert!(seen.headers.get("x-opencode-session").is_some());
    assert!(
        seen.headers.get("accept-encoding").is_none(),
        "accept-encoding must be stripped"
    );
}

/// Scenario 2: SSE chunks arrive individually, not buffered.
#[tokio::test]
async fn sse_streams_incrementally() {
    let h = start(Behavior::Sse, SessionStrategy::Content).await;

    let resp = reqwest::Client::new()
        .post(format!("{}/v1/chat/completions", h.base))
        .bearer_auth(TOKEN)
        .json(&serde_json::json!({
            "model": "m1",
            "messages": [{"role": "user", "content": "stream"}],
            "stream": true
        }))
        .send()
        .await
        .unwrap();

    assert_eq!(resp.status(), 200);
    assert_eq!(
        resp.headers().get("content-type").unwrap(),
        "text/event-stream"
    );

    let mut stream = resp.bytes_stream();
    let mut chunks = Vec::new();
    while let Some(chunk) = stream.next().await {
        chunks.push(chunk.unwrap());
    }

    assert!(
        chunks.len() >= 3,
        "expected at least 3 chunks, got {}",
        chunks.len()
    );
    let joined: Bytes = chunks.concat().into();
    let text = String::from_utf8_lossy(&joined);
    assert!(text.contains("\"a\""));
    assert!(text.contains("\"b\""));
    assert!(text.contains("[DONE]"));
}

/// Scenario 3: upstream errors pass through untouched.
#[tokio::test]
async fn upstream_error_passthrough() {
    let h = start(Behavior::MissingSession, SessionStrategy::Content).await;

    let resp = reqwest::Client::new()
        .post(format!("{}/v1/chat/completions", h.base))
        .bearer_auth(TOKEN)
        .json(&serde_json::json!({"model": "m1", "messages": [{"role": "user", "content": "x"}]}))
        .send()
        .await
        .unwrap();

    assert_eq!(resp.status(), 400);
    let text = resp.text().await.unwrap();
    assert!(
        text.contains("MissingSessionID"),
        "provider error must not be rewritten: {text}"
    );
}

/// Scenario 3b: 5xx also passes through.
#[tokio::test]
async fn upstream_5xx_passthrough() {
    let h = start(Behavior::ServerError, SessionStrategy::Content).await;

    let resp = reqwest::Client::new()
        .post(format!("{}/v1/chat/completions", h.base))
        .bearer_auth(TOKEN)
        .json(&serde_json::json!({"model": "m1", "messages": [{"role": "user", "content": "x"}]}))
        .send()
        .await
        .unwrap();

    assert_eq!(resp.status(), 500);
    let text = resp.text().await.unwrap();
    assert!(text.contains("boom"));
}

/// Upstream that writes one SSE chunk then closes mid-chunked-body.
///
/// axum cannot express this: ending a `Body` stream is a clean EOF, which is a
/// complete (if short) response. A real abort means the chunked framing never
/// terminates, so this speaks raw TCP.
struct AbortingUpstream {
    base: String,
    _handle: tokio::task::JoinHandle<()>,
}

impl AbortingUpstream {
    async fn start() -> Self {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut buf = [0u8; 8192];
                    let _ = socket.read(&mut buf).await;

                    let payload =
                        b"data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n";
                    let head = format!(
                        "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n{:x}\r\n",
                        payload.len()
                    );
                    let _ = socket.write_all(head.as_bytes()).await;
                    let _ = socket.write_all(payload).await;
                    let _ = socket.write_all(b"\r\n").await;
                    // No terminating `0\r\n\r\n`: the connection simply ends.
                    let _ = socket.shutdown().await;
                });
            }
        });

        Self {
            base: format!("http://{addr}"),
            _handle: handle,
        }
    }
}

async fn start_aborting(strategy: SessionStrategy) -> (AbortingUpstream, String) {
    let upstream = AbortingUpstream::start().await;

    let profile = ResolvedProfile {
        id: "abort".into(),
        upstream_base: upstream.base.clone(),
        api_key: "sk-real-upstream".into(),
        headers: vec![],
        session_strategy: strategy,
        fixed_session: None,
        user_agent: "sluice/test".into(),
        network_mode: NetworkMode::Direct,
    };

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let state = ProxyState::new(profile, TOKEN.to_string(), "sluice-".to_string(), port);
    let app = proxy::router(state);

    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    (upstream, format!("http://127.0.0.1:{port}"))
}

/// Scenario 4b: an upstream that aborts mid-stream surfaces as a truncated
/// body rather than a hang or a silent success.
#[tokio::test]
async fn upstream_abort_mid_stream_is_visible() {
    let (_upstream, base) = start_aborting(SessionStrategy::Content).await;

    let resp = reqwest::Client::new()
        .post(format!("{base}/v1/chat/completions"))
        .bearer_auth(TOKEN)
        .json(&serde_json::json!({
            "model": "m1",
            "messages": [{"role": "user", "content": "abort"}],
            "stream": true
        }))
        .send()
        .await
        .unwrap();

    assert_eq!(resp.status(), 200);

    let mut stream = resp.bytes_stream();
    let mut collected = Vec::new();
    let mut saw_error = false;
    while let Some(chunk) = stream.next().await {
        match chunk {
            Ok(bytes) => collected.extend_from_slice(&bytes),
            Err(_) => {
                saw_error = true;
                break;
            }
        }
    }

    let text = String::from_utf8_lossy(&collected);
    assert!(
        text.contains("partial"),
        "partial data must arrive first: {text:?}"
    );
    assert!(
        saw_error,
        "a truncated chunked body must surface as a stream error, not a clean end"
    );
}

/// Scenario 4: client disconnect is handled without panicking the server.
#[tokio::test]
async fn client_disconnect_is_survivable() {
    let h = start(Behavior::Sse, SessionStrategy::Content).await;

    let resp = reqwest::Client::new()
        .post(format!("{}/v1/chat/completions", h.base))
        .bearer_auth(TOKEN)
        .json(&serde_json::json!({"model": "m1", "messages": [{"role": "user", "content": "cut"}]}))
        .send()
        .await
        .unwrap();

    // Drop the response without reading it.
    drop(resp);
    tokio::time::sleep(Duration::from_millis(80)).await;

    // The listener must still serve a fresh request.
    let ok = reqwest::Client::new()
        .post(format!("{}/v1/chat/completions", h.base))
        .bearer_auth(TOKEN)
        .json(
            &serde_json::json!({"model": "m1", "messages": [{"role": "user", "content": "again"}]}),
        )
        .send()
        .await
        .unwrap();
    assert_eq!(ok.status(), 200);
}

/// Scenario 5: oversized bodies still forward, degrading to the fixed session.
#[tokio::test]
async fn oversized_body_still_forwards() {
    let h = start(Behavior::EchoBody, SessionStrategy::Content).await;

    // 33 MB of payload exceeds MAX_BUFFERED_BODY (32 MB).
    let filler = "x".repeat(33 * 1024 * 1024);
    let body = serde_json::json!({
        "model": "m1",
        "messages": [{"role": "user", "content": filler}]
    })
    .to_string();

    let resp = reqwest::Client::new()
        .post(format!("{}/v1/chat/completions", h.base))
        .bearer_auth(TOKEN)
        .header("content-type", "application/json")
        .body(body.clone())
        .send()
        .await
        .unwrap();

    assert_eq!(resp.status(), 200);

    let seen = h.upstream.last();
    assert_eq!(seen.body.len(), body.len(), "full body must reach upstream");
    assert!(seen.headers.get("x-opencode-session").is_some());
}

/// Unknown paths are forwarded transparently (design Q10).
#[tokio::test]
async fn arbitrary_paths_are_forwarded() {
    let h = start(Behavior::Json, SessionStrategy::Content).await;

    let resp = reqwest::Client::new()
        .get(format!("{}/v1/models", h.base))
        .bearer_auth(TOKEN)
        .send()
        .await
        .unwrap();

    assert_eq!(resp.status(), 200);
    let seen = h.upstream.last();
    assert_eq!(seen.method, reqwest::Method::GET);
    assert_eq!(seen.uri.path(), "/v1/models");
}

/// Invalid token is rejected before any upstream traffic.
#[tokio::test]
async fn invalid_token_is_rejected_locally() {
    let h = start(Behavior::Json, SessionStrategy::Content).await;

    let resp = reqwest::Client::new()
        .post(format!("{}/v1/chat/completions", h.base))
        .bearer_auth("sk-sluice-wrong")
        .json(&serde_json::json!({"model": "m1", "messages": [{"role": "user", "content": "x"}]}))
        .send()
        .await
        .unwrap();

    assert_eq!(resp.status(), 401);
    let body: serde_json::Value = resp.json().await.unwrap();
    assert_eq!(body["error"]["type"], "sluice_auth_invalid_token");
    assert!(
        h.upstream.requests().is_empty(),
        "no upstream request may be made"
    );
}

/// A non-loopback Host header is refused.
///
/// Written over raw TCP because reqwest rewrites `Host` from the URL authority,
/// so a high-level client cannot forge it — but a local process can.
#[tokio::test]
async fn foreign_host_is_rejected() {
    let h = start(Behavior::Json, SessionStrategy::Content).await;
    let addr = h.base.trim_start_matches("http://").to_string();

    let mut stream = tokio::net::TcpStream::connect(&addr).await.unwrap();
    let body = r#"{"model":"m1","messages":[{"role":"user","content":"x"}]}"#;
    let request = format!(
        "POST /v1/chat/completions HTTP/1.1\r\n\
         Host: evil.example\r\n\
         Authorization: Bearer {TOKEN}\r\n\
         Content-Type: application/json\r\n\
         Content-Length: {}\r\n\
         Connection: close\r\n\r\n{body}",
        body.len()
    );
    tokio::io::AsyncWriteExt::write_all(&mut stream, request.as_bytes())
        .await
        .unwrap();

    let mut raw = Vec::new();
    tokio::io::AsyncReadExt::read_to_end(&mut stream, &mut raw)
        .await
        .unwrap();
    let text = String::from_utf8_lossy(&raw);

    assert!(
        text.starts_with("HTTP/1.1 403"),
        "expected 403, got: {text}"
    );
    assert!(text.contains("sluice_auth_host_rejected"), "got: {text}");
    assert!(
        h.upstream.requests().is_empty(),
        "no upstream request may be made"
    );
}

/// Same conversation yields a stable session; a different one does not.
#[tokio::test]
async fn content_session_is_stable_across_turns() {
    let h = start(Behavior::Json, SessionStrategy::Content).await;
    let client = reqwest::Client::new();

    for _ in 0..2 {
        client
            .post(format!("{}/v1/chat/completions", h.base))
            .bearer_auth(TOKEN)
            .header("content-type", "application/json")
            .body(chat_body("m1", "same conversation"))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
    }

    let seen = h.upstream.requests();
    let first = seen[0].headers.get("x-opencode-session").unwrap();
    let second = seen[1].headers.get("x-opencode-session").unwrap();
    assert_eq!(first, second);

    client
        .post(format!("{}/v1/chat/completions", h.base))
        .bearer_auth(TOKEN)
        .header("content-type", "application/json")
        .body(chat_body("m1", "a different conversation"))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();

    let third = h
        .upstream
        .last()
        .headers
        .get("x-opencode-session")
        .unwrap()
        .clone();
    assert_ne!(first, &third);
}

/// Fixed strategy overrides a client-supplied session header.
#[tokio::test]
async fn fixed_session_overrides_client_header() {
    let h = start(Behavior::Json, SessionStrategy::Fixed).await;

    reqwest::Client::new()
        .post(format!("{}/v1/chat/completions", h.base))
        .bearer_auth(TOKEN)
        .header("x-opencode-session", "client-value")
        .json(&serde_json::json!({"model": "m1", "messages": [{"role": "user", "content": "x"}]}))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();

    let seen = h.upstream.last();
    assert_eq!(
        seen.headers.get("x-opencode-session").unwrap(),
        "fixed-session-value"
    );
}
