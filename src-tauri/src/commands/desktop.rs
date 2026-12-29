use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_notification::NotificationExt;

use crate::error::{AppError, AppResult};
use crate::util::{encode_base64, is_sensitive_system_path};

const MAX_IMAGE_DATA_URL_BYTES: u64 = 20 * 1024 * 1024;

static CLOSE_TO_TRAY: AtomicBool = AtomicBool::new(false);

pub fn is_close_to_tray_enabled() -> bool {
    CLOSE_TO_TRAY.load(Ordering::Relaxed)
}

pub fn set_close_to_tray_state(enabled: bool) {
    CLOSE_TO_TRAY.store(enabled, Ordering::Relaxed);
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SpotlightPromotePayload {
    prompt: String,
    reply: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    thinking_enabled: Option<bool>,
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
        .transparent(true)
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
    let Ok(open_item) =
        MenuItem::with_id(handle, "tray_open_main", "打开主工作台", true, None::<&str>)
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
                set_close_to_tray_state(false);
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

/// 严格校验外链协议：仅放行 `http://`、`https://`、`mailto:`，拦截控制字符与非法协议。
pub fn validate_external_url(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("外链地址不能为空".into()));
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(AppError::InvalidInput("外链地址包含非法控制字符".into()));
    }

    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        let parsed = reqwest::Url::parse(trimmed)
            .map_err(|e| AppError::InvalidInput(format!("无效的外部链接: {e}")))?;
        if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
            return Err(AppError::InvalidInput("外部链接缺少有效主机名".into()));
        }
        return Ok(parsed.to_string());
    }

    if lower.starts_with("mailto:") {
        let rest = trimmed[7..].trim();
        if rest.is_empty() || rest.contains(' ') {
            return Err(AppError::InvalidInput("无效的 mailto 链接".into()));
        }
        return Ok(trimmed.to_string());
    }

    Err(AppError::InvalidInput(
        "仅允许打开 http://、https:// 或 mailto: 协议链接".into(),
    ))
}

fn expand_home_prefix(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        return dirs::home_dir().unwrap_or_else(|| PathBuf::from(trimmed));
    }
    if let Some(rest) = trimmed.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(trimmed)
}

fn has_parent_traversal(path: &Path) -> bool {
    path.components()
        .any(|c| matches!(c, Component::ParentDir))
}

pub async fn save_text_file_inner(path: &str, content: &str) -> AppResult<()> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("保存路径不能为空".into()));
    }
    if trimmed.contains('\0') {
        return Err(AppError::InvalidInput("保存路径包含非法字符".into()));
    }
    let expanded = expand_home_prefix(trimmed);
    if !expanded.is_absolute() {
        return Err(AppError::InvalidInput("保存路径必须为绝对路径".into()));
    }
    if has_parent_traversal(&expanded) {
        return Err(AppError::InvalidInput("保存路径不允许包含 ..".into()));
    }
    if is_sensitive_system_path(&expanded) {
        return Err(AppError::InvalidInput(format!(
            "拒绝写入受保护的系统或敏感目录: {}",
            expanded.display()
        )));
    }
    if let Some(parent) = expanded.parent() {
        if is_sensitive_system_path(parent) {
            return Err(AppError::InvalidInput(format!(
                "拒绝写入受保护的系统或敏感目录: {}",
                parent.display()
            )));
        }
        tokio::fs::create_dir_all(parent).await?;
    }
    tokio::fs::write(&expanded, content.as_bytes()).await?;
    Ok(())
}

fn image_mime_for_ext(ext: &str) -> Option<&'static str> {
    match ext.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

pub async fn read_image_as_data_url_inner(path: &str) -> AppResult<String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("图片路径不能为空".into()));
    }
    let expanded = expand_home_prefix(trimmed);
    let canonical = expanded
        .canonicalize()
        .map_err(|e| AppError::InvalidInput(format!("图片路径无效: {e}")))?;
    if is_sensitive_system_path(&canonical) {
        return Err(AppError::InvalidInput("拒绝读取受保护的系统或敏感路径".into()));
    }
    let meta = tokio::fs::metadata(&canonical).await?;
    if meta.is_dir() {
        return Err(AppError::InvalidInput("目标路径是目录而非图片文件".into()));
    }
    if meta.len() > MAX_IMAGE_DATA_URL_BYTES {
        return Err(AppError::InvalidInput(format!(
            "图片文件超过 20MB 限制（当前 {} bytes）",
            meta.len()
        )));
    }
    let ext = canonical
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");
    let mime = image_mime_for_ext(ext).ok_or_else(|| {
        AppError::InvalidInput(format!(
            "不支持的图片格式（仅支持 png/jpg/jpeg/webp/gif）: .{ext}"
        ))
    })?;
    let bytes = tokio::fs::read(&canonical).await?;
    let encoded = encode_base64(&bytes);
    Ok(format!("data:{mime};base64,{encoded}"))
}

#[tauri::command]
pub async fn open_external_url(url: String) -> AppResult<()> {
    let validated = validate_external_url(&url)?;

    #[cfg(target_os = "macos")]
    let spawn_res = std::process::Command::new("open")
        .arg("--")
        .arg(&validated)
        .spawn();

    #[cfg(target_os = "linux")]
    let spawn_res = std::process::Command::new("xdg-open")
        .arg(&validated)
        .spawn();

    #[cfg(target_os = "windows")]
    let spawn_res = std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", &validated])
        .spawn();

    spawn_res
        .map(|_| ())
        .map_err(|e| AppError::Other(format!("调用系统浏览器打开链接失败: {e}")))
}

#[tauri::command]
pub async fn save_text_file(path: String, content: String) -> AppResult<()> {
    save_text_file_inner(&path, &content).await
}

#[tauri::command]
pub async fn read_image_as_data_url(path: String) -> AppResult<String> {
    read_image_as_data_url_inner(&path).await
}

#[tauri::command]
pub async fn set_close_to_tray(enabled: bool) -> AppResult<()> {
    set_close_to_tray_state(enabled);
    Ok(())
}

/// 解析 `scutil --proxy` 输出，优先返回 HTTP/HTTPS 代理（兼容 Clash/Mihomo/Surge），其次 SOCKS5。
pub(crate) fn parse_scutil_proxy_output(output: &str) -> Option<String> {
    let mut http_enabled = false;
    let mut http_host: Option<String> = None;
    let mut http_port: Option<String> = None;
    let mut https_enabled = false;
    let mut https_host: Option<String> = None;
    let mut https_port: Option<String> = None;
    let mut socks_enabled = false;
    let mut socks_host: Option<String> = None;
    let mut socks_port: Option<String> = None;

    for raw_line in output.lines() {
        let Some((k, v)) = raw_line.split_once(':') else {
            continue;
        };
        let key = k.trim();
        let val = v.trim();
        match key {
            "HTTPEnable" => http_enabled = val == "1",
            "HTTPProxy" if !val.is_empty() => http_host = Some(val.to_string()),
            "HTTPPort" if !val.is_empty() && val != "0" => http_port = Some(val.to_string()),
            "HTTPSEnable" => https_enabled = val == "1",
            "HTTPSProxy" if !val.is_empty() => https_host = Some(val.to_string()),
            "HTTPSPort" if !val.is_empty() && val != "0" => https_port = Some(val.to_string()),
            "SOCKSEnable" => socks_enabled = val == "1",
            "SOCKSProxy" if !val.is_empty() => socks_host = Some(val.to_string()),
            "SOCKSPort" if !val.is_empty() && val != "0" => socks_port = Some(val.to_string()),
            _ => {}
        }
    }

    if https_enabled {
        if let (Some(host), Some(port)) = (https_host, https_port) {
            return Some(format!("http://{host}:{port}"));
        }
    }
    if http_enabled {
        if let (Some(host), Some(port)) = (http_host, http_port) {
            return Some(format!("http://{host}:{port}"));
        }
    }
    if socks_enabled {
        if let (Some(host), Some(port)) = (socks_host, socks_port) {
            return Some(format!("socks5://{host}:{port}"));
        }
    }
    None
}

/// 归一化环境变量或 Windows 注册表中的代理地址（支持 `https=...;http=...` 与裸 `host:port`）。
pub(crate) fn normalize_proxy_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let candidate = if trimmed.contains('=') {
        let mut https_val: Option<&str> = None;
        let mut http_val: Option<&str> = None;
        let mut socks_val: Option<&str> = None;
        for part in trimmed.split(';') {
            let Some((k, v)) = part.split_once('=') else {
                continue;
            };
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            if val.is_empty() {
                continue;
            }
            match key.as_str() {
                "https" => https_val = Some(val),
                "http" => http_val = Some(val),
                "socks" | "socks5" => socks_val = Some(val),
                _ => {}
            }
        }
        if let Some(v) = https_val.or(http_val) {
            v.to_string()
        } else if let Some(v) = socks_val {
            if v.contains("://") {
                v.to_string()
            } else {
                format!("socks5://{v}")
            }
        } else {
            return None;
        }
    } else {
        trimmed.to_string()
    };

    let with_scheme = if candidate.contains("://") {
        candidate
    } else {
        format!("http://{candidate}")
    };

    let parsed = reqwest::Url::parse(&with_scheme).ok()?;
    if matches!(
        parsed.scheme(),
        "http" | "https" | "socks5" | "socks5h" | "socks4"
    ) && parsed.host_str().is_some()
    {
        Some(with_scheme)
    } else {
        None
    }
}

fn detect_system_proxy() -> Option<String> {
    for key in [
        "HTTPS_PROXY",
        "https_proxy",
        "HTTP_PROXY",
        "http_proxy",
        "ALL_PROXY",
        "all_proxy",
    ] {
        if let Ok(val) = std::env::var(key) {
            if let Some(normalized) = normalize_proxy_url(&val) {
                return Some(normalized);
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = std::process::Command::new("/usr/sbin/scutil")
            .arg("--proxy")
            .output()
        {
            if output.status.success() {
                let text = String::from_utf8_lossy(&output.stdout);
                if let Some(proxy) = parse_scutil_proxy_output(&text) {
                    return Some(proxy);
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        let key_path = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings";
        let enabled = std::process::Command::new("reg")
            .args(["query", key_path, "/v", "ProxyEnable"])
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| {
                let txt = String::from_utf8_lossy(&o.stdout);
                txt.contains("0x1")
            })
            .unwrap_or(false);
        if enabled {
            if let Ok(output) = std::process::Command::new("reg")
                .args(["query", key_path, "/v", "ProxyServer"])
                .output()
            {
                if output.status.success() {
                    let txt = String::from_utf8_lossy(&output.stdout);
                    for line in txt.lines() {
                        if let Some(idx) = line.find("REG_SZ") {
                            let val = line[idx + "REG_SZ".len()..].trim();
                            if let Some(normalized) = normalize_proxy_url(val) {
                                return Some(normalized);
                            }
                        }
                    }
                }
            }
        }
    }

    None
}

#[tauri::command]
pub async fn get_system_proxy() -> Option<String> {
    detect_system_proxy()
}

#[tauri::command]
pub async fn toggle_spotlight_window(app: AppHandle) -> AppResult<()> {
    toggle_spotlight_window_inner(&app)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn promote_spotlight_to_main(
    app: AppHandle,
    prompt: String,
    reply: Option<String>,
    model: Option<String>,
    thinking_enabled: Option<bool>,
) -> AppResult<()> {
    if let Some(spotlight) = app.get_webview_window("spotlight") {
        let _ = spotlight.hide();
    }

    let payload = SpotlightPromotePayload {
        prompt,
        reply,
        model,
        thinking_enabled,
    };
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

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn validate_external_url_allows_http_https_mailto_and_blocks_dangerous_schemes() {
        assert_eq!(
            validate_external_url("https://korealu.top/docs").unwrap(),
            "https://korealu.top/docs"
        );
        assert!(validate_external_url("http://127.0.0.1:8080").is_ok());
        assert_eq!(
            validate_external_url("mailto:hello@example.com").unwrap(),
            "mailto:hello@example.com"
        );

        for bad in [
            "",
            "   ",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,<h1>hi</h1>",
            "ftp://example.com/a",
            "https://example.com/\nfoo",
        ] {
            assert!(
                validate_external_url(bad).is_err(),
                "expected rejection for {bad:?}"
            );
        }
    }

    #[tokio::test]
    async fn save_text_file_writes_utf8_creates_parents_and_rejects_bad_paths() {
        let dir = tempdir().unwrap();
        let target = dir.path().join("nested").join("export.md");

        save_text_file_inner(target.to_str().unwrap(), "# 你好 Claw 2.0\n")
            .await
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(&target).unwrap(),
            "# 你好 Claw 2.0\n"
        );

        assert!(save_text_file_inner("", "x").await.is_err());
        assert!(save_text_file_inner("relative/out.txt", "x").await.is_err());
        assert!(save_text_file_inner("/tmp/../etc/passwd", "x").await.is_err());
        #[cfg(unix)]
        {
            assert!(save_text_file_inner("/etc/claw-test.txt", "x").await.is_err());
            assert!(save_text_file_inner("/System/claw-test.txt", "x")
                .await
                .is_err());
        }
    }

    #[tokio::test]
    async fn read_image_as_data_url_validates_extension_and_encodes_base64() {
        let dir = tempdir().unwrap();
        let png = dir.path().join("sample.png");
        let raw = b"\x89PNG\r\n\x1a\nhello";
        std::fs::write(&png, raw).unwrap();

        let data_url = read_image_as_data_url_inner(png.to_str().unwrap())
            .await
            .unwrap();
        assert!(data_url.starts_with("data:image/png;base64,"));
        let b64 = data_url.strip_prefix("data:image/png;base64,").unwrap();
        assert_eq!(
            crate::commands::media::decode_base64(b64).unwrap(),
            raw
        );

        // Reject unsupported extension
        let txt = dir.path().join("note.txt");
        std::fs::write(&txt, "plain").unwrap();
        assert!(read_image_as_data_url_inner(txt.to_str().unwrap())
            .await
            .is_err());
    }

    #[test]
    fn close_to_tray_atomic_flag_toggles_cleanly() {
        set_close_to_tray_state(true);
        assert!(is_close_to_tray_enabled());
        set_close_to_tray_state(false);
        assert!(!is_close_to_tray_enabled());
    }

    #[test]
    fn parse_scutil_proxy_extracts_http_https_and_socks_proxies() {
        let clash_output = r#"<dictionary> {
  HTTPEnable : 1
  HTTPPort : 7897
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7897
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 7897
  SOCKSProxy : 127.0.0.1
}"#;
        assert_eq!(
            parse_scutil_proxy_output(clash_output).as_deref(),
            Some("http://127.0.0.1:7897")
        );

        let socks_only = r#"<dictionary> {
  HTTPEnable : 0
  HTTPSEnable : 0
  SOCKSEnable : 1
  SOCKSPort : 1080
  SOCKSProxy : 127.0.0.1
}"#;
        assert_eq!(
            parse_scutil_proxy_output(socks_only).as_deref(),
            Some("socks5://127.0.0.1:1080")
        );

        let disabled = r#"<dictionary> {
  HTTPEnable : 0
  HTTPSEnable : 0
  SOCKSEnable : 0
}"#;
        assert_eq!(parse_scutil_proxy_output(disabled), None);
    }

    #[test]
    fn normalize_proxy_url_handles_bare_and_windows_per_scheme_strings() {
        assert_eq!(
            normalize_proxy_url("127.0.0.1:7897").as_deref(),
            Some("http://127.0.0.1:7897")
        );
        assert_eq!(
            normalize_proxy_url("http=127.0.0.1:7890;https=127.0.0.1:7897").as_deref(),
            Some("http://127.0.0.1:7897")
        );
        assert_eq!(
            normalize_proxy_url("socks=127.0.0.1:1080").as_deref(),
            Some("socks5://127.0.0.1:1080")
        );
        assert_eq!(normalize_proxy_url(""), None);
    }
}
