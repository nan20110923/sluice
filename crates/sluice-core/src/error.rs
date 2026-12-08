//! Layered proxy errors.
//!
//! Every failure maps onto one of the documented layers so the GUI can tell the
//! user which part of the chain broke. Upstream 4xx/5xx responses are *not*
//! represented here — they are passed through untouched so the client sees the
//! provider's own error payload.

use std::fmt;

use axum::response::{IntoResponse, Response};
use http::StatusCode;
use serde_json::json;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorLayer {
    Config,
    Network,
    Auth,
    Protocol,
    Internal,
}

impl ErrorLayer {
    pub fn as_str(self) -> &'static str {
        match self {
            ErrorLayer::Config => "config",
            ErrorLayer::Network => "network",
            ErrorLayer::Auth => "auth",
            ErrorLayer::Protocol => "protocol",
            ErrorLayer::Internal => "internal",
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub struct ProxyError {
    pub layer: ErrorLayer,
    pub reason: &'static str,
    pub status: StatusCode,
    pub message: String,
}

impl ProxyError {
    pub fn new(
        layer: ErrorLayer,
        reason: &'static str,
        status: StatusCode,
        message: impl Into<String>,
    ) -> Self {
        Self {
            layer,
            reason,
            status,
            message: message.into(),
        }
    }

    pub fn invalid_token() -> Self {
        Self::new(
            ErrorLayer::Auth,
            "invalid_token",
            StatusCode::UNAUTHORIZED,
            "missing or invalid local token",
        )
    }

    pub fn host_rejected(host: &str) -> Self {
        Self::new(
            ErrorLayer::Auth,
            "host_rejected",
            StatusCode::FORBIDDEN,
            format!("host {host} is not accepted by this listener"),
        )
    }

    pub fn bad_request(message: impl Into<String>) -> Self {
        Self::new(
            ErrorLayer::Protocol,
            "bad_request",
            StatusCode::BAD_REQUEST,
            message,
        )
    }

    pub fn connect(message: impl Into<String>) -> Self {
        Self::new(
            ErrorLayer::Network,
            "connect",
            StatusCode::BAD_GATEWAY,
            message,
        )
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(
            ErrorLayer::Internal,
            "unexpected",
            StatusCode::INTERNAL_SERVER_ERROR,
            message,
        )
    }

    /// Wire-format type string: `sluice_<layer>_<reason>`.
    pub fn type_string(&self) -> String {
        format!("sluice_{}_{}", self.layer.as_str(), self.reason)
    }
}

impl fmt::Display for ProxyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.type_string(), self.message)
    }
}

impl IntoResponse for ProxyError {
    fn into_response(self) -> Response {
        let body = json!({
            "error": {
                "type": self.type_string(),
                "message": self.message,
            }
        });
        (self.status, axum::Json(body)).into_response()
    }
}
