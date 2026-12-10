//! Upstream model discovery and metadata mapping.
//!
//! Probed behaviour that shapes this module:
//!
//! * `GET /v1/models` requires no session header and returns rich metadata.
//! * Availability must be judged by `type == "chat"`, **not** by the presence of
//!   `api.chat-completions`: 13 of 30 chat models declare only `responses` or
//!   `messages`, yet all serve `/v1/chat/completions` with 200.
//! * `decision`/`embedding` types reject that endpoint with
//!   `ModelProtocolUnsupported`.

use serde::{Deserialize, Serialize};

use crate::client_sync::{ManagedModel, MANAGED_VENDOR};

/// Error from discovery, kept separate from proxy errors so the UI can explain
/// auth vs network vs shape problems.
#[derive(Debug, thiserror::Error)]
pub enum ModelsError {
    #[error("network error: {0}")]
    Network(String),

    #[error("upstream rejected the credential (HTTP {status}): {message}")]
    Auth { status: u16, message: String },

    #[error("unexpected response (HTTP {status}): {message}")]
    Unexpected { status: u16, message: String },

    #[error("could not parse the model list: {0}")]
    Parse(String),
}

/// A discovered model, reduced to what the UI and `models.json` need.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredModel {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub kind: String,
    pub context_limit: Option<u64>,
    pub output_limit: Option<u64>,
    pub supports_tool_call: bool,
    pub supports_images: bool,
    pub supports_reasoning: bool,
    pub reasoning_efforts: Vec<String>,
    pub is_beta: bool,
    /// True when this model can serve `/v1/chat/completions`.
    pub chat_capable: bool,
}

impl DiscoveredModel {
    /// Convert to a `models.json` entry.
    ///
    /// `name` is the vendor, not the upstream's display name. The client renders
    /// a custom model as `name:id` whenever the two differ, and its Settings list
    /// shows `name` alone — so writing `Sluice` here yields `Sluice:<id>` in the
    /// picker and a readable `Sluice` in Settings, while the upstream's original
    /// name (e.g. `DeepSeek V4.1 Flash 1017`) would produce a much longer label.
    /// The `id` carries the model identity and is what the proxy forwards.
    pub fn to_managed(&self, url: &str, token: &str) -> ManagedModel {
        ManagedModel {
            id: self.id.clone(),
            name: MANAGED_VENDOR.to_string(),
            url: url.to_string(),
            token: token.to_string(),
            max_input_tokens: self.context_limit,
            max_output_tokens: self.output_limit,
            supports_tool_call: self.supports_tool_call,
            supports_images: self.supports_images,
            supports_reasoning: self.supports_reasoning,
            reasoning_efforts: self.reasoning_efforts.clone(),
        }
    }
}

/// Fetch and map the model list.
pub async fn fetch(
    client: &reqwest::Client,
    upstream_base: &str,
    api_key: &str,
) -> Result<Vec<DiscoveredModel>, ModelsError> {
    let url = format!("{}/v1/models", upstream_base.trim_end_matches('/'));

    let resp = client
        .get(&url)
        .bearer_auth(api_key)
        .send()
        .await
        .map_err(|e| ModelsError::Network(e.to_string()))?;

    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| ModelsError::Network(e.to_string()))?;

    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Err(ModelsError::Auth { status: status.as_u16(), message: extract_message(&body) });
    }
    if !status.is_success() {
        return Err(ModelsError::Unexpected {
            status: status.as_u16(),
            message: extract_message(&body),
        });
    }

    parse_models(&body)
}

fn extract_message(body: &str) -> String {
    serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|v| {
            v.get("error")
                .and_then(|e| e.get("message"))
                .and_then(|m| m.as_str())
                .map(str::to_string)
        })
        .unwrap_or_else(|| body.chars().take(200).collect())
}

/// Parse the gateway's model list into mapped models.
pub fn parse_models(body: &str) -> Result<Vec<DiscoveredModel>, ModelsError> {
    let doc: serde_json::Value =
        serde_json::from_str(body).map_err(|e| ModelsError::Parse(e.to_string()))?;

    let items = doc
        .get("data")
        .and_then(|d| d.as_array())
        .ok_or_else(|| ModelsError::Parse("missing `data` array".into()))?;

    let mut out = Vec::with_capacity(items.len());

    for item in items {
        let Some(id) = item.get("id").and_then(|v| v.as_str()) else {
            continue; // malformed row: skip rather than fail the whole list
        };

        let kind = item.get("type").and_then(|v| v.as_str()).unwrap_or("chat").to_string();
        let name = item
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or(id)
            .to_string();
        let description = item
            .get("description")
            .and_then(|v| v.as_str())
            .map(str::to_string);

        let context_limit = item
            .get("limit")
            .and_then(|l| l.get("context"))
            .and_then(|v| v.as_u64());
        let output_limit = item
            .get("limit")
            .and_then(|l| l.get("output"))
            .and_then(|v| v.as_u64());

        let caps = item.get("capabilities");
        let supports_tool_call = caps
            .and_then(|c| c.get("tools"))
            .and_then(|t| t.get("supported"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let supports_reasoning = caps
            .and_then(|c| c.get("reasoning"))
            .and_then(|r| r.get("supported"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        let reasoning_efforts: Vec<String> = caps
            .and_then(|c| c.get("reasoning"))
            .and_then(|r| r.get("effort"))
            .and_then(|e| e.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(str::to_string))
                    .take(5)
                    .collect()
            })
            .unwrap_or_default();

        let supports_images = item
            .get("modalities")
            .and_then(|m| m.get("input"))
            .and_then(|i| i.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str())
                    .any(|s| s.starts_with("image/"))
            })
            .unwrap_or(false);

        let is_beta = item.get("status").and_then(|v| v.as_str()) == Some("beta");
        let chat_capable = kind == "chat";

        out.push(DiscoveredModel {
            id: id.to_string(),
            name,
            description,
            kind,
            context_limit,
            output_limit,
            supports_tool_call,
            supports_images,
            supports_reasoning,
            reasoning_efforts,
            is_beta,
            chat_capable,
        });
    }

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"{
      "object": "list",
      "data": [
        {
          "id": "deepseek-v4.1-flash",
          "name": "DeepSeek V4.1 Flash",
          "type": "chat",
          "limit": {"context": 1000000, "output": 384000},
          "capabilities": {
            "tools": {"supported": true},
            "reasoning": {"supported": true, "effort": ["low","high","max"]}
          },
          "modalities": {"input": ["text","image/png"], "output": ["text"]},
          "api": {"chat-completions": {"base_url": "https://x"}}
        },
        {
          "id": "grok-4.7",
          "name": "Grok 4.7",
          "type": "chat",
          "limit": {"context": 500000, "output": 500000},
          "capabilities": {"tools": {"supported": true}, "reasoning": {"supported": true}},
          "modalities": {"input": ["text"]},
          "api": {"responses": {"base_url": "https://x"}}
        },
        {
          "id": "jev-1.14",
          "name": "Jev",
          "type": "decision",
          "limit": {"context": 1000, "output": 100}
        },
        {
          "id": "emb-1",
          "type": "embedding",
          "status": "beta"
        }
      ]
    }"#;

    #[test]
    fn parses_and_maps_fields() {
        let models = parse_models(SAMPLE).unwrap();
        assert_eq!(models.len(), 4);

        let ds = &models[0];
        assert_eq!(ds.id, "deepseek-v4.1-flash");
        assert_eq!(ds.context_limit, Some(1_000_000));
        assert_eq!(ds.output_limit, Some(384_000));
        assert!(ds.supports_tool_call);
        assert!(ds.supports_reasoning);
        assert!(ds.supports_images);
        assert_eq!(ds.reasoning_efforts, vec!["low", "high", "max"]);
        assert!(ds.chat_capable);
    }

    #[test]
    fn responses_only_model_is_still_chat_capable() {
        // The `api` key must not gate availability.
        let models = parse_models(SAMPLE).unwrap();
        let grok = models.iter().find(|m| m.id == "grok-4.7").unwrap();
        assert!(grok.chat_capable, "type==chat is the only availability signal");
        assert!(!grok.supports_images);
    }

    #[test]
    fn non_chat_types_are_flagged_incapable() {
        let models = parse_models(SAMPLE).unwrap();
        assert!(!models.iter().find(|m| m.id == "jev-1.14").unwrap().chat_capable);
        let emb = models.iter().find(|m| m.id == "emb-1").unwrap();
        assert!(!emb.chat_capable);
        assert!(emb.is_beta);
        assert_eq!(emb.name, "emb-1", "name falls back to id");
    }

    #[test]
    fn missing_data_array_is_an_error() {
        assert!(parse_models(r#"{"object":"list"}"#).is_err());
    }

    #[test]
    fn malformed_row_is_skipped_not_fatal() {
        let models = parse_models(r#"{"data":[{"no_id":true},{"id":"ok","type":"chat"}]}"#).unwrap();
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].id, "ok");
    }

    #[test]
    fn to_managed_carries_limits_and_capabilities() {
        let models = parse_models(SAMPLE).unwrap();
        let m = models[0].to_managed("http://127.0.0.1:8800/v1/chat/completions", "sk-sluice-x");
        assert_eq!(m.max_input_tokens, Some(1_000_000));
        assert_eq!(m.max_output_tokens, Some(384_000));
        assert!(m.supports_tool_call);
        assert_eq!(m.reasoning_efforts.len(), 3);
    }

    #[test]
    fn to_managed_names_the_vendor_not_the_upstream_display_name() {
        // The client renders a custom model as `name:id` when they differ, so a
        // vendor `name` yields a short `Sluice:<id>` label; the upstream's own
        // name would drag in extra words like "1017".
        let models = parse_models(SAMPLE).unwrap();
        let m = models[0].to_managed("http://127.0.0.1:8800/v1/chat/completions", "sk-sluice-x");
        assert_eq!(m.name, MANAGED_VENDOR);
        assert_eq!(m.id, models[0].id);
    }
}
