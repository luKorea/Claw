use std::collections::HashSet;
use std::net::IpAddr;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::SqlitePool;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_notification::NotificationExt;
use tokio::io::AsyncReadExt;

use crate::commands::web::{is_blocked_ssrf_ip, validate_public_fetch_url_lexical};
use crate::db;
use crate::error::{AppError, AppResult};
use crate::util::{
    apply_proxy_config, encode_base64, get_global_network_proxy_config, is_http_proxy_applied,
    is_sensitive_system_path, normalize_custom_proxy_url, redact_proxy_url_credentials,
    redact_secrets_in_text, resolve_effective_proxy_url, set_global_network_proxy_config,
    NetworkProxyConfig, NetworkProxyMode,
};

const MAX_IMAGE_DATA_URL_BYTES: u64 = 20 * 1024 * 1024;
const MAX_FETCH_IMAGE_BYTES: usize = 15 * 1024 * 1024;
const MAX_CLIPBOARD_TEXT_BYTES: usize = 512 * 1024;
const MAX_CLIPBOARD_FILES: usize = 10;
const CLIPBOARD_CMD_TIMEOUT_SECS: u64 = 5;
const IMAGE_FETCH_TIMEOUT_SECS: u64 = 15;
const IMAGE_FETCH_UA: &str = "claw-client/2.0";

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

    let builder = WebviewWindowBuilder::new(
        app,
        "spotlight",
        WebviewUrl::App("/?mode=spotlight".into()),
    )
    .title("Claw Quick Ask")
    .inner_size(680.0, 420.0)
    .min_inner_size(520.0, 280.0)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .center()
    .visible(false);

    // Windows 11 DWM + WebView2 组合在 transparent(true) + decorations(false) 下易出现
    // 黑色系统标题栏/透明残影，Windows 下改为不透明无边框阴影窗，macOS 保持原生透明圆角。
    #[cfg(target_os = "windows")]
    let builder = builder.transparent(false).shadow(true);
    #[cfg(not(target_os = "windows"))]
    let builder = builder.transparent(true);

    builder.build().map_err(AppError::Tauri)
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
    #[cfg(target_os = "macos")]
    let spotlight_label = "快速提问 (⌥+Space)";
    #[cfg(not(target_os = "macos"))]
    let spotlight_label = "快速提问 (Alt+Shift+Space)";
    let Ok(spotlight_item) =
        MenuItem::with_id(handle, "tray_spotlight", spotlight_label, true, None::<&str>)
    else {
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
    let spawn_res = {
        let mut cmd = std::process::Command::new("rundll32");
        crate::util::configure_no_window_std(&mut cmd);
        cmd.args(["url.dll,FileProtocolHandler", &validated]).spawn()
    };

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
#[cfg(any(target_os = "macos", test))]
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
        } else {
            let v = socks_val?;
            if v.contains("://") {
                v.to_string()
            } else {
                format!("socks5://{v}")
            }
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

pub(crate) fn detect_system_proxy() -> Option<String> {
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
        let mut enabled_cmd = std::process::Command::new("reg");
        crate::util::configure_no_window_std(&mut enabled_cmd);
        let enabled = enabled_cmd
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
            let mut server_cmd = std::process::Command::new("reg");
            crate::util::configure_no_window_std(&mut server_cmd);
            if let Ok(output) = server_cmd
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
    detect_system_proxy().map(|url| redact_proxy_url_credentials(&url))
}

const DEFAULT_PROXY_TEST_TARGET: &str = "https://korealu.top/claw-releases/latest.json";
const PROXY_TEST_TIMEOUT_SECS: u64 = 10;
const DIAGNOSTICS_LOG_TAIL_LINES: usize = 300;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProxyTestResult {
    pub ok: bool,
    pub status_code: Option<u16>,
    pub latency_ms: u64,
    pub effective_proxy: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsExportResult {
    pub path: String,
    pub line_count: usize,
    pub redacted_secrets: usize,
    pub size_bytes: u64,
}

#[tauri::command]
pub async fn set_network_proxy_config(
    config: NetworkProxyConfig,
) -> AppResult<NetworkProxyConfig> {
    set_global_network_proxy_config(config)
}

#[tauri::command]
pub async fn get_network_proxy_config() -> NetworkProxyConfig {
    get_global_network_proxy_config()
}

pub(crate) async fn test_network_proxy_inner(
    config: NetworkProxyConfig,
    target_url: Option<String>,
) -> AppResult<ProxyTestResult> {
    let raw_target = target_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_PROXY_TEST_TARGET);

    let validated_external = validate_external_url(raw_target)?;
    if !validated_external.starts_with("http://") && !validated_external.starts_with("https://") {
        return Err(AppError::InvalidInput(
            "代理探测目标仅支持 http:// 或 https:// 地址".into(),
        ));
    }
    let validated_target = validate_public_fetch_url_lexical(&validated_external)?;

    if config.mode == NetworkProxyMode::Custom {
        if config.custom_url.trim().is_empty() {
            return Ok(ProxyTestResult {
                ok: false,
                status_code: None,
                latency_ms: 0,
                effective_proxy: None,
                message: "请输入自定义代理地址（例如 http://127.0.0.1:7897）".into(),
            });
        }
        if let Err(err) = normalize_custom_proxy_url(&config.custom_url) {
            return Ok(ProxyTestResult {
                ok: false,
                status_code: None,
                latency_ms: 0,
                effective_proxy: None,
                message: err.to_string(),
            });
        }
    }

    let proxy_applied = is_http_proxy_applied(&config);
    let effective_proxy =
        resolve_effective_proxy_url(&config).map(|u| redact_proxy_url_credentials(&u));

    let redirect_policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 5 {
            return attempt.error("too many redirects");
        }
        if let Err(err) = validate_public_fetch_url_lexical(attempt.url().as_str()) {
            return attempt.error(err.to_string());
        }
        attempt.follow()
    });

    let started = Instant::now();
    let client = apply_proxy_config(reqwest::Client::builder(), &config)
        .user_agent(IMAGE_FETCH_UA)
        .timeout(Duration::from_secs(PROXY_TEST_TIMEOUT_SECS))
        .redirect(redirect_policy)
        .build()
        .map_err(|e| AppError::Other(format!("构建代理探测客户端失败: {e}")))?;

    match client.get(validated_target.as_str()).send().await {
        Ok(resp) => {
            if !proxy_applied {
                if let Some(remote) = resp.remote_addr() {
                    if is_blocked_ssrf_ip(remote.ip()) {
                        return Err(AppError::InvalidInput(format!(
                            "安全限制：拒绝探测内网或回环地址 ({})",
                            remote.ip()
                        )));
                    }
                }
            }
            let _ = validate_public_fetch_url_lexical(resp.url().as_str())?;

            let latency_ms = started.elapsed().as_millis() as u64;
            let code = resp.status().as_u16();
            let ok = resp.status().is_success()
                || resp.status().is_redirection()
                || matches!(code, 401 | 403 | 404 | 405);
            let message = if ok {
                format!("连接成功（HTTP {code}，耗时 {latency_ms}ms）")
            } else if code == 407 {
                format!("代理服务器要求身份验证（HTTP 407，耗时 {latency_ms}ms）")
            } else {
                format!("探测目标返回异常状态码 HTTP {code}（耗时 {latency_ms}ms）")
            };
            Ok(ProxyTestResult {
                ok,
                status_code: Some(code),
                latency_ms,
                effective_proxy,
                message,
            })
        }
        Err(err) => {
            let latency_ms = started.elapsed().as_millis() as u64;
            let (clean_err, _) = redact_secrets_in_text(&err.to_string());
            Ok(ProxyTestResult {
                ok: false,
                status_code: None,
                latency_ms,
                effective_proxy,
                message: format!("网络连通性测试失败: {clean_err}"),
            })
        }
    }
}

#[tauri::command(rename_all = "camelCase")]
pub async fn test_network_proxy(
    config: NetworkProxyConfig,
    target_url: Option<String>,
) -> AppResult<ProxyTestResult> {
    test_network_proxy_inner(config, target_url).await
}

async fn count_table_rows(pool: &SqlitePool, table: &str) -> i64 {
    let sql = format!("SELECT COUNT(*) FROM {table}");
    sqlx::query_scalar::<_, i64>(&sql)
        .fetch_one(pool)
        .await
        .unwrap_or(0)
}

fn extract_sanitized_host(base_url: &str) -> String {
    let Ok(parsed) = reqwest::Url::parse(base_url.trim()) else {
        return "invalid-url".to_string();
    };
    let Some(host) = parsed.host_str() else {
        return "unknown-host".to_string();
    };
    match parsed.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    }
}

fn read_recent_log_lines(log_dir: Option<&Path>, max_lines: usize) -> Vec<String> {
    let Some(dir) = log_dir else {
        return Vec::new();
    };
    let preferred = dir.join("Claw.log");
    let target_log = if preferred.is_file() {
        Some(preferred)
    } else if let Ok(entries) = std::fs::read_dir(dir) {
        entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.is_file()
                    && p.extension()
                        .and_then(|ext| ext.to_str())
                        .map(|ext| ext.eq_ignore_ascii_case("log"))
                        .unwrap_or(false)
            })
            .max_by_key(|p| {
                std::fs::metadata(p)
                    .and_then(|m| m.modified())
                    .ok()
            })
    } else {
        None
    };

    let Some(log_path) = target_log else {
        return Vec::new();
    };
    let Ok(bytes) = std::fs::read(&log_path) else {
        return Vec::new();
    };
    let content = String::from_utf8_lossy(&bytes);
    let all_lines: Vec<&str> = content.lines().collect();
    let start = all_lines.len().saturating_sub(max_lines);
    all_lines[start..]
        .iter()
        .map(|line| (*line).to_string())
        .collect()
}

pub(crate) async fn build_diagnostics_bundle_inner(
    pool: Option<&SqlitePool>,
    log_dir: Option<&Path>,
    app_version: &str,
) -> AppResult<(String, usize, usize)> {
    let proxy_cfg = get_global_network_proxy_config();
    let detected_sys_proxy = detect_system_proxy().map(|u| redact_proxy_url_credentials(&u));
    let mut pre_redacted_secrets = 0usize;

    let (db_counts, sanitized_providers) = if let Some(pool) = pool {
        let counts = json!({
            "conversations": count_table_rows(pool, "conversations").await,
            "messages": count_table_rows(pool, "messages").await,
            "custom_providers": count_table_rows(pool, "custom_providers").await,
            "memories": count_table_rows(pool, "memories").await,
            "knowledge_bases": count_table_rows(pool, "knowledge_bases").await,
            "mcp_servers": count_table_rows(pool, "mcp_servers").await,
            "media_generations": count_table_rows(pool, "media_generations").await,
        });

        let provider_rows = sqlx::query_as::<_, (String, String, String, String, String, i64, String)>(
            "SELECT id, name, protocol, base_url, model_ids, enabled, stream_mode
             FROM custom_providers
             ORDER BY updated_at DESC",
        )
        .fetch_all(pool)
        .await
        .unwrap_or_default();

        let providers: Vec<Value> = provider_rows
            .into_iter()
            .map(|(id, name, protocol, base_url, model_ids_json, enabled, stream_mode)| {
                let (safe_name, name_redactions) = redact_secrets_in_text(&name);
                pre_redacted_secrets += name_redactions;
                let model_count = serde_json::from_str::<Vec<String>>(&model_ids_json)
                    .map(|v| v.len())
                    .unwrap_or(0);
                json!({
                    "id": id,
                    "name": safe_name,
                    "protocol": protocol,
                    "host": extract_sanitized_host(&base_url),
                    "modelCount": model_count,
                    "enabled": enabled != 0,
                    "streamMode": stream_mode,
                })
            })
            .collect();

        (counts, providers)
    } else {
        (
            json!({
                "conversations": 0,
                "messages": 0,
                "custom_providers": 0,
                "memories": 0,
                "knowledge_bases": 0,
                "mcp_servers": 0,
                "media_generations": 0,
            }),
            Vec::new(),
        )
    };

    // 先逐行脱敏日志正文再序列化为 JSON，避免 JSON 转义引号干扰正则或破坏转义序列
    let recent_logs: Vec<String> = read_recent_log_lines(log_dir, DIAGNOSTICS_LOG_TAIL_LINES)
        .into_iter()
        .map(|line| {
            let (clean, n) = redact_secrets_in_text(&line);
            pre_redacted_secrets += n;
            clean
        })
        .collect();

    let bundle = json!({
        "format": "claw-diagnostics-v1",
        "exportedAt": chrono::Utc::now().to_rfc3339(),
        "appVersion": app_version,
        "platform": {
            "os": std::env::consts::OS,
            "arch": std::env::consts::ARCH,
        },
        "networkProxy": {
            "mode": proxy_cfg.mode,
            "customUrl": redact_proxy_url_credentials(&proxy_cfg.custom_url),
            "noProxy": proxy_cfg.no_proxy,
            "detectedSystemProxy": detected_sys_proxy,
        },
        "dbCounts": db_counts,
        "customProviders": sanitized_providers,
        "recentLogs": recent_logs,
    });

    let raw_json = serde_json::to_string_pretty(&bundle)?;
    let (redacted_json, post_redacted_secrets) = redact_secrets_in_text(&raw_json);
    let redacted_secrets = pre_redacted_secrets + post_redacted_secrets;
    let line_count = redacted_json.lines().count();
    Ok((redacted_json, line_count, redacted_secrets))
}

#[tauri::command]
pub async fn export_diagnostics_bundle(
    app: AppHandle,
    path: Option<String>,
) -> AppResult<DiagnosticsExportResult> {
    let pool = db::pool().ok();
    let log_dir = app.path().app_log_dir().ok();
    let version = app.package_info().version.to_string();

    let (redacted_json, line_count, redacted_secrets) =
        build_diagnostics_bundle_inner(pool.as_ref(), log_dir.as_deref(), &version).await?;

    let target_path = match path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => custom.to_string(),
        None => {
            let base_dir = dirs::download_dir().unwrap_or_else(std::env::temp_dir);
            let stamp = chrono::Utc::now().format("%Y%m%d-%H%M%S");
            base_dir
                .join(format!("claw-diagnostics-{stamp}.json"))
                .to_string_lossy()
                .into_owned()
        }
    };

    save_text_file_inner(&target_path, &redacted_json).await?;

    Ok(DiagnosticsExportResult {
        path: target_path,
        line_count,
        redacted_secrets,
        size_bytes: redacted_json.len() as u64,
    })
}

#[tauri::command]
pub async fn open_logs_directory(app: AppHandle) -> AppResult<String> {
    let log_dir = app.path().app_log_dir().map_err(AppError::Tauri)?;
    tokio::fs::create_dir_all(&log_dir).await?;
    let dir_str = log_dir.to_string_lossy().into_owned();

    #[cfg(target_os = "macos")]
    let spawn_res = std::process::Command::new("open").arg(&log_dir).spawn();

    #[cfg(target_os = "linux")]
    let spawn_res = std::process::Command::new("xdg-open").arg(&log_dir).spawn();

    #[cfg(target_os = "windows")]
    let spawn_res = std::process::Command::new("explorer").arg(&log_dir).spawn();

    spawn_res
        .map(|_| dir_str)
        .map_err(|e| AppError::Other(format!("打开日志目录失败: {e}")))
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

// ── Smart Clipboard & Remote Image Fetch ────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NativeClipboardImage {
    pub data_url: String,
    pub mime_type: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub size_bytes: u64,
    pub source_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NativeClipboardFile {
    pub path: String,
    pub name: String,
    pub kind: String, // "image" | "pdf" | "doc" | "code" | "text"
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NativeClipboardContent {
    pub image: Option<NativeClipboardImage>,
    pub files: Vec<NativeClipboardFile>,
    pub text: Option<String>,
}

#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct RawClipboardScriptOutput {
    #[serde(default)]
    files: Vec<String>,
    #[serde(default)]
    text: Option<String>,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    #[serde(default)]
    image_written: bool,
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    #[serde(default)]
    image_base64: Option<String>,
    #[serde(default)]
    image_mime: Option<String>,
    #[serde(default)]
    image_width: Option<u32>,
    #[serde(default)]
    image_height: Option<u32>,
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    #[serde(default)]
    image_size: u64,
}

#[cfg(target_os = "macos")]
struct TempFileGuard(PathBuf);

#[cfg(target_os = "macos")]
impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// 按扩展名与文件名推断剪贴板本地文件类别（`image` / `pdf` / `doc` / `code` / `text`）。
pub(crate) fn classify_clipboard_file_kind(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    match ext.as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "svg" | "heic" | "heif" | "tiff"
        | "tif" | "avif" | "ico" => "image",
        "pdf" => "pdf",
        "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "odt" | "ods" | "odp" | "rtf"
        | "pages" | "numbers" | "key" => "doc",
        "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "py" | "rs" | "go" | "java" | "kt"
        | "kts" | "swift" | "c" | "h" | "cc" | "cpp" | "cxx" | "hpp" | "cs" | "rb" | "php"
        | "sh" | "bash" | "zsh" | "fish" | "ps1" | "sql" | "html" | "htm" | "css" | "scss"
        | "sass" | "less" | "vue" | "svelte" | "json" | "jsonc" | "yaml" | "yml" | "toml"
        | "xml" | "graphql" | "gql" | "prisma" | "proto" | "lua" | "zig" | "dart" | "scala"
        | "ex" | "exs" => "code",
        "" => {
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            if matches!(name.as_str(), "dockerfile" | "makefile" | "justfile" | "procfile") {
                "code"
            } else {
                "text"
            }
        }
        _ => "text",
    }
}

/// 按 UTF-8 字符边界安全截断文本至指定字节上限，永不切碎多字节字符。
pub(crate) fn truncate_utf8_bytes(input: &str, max_bytes: usize) -> String {
    if input.len() <= max_bytes {
        return input.to_string();
    }
    let mut end = max_bytes.min(input.len());
    while end > 0 && !input.is_char_boundary(end) {
        end -= 1;
    }
    input[..end].to_string()
}

/// 通过文件头魔数识别 PNG / JPEG / WebP / GIF / BMP 图片 MIME 类型。
pub(crate) fn detect_image_magic_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("image/png");
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.len() >= 2 && &bytes[0..2] == b"BM" {
        return Some("image/bmp");
    }
    None
}

/// 纯 Rust 解析常见图片（PNG / GIF / JPEG / WebP）的像素宽高。
pub(crate) fn extract_image_dimensions(bytes: &[u8]) -> (Option<u32>, Option<u32>) {
    // PNG IHDR
    if bytes.len() >= 24 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") && &bytes[12..16] == b"IHDR" {
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        if w > 0 && h > 0 {
            return (Some(w), Some(h));
        }
    }

    // GIF header
    if bytes.len() >= 10 && (bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        let w = u16::from_le_bytes([bytes[6], bytes[7]]) as u32;
        let h = u16::from_le_bytes([bytes[8], bytes[9]]) as u32;
        if w > 0 && h > 0 {
            return (Some(w), Some(h));
        }
    }

    // WebP (VP8X / VP8L / VP8 )
    if bytes.len() >= 30 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        match &bytes[12..16] {
            b"VP8X" => {
                let w = 1 + (u32::from(bytes[24])
                    | (u32::from(bytes[25]) << 8)
                    | (u32::from(bytes[26]) << 16));
                let h = 1 + (u32::from(bytes[27])
                    | (u32::from(bytes[28]) << 8)
                    | (u32::from(bytes[29]) << 16));
                return (Some(w), Some(h));
            }
            b"VP8L" if bytes[20] == 0x2F => {
                let bits = u32::from_le_bytes([bytes[21], bytes[22], bytes[23], bytes[24]]);
                let w = (bits & 0x3FFF) + 1;
                let h = ((bits >> 14) & 0x3FFF) + 1;
                return (Some(w), Some(h));
            }
            b"VP8 " if bytes[23..26] == [0x9D, 0x01, 0x2A] => {
                let w = (u16::from_le_bytes([bytes[26], bytes[27]]) & 0x3FFF) as u32;
                let h = (u16::from_le_bytes([bytes[28], bytes[29]]) & 0x3FFF) as u32;
                if w > 0 && h > 0 {
                    return (Some(w), Some(h));
                }
            }
            _ => {}
        }
    }

    // JPEG SOF0..SOF15
    if bytes.len() >= 4 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
        let mut i = 2usize;
        while i + 1 < bytes.len() {
            if bytes[i] != 0xFF {
                i += 1;
                continue;
            }
            while i < bytes.len() && bytes[i] == 0xFF {
                i += 1;
            }
            if i >= bytes.len() {
                break;
            }
            let marker = bytes[i];
            i += 1;
            if marker == 0xD9 || marker == 0xDA {
                break;
            }
            if matches!(marker, 0x01 | 0xD0..=0xD8) {
                continue;
            }
            if i + 2 > bytes.len() {
                break;
            }
            let seg_len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
            if seg_len < 2 || i + seg_len > bytes.len() {
                break;
            }
            if matches!(
                marker,
                0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF
            ) && seg_len >= 7
            {
                let h = u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]) as u32;
                let w = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
                if w > 0 && h > 0 {
                    return (Some(w), Some(h));
                }
            }
            i += seg_len;
        }
    }

    (None, None)
}

fn percent_decode_path(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub(crate) fn parse_file_uri_to_path(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix("file://") {
        let path_part = if let Some(after_host) = rest.strip_prefix("localhost") {
            after_host
        } else {
            rest
        };
        if path_part.is_empty() {
            return None;
        }
        let decoded = percent_decode_path(path_part);
        // Windows file:///C:/... -> C:/...
        #[cfg(windows)]
        let decoded = decoded
            .strip_prefix('/')
            .filter(|s| s.as_bytes().get(1) == Some(&b':'))
            .map(ToString::to_string)
            .unwrap_or(decoded);
        return Some(decoded);
    }
    Some(trimmed.to_string())
}

#[cfg_attr(not(all(unix, not(target_os = "macos"))), allow(dead_code))]
pub(crate) fn parse_uri_list_paths(uri_list: &str) -> Vec<String> {
    uri_list
        .lines()
        .filter_map(parse_file_uri_to_path)
        .collect()
}

#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
fn parse_clipboard_script_output(stdout: &str) -> Option<RawClipboardScriptOutput> {
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        return None;
    }
    serde_json::from_str::<RawClipboardScriptOutput>(trimmed).ok()
}

fn build_clipboard_files_from_paths(raw_paths: &[String]) -> Vec<NativeClipboardFile> {
    let mut seen = HashSet::new();
    let mut files = Vec::new();

    for raw in raw_paths {
        if files.len() >= MAX_CLIPBOARD_FILES {
            break;
        }
        let Some(candidate) = parse_file_uri_to_path(raw) else {
            continue;
        };
        let path = PathBuf::from(&candidate);
        let Ok(canonical) = path.canonicalize() else {
            continue;
        };
        if !seen.insert(canonical.clone()) {
            continue;
        }
        if is_sensitive_system_path(&canonical) {
            continue;
        }
        let Ok(meta) = std::fs::metadata(&canonical) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let name = canonical
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("clipboard-file")
            .to_string();
        let kind = classify_clipboard_file_kind(&canonical).to_string();
        files.push(NativeClipboardFile {
            path: canonical.to_string_lossy().into_owned(),
            name,
            kind,
            size_bytes: meta.len(),
        });
    }

    files
}

async fn read_image_header_dimensions(path: &Path) -> (Option<u32>, Option<u32>) {
    let Ok(mut file) = tokio::fs::File::open(path).await else {
        return (None, None);
    };
    let mut buf = vec![0u8; 64 * 1024];
    let Ok(n) = file.read(&mut buf).await else {
        return (None, None);
    };
    buf.truncate(n);
    extract_image_dimensions(&buf)
}

async fn maybe_load_single_image_file(files: &[NativeClipboardFile]) -> Option<NativeClipboardImage> {
    if files.len() != 1 {
        return None;
    }
    let single = &files[0];
    if single.kind != "image" {
        return None;
    }
    let data_url = read_image_as_data_url_inner(&single.path).await.ok()?;
    let mime_type = data_url
        .strip_prefix("data:")
        .and_then(|rest| rest.split(';').next())
        .unwrap_or("image/png")
        .to_string();
    let (width, height) = read_image_header_dimensions(Path::new(&single.path)).await;
    Some(NativeClipboardImage {
        data_url,
        mime_type,
        width,
        height,
        size_bytes: single.size_bytes,
        source_name: single.name.clone(),
    })
}

fn sanitize_clipboard_text(raw: Option<String>) -> Option<String> {
    let text = raw?;
    if text.trim().is_empty() {
        return None;
    }
    Some(truncate_utf8_bytes(&text, MAX_CLIPBOARD_TEXT_BYTES))
}

fn image_ext_for_mime(mime: &str) -> &'static str {
    match mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase().as_str() {
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "image/bmp" => "bmp",
        "image/avif" => "avif",
        "image/svg+xml" => "svg",
        _ => "png",
    }
}

pub(crate) fn derive_image_source_name_from_url(url: &reqwest::Url, mime: &str) -> String {
    let ext = image_ext_for_mime(mime);
    let raw_last = url
        .path_segments()
        .and_then(|mut segs| segs.rfind(|s| !s.is_empty()))
        .unwrap_or("");
    let decoded = percent_decode_path(raw_last);
    let cleaned: String = decoded
        .chars()
        .map(|c| {
            if c.is_control()
                || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            {
                '-'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim_start_matches('.').trim();
    if trimmed.is_empty() {
        return format!("remote-image.{ext}");
    }
    let has_ext = Path::new(trimmed)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| (2..=5).contains(&e.len()) && e.chars().all(|c| c.is_ascii_alphanumeric()))
        .unwrap_or(false);
    if has_ext {
        trimmed.to_string()
    } else {
        format!("{trimmed}.{ext}")
    }
}

#[cfg(target_os = "macos")]
const MACOS_CLIPBOARD_JXA: &str = r#"
ObjC.import('AppKit');
ObjC.import('Foundation');

function run(argv) {
  var outPath = (argv && argv.length > 0) ? String(argv[0]) : '';
  var maxBytes = 20971520;
  var maxTextChars = 524288;
  var pb = $.NSPasteboard.generalPasteboard;
  var result = {
    files: [],
    text: null,
    imageWritten: false,
    imageMime: null,
    imageWidth: null,
    imageHeight: null,
    imageSize: 0
  };
  if (!pb || pb.isNil()) {
    return JSON.stringify(result);
  }

  try {
    var classes = $.NSArray.arrayWithObject($.NSURL);
    var opts = $.NSDictionary.dictionaryWithObjectForKey(
      $.NSNumber.numberWithBool(true),
      $.NSPasteboardURLReadingFileURLsOnlyKey
    );
    var urls = pb.readObjectsForClassesOptions(classes, opts);
    if (urls && !urls.isNil()) {
      var count = Number(urls.count);
      var cap = count > 30 ? 30 : count;
      for (var i = 0; i < cap; i++) {
        var u = urls.objectAtIndex(i);
        if (u && !u.isNil() && u.isFileURL) {
          var p = ObjC.unwrap(u.path);
          if (p) result.files.push(String(p));
        }
      }
    }
  } catch (e) {}

  if (result.files.length === 0 && outPath) {
    try {
      var imgData = null;
      var imgMime = null;
      var pngData = pb.dataForType($.NSPasteboardTypePNG);
      if (pngData && !pngData.isNil() && Number(pngData.length) > 0) {
        imgData = pngData;
        imgMime = 'image/png';
      } else {
        var jpegData = pb.dataForType($('public.jpeg'));
        if (jpegData && !jpegData.isNil() && Number(jpegData.length) > 0) {
          imgData = jpegData;
          imgMime = 'image/jpeg';
        } else {
          var tiffData = pb.dataForType($.NSPasteboardTypeTIFF);
          if (tiffData && !tiffData.isNil() && Number(tiffData.length) > 0) {
            var rep = $.NSBitmapImageRep.imageRepWithData(tiffData);
            if (rep && !rep.isNil()) {
              var converted = rep.representationUsingTypeProperties(
                $.NSBitmapImageFileTypePNG,
                $.NSDictionary.dictionary
              );
              if (converted && !converted.isNil() && Number(converted.length) > 0) {
                imgData = converted;
                imgMime = 'image/png';
                var rw = Number(rep.pixelsWide);
                var rh = Number(rep.pixelsHigh);
                if (rw > 0 && rh > 0) {
                  result.imageWidth = rw;
                  result.imageHeight = rh;
                }
              }
            }
          }
        }
      }
      if (imgData && !imgData.isNil()) {
        var len = Number(imgData.length);
        if (len > 0 && len <= maxBytes) {
          if (result.imageWidth === null || result.imageHeight === null) {
            try {
              var rep2 = $.NSBitmapImageRep.imageRepWithData(imgData);
              if (rep2 && !rep2.isNil()) {
                var w2 = Number(rep2.pixelsWide);
                var h2 = Number(rep2.pixelsHigh);
                if (w2 > 0 && h2 > 0) {
                  result.imageWidth = w2;
                  result.imageHeight = h2;
                }
              }
            } catch (e2) {}
          }
          if (imgData.writeToFileAtomically(outPath, true)) {
            result.imageWritten = true;
            result.imageMime = imgMime || 'image/png';
            result.imageSize = len;
          }
        }
      }
    } catch (e) {}
  }

  try {
    var nsStr = pb.stringForType($.NSPasteboardTypeString);
    if (nsStr && !nsStr.isNil()) {
      var s = String(ObjC.unwrap(nsStr));
      if (s.length > 0) {
        result.text = s.length > maxTextChars ? s.slice(0, maxTextChars) : s;
      }
    }
  } catch (e) {}

  return JSON.stringify(result);
}
"#;

#[cfg(target_os = "macos")]
async fn read_clipboard_content_platform() -> NativeClipboardContent {
    let temp_path =
        std::env::temp_dir().join(format!("claw-clipboard-{}.bin", uuid::Uuid::new_v4()));
    let _temp_guard = TempFileGuard(temp_path.clone());

    let mut cmd = tokio::process::Command::new("osascript");
    cmd.args(["-l", "JavaScript", "-e", MACOS_CLIPBOARD_JXA])
        .arg(&temp_path)
        .kill_on_drop(true);

    let output = match tokio::time::timeout(
        Duration::from_secs(CLIPBOARD_CMD_TIMEOUT_SECS),
        cmd.output(),
    )
    .await
    {
        Ok(Ok(out)) if out.status.success() => out,
        Ok(Ok(out)) => {
            log::warn!(
                "osascript clipboard read exited with {:?}: {}",
                out.status.code(),
                String::from_utf8_lossy(&out.stderr).trim()
            );
            return NativeClipboardContent::default();
        }
        Ok(Err(e)) => {
            log::warn!("failed to run osascript clipboard reader: {e}");
            return NativeClipboardContent::default();
        }
        Err(_) => {
            log::warn!("osascript clipboard read timed out after {CLIPBOARD_CMD_TIMEOUT_SECS}s");
            return NativeClipboardContent::default();
        }
    };

    let stdout = String::from_utf8_lossy(&output.stdout);
    let Some(raw) = parse_clipboard_script_output(&stdout) else {
        return NativeClipboardContent::default();
    };

    let files = build_clipboard_files_from_paths(&raw.files);
    let mut image = maybe_load_single_image_file(&files).await;

    if image.is_none() && raw.image_written {
        if let Ok(bytes) = tokio::fs::read(&temp_path).await {
            if !bytes.is_empty() && (bytes.len() as u64) <= MAX_IMAGE_DATA_URL_BYTES {
                let mime_type = detect_image_magic_mime(&bytes)
                    .map(ToString::to_string)
                    .or(raw.image_mime)
                    .unwrap_or_else(|| "image/png".to_string());
                let (fallback_w, fallback_h) = extract_image_dimensions(&bytes);
                let ext = image_ext_for_mime(&mime_type);
                let encoded = encode_base64(&bytes);
                image = Some(NativeClipboardImage {
                    data_url: format!("data:{mime_type};base64,{encoded}"),
                    mime_type,
                    width: raw.image_width.or(fallback_w),
                    height: raw.image_height.or(fallback_h),
                    size_bytes: bytes.len() as u64,
                    source_name: format!("clipboard-image.{ext}"),
                });
            }
        }
    }

    let text = sanitize_clipboard_text(raw.text);
    NativeClipboardContent { image, files, text }
}

#[cfg(target_os = "windows")]
const WINDOWS_CLIPBOARD_PS: &str = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$files = @()
$text = $null
$imageBase64 = $null
$imageWidth = $null
$imageHeight = $null
$imageSize = 0
try {
  if ([System.Windows.Forms.Clipboard]::ContainsFileDropList()) {
    $drop = [System.Windows.Forms.Clipboard]::GetFileDropList()
    $limit = [Math]::Min($drop.Count, 30)
    for ($i = 0; $i -lt $limit; $i++) {
      $files += [string]$drop[$i]
    }
  }
  if ($files.Count -eq 0 -and [System.Windows.Forms.Clipboard]::ContainsImage()) {
    $img = [System.Windows.Forms.Clipboard]::GetImage()
    if ($null -ne $img) {
      $ms = New-Object System.IO.MemoryStream
      try {
        $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
        if ($ms.Length -gt 0 -and $ms.Length -le 20971520) {
          $imageBase64 = [Convert]::ToBase64String($ms.ToArray())
          $imageWidth = [int]$img.Width
          $imageHeight = [int]$img.Height
          $imageSize = [int64]$ms.Length
        }
      } finally {
        $ms.Dispose()
        $img.Dispose()
      }
    }
  }
  if ([System.Windows.Forms.Clipboard]::ContainsText()) {
    $t = [System.Windows.Forms.Clipboard]::GetText()
    if ($t.Length -gt 524288) { $t = $t.Substring(0, 524288) }
    $text = $t
  }
} catch {}
[PSCustomObject]@{
  files = $files
  text = $text
  imageWritten = $false
  imageBase64 = $imageBase64
  imageMime = 'image/png'
  imageWidth = $imageWidth
  imageHeight = $imageHeight
  imageSize = $imageSize
} | ConvertTo-Json -Compress -Depth 3
"#;

#[cfg(target_os = "windows")]
async fn read_clipboard_content_platform() -> NativeClipboardContent {
    let mut cmd = tokio::process::Command::new("powershell");
    crate::util::configure_no_window_tokio(&mut cmd);
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-STA",
        "-Command",
        WINDOWS_CLIPBOARD_PS,
    ])
    .kill_on_drop(true);

    let output = match tokio::time::timeout(
        Duration::from_secs(CLIPBOARD_CMD_TIMEOUT_SECS),
        cmd.output(),
    )
    .await
    {
        Ok(Ok(out)) if out.status.success() => out,
        _ => return NativeClipboardContent::default(),
    };

    let stdout = String::from_utf8_lossy(&output.stdout);
    let Some(raw) = parse_clipboard_script_output(&stdout) else {
        return NativeClipboardContent::default();
    };

    let files = build_clipboard_files_from_paths(&raw.files);
    let mut image = maybe_load_single_image_file(&files).await;
    if image.is_none() {
        if let Some(b64) = raw.image_base64.filter(|s| !s.trim().is_empty()) {
            let clean_b64: String = b64.chars().filter(|c| !c.is_whitespace()).collect();
            let size_bytes = if raw.image_size > 0 {
                raw.image_size
            } else {
                ((clean_b64.len() as u64) * 3) / 4
            };
            if size_bytes > 0 && size_bytes <= MAX_IMAGE_DATA_URL_BYTES {
                let mime_type = raw.image_mime.unwrap_or_else(|| "image/png".to_string());
                let ext = image_ext_for_mime(&mime_type);
                image = Some(NativeClipboardImage {
                    data_url: format!("data:{mime_type};base64,{clean_b64}"),
                    mime_type,
                    width: raw.image_width,
                    height: raw.image_height,
                    size_bytes,
                    source_name: format!("clipboard-image.{ext}"),
                });
            }
        }
    }

    let text = sanitize_clipboard_text(raw.text);
    NativeClipboardContent { image, files, text }
}

#[cfg(all(unix, not(target_os = "macos")))]
async fn run_clipboard_tool_bytes(program: &str, args: &[&str]) -> Option<Vec<u8>> {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args).kill_on_drop(true);
    let out = tokio::time::timeout(
        Duration::from_secs(CLIPBOARD_CMD_TIMEOUT_SECS),
        cmd.output(),
    )
    .await
    .ok()?
    .ok()?;
    if out.status.success() && !out.stdout.is_empty() {
        Some(out.stdout)
    } else {
        None
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
async fn read_clipboard_content_platform() -> NativeClipboardContent {
    let uri_bytes = match run_clipboard_tool_bytes("wl-paste", &["--no-newline", "--type", "text/uri-list"]).await {
        Some(b) => Some(b),
        None => run_clipboard_tool_bytes("xclip", &["-selection", "clipboard", "-t", "text/uri-list", "-o"]).await,
    };
    let files = uri_bytes
        .map(|b| parse_uri_list_paths(&String::from_utf8_lossy(&b)))
        .map(|paths| build_clipboard_files_from_paths(&paths))
        .unwrap_or_default();

    let mut image = maybe_load_single_image_file(&files).await;
    if image.is_none() && files.is_empty() {
        let img_bytes = match run_clipboard_tool_bytes("wl-paste", &["--type", "image/png"]).await {
            Some(b) => Some(b),
            None => run_clipboard_tool_bytes("xclip", &["-selection", "clipboard", "-t", "image/png", "-o"]).await,
        };
        if let Some(bytes) = img_bytes {
            if !bytes.is_empty() && (bytes.len() as u64) <= MAX_IMAGE_DATA_URL_BYTES {
                let mime_type = detect_image_magic_mime(&bytes)
                    .unwrap_or("image/png")
                    .to_string();
                let (width, height) = extract_image_dimensions(&bytes);
                let ext = image_ext_for_mime(&mime_type);
                let encoded = encode_base64(&bytes);
                image = Some(NativeClipboardImage {
                    data_url: format!("data:{mime_type};base64,{encoded}"),
                    mime_type,
                    width,
                    height,
                    size_bytes: bytes.len() as u64,
                    source_name: format!("clipboard-image.{ext}"),
                });
            }
        }
    }

    let text_bytes = match run_clipboard_tool_bytes("wl-paste", &["--no-newline", "--type", "text/plain"]).await {
        Some(b) => Some(b),
        None => run_clipboard_tool_bytes("xclip", &["-selection", "clipboard", "-o"]).await,
    };
    let text = sanitize_clipboard_text(
        text_bytes.map(|b| String::from_utf8_lossy(&b).into_owned()),
    );

    NativeClipboardContent { image, files, text }
}

#[cfg(not(any(target_os = "macos", target_os = "windows", unix)))]
async fn read_clipboard_content_platform() -> NativeClipboardContent {
    NativeClipboardContent::default()
}

pub(crate) fn validate_image_fetch_url_lexical(raw: &str) -> AppResult<reqwest::Url> {
    let validated = validate_external_url(raw)?;
    if !validated.starts_with("http://") && !validated.starts_with("https://") {
        return Err(AppError::InvalidInput(
            "图片链接仅支持 http:// 或 https:// 协议".into(),
        ));
    }
    validate_public_fetch_url_lexical(&validated)
}

async fn validate_public_image_url(raw: &str) -> AppResult<reqwest::Url> {
    let parsed = validate_image_fetch_url_lexical(raw)?;
    let host = parsed
        .host_str()
        .unwrap_or_default()
        .trim_matches(|c| c == '[' || c == ']');
    let port = parsed.port_or_known_default().unwrap_or(80);

    if host.parse::<IpAddr>().is_err() {
        let lookup = tokio::time::timeout(
            Duration::from_secs(5),
            tokio::net::lookup_host((host, port)),
        )
        .await
        .map_err(|_| AppError::Other(format!("DNS 解析超时: {host}")))?
        .map_err(|e| AppError::Other(format!("DNS 解析失败 ({host}): {e}")))?;

        for addr in lookup {
            if is_blocked_ssrf_ip(addr.ip()) {
                return Err(AppError::InvalidInput(format!(
                    "安全限制：域名 {host} 解析到受限内网/回环地址 ({})",
                    addr.ip()
                )));
            }
        }
    }

    Ok(parsed)
}

pub async fn fetch_image_url_as_data_url_inner(url: &str) -> AppResult<NativeClipboardImage> {
    let validated = validate_public_image_url(url).await?;

    let redirect_policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 5 {
            return attempt.error("too many redirects");
        }
        if let Err(err) = validate_public_fetch_url_lexical(attempt.url().as_str()) {
            return attempt.error(err.to_string());
        }
        attempt.follow()
    });

    let proxy_cfg = get_global_network_proxy_config();
    let proxy_applied = is_http_proxy_applied(&proxy_cfg);
    let client = apply_proxy_config(reqwest::Client::builder(), &proxy_cfg)
        .user_agent(IMAGE_FETCH_UA)
        .timeout(Duration::from_secs(IMAGE_FETCH_TIMEOUT_SECS))
        .redirect(redirect_policy)
        .build()
        .map_err(|e| AppError::Other(format!("构建图片拉取客户端失败: {e}")))?;

    let mut resp = client
        .get(validated.as_str())
        .send()
        .await
        .map_err(|e| AppError::Other(format!("拉取远程图片失败: {e}")))?;

    // 仅直连时校验 TCP peer IP，避免本机代理（127.0.0.1:7897）触发误杀；
    // 发起前 DNS 校验、重定向每跳校验与最终 URL 词法校验始终生效。
    if !proxy_applied {
        if let Some(remote) = resp.remote_addr() {
            if is_blocked_ssrf_ip(remote.ip()) {
                return Err(AppError::InvalidInput(format!(
                    "安全限制：拒绝访问内网或回环地址 ({})",
                    remote.ip()
                )));
            }
        }
    }

    let final_url = resp.url().clone();
    let _ = validate_public_fetch_url_lexical(final_url.as_str())?;

    if !resp.status().is_success() {
        return Err(AppError::Other(format!(
            "拉取远程图片失败：HTTP {}",
            resp.status().as_u16()
        )));
    }

    if let Some(content_len) = resp.content_length() {
        if content_len > MAX_FETCH_IMAGE_BYTES as u64 {
            return Err(AppError::InvalidInput(format!(
                "远程图片超过 15MB 限制（当前 {content_len} bytes）"
            )));
        }
    }

    let header_mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(';').next())
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();

    let mut bytes = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| AppError::Other(format!("读取远程图片响应失败: {e}")))?
    {
        if bytes.len() + chunk.len() > MAX_FETCH_IMAGE_BYTES {
            return Err(AppError::InvalidInput("远程图片超过 15MB 限制".into()));
        }
        bytes.extend_from_slice(&chunk);
    }

    if bytes.is_empty() {
        return Err(AppError::InvalidInput("远程图片内容为空".into()));
    }

    let magic_mime = detect_image_magic_mime(&bytes);
    let resolved_mime = if let Some(m) = magic_mime {
        m.to_string()
    } else if header_mime.starts_with("image/") {
        header_mime
    } else {
        return Err(AppError::InvalidInput(
            "远程链接返回的不是有效的图片内容（Content-Type 与魔数均不匹配）".into(),
        ));
    };

    let (width, height) = extract_image_dimensions(&bytes);
    let source_name = derive_image_source_name_from_url(&final_url, &resolved_mime);
    let size_bytes = bytes.len() as u64;
    let encoded = encode_base64(&bytes);

    Ok(NativeClipboardImage {
        data_url: format!("data:{resolved_mime};base64,{encoded}"),
        mime_type: resolved_mime,
        width,
        height,
        size_bytes,
        source_name,
    })
}

#[tauri::command]
pub async fn read_clipboard_content() -> AppResult<NativeClipboardContent> {
    Ok(read_clipboard_content_platform().await)
}

#[tauri::command]
pub async fn fetch_image_url_as_data_url(url: String) -> AppResult<NativeClipboardImage> {
    fetch_image_url_as_data_url_inner(&url).await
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

    #[test]
    fn classify_clipboard_file_kind_maps_extensions_and_special_names() {
        assert_eq!(classify_clipboard_file_kind(Path::new("shot.PNG")), "image");
        assert_eq!(classify_clipboard_file_kind(Path::new("photo.webp")), "image");
        assert_eq!(classify_clipboard_file_kind(Path::new("spec.pdf")), "pdf");
        assert_eq!(classify_clipboard_file_kind(Path::new("report.docx")), "doc");
        assert_eq!(classify_clipboard_file_kind(Path::new("sheet.xlsx")), "doc");
        assert_eq!(classify_clipboard_file_kind(Path::new("main.rs")), "code");
        assert_eq!(classify_clipboard_file_kind(Path::new("App.tsx")), "code");
        assert_eq!(classify_clipboard_file_kind(Path::new("Dockerfile")), "code");
        assert_eq!(classify_clipboard_file_kind(Path::new("notes.md")), "text");
        assert_eq!(classify_clipboard_file_kind(Path::new("plain.txt")), "text");
    }

    #[test]
    fn detect_image_magic_mime_and_dimensions_work_for_png_jpeg_webp_gif() {
        // 1x2 PNG header (IHDR width=1, height=2)
        let mut png = Vec::new();
        png.extend_from_slice(b"\x89PNG\r\n\x1a\n");
        png.extend_from_slice(&[0, 0, 0, 13]);
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&1280u32.to_be_bytes());
        png.extend_from_slice(&720u32.to_be_bytes());
        assert_eq!(detect_image_magic_mime(&png), Some("image/png"));
        assert_eq!(extract_image_dimensions(&png), (Some(1280), Some(720)));

        // GIF89a 320x240
        let mut gif = b"GIF89a".to_vec();
        gif.extend_from_slice(&320u16.to_le_bytes());
        gif.extend_from_slice(&240u16.to_le_bytes());
        assert_eq!(detect_image_magic_mime(&gif), Some("image/gif"));
        assert_eq!(extract_image_dimensions(&gif), (Some(320), Some(240)));

        // JPEG SOF0 640x480
        let jpeg = vec![
            0xFF, 0xD8, // SOI
            0xFF, 0xC0, // SOF0
            0x00, 0x11, // length = 17
            0x08, // precision
            0x01, 0xE0, // height = 480
            0x02, 0x80, // width = 640
            0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        ];
        assert_eq!(detect_image_magic_mime(&jpeg), Some("image/jpeg"));
        assert_eq!(extract_image_dimensions(&jpeg), (Some(640), Some(480)));

        // WebP VP8X 800x600
        let mut webp = b"RIFF\x24\x00\x00\x00WEBPVP8X".to_vec();
        webp.extend_from_slice(&[0u8; 8]); // chunk size + flags/reserved
        let w_minus_1: u32 = 799;
        let h_minus_1: u32 = 599;
        webp.extend_from_slice(&[
            (w_minus_1 & 0xFF) as u8,
            ((w_minus_1 >> 8) & 0xFF) as u8,
            ((w_minus_1 >> 16) & 0xFF) as u8,
            (h_minus_1 & 0xFF) as u8,
            ((h_minus_1 >> 8) & 0xFF) as u8,
            ((h_minus_1 >> 16) & 0xFF) as u8,
        ]);
        assert_eq!(detect_image_magic_mime(&webp), Some("image/webp"));
        assert_eq!(extract_image_dimensions(&webp), (Some(800), Some(600)));

        assert_eq!(detect_image_magic_mime(b"<html>not image</html>"), None);
    }

    #[test]
    fn validate_image_fetch_url_blocks_ssrf_and_non_http_schemes() {
        assert!(validate_image_fetch_url_lexical("https://images.example.com/a.png").is_ok());

        for blocked in [
            "http://127.0.0.1/secret.png",
            "http://localhost:8080/a.png",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.5/internal.png",
            "http://192.168.1.1/router.png",
            "http://[::1]/loopback.png",
            "http://metadata.google.internal/computeMetadata",
            "file:///etc/passwd",
            "mailto:user@example.com",
            "javascript:alert(1)",
        ] {
            assert!(
                validate_image_fetch_url_lexical(blocked).is_err(),
                "expected SSRF/scheme rejection for {blocked}"
            );
        }
    }

    #[tokio::test]
    async fn fetch_image_url_rejects_ssrf_before_network() {
        let err = fetch_image_url_as_data_url_inner("http://127.0.0.1:9999/test.png")
            .await
            .unwrap_err();
        assert!(err.to_string().contains("安全限制"));
    }

    #[test]
    fn clipboard_helper_parsing_truncates_utf8_and_filters_files() {
        // Multi-byte UTF-8 boundary truncation
        let cjk = "你好世界🚀";
        let truncated = truncate_utf8_bytes(cjk, 7);
        assert_eq!(truncated, "你好");
        assert!(truncated.len() <= 7);

        // Parse script JSON
        let parsed = parse_clipboard_script_output(
            r#"{"files":["/tmp/a.png"],"text":"hello","imageWritten":false,"imageWidth":100,"imageHeight":200,"imageSize":4096}"#,
        )
        .unwrap();
        assert_eq!(parsed.files, vec!["/tmp/a.png"]);
        assert_eq!(parsed.text.as_deref(), Some("hello"));
        assert_eq!(parsed.image_width, Some(100));
        assert_eq!(parsed.image_height, Some(200));
        assert!(parse_clipboard_script_output("not-json").is_none());

        // Parse text/uri-list
        let uris = parse_uri_list_paths("# comment\nfile:///tmp/my%20file.png\nfile://localhost/tmp/doc.pdf\n");
        assert_eq!(uris, vec!["/tmp/my file.png", "/tmp/doc.pdf"]);

        // Build files skips directories, missing files, and sensitive system paths
        let dir = tempdir().unwrap();
        let subdir = dir.path().join("folder");
        std::fs::create_dir(&subdir).unwrap();
        let ok_file = dir.path().join("design.png");
        std::fs::write(&ok_file, b"\x89PNG\r\n\x1a\n").unwrap();

        let entries = build_clipboard_files_from_paths(&[
            subdir.to_string_lossy().into_owned(),
            dir.path().join("missing.txt").to_string_lossy().into_owned(),
            "/etc/hosts".to_string(),
            ok_file.to_string_lossy().into_owned(),
            ok_file.to_string_lossy().into_owned(), // duplicate should be deduped
        ]);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].name, "design.png");
        assert_eq!(entries[0].kind, "image");

        // Derive image source name from URL
        let u1 = reqwest::Url::parse("https://cdn.example.com/assets/hero%20shot.webp?v=2").unwrap();
        assert_eq!(derive_image_source_name_from_url(&u1, "image/webp"), "hero shot.webp");
        let u2 = reqwest::Url::parse("https://cdn.example.com/img/12345").unwrap();
        assert_eq!(derive_image_source_name_from_url(&u2, "image/jpeg"), "12345.jpg");
    }

    #[tokio::test]
    async fn test_network_proxy_blocks_ssrf_and_handles_socks_gracefully() {
        let ssrf_err = test_network_proxy_inner(
            NetworkProxyConfig::default(),
            Some("http://127.0.0.1:8080/secret".into()),
        )
        .await
        .unwrap_err();
        assert!(ssrf_err.to_string().contains("安全限制"));

        let socks_res = test_network_proxy_inner(
            NetworkProxyConfig {
                mode: NetworkProxyMode::Custom,
                custom_url: "socks5://127.0.0.1:1080".into(),
                no_proxy: String::new(),
            },
            None,
        )
        .await
        .unwrap();
        assert!(!socks_res.ok);
        assert!(socks_res.message.contains("http://"));
    }

    #[tokio::test]
    async fn diagnostics_bundle_collects_counts_sanitizes_providers_and_redacts_logs() {
        use sqlx::sqlite::SqlitePoolOptions;

        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        db::apply_migrations(&pool).await.unwrap();

        sqlx::query(
            "INSERT INTO conversations (id, title, model, created_at, updated_at)
             VALUES ('c1', 'Diag Chat', 'claude-sonnet-4-6', 100, 100)",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO custom_providers
             (id, name, protocol, base_url, model_ids, selected_model_id, enabled, supports_thinking, supports_tools, stream_mode, created_at, updated_at)
             VALUES ('custom:gw', 'My Gateway', 'openai-compatible', 'https://user:secretpass@gw.example.com:8443/v1?api_key=sk-leak1234567890', '[\"m1\",\"m2\"]', 'm1', 1, 0, 1, 'auto', 100, 100)",
        )
        .execute(&pool)
        .await
        .unwrap();

        let log_dir = tempdir().unwrap();
        let mut log_lines = Vec::new();
        for i in 0..350 {
            log_lines.push(format!("2026-06-01 INFO line-{i}"));
        }
        log_lines.push("2026-06-01 ERROR auth failed Authorization: Bearer my_secret_token_999 key=sk-ant-api03-secretvalue1234".into());
        log_lines.push("2026-06-01 WARN proxy http://alice:topsecret@127.0.0.1:7897 x-api-key: raw_header_secret_xyz".into());
        log_lines.push(r#"2026-06-01 DEBUG header="Authorization: Bearer my_secret_bearer_123""#.into());
        log_lines.push(r#"2026-06-01 DEBUG json={"api_key": "non_sk_api_key_99999", "password": "hunter2_pass"}"#.into());
        log_lines.push(r#"2026-06-01 DEBUG kv password="super_secret_pw""#.into());
        std::fs::write(log_dir.path().join("Claw.log"), log_lines.join("\n")).unwrap();

        let (json_text, line_count, redacted_count) =
            build_diagnostics_bundle_inner(Some(&pool), Some(log_dir.path()), "2.1.2")
                .await
                .unwrap();

        assert!(line_count > 10);
        assert!(redacted_count >= 8, "expected >=8 redactions, got {redacted_count}");
        for secret in [
            "secretpass",
            "sk-leak1234567890",
            "my_secret_token_999",
            "sk-ant-api03-secretvalue1234",
            "topsecret",
            "raw_header_secret_xyz",
            "my_secret_bearer_123",
            "non_sk_api_key_99999",
            "hunter2_pass",
            "super_secret_pw",
        ] {
            assert!(!json_text.contains(secret), "leaked secret in diagnostics: {secret}");
        }

        let parsed: Value = serde_json::from_str(&json_text).expect("valid diagnostics JSON");
        assert_eq!(parsed["appVersion"], "2.1.2");
        assert_eq!(parsed["dbCounts"]["conversations"], 1);
        assert_eq!(parsed["dbCounts"]["custom_providers"], 1);
        assert_eq!(parsed["customProviders"][0]["host"], "gw.example.com:8443");
        assert_eq!(parsed["customProviders"][0]["modelCount"], 2);
        assert_eq!(parsed["recentLogs"].as_array().unwrap().len(), 300);
    }
}
