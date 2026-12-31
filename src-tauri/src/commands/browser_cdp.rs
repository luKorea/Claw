use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, TcpListener};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex as StdMutex, OnceLock};
use std::time::Duration;

use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio::net::TcpStream;
use tokio::process::{Child, Command};
use tokio::sync::Mutex as AsyncMutex;
use tokio_tungstenite::{
    connect_async, tungstenite::protocol::Message, MaybeTlsStream, WebSocketStream,
};
use uuid::Uuid;

use crate::commands::web::{is_blocked_ssrf_ip, validate_public_fetch_url_lexical};
use crate::error::{AppError, AppResult};
use crate::util::{configure_no_window_tokio, enriched_path};

pub const BROWSER_SCREENSHOT_EVENT: &str = "claw:browser-screenshot";
const DEFAULT_SESSION_ID: &str = "default";
const CDP_CALL_TIMEOUT_SECS: u64 = 25;
const CDP_LAUNCH_POLL_ATTEMPTS: usize = 40;
const CDP_LAUNCH_POLL_INTERVAL_MS: u64 = 150;
const DEFAULT_SNAPSHOT_MAX_ELEMENTS: usize = 80;
const DEFAULT_SNAPSHOT_MAX_CHARS: usize = 4_000;
const DEFAULT_EXTRACT_MAX_CHARS: usize = 12_000;

fn default_headless() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BrowserRuntimeInfo {
    pub available: bool,
    pub browser_name: Option<String>,
    pub executable_path: Option<String>,
    pub source: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserNavigateInput {
    pub url: String,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default = "default_headless")]
    pub headless: bool,
    #[serde(default)]
    pub allow_localhost: bool,
    #[serde(default)]
    pub executable_path: Option<String>,
    #[serde(default)]
    pub wait_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserNavigateResult {
    pub session_id: String,
    pub url: String,
    pub title: String,
    pub headless: bool,
    pub browser_name: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BrowserSessionInput {
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub max_elements: Option<usize>,
    #[serde(default)]
    pub max_chars: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BrowserElementRef {
    pub ref_id: String,
    pub tag: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub href: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input_type: Option<String>,
    pub disabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserSnapshotResult {
    pub session_id: String,
    pub url: String,
    pub title: String,
    pub elements: Vec<BrowserElementRef>,
    pub text_summary: String,
    pub formatted_index: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserClickInput {
    #[serde(default)]
    pub session_id: Option<String>,
    pub target: String,
    #[serde(default)]
    pub wait_ms: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserTypeInput {
    #[serde(default)]
    pub session_id: Option<String>,
    pub target: String,
    pub text: String,
    #[serde(default)]
    pub clear: Option<bool>,
    #[serde(default)]
    pub submit: Option<bool>,
    #[serde(default)]
    pub wait_ms: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserScrollInput {
    #[serde(default)]
    pub session_id: Option<String>,
    pub direction: String,
    #[serde(default)]
    pub amount: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserActionResult {
    pub session_id: String,
    pub ok: bool,
    pub url: String,
    pub title: String,
    pub message: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BrowserScreenshotInput {
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub full_page: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserScreenshotResult {
    pub session_id: String,
    pub url: String,
    pub title: String,
    pub headless: bool,
    pub data_url: String,
    pub base64_png: String,
    pub timestamp_ms: i64,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BrowserExtractInput {
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub selector: Option<String>,
    #[serde(default)]
    pub max_chars: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserExtractResult {
    pub session_id: String,
    pub url: String,
    pub title: String,
    pub text: String,
    pub truncated: bool,
}

// ── Global Session & Process Registries ─────────────────────────────────────

struct ManagedBrowserProcess {
    child: Child,
    profile_dir: PathBuf,
}

type CdpWsStream = WebSocketStream<MaybeTlsStream<TcpStream>>;

struct BrowserSession {
    ws: CdpWsStream,
    next_id: u64,
    headless: bool,
    browser_name: String,
    executable_path: String,
}

static BROWSER_PROCESSES: OnceLock<StdMutex<HashMap<String, ManagedBrowserProcess>>> =
    OnceLock::new();
static BROWSER_SESSIONS: OnceLock<AsyncMutex<HashMap<String, BrowserSession>>> = OnceLock::new();

fn process_map() -> &'static StdMutex<HashMap<String, ManagedBrowserProcess>> {
    BROWSER_PROCESSES.get_or_init(|| StdMutex::new(HashMap::new()))
}

fn session_map() -> &'static AsyncMutex<HashMap<String, BrowserSession>> {
    BROWSER_SESSIONS.get_or_init(|| AsyncMutex::new(HashMap::new()))
}

fn resolve_session_id(raw: Option<&str>) -> String {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_SESSION_ID)
        .to_string()
}

fn terminate_managed_process(session_id: &str) -> bool {
    let removed = process_map()
        .lock()
        .ok()
        .and_then(|mut guard| guard.remove(session_id));
    if let Some(mut proc) = removed {
        let _ = proc.child.start_kill();
        let _ = std::fs::remove_dir_all(&proc.profile_dir);
        true
    } else {
        false
    }
}

/// 在应用退出（`RunEvent::Exit`）时同步回收所有托管浏览器子进程并清理临时隔离 Profile。
pub fn cleanup_all_browser_sessions() {
    if let Ok(mut guard) = process_map().lock() {
        for (_, mut proc) in guard.drain() {
            let _ = proc.child.start_kill();
            let _ = std::fs::remove_dir_all(&proc.profile_dir);
        }
    }
    if let Ok(mut sessions) = session_map().try_lock() {
        sessions.clear();
    }
}

// ── Pure Security & Runtime Helpers (Unit-Testable) ─────────────────────────

/// 校验 Browser Agent 导航目标 URL：
/// - 始终拦截 `file://`、`javascript:`、`data:`、`chrome://` 等非 HTTP(S) 协议；
/// - 始终拦截云元数据地址（`169.254.169.254`、`metadata.google.internal`、`fd00:ec2::254` 等）；
/// - 仅当 `allow_localhost = true` 时放行精确本机回环地址（`localhost` / `127.0.0.1` / `::1`）；
/// - 其余全部复用 `validate_public_fetch_url_lexical` 拦截私网/内网。
pub fn validate_browser_url_lexical(raw: &str, allow_localhost: bool) -> AppResult<reqwest::Url> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("导航 URL 不能为空".into()));
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| AppError::InvalidInput(format!("URL 格式无效: {e}")))?;

    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::InvalidInput(format!(
            "安全限制：浏览器仅允许访问 http:// 或 https:// 页面（已拦截 {}://）",
            parsed.scheme()
        )));
    }

    let host = parsed
        .host_str()
        .ok_or_else(|| AppError::InvalidInput("URL 缺少主机名".into()))?;
    let host_trimmed = host.trim_matches(|c| c == '[' || c == ']');
    let host_lower = host_trimmed.to_ascii_lowercase();

    // 无论是否开启 allow_localhost，云元数据与 link-local 地址始终禁止访问
    if host_lower == "metadata"
        || host_lower == "metadata.google.internal"
        || host_lower == "instance-data"
        || host_lower == "169.254.169.254"
        || host_lower == "fd00:ec2::254"
    {
        return Err(AppError::InvalidInput(format!(
            "安全限制：禁止访问云元数据地址 ({host})"
        )));
    }

    if let Ok(ip) = host_trimmed.parse::<IpAddr>() {
        let is_cloud_link_local = match ip {
            IpAddr::V4(v4) => v4.is_link_local(),
            IpAddr::V6(v6) => {
                let segs = v6.segments();
                (segs[0] & 0xffc0) == 0xfe80 || (segs[0] == 0xfd00 && segs[1] == 0x0ec2)
            }
        };
        if is_cloud_link_local {
            return Err(AppError::InvalidInput(format!(
                "安全限制：禁止访问链路本地或云元数据 IP ({ip})"
            )));
        }

        if allow_localhost
            && (ip == IpAddr::V4(Ipv4Addr::LOCALHOST) || ip == IpAddr::V6(Ipv6Addr::LOCALHOST))
        {
            return Ok(parsed);
        }
    } else if allow_localhost && host_lower == "localhost" {
        return Ok(parsed);
    }

    validate_public_fetch_url_lexical(trimmed)
}

fn is_explicit_localhost_host(url: &reqwest::Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    let host_trimmed = host.trim_matches(|c| c == '[' || c == ']');
    if host_trimmed.eq_ignore_ascii_case("localhost") {
        return true;
    }
    matches!(
        host_trimmed.parse::<IpAddr>(),
        Ok(IpAddr::V4(Ipv4Addr::LOCALHOST)) | Ok(IpAddr::V6(Ipv6Addr::LOCALHOST))
    )
}

async fn validate_browser_url_with_dns(raw: &str, allow_localhost: bool) -> AppResult<reqwest::Url> {
    let parsed = validate_browser_url_lexical(raw, allow_localhost)?;
    if allow_localhost && is_explicit_localhost_host(&parsed) {
        return Ok(parsed);
    }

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
        .map_err(|_| AppError::Other(format!("目标域名 DNS 解析超时: {host}")))?
        .map_err(|e| AppError::Other(format!("目标域名 DNS 解析失败 ({host}): {e}")))?;

        for addr in lookup {
            if is_blocked_ssrf_ip(addr.ip()) {
                return Err(AppError::InvalidInput(format!(
                    "安全限制：域名 {host} 解析到受限内网或元数据地址 ({})",
                    addr.ip()
                )));
            }
        }
    }
    Ok(parsed)
}

pub fn infer_browser_name_from_path(path: &Path) -> String {
    let lower = path.to_string_lossy().to_ascii_lowercase();
    if lower.contains("edge") || lower.contains("msedge") {
        "Microsoft Edge".to_string()
    } else if lower.contains("brave") {
        "Brave Browser".to_string()
    } else if lower.contains("chromium") {
        "Chromium".to_string()
    } else if lower.contains("chrome") {
        "Google Chrome".to_string()
    } else {
        "Chromium Browser".to_string()
    }
}

pub fn select_first_existing_browser(
    candidates: &[(PathBuf, &'static str)],
) -> Option<(PathBuf, String)> {
    for (path, label) in candidates {
        if path.is_file() {
            return Some((path.clone(), (*label).to_string()));
        }
    }
    None
}

fn find_executable_in_path(bin_name: &str, path_env: &str) -> Option<PathBuf> {
    #[cfg(windows)]
    let sep = ';';
    #[cfg(not(windows))]
    let sep = ':';

    for dir in path_env.split(sep).map(str::trim).filter(|s| !s.is_empty()) {
        let candidate = Path::new(dir).join(bin_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn platform_browser_candidates() -> Vec<(PathBuf, &'static str)> {
    let mut list: Vec<(PathBuf, &'static str)> = Vec::new();

    #[cfg(target_os = "macos")]
    {
        list.push((
            PathBuf::from("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
            "Google Chrome",
        ));
        list.push((
            PathBuf::from("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"),
            "Microsoft Edge",
        ));
        list.push((
            PathBuf::from("/Applications/Chromium.app/Contents/MacOS/Chromium"),
            "Chromium",
        ));
        list.push((
            PathBuf::from("/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"),
            "Brave Browser",
        ));
        if let Some(home) = dirs::home_dir() {
            list.push((
                home.join("Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
                "Google Chrome",
            ));
            list.push((
                home.join("Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"),
                "Microsoft Edge",
            ));
        }
    }

    #[cfg(target_os = "windows")]
    {
        let pf = std::env::var("PROGRAMFILES")
            .unwrap_or_else(|_| r"C:\Program Files".to_string());
        let pf86 = std::env::var("PROGRAMFILES(X86)")
            .unwrap_or_else(|_| r"C:\Program Files (x86)".to_string());
        let local = std::env::var("LOCALAPPDATA").ok();

        for base in [pf, pf86] {
            let root = PathBuf::from(base);
            list.push((
                root.join(r"Google\Chrome\Application\chrome.exe"),
                "Google Chrome",
            ));
            list.push((
                root.join(r"Microsoft\Edge\Application\msedge.exe"),
                "Microsoft Edge",
            ));
            list.push((
                root.join(r"BraveSoftware\Brave-Browser\Application\brave.exe"),
                "Brave Browser",
            ));
        }
        if let Some(local_dir) = local {
            let root = PathBuf::from(local_dir);
            list.push((
                root.join(r"Google\Chrome\Application\chrome.exe"),
                "Google Chrome",
            ));
            list.push((
                root.join(r"Microsoft\Edge\Application\msedge.exe"),
                "Microsoft Edge",
            ));
            list.push((
                root.join(r"Chromium\Application\chrome.exe"),
                "Chromium",
            ));
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let path_env = enriched_path();
        for (bin, label) in [
            ("google-chrome", "Google Chrome"),
            ("google-chrome-stable", "Google Chrome"),
            ("microsoft-edge", "Microsoft Edge"),
            ("microsoft-edge-stable", "Microsoft Edge"),
            ("chromium", "Chromium"),
            ("chromium-browser", "Chromium"),
            ("brave-browser", "Brave Browser"),
        ] {
            if let Some(found) = find_executable_in_path(bin, &path_env) {
                list.push((found, label));
            }
        }
        for abs in [
            ("/usr/bin/google-chrome", "Google Chrome"),
            ("/usr/bin/chromium", "Chromium"),
            ("/usr/bin/chromium-browser", "Chromium"),
            ("/usr/bin/microsoft-edge", "Microsoft Edge"),
        ] {
            list.push((PathBuf::from(abs.0), abs.1));
        }
    }

    // Also allow PATH lookup fallback on macOS/Windows if standard bundle paths are absent
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let path_env = enriched_path();
        #[cfg(target_os = "windows")]
        let bins = [("chrome.exe", "Google Chrome"), ("msedge.exe", "Microsoft Edge")];
        #[cfg(target_os = "macos")]
        let bins = [("google-chrome", "Google Chrome"), ("chromium", "Chromium")];
        for (bin, label) in bins {
            if let Some(found) = find_executable_in_path(bin, &path_env) {
                list.push((found, label));
            }
        }
    }

    list
}

pub fn detect_browser_runtime_inner(custom_path: Option<&str>) -> BrowserRuntimeInfo {
    if let Some(raw) = custom_path.map(str::trim).filter(|s| !s.is_empty()) {
        let path = PathBuf::from(raw);
        if path.is_file() {
            return BrowserRuntimeInfo {
                available: true,
                browser_name: Some(infer_browser_name_from_path(&path)),
                executable_path: Some(path.to_string_lossy().to_string()),
                source: "custom".to_string(),
            };
        }
        return BrowserRuntimeInfo {
            available: false,
            browser_name: None,
            executable_path: Some(raw.to_string()),
            source: "custom".to_string(),
        };
    }

    let candidates = platform_browser_candidates();
    if let Some((path, name)) = select_first_existing_browser(&candidates) {
        BrowserRuntimeInfo {
            available: true,
            browser_name: Some(name),
            executable_path: Some(path.to_string_lossy().to_string()),
            source: "detected".to_string(),
        }
    } else {
        BrowserRuntimeInfo {
            available: false,
            browser_name: None,
            executable_path: None,
            source: "none".to_string(),
        }
    }
}

pub fn build_browser_launch_args(port: u16, profile_dir: &Path, headless: bool) -> Vec<String> {
    let mut args = vec![
        format!("--remote-debugging-port={port}"),
        "--remote-debugging-address=127.0.0.1".to_string(),
        format!("--user-data-dir={}", profile_dir.to_string_lossy()),
        "--no-first-run".to_string(),
        "--no-default-browser-check".to_string(),
        "--disable-background-networking".to_string(),
        "--disable-sync".to_string(),
        "--disable-extensions".to_string(),
        "--disable-popup-blocking".to_string(),
        "--disable-translate".to_string(),
        "--metrics-recording-only".to_string(),
        "--window-size=1280,800".to_string(),
    ];
    if headless {
        args.push("--headless=new".to_string());
        args.push("--disable-gpu".to_string());
    }
    args.push("about:blank".to_string());
    args
}

/// 识别 `[e1]` 或 `e12` 形式的元素引用，返回标准化后的 `e1` / `e12`；否则视作 CSS Selector。
pub fn parse_claw_element_ref(target: &str) -> Option<String> {
    let trimmed = target
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim();
    let rest = trimmed
        .strip_prefix('e')
        .or_else(|| trimmed.strip_prefix('E'))?;
    if !rest.is_empty() && rest.len() <= 5 && rest.bytes().all(|b| b.is_ascii_digit()) {
        Some(format!("e{rest}"))
    } else {
        None
    }
}

pub fn format_snapshot_index(elements: &[BrowserElementRef]) -> String {
    let mut lines = Vec::with_capacity(elements.len());
    for el in elements {
        let mut head = format!("[{}] {}", el.ref_id, el.tag);
        if let Some(input_type) = el.input_type.as_deref().filter(|s| !s.is_empty()) {
            head.push_str(&format!("[{input_type}]"));
        } else if let Some(role) = el
            .role
            .as_deref()
            .filter(|s| !s.is_empty() && *s != el.tag)
        {
            head.push_str(&format!("({role})"));
        }

        let label = if !el.text.is_empty() {
            el.text.as_str()
        } else {
            el.placeholder.as_deref().unwrap_or_default()
        };
        if !label.is_empty() {
            head.push_str(&format!(" \"{label}\""));
        }
        if let Some(href) = el.href.as_deref().filter(|s| !s.is_empty()) {
            head.push_str(&format!(" -> {href}"));
        }
        if el.disabled {
            head.push_str(" [disabled]");
        }
        lines.push(head);
    }
    lines.join("\n")
}

// ── CDP Session Lifecycle & RPC ─────────────────────────────────────────────

fn allocate_local_free_port() -> AppResult<u16> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| AppError::Other(format!("分配本机 CDP 调试端口失败: {e}")))?;
    let port = listener
        .local_addr()
        .map_err(|e| AppError::Other(format!("读取本机 CDP 端口失败: {e}")))?
        .port();
    drop(listener);
    Ok(port)
}

async fn discover_cdp_page_ws_url(port: u16) -> AppResult<String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(2))
        .build()
        .map_err(|e| AppError::Other(format!("构建本机 CDP HTTP 客户端失败: {e}")))?;

    let list_url = format!("http://127.0.0.1:{port}/json/list");
    let new_url = format!("http://127.0.0.1:{port}/json/new?about:blank");

    for attempt in 0..CDP_LAUNCH_POLL_ATTEMPTS {
        if let Ok(resp) = client.get(&list_url).send().await {
            if resp.status().is_success() {
                if let Ok(targets) = resp.json::<Vec<Value>>().await {
                    if let Some(ws) = targets.iter().find_map(|item| {
                        let is_page = item.get("type").and_then(Value::as_str) == Some("page");
                        if !is_page {
                            return None;
                        }
                        item.get("webSocketDebuggerUrl")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(ToString::to_string)
                    }) {
                        return Ok(ws);
                    }
                    // 若刚启动尚无 page target，尝试创建一个空白页
                    if attempt >= 3 {
                        if let Ok(created) = client.put(&new_url).send().await {
                            if let Ok(val) = created.json::<Value>().await {
                                if let Some(ws) = val
                                    .get("webSocketDebuggerUrl")
                                    .and_then(Value::as_str)
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                {
                                    return Ok(ws.to_string());
                                }
                            }
                        }
                    }
                }
            }
        }
        tokio::time::sleep(Duration::from_millis(CDP_LAUNCH_POLL_INTERVAL_MS)).await;
    }

    Err(AppError::Other(format!(
        "等待浏览器 CDP 端口 127.0.0.1:{port} 就绪超时"
    )))
}

impl BrowserSession {
    async fn cdp_call(&mut self, method: &str, params: Value) -> AppResult<Value> {
        self.next_id += 1;
        let req_id = self.next_id;
        let payload = json!({
            "id": req_id,
            "method": method,
            "params": params,
        })
        .to_string();

        self.ws
            .send(Message::Text(payload.into()))
            .await
            .map_err(|e| AppError::Other(format!("发送 CDP 指令 ({method}) 失败: {e}")))?;

        let read_future = async {
            while let Some(frame) = self.ws.next().await {
                match frame {
                    Ok(Message::Text(text)) => {
                        let Ok(val) = serde_json::from_str::<Value>(&text) else {
                            continue;
                        };
                        if val.get("id").and_then(Value::as_u64) == Some(req_id) {
                            if let Some(err_obj) = val.get("error") {
                                let msg = err_obj
                                    .get("message")
                                    .and_then(Value::as_str)
                                    .unwrap_or("未知 CDP 错误");
                                return Err(AppError::Other(format!("CDP {method} 失败: {msg}")));
                            }
                            return Ok(val.get("result").cloned().unwrap_or(Value::Null));
                        }
                    }
                    Ok(Message::Ping(data)) => {
                        let _ = self.ws.send(Message::Pong(data)).await;
                    }
                    Ok(Message::Close(_)) => {
                        return Err(AppError::Other("浏览器 CDP WebSocket 连接已关闭".into()));
                    }
                    Err(e) => {
                        return Err(AppError::Other(format!("读取 CDP 响应失败: {e}")));
                    }
                    _ => {}
                }
            }
            Err(AppError::Other("浏览器 CDP 连接已意外中断".into()))
        };

        tokio::time::timeout(Duration::from_secs(CDP_CALL_TIMEOUT_SECS), read_future)
            .await
            .map_err(|_| AppError::Other(format!("CDP 指令 ({method}) 超时")))?
    }

    async fn evaluate_json(&mut self, expression: &str) -> AppResult<Value> {
        let res = self
            .cdp_call(
                "Runtime.evaluate",
                json!({
                    "expression": expression,
                    "returnByValue": true,
                    "awaitPromise": true,
                }),
            )
            .await?;

        if let Some(exc) = res.get("exceptionDetails") {
            let msg = exc
                .pointer("/exception/description")
                .or_else(|| exc.get("text"))
                .and_then(Value::as_str)
                .unwrap_or("页面脚本执行异常");
            return Err(AppError::Other(format!("浏览器脚本执行失败: {msg}")));
        }

        Ok(res
            .pointer("/result/value")
            .cloned()
            .unwrap_or(Value::Null))
    }

    async fn current_page_meta(&mut self) -> (String, String) {
        let val = self
            .evaluate_json("({ url: String(location.href || ''), title: String(document.title || '') })")
            .await
            .unwrap_or(Value::Null);
        let url = val
            .get("url")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let title = val
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        (url, title)
    }
}

async fn ensure_session(
    session_id: &str,
    headless: bool,
    custom_executable: Option<&str>,
) -> AppResult<()> {
    let custom_trimmed = custom_executable.map(str::trim).filter(|s| !s.is_empty());

    let needs_restart = {
        let sessions = session_map().lock().await;
        match sessions.get(session_id) {
            Some(existing) => {
                existing.headless != headless
                    || custom_trimmed.is_some_and(|p| p != existing.executable_path)
            }
            None => true,
        }
    };

    if !needs_restart {
        // 轻量心跳确认现有 CDP 连接仍存活
        let alive = {
            let mut sessions = session_map().lock().await;
            if let Some(sess) = sessions.get_mut(session_id) {
                sess.evaluate_json("1").await.is_ok()
            } else {
                false
            }
        };
        if alive {
            return Ok(());
        }
    }

    // 清理旧会话与进程
    {
        let mut sessions = session_map().lock().await;
        sessions.remove(session_id);
    }
    terminate_managed_process(session_id);

    let runtime = detect_browser_runtime_inner(custom_trimmed);
    let (exe_path, browser_name) = match (runtime.available, runtime.executable_path, runtime.browser_name) {
        (true, Some(p), Some(name)) => (p, name),
        (false, Some(bad_custom), _) => {
            return Err(AppError::InvalidInput(format!(
                "自定义的浏览器可执行文件路径不存在: {bad_custom}"
            )));
        }
        _ => {
            return Err(AppError::NotFound(
                "未在本机检测到 Chrome / Edge / Chromium，请在设置中手动指定浏览器路径".into(),
            ));
        }
    };

    let port = allocate_local_free_port()?;
    let profile_dir = std::env::temp_dir().join(format!("claw-cdp-profile-{}", Uuid::new_v4()));
    tokio::fs::create_dir_all(&profile_dir).await?;

    let launch_args = build_browser_launch_args(port, &profile_dir, headless);
    let mut cmd = Command::new(&exe_path);
    configure_no_window_tokio(&mut cmd);
    cmd.args(&launch_args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    let child = cmd
        .spawn()
        .map_err(|e| AppError::Other(format!("启动 {browser_name} 失败: {e}")))?;

    if let Ok(mut guard) = process_map().lock() {
        guard.insert(
            session_id.to_string(),
            ManagedBrowserProcess {
                child,
                profile_dir: profile_dir.clone(),
            },
        );
    }

    let ws_url = match discover_cdp_page_ws_url(port).await {
        Ok(u) => u,
        Err(err) => {
            terminate_managed_process(session_id);
            return Err(err);
        }
    };

    let (ws_stream, _) = match connect_async(&ws_url).await {
        Ok(pair) => pair,
        Err(e) => {
            terminate_managed_process(session_id);
            return Err(AppError::Other(format!("连接 CDP WebSocket 失败: {e}")));
        }
    };

    let mut session = BrowserSession {
        ws: ws_stream,
        next_id: 0,
        headless,
        browser_name,
        executable_path: exe_path,
    };

    let _ = session.cdp_call("Page.enable", json!({})).await;
    let _ = session.cdp_call("Runtime.enable", json!({})).await;

    let mut sessions = session_map().lock().await;
    sessions.insert(session_id.to_string(), session);
    Ok(())
}

// ── Tauri Commands ──────────────────────────────────────────────────────────

#[tauri::command(rename_all = "camelCase")]
pub async fn browser_detect_runtime(
    custom_path: Option<String>,
) -> AppResult<BrowserRuntimeInfo> {
    Ok(detect_browser_runtime_inner(custom_path.as_deref()))
}

#[tauri::command]
pub async fn browser_navigate(input: BrowserNavigateInput) -> AppResult<BrowserNavigateResult> {
    let validated = validate_browser_url_with_dns(&input.url, input.allow_localhost).await?;
    let session_id = resolve_session_id(input.session_id.as_deref());

    ensure_session(&session_id, input.headless, input.executable_path.as_deref()).await?;

    let wait_ms = input.wait_ms.unwrap_or(600).clamp(100, 15_000);
    let mut sessions = session_map().lock().await;
    let session = sessions
        .get_mut(&session_id)
        .ok_or_else(|| AppError::Other("浏览器会话初始化异常".into()))?;

    let nav_res = session
        .cdp_call("Page.navigate", json!({ "url": validated.as_str() }))
        .await?;
    if let Some(err_text) = nav_res
        .get("errorText")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        return Err(AppError::Other(format!("页面导航失败: {err_text}")));
    }

    // 等待页面主文档进入 interactive/complete 状态
    for _ in 0..20 {
        let ready = session
            .evaluate_json("document.readyState")
            .await
            .ok()
            .and_then(|v| v.as_str().map(ToString::to_string))
            .unwrap_or_default();
        if ready == "complete" || ready == "interactive" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    tokio::time::sleep(Duration::from_millis(wait_ms)).await;

    let (url, title) = session.current_page_meta().await;
    Ok(BrowserNavigateResult {
        session_id,
        url: if url.is_empty() {
            validated.to_string()
        } else {
            url
        },
        title,
        headless: session.headless,
        browser_name: session.browser_name.clone(),
    })
}

#[tauri::command]
pub async fn browser_snapshot(
    input: Option<BrowserSessionInput>,
) -> AppResult<BrowserSnapshotResult> {
    let opts = input.unwrap_or_default();
    let session_id = resolve_session_id(opts.session_id.as_deref());
    let max_elements = opts
        .max_elements
        .unwrap_or(DEFAULT_SNAPSHOT_MAX_ELEMENTS)
        .clamp(10, 200);
    let max_chars = opts
        .max_chars
        .unwrap_or(DEFAULT_SNAPSHOT_MAX_CHARS)
        .clamp(500, 16_000);

    let mut sessions = session_map().lock().await;
    let session = sessions
        .get_mut(&session_id)
        .ok_or_else(|| AppError::NotFound("当前无活动浏览器会话，请先调用 browser_navigate".into()))?;

    let js = format!(
        r#"(() => {{
            const MAX_EL = {max_elements};
            const MAX_CHARS = {max_chars};
            const selector = 'a,button,input,textarea,select,[role="button"],[role="link"],[role="tab"],[contenteditable="true"]';
            const nodes = Array.from(document.querySelectorAll(selector));
            const elements = [];
            let idx = 1;
            for (const el of nodes) {{
                if (elements.length >= MAX_EL) break;
                const style = window.getComputedStyle(el);
                if (!style || style.display === 'none' || style.visibility === 'hidden') continue;
                const rect = el.getBoundingClientRect();
                if (rect.width < 2 && rect.height < 2) continue;
                const refId = 'e' + idx++;
                el.setAttribute('data-claw-ref', refId);
                const rawText = (el.innerText || el.getAttribute('aria-label') || el.value || '').replace(/\s+/g, ' ').trim();
                const text = rawText.slice(0, 120);
                const placeholder = (el.getAttribute('placeholder') || '').trim().slice(0, 80) || null;
                const href = (el.tagName === 'A' ? (el.getAttribute('href') || '') : '').trim().slice(0, 160) || null;
                const role = (el.getAttribute('role') || '').trim() || null;
                const inputType = (el.tagName === 'INPUT' ? (el.getAttribute('type') || 'text') : '').trim() || null;
                elements.push({{
                    refId,
                    tag: el.tagName.toLowerCase(),
                    role,
                    text,
                    placeholder,
                    href,
                    inputType,
                    disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true')
                }});
            }}
            const bodyText = ((document.body && document.body.innerText) || '').replace(/\s+/g, ' ').trim();
            return {{
                url: String(location.href || ''),
                title: String(document.title || ''),
                elements,
                textSummary: bodyText.slice(0, MAX_CHARS)
            }};
        }})()"#
    );

    let val = session.evaluate_json(&js).await?;
    let url = val
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let title = val
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let text_summary = val
        .get("textSummary")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let elements: Vec<BrowserElementRef> = val
        .get("elements")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    let formatted_index = format_snapshot_index(&elements);

    Ok(BrowserSnapshotResult {
        session_id,
        url,
        title,
        elements,
        text_summary,
        formatted_index,
    })
}

fn build_target_lookup_js(target: &str) -> AppResult<String> {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("目标元素引用或选择器不能为空".into()));
    }
    let selector = match parse_claw_element_ref(trimmed) {
        Some(ref_id) => format!("[data-claw-ref=\"{ref_id}\"]"),
        None => trimmed.to_string(),
    };
    serde_json::to_string(&selector)
        .map_err(|e| AppError::InvalidInput(format!("序列化选择器失败: {e}")))
}

#[tauri::command]
pub async fn browser_click(input: BrowserClickInput) -> AppResult<BrowserActionResult> {
    let session_id = resolve_session_id(input.session_id.as_deref());
    let selector_json = build_target_lookup_js(&input.target)?;
    let wait_ms = input.wait_ms.unwrap_or(350).clamp(50, 10_000);

    let mut sessions = session_map().lock().await;
    let session = sessions
        .get_mut(&session_id)
        .ok_or_else(|| AppError::NotFound("当前无活动浏览器会话，请先调用 browser_navigate".into()))?;

    let js = format!(
        r#"(() => {{
            const sel = {selector_json};
            const el = document.querySelector(sel);
            if (!el) return {{ ok: false, message: '未找到目标元素: ' + sel }};
            el.scrollIntoView({{ block: 'center', inline: 'center', behavior: 'instant' }});
            el.focus && el.focus();
            el.click();
            return {{ ok: true, message: '已点击 ' + (el.tagName || '').toLowerCase() + ' (' + sel + ')' }};
        }})()"#
    );

    let res = session.evaluate_json(&js).await?;
    let ok = res.get("ok").and_then(Value::as_bool).unwrap_or(false);
    let message = res
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    if ok {
        tokio::time::sleep(Duration::from_millis(wait_ms)).await;
    }
    let (url, title) = session.current_page_meta().await;
    Ok(BrowserActionResult {
        session_id,
        ok,
        url,
        title,
        message,
    })
}

#[tauri::command]
pub async fn browser_type(input: BrowserTypeInput) -> AppResult<BrowserActionResult> {
    let session_id = resolve_session_id(input.session_id.as_deref());
    let selector_json = build_target_lookup_js(&input.target)?;
    let text_json = serde_json::to_string(&input.text)?;
    let clear = input.clear.unwrap_or(true);
    let submit = input.submit.unwrap_or(false);
    let wait_ms = input.wait_ms.unwrap_or(250).clamp(50, 10_000);

    let mut sessions = session_map().lock().await;
    let session = sessions
        .get_mut(&session_id)
        .ok_or_else(|| AppError::NotFound("当前无活动浏览器会话，请先调用 browser_navigate".into()))?;

    let js = format!(
        r#"(() => {{
            const sel = {selector_json};
            const text = {text_json};
            const clear = {clear};
            const submit = {submit};
            const el = document.querySelector(sel);
            if (!el) return {{ ok: false, message: '未找到输入元素: ' + sel }};
            el.scrollIntoView({{ block: 'center', inline: 'center', behavior: 'instant' }});
            el.focus && el.focus();
            if (el.isContentEditable) {{
                el.textContent = clear ? text : (el.textContent || '') + text;
                el.dispatchEvent(new Event('input', {{ bubbles: true }}));
            }} else {{
                const nextVal = clear ? text : String(el.value || '') + text;
                const proto = el.tagName === 'TEXTAREA'
                    ? window.HTMLTextAreaElement.prototype
                    : window.HTMLInputElement.prototype;
                const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
                if (setter) {{
                    setter.call(el, nextVal);
                }} else {{
                    el.value = nextVal;
                }}
                el.dispatchEvent(new Event('input', {{ bubbles: true }}));
                el.dispatchEvent(new Event('change', {{ bubbles: true }}));
            }}
            if (submit) {{
                el.dispatchEvent(new KeyboardEvent('keydown', {{ key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }}));
                el.dispatchEvent(new KeyboardEvent('keyup', {{ key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }}));
                if (el.form && typeof el.form.requestSubmit === 'function') {{
                    el.form.requestSubmit();
                }}
            }}
            return {{ ok: true, message: '已输入文本到 ' + sel }};
        }})()"#
    );

    let res = session.evaluate_json(&js).await?;
    let ok = res.get("ok").and_then(Value::as_bool).unwrap_or(false);
    let message = res
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    if ok {
        tokio::time::sleep(Duration::from_millis(wait_ms)).await;
    }
    let (url, title) = session.current_page_meta().await;
    Ok(BrowserActionResult {
        session_id,
        ok,
        url,
        title,
        message,
    })
}

#[tauri::command]
pub async fn browser_scroll(input: BrowserScrollInput) -> AppResult<BrowserActionResult> {
    let session_id = resolve_session_id(input.session_id.as_deref());
    let direction = input.direction.trim().to_ascii_lowercase();
    let amount = input.amount.unwrap_or(600).clamp(50, 5000);

    let scroll_expr = match direction.as_str() {
        "up" => format!("window.scrollBy(0, -{amount});"),
        "top" => "window.scrollTo(0, 0);".to_string(),
        "bottom" => "window.scrollTo(0, document.documentElement.scrollHeight);".to_string(),
        _ => format!("window.scrollBy(0, {amount});"),
    };

    let mut sessions = session_map().lock().await;
    let session = sessions
        .get_mut(&session_id)
        .ok_or_else(|| AppError::NotFound("当前无活动浏览器会话，请先调用 browser_navigate".into()))?;

    let js = format!(
        r#"(() => {{
            {scroll_expr}
            return {{
                ok: true,
                message: 'scrollY=' + Math.round(window.scrollY) + '/' + Math.round(document.documentElement.scrollHeight)
            }};
        }})()"#
    );

    let res = session.evaluate_json(&js).await?;
    let ok = res.get("ok").and_then(Value::as_bool).unwrap_or(true);
    let message = res
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("已滚动页面")
        .to_string();

    let (url, title) = session.current_page_meta().await;
    Ok(BrowserActionResult {
        session_id,
        ok,
        url,
        title,
        message,
    })
}

#[tauri::command]
pub async fn browser_screenshot(
    app: AppHandle,
    input: Option<BrowserScreenshotInput>,
) -> AppResult<BrowserScreenshotResult> {
    let opts = input.unwrap_or_default();
    let session_id = resolve_session_id(opts.session_id.as_deref());
    let full_page = opts.full_page.unwrap_or(false);

    let mut sessions = session_map().lock().await;
    let session = sessions
        .get_mut(&session_id)
        .ok_or_else(|| AppError::NotFound("当前无活动浏览器会话，请先调用 browser_navigate".into()))?;

    let cap = session
        .cdp_call(
            "Page.captureScreenshot",
            json!({
                "format": "png",
                "captureBeyondViewport": full_page,
            }),
        )
        .await?;

    let base64_png = cap
        .get("data")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::Other("CDP 未返回截图数据".into()))?
        .to_string();

    let (url, title) = session.current_page_meta().await;
    let result = BrowserScreenshotResult {
        session_id,
        url,
        title,
        headless: session.headless,
        data_url: format!("data:image/png;base64,{base64_png}"),
        base64_png,
        timestamp_ms: Utc::now().timestamp_millis(),
    };

    let _ = app.emit(BROWSER_SCREENSHOT_EVENT, &result);
    Ok(result)
}

#[tauri::command]
pub async fn browser_extract(
    input: Option<BrowserExtractInput>,
) -> AppResult<BrowserExtractResult> {
    let opts = input.unwrap_or_default();
    let session_id = resolve_session_id(opts.session_id.as_deref());
    let max_chars = opts
        .max_chars
        .unwrap_or(DEFAULT_EXTRACT_MAX_CHARS)
        .clamp(500, 100_000);
    let selector_json = match opts.selector.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(sel) => serde_json::to_string(sel)?,
        None => "null".to_string(),
    };

    let mut sessions = session_map().lock().await;
    let session = sessions
        .get_mut(&session_id)
        .ok_or_else(|| AppError::NotFound("当前无活动浏览器会话，请先调用 browser_navigate".into()))?;

    let js = format!(
        r#"(() => {{
            const sel = {selector_json};
            const root = sel
                ? document.querySelector(sel)
                : (document.querySelector('main') || document.querySelector('article') || document.body);
            const raw = root ? String(root.innerText || root.textContent || '') : '';
            const cleaned = raw.replace(/\n{{3,}}/g, '\n\n').trim();
            return {{
                url: String(location.href || ''),
                title: String(document.title || ''),
                text: cleaned
            }};
        }})()"#
    );

    let val = session.evaluate_json(&js).await?;
    let url = val
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let title = val
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let full_text = val
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("");

    let mut chars = full_text.chars();
    let bounded: String = chars.by_ref().take(max_chars).collect();
    let truncated = chars.next().is_some();

    Ok(BrowserExtractResult {
        session_id,
        url,
        title,
        text: bounded,
        truncated,
    })
}

#[tauri::command]
pub async fn browser_close(input: Option<BrowserSessionInput>) -> AppResult<bool> {
    let opts = input.unwrap_or_default();
    let raw_id = opts.session_id.as_deref().map(str::trim).unwrap_or("");
    if raw_id == "*" {
        let had_any = {
            let mut sessions = session_map().lock().await;
            let had = !sessions.is_empty();
            sessions.clear();
            had
        };
        cleanup_all_browser_sessions();
        return Ok(had_any);
    }

    let session_id = resolve_session_id(opts.session_id.as_deref());
    let removed_session = {
        let mut sessions = session_map().lock().await;
        sessions.remove(&session_id).is_some()
    };
    let removed_proc = terminate_managed_process(&session_id);
    Ok(removed_session || removed_proc)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_browser_urls_and_enforces_ssrf_and_localhost_toggle() {
        // Public URLs allowed regardless of allow_localhost
        assert!(validate_browser_url_lexical("https://example.com/docs", false).is_ok());
        assert!(validate_browser_url_lexical("http://example.com", true).is_ok());

        // Dangerous schemes always blocked even with allow_localhost = true
        assert!(validate_browser_url_lexical("file:///etc/passwd", true).is_err());
        assert!(validate_browser_url_lexical("javascript:alert(1)", true).is_err());
        assert!(validate_browser_url_lexical("data:text/html,<h1>hi</h1>", true).is_err());
        assert!(validate_browser_url_lexical("chrome://settings", true).is_err());

        // Cloud metadata & private LAN IPs always blocked even with allow_localhost = true
        assert!(validate_browser_url_lexical("http://169.254.169.254/latest/meta-data/", true).is_err());
        assert!(validate_browser_url_lexical("http://metadata.google.internal/computeMetadata/v1/", true).is_err());
        assert!(validate_browser_url_lexical("http://10.0.0.1/admin", true).is_err());
        assert!(validate_browser_url_lexical("http://192.168.1.10/", true).is_err());
        assert!(validate_browser_url_lexical("http://172.16.0.5/", true).is_err());

        // Localhost strictly gated by allow_localhost flag
        assert!(validate_browser_url_lexical("http://localhost:3000", false).is_err());
        assert!(validate_browser_url_lexical("http://127.0.0.1:5173", false).is_err());
        assert!(validate_browser_url_lexical("http://[::1]:8080", false).is_err());

        assert!(validate_browser_url_lexical("http://localhost:3000", true).is_ok());
        assert!(validate_browser_url_lexical("http://127.0.0.1:5173", true).is_ok());
        assert!(validate_browser_url_lexical("http://[::1]:8080", true).is_ok());
    }

    #[test]
    fn builds_isolated_cdp_launch_args_for_headless_and_visible_modes() {
        let dir = Path::new("/tmp/claw-cdp-test-profile");
        let headless_args = build_browser_launch_args(9222, dir, true);
        assert!(headless_args.contains(&"--remote-debugging-port=9222".to_string()));
        assert!(headless_args.contains(&"--remote-debugging-address=127.0.0.1".to_string()));
        assert!(headless_args.contains(&"--user-data-dir=/tmp/claw-cdp-test-profile".to_string()));
        assert!(headless_args.contains(&"--headless=new".to_string()));

        let visible_args = build_browser_launch_args(9333, dir, false);
        assert!(visible_args.contains(&"--remote-debugging-port=9333".to_string()));
        assert!(!visible_args.contains(&"--headless=new".to_string()));
    }

    #[test]
    fn detects_custom_browser_path_and_infers_browser_name() {
        let dir = tempfile::tempdir().unwrap();
        let fake_edge = dir.path().join("msedge");
        std::fs::write(&fake_edge, b"bin").unwrap();

        let info = detect_browser_runtime_inner(Some(&fake_edge.to_string_lossy()));
        assert!(info.available);
        assert_eq!(info.browser_name.as_deref(), Some("Microsoft Edge"));
        assert_eq!(info.source, "custom");

        let missing = detect_browser_runtime_inner(Some("/nonexistent/path/to/chrome"));
        assert!(!missing.available);
        assert_eq!(missing.source, "custom");

        assert_eq!(
            infer_browser_name_from_path(Path::new("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")),
            "Google Chrome"
        );
        assert_eq!(
            infer_browser_name_from_path(Path::new("/usr/bin/chromium")),
            "Chromium"
        );
    }

    #[test]
    fn parses_element_refs_and_formats_compact_snapshot_index() {
        assert_eq!(parse_claw_element_ref("e1"), Some("e1".to_string()));
        assert_eq!(parse_claw_element_ref("[e24]"), Some("e24".to_string()));
        assert_eq!(parse_claw_element_ref(" E7 "), Some("e7".to_string()));
        assert_eq!(parse_claw_element_ref("button.submit"), None);
        assert_eq!(parse_claw_element_ref("#email"), None);

        let elements = [
            BrowserElementRef {
                ref_id: "e1".to_string(),
                tag: "button".to_string(),
                role: None,
                text: "搜索".to_string(),
                placeholder: None,
                href: None,
                input_type: None,
                disabled: false,
            },
            BrowserElementRef {
                ref_id: "e2".to_string(),
                tag: "input".to_string(),
                role: None,
                text: String::new(),
                placeholder: Some("输入关键词".to_string()),
                href: None,
                input_type: Some("search".to_string()),
                disabled: false,
            },
            BrowserElementRef {
                ref_id: "e3".to_string(),
                tag: "a".to_string(),
                role: None,
                text: "文档".to_string(),
                placeholder: None,
                href: Some("https://example.com/docs".to_string()),
                input_type: None,
                disabled: true,
            },
        ];

        let formatted = format_snapshot_index(&elements);
        assert!(formatted.contains("[e1] button \"搜索\""));
        assert!(formatted.contains("[e2] input[search] \"输入关键词\""));
        assert!(formatted.contains("[e3] a \"文档\" -> https://example.com/docs [disabled]"));
    }
}
