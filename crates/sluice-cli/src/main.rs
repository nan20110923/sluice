//! Headless entry point: runs the proxy kernel without any GUI.
//!
//! Exists so the proxy can be exercised in isolation — the M0 differential
//! harness compares this binary against the Node golden reference.

use std::path::PathBuf;
use std::process::ExitCode;

use clap::Parser;
use sluice_core::config::{GlobalConfig, NetworkMode, PortConfig, PortMode, ResolvedProfile};
use sluice_core::listener;
use sluice_core::proxy::{self, ProxyState};

#[derive(Debug, Parser)]
#[command(name = "sluice", version, about = "Local request-rewriting gateway")]
struct Args {
    /// Run without a GUI (the only mode implemented so far).
    #[arg(long)]
    headless: bool,

    /// Override the config file path.
    #[arg(long)]
    config: Option<PathBuf>,

    /// Override the listen port; `0` asks the OS for a free one.
    #[arg(long)]
    port: Option<u16>,

    /// Upstream base URL, overriding the active profile.
    #[arg(long)]
    upstream: Option<String>,

    /// Real upstream API key, overriding the active profile.
    #[arg(long)]
    api_key: Option<String>,

    /// Local token clients must present. Generated when omitted.
    #[arg(long)]
    token: Option<String>,

    /// Session strategy: content | fixed | passthrough.
    #[arg(long, default_value = "content")]
    session_strategy: String,

    /// Fixed session value, used when strategy is `fixed`.
    #[arg(long)]
    fixed_session: Option<String>,

    /// Header rule as `Name: value`; repeatable. `{{session}}` and `{{api_key}}`
    /// are expanded per request.
    #[arg(long = "header")]
    headers: Vec<String>,
}

fn main() -> ExitCode {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let args = Args::parse();
    if !args.headless {
        eprintln!("note: GUI is not built yet; running headless");
    }

    let rt = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(rt) => rt,
        Err(e) => {
            eprintln!("failed to start runtime: {e}");
            return ExitCode::FAILURE;
        }
    };

    match rt.block_on(run(args)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("error: {e}");
            ExitCode::FAILURE
        }
    }
}

async fn run(args: Args) -> Result<(), Box<dyn std::error::Error>> {
    let mut config = match &args.config {
        Some(path) => load_config(path)?,
        None => GlobalConfig::default(),
    };

    if let Some(port) = args.port {
        config.port = PortConfig {
            mode: PortMode::Fixed,
            value: Some(port),
            last_success: None,
            range: (8800, 8999),
        };
    }

    let profile = build_profile(&mut config, &args)?;
    let token = args
        .token
        .clone()
        .unwrap_or_else(sluice_core::auth::generate_token);
    let session_prefix = config.session_prefix.clone();

    let bound = listener::bind(&config.port).await?;
    let port = bound.port;

    config.port.last_success = Some(port);
    let state = ProxyState::new(profile, token.clone(), session_prefix, port);
    let app = proxy::router(state);

    // The harness reads this line to discover the port it must target.
    println!("listening 127.0.0.1:{port}");
    println!("token {token}");

    axum::serve(bound.listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

fn load_config(path: &std::path::Path) -> Result<GlobalConfig, Box<dyn std::error::Error>> {
    let text = std::fs::read_to_string(path)?;
    Ok(serde_json::from_str(&text)?)
}

fn build_profile(
    config: &mut GlobalConfig,
    args: &Args,
) -> Result<ResolvedProfile, Box<dyn std::error::Error>> {
    let upstream = args
        .upstream
        .clone()
        .or_else(|| config.active().map(|p| p.upstream_base.clone()))
        .ok_or("no upstream configured: pass --upstream or set an active profile")?;
    let api_key = args
        .api_key
        .clone()
        .or_else(|| config.active().map(|p| p.api_key.clone()))
        .ok_or("no api key configured: pass --api-key")?;

    let headers = args
        .headers
        .iter()
        .map(|raw| parse_header_rule(raw))
        .collect::<Result<Vec<_>, _>>()?;

    let strategy = parse_strategy(&args.session_strategy)?;

    Ok(ResolvedProfile {
        id: "cli".to_string(),
        upstream_base: upstream.trim_end_matches('/').to_string(),
        api_key,
        headers,
        session_strategy: strategy,
        fixed_session: args.fixed_session.clone(),
        user_agent: config.user_agent.clone(),
        network_mode: NetworkMode::System,
    })
}

fn parse_header_rule(raw: &str) -> Result<sluice_core::config::HeaderRule, String> {
    let (name, value) = raw
        .split_once(':')
        .ok_or_else(|| format!("header rule must be `Name: value`, got {raw:?}"))?;
    Ok(sluice_core::config::HeaderRule {
        name: name.trim().to_string(),
        value: value.trim().to_string(),
    })
}

fn parse_strategy(raw: &str) -> Result<sluice_core::SessionStrategy, String> {
    match raw.to_ascii_lowercase().as_str() {
        "content" => Ok(sluice_core::SessionStrategy::Content),
        "fixed" => Ok(sluice_core::SessionStrategy::Fixed),
        "passthrough" => Ok(sluice_core::SessionStrategy::Passthrough),
        other => Err(format!("unknown session strategy {other:?}")),
    }
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut s) => {
                s.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}
