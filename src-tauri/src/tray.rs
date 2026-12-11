//! Menu-bar presence.
//!
//! Closing the window hides it; only "Quit" stops the proxy, so the app can sit
//! in the menu bar for days (design Q15).

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Emitter, Manager};

use crate::state::AppState;

const MENU_OPEN: &str = "open";
const MENU_TOGGLE: &str = "toggle";
const MENU_SYNC: &str = "sync";
const MENU_QUIT: &str = "quit";
const MENU_PROFILE_PREFIX: &str = "profile:";

pub fn install(app: &AppHandle) -> tauri::Result<TrayIcon> {
    let menu = build_menu(app)?;

    // macOS wants a monochrome template image so the system can tint it for
    // light/dark menu bars and reduced transparency. Windows never tints a
    // template glyph — it would sit black-on-black on a dark taskbar — so it
    // gets the colour mark drawn for small sizes instead.
    #[cfg(target_os = "macos")]
    let builder = TrayIconBuilder::with_id("main-tray").icon_templated(
        tauri::image::Image::from_bytes(include_bytes!("../icons/trayTemplate@2x.png"))?,
    );

    #[cfg(not(target_os = "macos"))]
    let builder = TrayIconBuilder::with_id("main-tray").icon(tauri::image::Image::from_bytes(
        include_bytes!("../icons/tray.png"),
    )?);

    builder
        .tooltip("Sluice")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| handle_menu(app, event.id().as_ref()))
        .build(app)
}

/// Update the tray tooltip and the start/stop label to match reality.
pub fn refresh(app: &AppHandle) {
    let running = app
        .try_state::<AppState>()
        .map(|s| s.is_running())
        .unwrap_or(false);

    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_tooltip(Some(if running {
            "Sluice · 运行中"
        } else {
            "Sluice · 已停止"
        }));
    }

    // Rebuild the menu so the toggle entry reads correctly.
    if let Ok(menu) = build_menu(app) {
        if let Some(tray) = app.tray_by_id("main-tray") {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let running = app
        .try_state::<AppState>()
        .map(|s| s.is_running())
        .unwrap_or(false);

    let open = MenuItem::with_id(app, MENU_OPEN, "打开 Sluice", true, None::<&str>)?;
    let toggle = MenuItem::with_id(
        app,
        MENU_TOGGLE,
        if running { "停止代理" } else { "启动代理" },
        true,
        None::<&str>,
    )?;
    let sync = MenuItem::with_id(app, MENU_SYNC, "同步到客户端", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, MENU_QUIT, "退出", true, None::<&str>)?;
    let profiles = build_profile_menu(app)?;

    Menu::with_items(
        app,
        &[
            &open,
            &PredefinedMenuItem::separator(app)?,
            &toggle,
            &profiles,
            &sync,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )
}

fn build_profile_menu(app: &AppHandle) -> tauri::Result<Submenu<tauri::Wry>> {
    let state = app.state::<AppState>();
    let cfg = state.config();

    let items = cfg
        .global
        .profiles
        .iter()
        .map(|p| {
            let active = cfg.global.active_profile.as_deref() == Some(p.id.as_str());
            let label = if active { format!("● {}", p.name) } else { format!("   {}", p.name) };
            MenuItem::with_id(
                app,
                format!("{MENU_PROFILE_PREFIX}{}", p.id),
                label,
                true,
                None::<&str>,
            )
        })
        .collect::<tauri::Result<Vec<_>>>()?;

    let refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> =
        items.iter().map(|i| i as &dyn tauri::menu::IsMenuItem<_>).collect();

    Submenu::with_items(app, "上游", true, &refs)
}

fn handle_menu(app: &AppHandle, id: &str) {
    match id {
        MENU_OPEN => {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
        MENU_TOGGLE => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let state = app.state::<AppState>();
                if state.is_running() {
                    let _ = state.stop();
                } else if let Err(e) = state.start().await {
                    tracing::warn!(error = %e, "tray start failed");
                }
                refresh(&app);
                let _ = app.emit("status-changed", ());
            });
        }
        MENU_SYNC => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let state = app.state::<AppState>();
                if let Some(port) = state.port() {
                    if let Err(e) = state.sync_client(port) {
                        tracing::warn!(error = %e, "tray sync failed");
                    }
                }
                let _ = app.emit("status-changed", ());
            });
        }
        MENU_QUIT => {
            if let Some(state) = app.try_state::<AppState>() {
                let _ = state.stop();
            }
            app.exit(0);
        }
        other if other.starts_with(MENU_PROFILE_PREFIX) => {
            let profile_id = other.trim_start_matches(MENU_PROFILE_PREFIX).to_string();
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let state = app.state::<AppState>();
                let mut cfg = state.config();
                if cfg.global.profiles.iter().any(|p| p.id == profile_id) {
                    cfg.global.active_profile = Some(profile_id);
                    let auto_apply = cfg.auto_apply_on_switch;
                    let _ = state.update_config(cfg);

                    if state.is_running() {
                        let _ = state.restart().await;
                    }
                    if auto_apply {
                        if let Some(port) = state.port() {
                            let _ = state.sync_client(port);
                        }
                    }
                }
                let _ = app.emit("status-changed", ());
            });
        }
        _ => {}
    }
}
