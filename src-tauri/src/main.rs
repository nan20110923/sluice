//! Sluice desktop shell: proxy control, tray, and configuration UI.

mod autostart;
mod commands;
mod state;
mod tray;
mod update;
mod watcher;

use tauri::{Emitter, Manager, RunEvent, WindowEvent};

use state::{AppConfig, AppState};

fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let hidden = std::env::args().any(|a| a == "--hidden");

    let app_state = match AppState::load() {
        Ok(s) => s,
        Err(e) => {
            eprintln!("failed to load application state: {e}");
            std::process::exit(1);
        }
    };

    // First run: seed a usable profile so the UI is not empty.
    let cfg = app_state.config();
    let mut boot = cfg.clone();
    state::bootstrap_config(&mut boot);
    if boot.global.profiles.len() != cfg.global.profiles.len()
        || boot.global.active_profile != cfg.global.active_profile
    {
        let _ = app_state.update_config(boot);
    }

    // Repair the LaunchAgent if the app moved since it was enabled.
    let cfg = app_state.config();
    if cfg.autostart {
        if let Err(e) = autostart::enable() {
            tracing::warn!(error = %e, "could not repair autostart entry");
        }
    }

    // Bring the proxy up automatically when the profile is fully configured.
    let should_autostart_proxy = cfg
        .active_profile()
        .map(|p| !p.api_key.trim().is_empty())
        .unwrap_or(false);

    let state_for_setup = app_state.clone();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .manage(update::UpdateManager::new(env!("CARGO_PKG_VERSION").to_string()))
        .manage(app_state)
        .invoke_handler(tauri::generate_handler![
            commands::get_status,
            commands::get_config,
            commands::list_profiles,
            commands::save_profile,
            commands::delete_profile,
            commands::set_active_profile,
            commands::start_proxy,
            commands::stop_proxy,
            commands::get_port_config,
            commands::set_port_config,
            commands::set_network_mode,
            commands::set_session_defaults,
            commands::refresh_models,
            commands::load_cached_models,
            commands::set_selected_models,
            commands::get_logs,
            commands::clear_logs,
            commands::export_logs,
            commands::sync_client_models,
            commands::check_client_drift,
            commands::get_client_path,
            commands::set_client_path,
            commands::set_auto_heal,
            commands::set_auto_apply,
            commands::regenerate_token,
            commands::get_autostart_status,
            commands::set_autostart,
            commands::get_user_agent,
            commands::set_user_agent,
            commands::get_app_paths,
            commands::default_header_rule,
            commands::get_global_config,
            commands::get_update_status,
            commands::check_for_update,
            commands::install_update,
            commands::restart_for_update,
            commands::set_auto_update_check,
            commands::open_release_page,
        ])
        .setup(move |app| {
            // A Regular app, not an Accessory one: an accessory process cannot
            // become the active app, and macOS only lets an active app's
            // windows be moved by dragging their background. With Accessory the
            // window could not be dragged at all, no matter where the drag
            // region sat. The tray is still there; the Dock icon is the price of
            // a window that behaves like a real window.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Regular);

            tray::install(app.handle())?;

            // Repair the client's models.json when it drifts (design Q17).
            {
                let handle = app.handle().clone();
                let path = {
                    let st = handle.state::<AppState>();
                    st.config().client_path()
                };
                watcher::spawn(handle, path);
            }

            if should_autostart_proxy {
                let handle = app.handle().clone();
                let st = state_for_setup.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = st.start().await {
                        tracing::warn!(error = %e, "automatic proxy start failed");
                    } else if let Some(port) = st.port() {
                        // The port may differ from last run; keep the client's
                        // URLs pointing at the listener that actually bound.
                        if st.config().auto_apply_on_switch {
                            if let Err(e) = st.sync_client(port) {
                                tracing::warn!(error = %e, "startup client sync failed");
                            }
                        }
                    }
                    tray::refresh(&handle);
                    let _ = handle.emit("status-changed", ());
                });
            }

            if !hidden {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }

            // Ask the release feed once, quietly, after the app has settled.
            update::spawn_startup_check(app.handle().clone());

            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing hides; quitting is explicit (design Q15).
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to build Sluice");

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { .. } => {
            if let Some(state) = app_handle.try_state::<AppState>() {
                let _ = state.stop();
            }
        }
        // With a Dock icon, clicking it must bring the hidden window back.
        // Closing the window only hides it (see on_window_event above), so
        // without this the Dock icon would look broken.
        RunEvent::Reopen { .. } => {
            if let Some(window) = app_handle.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
        _ => {}
    });
}

/// Keep the `AppConfig` type referenced so the module graph is explicit.
#[allow(dead_code)]
fn _config_type(_: AppConfig) {}
