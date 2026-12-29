use serde::Serialize;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_notification::NotificationExt;

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SpotlightPromotePayload {
    prompt: String,
    reply: Option<String>,
}

fn show_and_focus_window(window: &WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

fn ensure_spotlight_window(app: &AppHandle) -> AppResult<WebviewWindow> {
    if let Some(win) = app.get_webview_window("spotlight") {
        return Ok(win);
    }

    WebviewWindowBuilder::new(app, "spotlight", WebviewUrl::App("/?mode=spotlight".into()))
        .title("Claw Quick Ask")
        .inner_size(680.0, 420.0)
        .min_inner_size(520.0, 280.0)
        .decorations(false)
        .transparent(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .center()
        .visible(false)
        .build()
        .map_err(AppError::Tauri)
}

pub fn toggle_spotlight_window_inner(app: &AppHandle) -> AppResult<()> {
    let win = ensure_spotlight_window(app)?;
    let visible = win.is_visible().unwrap_or(false);
    if visible {
        let _ = win.hide();
    } else {
        let _ = win.center();
        show_and_focus_window(&win);
    }
    Ok(())
}

/// 在应用启动阶段安全初始化系统托盘与全局快捷键（在无头/受限环境下优雅降级，绝不 panic）。
pub fn setup_desktop_os(app: &tauri::App) {
    setup_tray(app);
    setup_global_shortcut(app);
}

fn setup_tray(app: &tauri::App) {
    let handle = app.handle();
    let Ok(open_item) = MenuItem::with_id(handle, "tray_open_main", "打开主工作台", true, None::<&str>)
    else {
        log::warn!("failed to create tray_open_main menu item");
        return;
    };
    let Ok(spotlight_item) = MenuItem::with_id(
        handle,
        "tray_spotlight",
        "快速提问 (⌥+Space)",
        true,
        None::<&str>,
    ) else {
        log::warn!("failed to create tray_spotlight menu item");
        return;
    };
    let Ok(sep) = PredefinedMenuItem::separator(handle) else {
        return;
    };
    let Ok(quit_item) = MenuItem::with_id(handle, "tray_quit", "退出", true, None::<&str>) else {
        return;
    };
    let Ok(menu) = Menu::with_items(handle, &[&open_item, &spotlight_item, &sep, &quit_item])
    else {
        log::warn!("failed to build tray menu");
        return;
    };

    let mut builder = TrayIconBuilder::with_id("claw-tray")
        .menu(&menu)
        .tooltip("Claw 2.0 Agent Workstation")
        .show_menu_on_left_click(false)
        .on_menu_event(|app_handle, event| match event.id().as_ref() {
            "tray_open_main" => {
                if let Some(main_win) = app_handle.get_webview_window("main") {
                    show_and_focus_window(&main_win);
                }
            }
            "tray_spotlight" => {
                if let Err(e) = toggle_spotlight_window_inner(app_handle) {
                    log::warn!("tray toggle spotlight failed: {e}");
                }
            }
            "tray_quit" => {
                app_handle.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app_handle = tray.app_handle();
                if let Some(main_win) = app_handle.get_webview_window("main") {
                    show_and_focus_window(&main_win);
                }
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    if let Err(e) = builder.build(app) {
        log::warn!("system tray unavailable (continuing without tray): {e}");
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn setup_global_shortcut(app: &tauri::App) {
    use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};

    let shortcut = Shortcut::new(Some(Modifiers::ALT), Code::Space);
    if let Err(e) = app.global_shortcut().register(shortcut) {
        log::warn!("failed to register Alt+Space global shortcut (non-fatal): {e}");
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
fn setup_global_shortcut(_app: &tauri::App) {}

#[tauri::command]
pub async fn toggle_spotlight_window(app: AppHandle) -> AppResult<()> {
    toggle_spotlight_window_inner(&app)
}

#[tauri::command]
pub async fn promote_spotlight_to_main(
    app: AppHandle,
    prompt: String,
    reply: Option<String>,
) -> AppResult<()> {
    if let Some(spotlight) = app.get_webview_window("spotlight") {
        let _ = spotlight.hide();
    }

    let payload = SpotlightPromotePayload { prompt, reply };
    if let Some(main_win) = app.get_webview_window("main") {
        show_and_focus_window(&main_win);
        let _ = main_win.emit("spotlight-promote", &payload);
    } else {
        let _ = app.emit("spotlight-promote", &payload);
    }
    Ok(())
}

#[tauri::command]
pub async fn send_desktop_notification(
    app: AppHandle,
    title: String,
    body: String,
) -> AppResult<()> {
    let result = app.notification().builder().title(&title).body(&body).show();
    if let Err(e) = result {
        log::warn!("desktop notification unavailable (gracefully ignored): {e}");
    }
    Ok(())
}
