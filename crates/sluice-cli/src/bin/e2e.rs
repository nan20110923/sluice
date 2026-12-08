// CLI for exercising the library against real files and the real gateway.
// Not shipped in the app; used to verify client sync behaviour end to end.

use std::path::PathBuf;

use sluice_core::client_sync::{self, ManagedModel};
use sluice_core::models_api;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().collect();
    let mode = args.get(1).map(String::as_str).unwrap_or("help");

    match mode {
        "sync" => {
            let path = PathBuf::from(args.get(2).expect("usage: sync <models.json> <port>"));
            let port: u16 = args.get(3).expect("port").parse()?;
            let token = args.get(4).cloned().unwrap_or_else(|| "sk-sluice-demo".into());

            let desired: Vec<ManagedModel> = (1..=3)
                .map(|i| ManagedModel {
                    id: format!("demo-{i}"),
                    name: format!("Demo {i}"),
                    url: format!("http://127.0.0.1:{port}/v1/chat/completions"),
                    token: token.clone(),
                    max_input_tokens: Some(1_000_000),
                    max_output_tokens: Some(128_000),
                    supports_tool_call: true,
                    supports_images: i == 1,
                    supports_reasoning: true,
                    reasoning_efforts: vec!["low".into(), "high".into()],
                })
                .collect();

            let report = client_sync::sync(&path, &desired)?;
            println!("{report:?}");

            let drift = client_sync::drift(&path, &desired)?;
            println!("drift={drift:?}");
        }

        "sync-real" => {
            let path = PathBuf::from(args.get(2).expect("usage: sync-real <models.json> <port> <key>"));
            let port: u16 = args.get(3).expect("port").parse()?;
            let key = args.get(4).expect("api key").to_string();

            let client = reqwest::Client::new();
            let models =
                models_api::fetch(&client, "https://opencode.ai/inference/go", &key).await?;

            let usable: Vec<_> = models.iter().filter(|m| m.chat_capable).collect();
            println!("discovered {} chat-capable models", usable.len());

            // Pick the two cheapest-to-call stable ones for the demo.
            let wanted = ["deepseek-v4.1-flash", "gpt-6-luna"];
            let desired: Vec<ManagedModel> = usable
                .iter()
                .filter(|m| wanted.contains(&m.id.as_str()))
                .map(|m| m.to_managed(&format!("http://127.0.0.1:{port}/v1/chat/completions"), "sk-sluice-demo"))
                .collect();

            let report = client_sync::sync(&path, &desired)?;
            println!("{report:?}");
        }

        "drift" => {
            let path = PathBuf::from(args.get(2).expect("path"));
            let drift = client_sync::drift(&path, &[])?;
            println!("{drift:?}");
        }

        other => {
            eprintln!("unknown mode {other:?}; use sync | sync-real | drift");
        }
    }

    Ok(())
}
