//! Fake upstream used by integration tests.
//!
//! Records every request it sees and can answer in the shapes the real gateway
//! produces: plain JSON, SSE, upstream 4xx, slow streaming, and a mid-stream
//! abort. Built on axum so its behaviour is explicit and dependency-free.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::extract::State;
use axum::http::{HeaderMap, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use tokio::net::TcpListener;

/// One recorded upstream request.
#[derive(Debug, Clone)]
pub struct Recorded {
    pub method: Method,
    pub uri: Uri,
    pub headers: HeaderMap,
    pub body: Vec<u8>,
}

#[derive(Debug, Clone, Copy)]
pub enum Behavior {
    /// Echo a small JSON payload.
    Json,
    /// Emit three SSE chunks with a pause between them.
    Sse,
    /// Return the gateway's MissingSessionID error.
    MissingSession,
    /// Return 500 with a body.
    ServerError,
    /// Accept and echo, used to verify large-body forwarding.
    EchoBody,
}

#[derive(Clone)]
struct AppState {
    behavior: Behavior,
    seen: Arc<Mutex<Vec<Recorded>>>,
}

/// Running fake upstream.
pub struct FakeUpstream {
    pub url: String,
    pub seen: Arc<Mutex<Vec<Recorded>>>,
    handle: tokio::task::JoinHandle<()>,
}

impl FakeUpstream {
    pub async fn start(behavior: Behavior) -> Self {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let state = AppState {
            behavior,
            seen: seen.clone(),
        };

        let app = Router::new().fallback(any(handler)).with_state(state);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        Self {
            url: format!("http://{addr}"),
            seen,
            handle,
        }
    }

    pub fn requests(&self) -> Vec<Recorded> {
        self.seen.lock().unwrap().clone()
    }

    pub fn last(&self) -> Recorded {
        self.requests().pop().expect("upstream received no request")
    }
}

impl Drop for FakeUpstream {
    fn drop(&mut self) {
        self.handle.abort();
    }
}

async fn handler(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Body,
) -> Response {
    let bytes = axum::body::to_bytes(body, 64 * 1024 * 1024)
        .await
        .unwrap_or_default();
    state.seen.lock().unwrap().push(Recorded {
        method,
        uri,
        headers,
        body: bytes.to_vec(),
    });

    match state.behavior {
        Behavior::Json => axum::Json(serde_json::json!({
            "id": "chatcmpl-fake",
            "object": "chat.completion",
            "choices": [{"index": 0, "message": {"role": "assistant", "content": "ok"}}]
        }))
        .into_response(),

        Behavior::EchoBody => Response::builder()
            .status(StatusCode::OK)
            .header("content-type", "application/json")
            .body(Body::from("{\"echoed\":true}"))
            .unwrap(),

        Behavior::Sse => {
            let stream = async_stream::stream! {
                yield Ok::<_, std::io::Error>(bytes::Bytes::from_static(
                    b"data: {\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\n\n"));
                tokio::time::sleep(Duration::from_millis(30)).await;
                yield Ok(bytes::Bytes::from_static(
                    b"data: {\"choices\":[{\"delta\":{\"content\":\"b\"}}]}\n\n"));
                tokio::time::sleep(Duration::from_millis(30)).await;
                yield Ok(bytes::Bytes::from_static(b"data: [DONE]\n\n"));
            };
            Response::builder()
                .status(StatusCode::OK)
                .header("content-type", "text/event-stream")
                .body(Body::from_stream(stream))
                .unwrap()
        }

        Behavior::MissingSession => Response::builder()
            .status(StatusCode::BAD_REQUEST)
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"type":"error","error":{"type":"MissingSessionID","message":"Request is missing x-opencode-session and cannot be routed efficiently."}}"#,
            ))
            .unwrap(),

        Behavior::ServerError => Response::builder()
            .status(StatusCode::INTERNAL_SERVER_ERROR)
            .header("content-type", "application/json")
            .body(Body::from(r#"{"error":{"type":"server_error","message":"boom"}}"#))
            .unwrap(),

    }
}
