//! Port selection and listener startup.
//!
//! `auto` mode (the default, design Q29) tries the last successful port first,
//! then scans the configured range. `fixed` binds exactly one port and reports
//! the conflicting listener instead of silently choosing another.

use std::io;

use tokio::net::TcpListener;

use crate::config::{PortConfig, PortMode, loopback_addr};

/// Result of a successful bind plus the config that should be persisted.
#[derive(Debug)]
pub struct Bound {
    pub listener: TcpListener,
    pub port: u16,
}

/// Bind according to `config`. On `fixed` conflict the error names the port so
/// the GUI can offer "switch to auto".
pub async fn bind(config: &PortConfig) -> io::Result<Bound> {
    let mut last_err = None;

    for port in config.candidates() {
        let addr = loopback_addr(port);
        match TcpListener::bind(addr).await {
            Ok(listener) => {
                let port = listener.local_addr()?.port();
                return Ok(Bound { listener, port });
            }
            Err(err) => {
                if config.mode == PortMode::Fixed {
                    return Err(io::Error::new(
                        err.kind(),
                        format!("port {port} is unavailable: {err}"),
                    ));
                }
                last_err = Some(err);
            }
        }
    }

    Err(last_err.unwrap_or_else(|| {
        io::Error::new(
            io::ErrorKind::AddrNotAvailable,
            "no candidate port could be bound",
        )
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::PortConfig;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn auto_skips_a_taken_port() {
        let squatter = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let taken = squatter.local_addr().unwrap().port();
        let cfg = PortConfig {
            mode: PortMode::Auto,
            value: None,
            last_success: Some(taken),
            range: (taken, taken.saturating_add(3)),
        };
        let bound = bind(&cfg).await.unwrap();
        assert_ne!(bound.port, taken);
    }

    #[tokio::test]
    async fn fixed_reports_conflict() {
        let squatter = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let taken = squatter.local_addr().unwrap().port();
        let cfg = PortConfig {
            mode: PortMode::Fixed,
            value: Some(taken),
            last_success: None,
            range: (8800, 8999),
        };
        let err = bind(&cfg).await.unwrap_err();
        assert!(err.to_string().contains(&taken.to_string()));
    }

    #[tokio::test]
    async fn fixed_binds_requested_port() {
        // Probe-then-bind is racy (another test or the OS can take the port in
        // between), so retry with a fresh candidate until one sticks.
        for _ in 0..10 {
            let probe = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let free = probe.local_addr().unwrap().port();
            drop(probe);

            let cfg = PortConfig {
                mode: PortMode::Fixed,
                value: Some(free),
                last_success: None,
                range: (8800, 8999),
            };
            match bind(&cfg).await {
                Ok(bound) => {
                    assert_eq!(bound.port, free);
                    return;
                }
                Err(e) if e.kind() == io::ErrorKind::AddrInUse => continue,
                Err(e) => panic!("unexpected bind failure: {e}"),
            }
        }
        panic!("could not secure a free fixed port after 10 attempts");
    }
}
