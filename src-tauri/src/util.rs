use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};

use regex::{Captures, Regex};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

/// 增量 UTF-8 流式解码器：保留末尾未完整的多字节 UTF-8 序列到下一个 chunk，
/// 彻底消除中文 / Emoji 跨网络包或 pipe 块边界产生 `\u{FFFD}` 乱码。
#[derive(Default, Debug)]
pub struct Utf8StreamDecoder {
    pending: Vec<u8>,
}

impl Utf8StreamDecoder {
    pub fn new() -> Self {
        Self {
            pending: Vec::new(),
        }
    }

    pub fn push(&mut self, bytes: &[u8]) -> String {
        if bytes.is_empty() {
            return String::new();
        }
        self.pending.extend_from_slice(bytes);
        let mut out = String::new();

        loop {
            match std::str::from_utf8(&self.pending) {
                Ok(valid) => {
                    out.push_str(valid);
                    self.pending.clear();
                    break;
                }
                Err(err) => {
                    let valid_up_to = err.valid_up_to();
                    if valid_up_to > 0 {
                        // SAFETY: valid_up_to is guaranteed to be a valid UTF-8 boundary.
                        let prefix = std::str::from_utf8(&self.pending[..valid_up_to])
                            .unwrap_or_default();
                        out.push_str(prefix);
                    }
                    match err.error_len() {
                        Some(invalid_len) => {
                            out.push('\u{FFFD}');
                            self.pending.drain(..valid_up_to + invalid_len);
                        }
                        None => {
                            // Trailing incomplete multi-byte sequence: keep for next chunk.
                            if valid_up_to > 0 {
                                self.pending.drain(..valid_up_to);
                            }
                            break;
                        }
                    }
                }
            }
        }

        out
    }

    pub fn finish(&mut self) -> String {
        if self.pending.is_empty() {
            return String::new();
        }
        let tail = String::from_utf8_lossy(&self.pending).into_owned();
        self.pending.clear();
        tail
    }
}

/// 纯 Rust RFC 4648 标准 Base64 编码器。
pub fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    if input.is_empty() {
        return String::new();
    }
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let mut chunks = input.chunks_exact(3);
    for chunk in &mut chunks {
        let n = ((chunk[0] as u32) << 16) | ((chunk[1] as u32) << 8) | (chunk[2] as u32);
        out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
        out.push(TABLE[((n >> 6) & 0x3F) as usize] as char);
        out.push(TABLE[(n & 0x3F) as usize] as char);
    }
    let rem = chunks.remainder();
    match rem.len() {
        1 => {
            let n = (rem[0] as u32) << 16;
            out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
            out.push('=');
            out.push('=');
        }
        2 => {
            let n = ((rem[0] as u32) << 16) | ((rem[1] as u32) << 8);
            out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
            out.push(TABLE[((n >> 6) & 0x3F) as usize] as char);
            out.push('=');
        }
        _ => {}
    }
    out
}

/// 纯 Rust RFC 4648 标准 Base64 解码器（自动忽略空白字符，支持带或不带 `=` 填充）。
pub fn decode_base64(input: &str) -> AppResult<Vec<u8>> {
    fn val(b: u8) -> Option<u8> {
        match b {
            b'A'..=b'Z' => Some(b - b'A'),
            b'a'..=b'z' => Some(b - b'a' + 26),
            b'0'..=b'9' => Some(b - b'0' + 52),
            b'+' | b'-' => Some(62),
            b'/' | b'_' => Some(63),
            _ => None,
        }
    }

    let cleaned: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if cleaned.is_empty() {
        return Ok(Vec::new());
    }

    let mut out = Vec::with_capacity((cleaned.len() / 4) * 3);
    let mut i = 0;
    while i < cleaned.len() {
        let rem = cleaned.len() - i;
        if rem == 1 {
            return Err(AppError::InvalidInput("无效的 Base64 编码长度".into()));
        }
        let b0 = val(cleaned[i])
            .ok_or_else(|| AppError::InvalidInput("Base64 包含非法字符".into()))?;
        let b1 = val(cleaned[i + 1])
            .ok_or_else(|| AppError::InvalidInput("Base64 包含非法字符".into()))?;
        out.push((b0 << 2) | (b1 >> 4));

        if rem == 2 {
            break;
        }
        if cleaned[i + 2] == b'=' {
            if rem == 4 && cleaned[i + 3] == b'=' && i + 4 == cleaned.len() {
                break;
            }
            return Err(AppError::InvalidInput("Base64 填充符位置非法".into()));
        }
        let b2 = val(cleaned[i + 2])
            .ok_or_else(|| AppError::InvalidInput("Base64 包含非法字符".into()))?;
        out.push(((b1 & 0x0F) << 4) | (b2 >> 2));

        if rem == 3 {
            break;
        }
        if cleaned[i + 3] == b'=' {
            if i + 4 == cleaned.len() {
                break;
            }
            return Err(AppError::InvalidInput("Base64 填充符位置非法".into()));
        }
        let b3 = val(cleaned[i + 3])
            .ok_or_else(|| AppError::InvalidInput("Base64 包含非法字符".into()))?;
        out.push(((b2 & 0x03) << 6) | b3);
        i += 4;
    }

    Ok(out)
}

pub const DEFAULT_NO_PROXY: &str = "localhost,127.0.0.1,korealu.top";

fn default_no_proxy() -> String {
    DEFAULT_NO_PROXY.to_string()
}

/// 全局网络代理模式：跟随系统 / 自定义代理 / 直连。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum NetworkProxyMode {
    #[default]
    System,
    Custom,
    Direct,
}

/// 全局网络代理配置（前后端通过 camelCase JSON 同步）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NetworkProxyConfig {
    #[serde(default)]
    pub mode: NetworkProxyMode,
    #[serde(default)]
    pub custom_url: String,
    #[serde(default = "default_no_proxy")]
    pub no_proxy: String,
}

impl Default for NetworkProxyConfig {
    fn default() -> Self {
        Self {
            mode: NetworkProxyMode::System,
            custom_url: String::new(),
            no_proxy: default_no_proxy(),
        }
    }
}

static NETWORK_PROXY_CONFIG: OnceLock<RwLock<NetworkProxyConfig>> = OnceLock::new();

fn proxy_config_lock() -> &'static RwLock<NetworkProxyConfig> {
    NETWORK_PROXY_CONFIG.get_or_init(|| RwLock::new(NetworkProxyConfig::default()))
}

/// 校验并归一化自定义代理地址（离线 reqwest 仅原生支持 http:// 与 https://）。
pub fn normalize_custom_proxy_url(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(AppError::InvalidInput("代理地址包含非法控制字符".into()));
    }

    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("http://{trimmed}")
    };

    let parsed = reqwest::Url::parse(&with_scheme)
        .map_err(|e| AppError::InvalidInput(format!("无效的代理地址: {e}")))?;

    match parsed.scheme() {
        "http" | "https" => {
            if parsed.host_str().is_none() {
                return Err(AppError::InvalidInput("代理地址缺少有效主机名".into()));
            }
            Ok(parsed.to_string().trim_end_matches('/').to_string())
        }
        "socks5" | "socks5h" | "socks4" | "socks4a" => Err(AppError::InvalidInput(
            "当前构建仅原生支持 http:// 与 https:// 代理。请在 Clash / Surge / V2Ray 等客户端开启 HTTP 混合端口（如 http://127.0.0.1:7897），或切换为「跟随系统代理」模式。".into(),
        )),
        other => Err(AppError::InvalidInput(format!(
            "不支持的代理协议 {other}://（仅支持 http:// 或 https://）"
        ))),
    }
}

/// 读取当前进程内生效的全局网络代理配置。
pub fn get_global_network_proxy_config() -> NetworkProxyConfig {
    proxy_config_lock()
        .read()
        .map(|guard| guard.clone())
        .unwrap_or_default()
}

/// 校验并更新全局网络代理配置。
pub fn set_global_network_proxy_config(
    config: NetworkProxyConfig,
) -> AppResult<NetworkProxyConfig> {
    let normalized_url = if config.mode == NetworkProxyMode::Custom {
        normalize_custom_proxy_url(&config.custom_url)?
    } else if config.custom_url.trim().is_empty() {
        String::new()
    } else {
        // 非 custom 模式也保留用户输入，但去掉首尾空白
        config.custom_url.trim().to_string()
    };

    let normalized = NetworkProxyConfig {
        mode: config.mode,
        custom_url: normalized_url,
        no_proxy: config.no_proxy.trim().to_string(),
    };

    if let Ok(mut guard) = proxy_config_lock().write() {
        *guard = normalized.clone();
    }
    Ok(normalized)
}

/// 对代理 URL 中的 Basic Auth 凭据脱敏（如 `http://user:pass@host:7890` -> `http://***@host:7890`）。
pub fn redact_proxy_url_credentials(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let Ok(mut parsed) = reqwest::Url::parse(trimmed) else {
        return trimmed.to_string();
    };
    let has_creds = !parsed.username().is_empty() || parsed.password().is_some();
    if has_creds {
        let _ = parsed.set_username("***");
        let _ = parsed.set_password(None);
    }
    parsed.to_string().trim_end_matches('/').to_string()
}

fn build_system_no_proxy(extra_no_proxy: &str) -> Option<reqwest::NoProxy> {
    let mut parts: Vec<String> = vec![
        "localhost".to_string(),
        "127.0.0.1".to_string(),
        "::1".to_string(),
    ];
    for key in ["NO_PROXY", "no_proxy"] {
        if let Ok(val) = std::env::var(key) {
            for item in val.split(',') {
                let t = item.trim();
                if !t.is_empty() && !parts.iter().any(|p| p.eq_ignore_ascii_case(t)) {
                    parts.push(t.to_string());
                }
            }
        }
    }
    for item in extra_no_proxy.split(',') {
        let t = item.trim();
        if !t.is_empty() && !parts.iter().any(|p| p.eq_ignore_ascii_case(t)) {
            parts.push(t.to_string());
        }
    }
    let merged = parts.join(",");
    reqwest::NoProxy::from_string(&merged).or_else(reqwest::NoProxy::from_env)
}

/// 解析某份代理配置在当前系统下实际会采用的代理 URL（未脱敏，供内部构建使用）。
pub fn resolve_effective_proxy_url(config: &NetworkProxyConfig) -> Option<String> {
    match config.mode {
        NetworkProxyMode::Direct => None,
        NetworkProxyMode::Custom => normalize_custom_proxy_url(&config.custom_url)
            .ok()
            .filter(|url| !url.is_empty()),
        NetworkProxyMode::System => crate::commands::desktop::detect_system_proxy(),
    }
}

/// 判断某份代理配置在当前构建下是否真正启用了 HTTP/HTTPS 代理（用于区分直连与经代理的 `remote_addr` 语义）。
pub fn is_http_proxy_applied(config: &NetworkProxyConfig) -> bool {
    resolve_effective_proxy_url(config)
        .map(|u| u.starts_with("http://") || u.starts_with("https://"))
        .unwrap_or(false)
}

/// 将指定代理配置应用到 `reqwest::ClientBuilder`。
pub fn apply_proxy_config(
    builder: reqwest::ClientBuilder,
    config: &NetworkProxyConfig,
) -> reqwest::ClientBuilder {
    match config.mode {
        NetworkProxyMode::Direct => builder.no_proxy(),
        NetworkProxyMode::Custom => {
            let Ok(url) = normalize_custom_proxy_url(&config.custom_url) else {
                log::warn!("invalid custom proxy url ignored; falling back to direct");
                return builder.no_proxy();
            };
            if url.is_empty() {
                return builder.no_proxy();
            }
            match reqwest::Proxy::all(&url) {
                Ok(mut proxy) => {
                    let no_proxy_str = config.no_proxy.trim();
                    if !no_proxy_str.is_empty() {
                        proxy = proxy.no_proxy(reqwest::NoProxy::from_string(no_proxy_str));
                    }
                    builder.proxy(proxy)
                }
                Err(err) => {
                    log::warn!("failed to construct custom reqwest proxy: {err}");
                    builder.no_proxy()
                }
            }
        }
        NetworkProxyMode::System => {
            let Some(sys_url) = crate::commands::desktop::detect_system_proxy() else {
                return builder;
            };
            // 离线构建未启用 reqwest socks feature 时，遇到纯 socks5 系统代理优雅回退
            if !sys_url.starts_with("http://") && !sys_url.starts_with("https://") {
                log::warn!(
                    "detected non-HTTP system proxy ({}); skipping direct reqwest proxy override",
                    redact_proxy_url_credentials(&sys_url)
                );
                return builder;
            }
            match reqwest::Proxy::all(&sys_url) {
                Ok(proxy) => {
                    let no_proxy = build_system_no_proxy(&config.no_proxy);
                    builder.proxy(proxy.no_proxy(no_proxy))
                }
                Err(err) => {
                    log::warn!("failed to apply detected system proxy: {err}");
                    builder
                }
            }
        }
    }
}

/// 将全局已配置的网络代理策略统一应用到 `reqwest::ClientBuilder`。
pub fn apply_configured_proxy(builder: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
    let config = get_global_network_proxy_config();
    apply_proxy_config(builder, &config)
}

struct SecretRedactionPatterns {
    url_basic_auth: Regex,
    bearer_token: Regex,
    sk_key: Regex,
    aws_access_key: Regex,
    kv_secret: Regex,
}

fn secret_redaction_patterns() -> &'static SecretRedactionPatterns {
    static PATTERNS: OnceLock<SecretRedactionPatterns> = OnceLock::new();
    PATTERNS.get_or_init(|| SecretRedactionPatterns {
        url_basic_auth: Regex::new(
            r#"(?i)\b((?:https?|socks5h?|socks4|webdavs?)://)([^:@/\s"'\\]+):([^@/\s"'\\]+)@"#,
        )
        .expect("valid url_basic_auth regex"),
        bearer_token: Regex::new(r#"(?i)(\bBearer\s+)([^\s"',}\]\\]{4,})"#)
            .expect("valid bearer_token regex"),
        sk_key: Regex::new(r#"\bsk-[A-Za-z0-9_-]{8,}\b"#).expect("valid sk_key regex"),
        aws_access_key: Regex::new(r#"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"#)
            .expect("valid aws_access_key regex"),
        kv_secret: Regex::new(
            r#"(?i)((?:\bx-api-key|\bapi[_-]?key|\bpassword|\bpasswd|\bsecret|\baccess[_-]?token|\brefresh[_-]?token|\bauth[_-]?token|\btoken|\bpassphrase)\s*(?:\\?["'])?\s*[:=]\s*(?:\\?["'])?)([^\s"',}\]\\]{4,})"#,
        )
        .expect("valid kv_secret regex"),
    })
}

fn is_already_redacted_or_literal(val: &str) -> bool {
    let trimmed = val.trim();
    if trimmed.is_empty()
        || trimmed.starts_with("[REDACTED")
        || trimmed == "[secret]"
        || trimmed == "***"
    {
        return true;
    }
    matches!(
        trimmed.to_ascii_lowercase().as_str(),
        "true" | "false" | "null" | "none" | "undefined"
    ) || trimmed.chars().all(|c| c.is_ascii_digit())
}

/// 对诊断包/日志全文执行多层敏感凭据脱敏，返回 `(脱敏后文本, 脱敏条目数)`，且保持 JSON 合法。
pub fn redact_secrets_in_text(input: &str) -> (String, usize) {
    let patterns = secret_redaction_patterns();
    let mut count = 0usize;

    let step1 = patterns
        .url_basic_auth
        .replace_all(input, |caps: &Captures| {
            let user = &caps[2];
            let pass = &caps[3];
            if user == "***" || pass == "[REDACTED]" || user == "[REDACTED]" {
                return caps[0].to_string();
            }
            count += 1;
            format!("{}[REDACTED]:[REDACTED]@", &caps[1])
        })
        .into_owned();

    let step2 = patterns
        .bearer_token
        .replace_all(&step1, |caps: &Captures| {
            let val = &caps[2];
            if is_already_redacted_or_literal(val) {
                return caps[0].to_string();
            }
            count += 1;
            format!("{}[REDACTED]", &caps[1])
        })
        .into_owned();

    let step3 = patterns
        .sk_key
        .replace_all(&step2, |_caps: &Captures| {
            count += 1;
            "[REDACTED_KEY]".to_string()
        })
        .into_owned();

    let step4 = patterns
        .aws_access_key
        .replace_all(&step3, |_caps: &Captures| {
            count += 1;
            "[REDACTED_KEY]".to_string()
        })
        .into_owned();

    let step5 = patterns
        .kv_secret
        .replace_all(&step4, |caps: &Captures| {
            let val = &caps[2];
            if is_already_redacted_or_literal(val) {
                return caps[0].to_string();
            }
            count += 1;
            format!("{}[REDACTED]", &caps[1])
        })
        .into_owned();

    (step5, count)
}

/// 统一规范化 OpenAI / 自定义代理 API Key（去除首尾空白、`Authorization:`、`Bearer ` 与引号）。
pub fn normalize_openai_api_key(raw: &str) -> String {
    let mut value = raw.trim();
    if let Some(rest) = value
        .strip_prefix("Authorization:")
        .or_else(|| value.strip_prefix("authorization:"))
    {
        value = rest.trim();
    }
    if value.len() >= 2
        && ((value.starts_with('"') && value.ends_with('"'))
            || (value.starts_with('\'') && value.ends_with('\'')))
    {
        value = &value[1..value.len() - 1];
    }
    if value.len() >= 7 && value[..7].eq_ignore_ascii_case("bearer ") {
        value = value[7..].trim();
    }
    value.to_string()
}

/// 从错误文本中脱敏 API Key（同时替换原始值与规范化后的值）。
pub fn sanitize_secret(message: &str, api_key: &str) -> String {
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        return message.to_string();
    }
    let mut out = message.replace(trimmed, "[secret]");
    let normalized = normalize_openai_api_key(trimmed);
    if !normalized.is_empty() && normalized != trimmed {
        out = out.replace(&normalized, "[secret]");
    }
    out
}

/// 构建增强后的 PATH（主要面向 macOS/Unix Finder 脱离终端启动 `.app` 的场景），
/// 合并当前 PATH + Homebrew / Cargo / Volta / Local / NVM / Bun / pnpm / pyenv 等工具链目录。
pub fn enriched_path() -> String {
    let current = std::env::var("PATH").ok();
    let home = dirs::home_dir();
    build_enriched_path(current.as_deref(), home.as_deref())
}

pub fn build_enriched_path(current_path: Option<&str>, home_dir: Option<&Path>) -> String {
    #[cfg(windows)]
    let sep = ";";
    #[cfg(not(windows))]
    let sep = ":";

    let mut seen = HashSet::new();
    let mut entries: Vec<String> = Vec::new();

    let mut push_unique = |dir: String| {
        let trimmed = dir.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
            entries.push(trimmed.to_string());
        }
    };

    if let Some(cur) = current_path {
        for part in cur.split(sep) {
            push_unique(part.to_string());
        }
    }

    #[cfg(not(windows))]
    {
        for static_dir in [
            "/opt/homebrew/bin",
            "/opt/homebrew/sbin",
            "/usr/local/bin",
            "/usr/local/sbin",
        ] {
            push_unique(static_dir.to_string());
        }

        if let Some(home) = home_dir {
            for rel in [
                ".cargo/bin",
                ".volta/bin",
                ".local/bin",
                ".bun/bin",
                ".deno/bin",
                ".fnm/current/bin",
                ".pyenv/shims",
                ".asdf/shims",
                ".pnpm",
                "Library/pnpm",
            ] {
                push_unique(home.join(rel).to_string_lossy().to_string());
            }

            // 扫描 ~/.nvm/versions/node/*/bin，按版本号倒序优先较新 Node
            let nvm_root = home.join(".nvm").join("versions").join("node");
            if let Ok(read_dir) = std::fs::read_dir(&nvm_root) {
                let mut versions: Vec<PathBuf> = read_dir
                    .flatten()
                    .map(|entry| entry.path().join("bin"))
                    .filter(|bin_dir| bin_dir.is_dir())
                    .collect();
                versions.sort();
                versions.reverse();
                for bin_dir in versions {
                    push_unique(bin_dir.to_string_lossy().to_string());
                }
            }
        }

        for sys_dir in ["/usr/bin", "/bin", "/usr/sbin", "/sbin"] {
            push_unique(sys_dir.to_string());
        }
    }

    #[cfg(windows)]
    {
        if let Some(home) = home_dir {
            for rel in [
                ".cargo\\bin",
                ".volta\\bin",
                ".local\\bin",
                "AppData\\Roaming\\npm",
            ] {
                push_unique(home.join(rel).to_string_lossy().to_string());
            }
        }
    }

    entries.join(sep)
}

/// 在 Windows 上为后台子进程附加 `CREATE_NO_WINDOW`（`0x0800_0000`），
/// 防止 `powershell` / `reg` / `git` / `cmd` / MCP stdio 等后台命令弹出闪烁的黑色控制台窗口。
#[cfg(windows)]
pub fn configure_no_window_std(cmd: &mut std::process::Command) -> &mut std::process::Command {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW)
}

#[cfg(not(windows))]
#[allow(dead_code)]
pub fn configure_no_window_std(cmd: &mut std::process::Command) -> &mut std::process::Command {
    cmd
}

/// `tokio::process::Command` 版本的 Windows `CREATE_NO_WINDOW` 静默后台启动辅助函数。
#[cfg(windows)]
pub fn configure_no_window_tokio(
    cmd: &mut tokio::process::Command,
) -> &mut tokio::process::Command {
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW)
}

#[cfg(not(windows))]
#[allow(dead_code)]
pub fn configure_no_window_tokio(
    cmd: &mut tokio::process::Command,
) -> &mut tokio::process::Command {
    cmd
}

/// 检查路径是否命中高危系统敏感目录或用户凭据目录（`/etc`、`/System`、`~/.ssh`、`~/.aws` 等）。
pub fn is_sensitive_system_path(path: &Path) -> bool {
    is_sensitive_system_path_with_home(path, dirs::home_dir().as_deref())
}

/// 对可能尚不存在的路径做尽力规范化：向上找到最近的已存在祖先并 `canonicalize`，
/// 再拼回剩余尾部组件（避免 macOS `/etc -> /private/etc`、`/var -> /private/var` symlink 漏检）。
fn canonicalize_best_effort(path: &Path) -> PathBuf {
    if let Ok(canon) = path.canonicalize() {
        return canon;
    }
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let mut cur = path;
    while let Some(parent) = cur.parent() {
        if let Some(name) = cur.file_name() {
            tail.push(name.to_os_string());
        }
        if parent.exists() {
            let mut base = parent
                .canonicalize()
                .unwrap_or_else(|_| parent.to_path_buf());
            for seg in tail.into_iter().rev() {
                base.push(seg);
            }
            return base;
        }
        cur = parent;
    }
    path.to_path_buf()
}

pub fn is_sensitive_system_path_with_home(path: &Path, home_dir: Option<&Path>) -> bool {
    let canonical = canonicalize_best_effort(path);

    // 裸文件系统根目录（如 `/` 或 `C:\`）
    if canonical.parent().is_none() {
        return true;
    }

    #[cfg(unix)]
    {
        const UNIX_SENSITIVE_ROOTS: &[&str] = &[
            "/etc",
            "/private/etc",
            "/System",
            "/Library/Keychains",
            "/sbin",
            "/usr/sbin",
            "/boot",
            "/proc",
            "/sys",
            "/dev",
            "/root",
            "/var/db",
            "/private/var/db",
            "/var/root",
            "/private/var/root",
        ];
        for blocked in UNIX_SENSITIVE_ROOTS {
            let blocked_path = Path::new(blocked);
            if canonical == blocked_path || canonical.starts_with(blocked_path) {
                return true;
            }
        }
    }

    #[cfg(windows)]
    {
        let lower = canonical.to_string_lossy().to_ascii_lowercase();
        for blocked in [
            "c:\\windows",
            "c:\\program files",
            "c:\\program files (x86)",
            "c:\\programdata",
        ] {
            if lower == blocked || lower.starts_with(&format!("{blocked}\\")) {
                return true;
            }
        }
    }

    if let Some(home) = home_dir {
        let canon_home = home.canonicalize().unwrap_or_else(|_| home.to_path_buf());
        const HOME_SENSITIVE_RELS: &[&str] = &[
            ".ssh",
            ".aws",
            ".gnupg",
            ".kube",
            ".docker",
            ".netrc",
            ".npmrc",
            ".pypirc",
            ".git-credentials",
            ".config/gh",
            "Library/Keychains",
        ];
        for rel in HOME_SENSITIVE_RELS {
            let target = canon_home.join(rel);
            if canonical == target || canonical.starts_with(&target) {
                return true;
            }
        }
    }

    false
}

/// 拒绝过宽的根目录或敏感系统目录作为 `workspace_root`。
pub fn is_safe_workspace_root(path: &Path) -> bool {
    let canonical = match path.canonicalize() {
        Ok(p) if p.is_dir() => p,
        _ => return false,
    };
    if is_sensitive_system_path(&canonical) {
        return false;
    }
    #[cfg(unix)]
    {
        const TOO_BROAD_ROOTS: &[&str] = &[
            "/",
            "/Users",
            "/home",
            "/Volumes",
            "/var",
            "/private",
            "/private/var",
            "/Library",
            "/Applications",
            "/usr",
            "/bin",
            "/opt",
        ];
        if TOO_BROAD_ROOTS
            .iter()
            .any(|broad| canonical == Path::new(broad))
        {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn utf8_stream_decoder_handles_split_cjk_and_emoji_without_replacement_char() {
        let sample = "你好世界🚀Claw 2.0测试🎉";
        let bytes = sample.as_bytes();
        let mut decoder = Utf8StreamDecoder::new();
        let mut reconstructed = String::new();

        // Feed 1 byte at a time to stress every multi-byte boundary
        for b in bytes {
            reconstructed.push_str(&decoder.push(&[*b]));
        }
        reconstructed.push_str(&decoder.finish());

        assert_eq!(reconstructed, sample);
        assert!(!reconstructed.contains('\u{FFFD}'));
    }

    #[test]
    fn utf8_stream_decoder_replaces_genuinely_invalid_bytes_and_recovers() {
        let mut decoder = Utf8StreamDecoder::new();
        let mut out = decoder.push(&[0xE4, 0xBD, 0xA0, 0xFF, 0xE5]);
        out.push_str(&decoder.push(&[0xA5, 0xBD]));
        out.push_str(&decoder.finish());
        assert_eq!(out, "你\u{FFFD}好");
    }

    #[test]
    fn encode_base64_matches_rfc4648_vectors() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"hello"), "aGVsbG8=");
    }

    #[test]
    fn decode_base64_round_trips_and_rejects_malformed() {
        for raw in [b"".as_slice(), b"f", b"fo", b"foo", b"hello", b"\x00\xff\x10\xab\xcd"] {
            let enc = encode_base64(raw);
            assert_eq!(decode_base64(&enc).unwrap(), raw);
        }
        assert_eq!(decode_base64(" aGVs \n bG8= ").unwrap(), b"hello");
        assert!(decode_base64("a").is_err());
        assert!(decode_base64("!!!!").is_err());
    }

    #[test]
    fn network_proxy_normalization_redaction_and_client_build() {
        assert_eq!(
            normalize_custom_proxy_url("127.0.0.1:7897").unwrap(),
            "http://127.0.0.1:7897"
        );
        assert_eq!(
            normalize_custom_proxy_url("https://proxy.example.com:8443/").unwrap(),
            "https://proxy.example.com:8443"
        );
        assert_eq!(normalize_custom_proxy_url("  ").unwrap(), "");
        assert!(normalize_custom_proxy_url("socks5://127.0.0.1:1080").is_err());
        assert!(normalize_custom_proxy_url("ftp://127.0.0.1:21").is_err());

        assert_eq!(
            redact_proxy_url_credentials("http://alice:supersecret@127.0.0.1:7897"),
            "http://***@127.0.0.1:7897"
        );
        assert_eq!(
            redact_proxy_url_credentials("http://127.0.0.1:7897"),
            "http://127.0.0.1:7897"
        );

        let direct = NetworkProxyConfig {
            mode: NetworkProxyMode::Direct,
            custom_url: String::new(),
            no_proxy: DEFAULT_NO_PROXY.to_string(),
        };
        assert!(apply_proxy_config(reqwest::Client::builder(), &direct).build().is_ok());

        let custom = NetworkProxyConfig {
            mode: NetworkProxyMode::Custom,
            custom_url: "http://127.0.0.1:7897".to_string(),
            no_proxy: "localhost,127.0.0.1".to_string(),
        };
        assert!(apply_proxy_config(reqwest::Client::builder(), &custom).build().is_ok());
    }

    #[test]
    fn redact_secrets_in_text_scrubs_keys_tokens_and_preserves_json() {
        let raw = serde_json::json!({
            "proxy": "http://bob:hunter2@proxy.local:7890",
            "log": "Authorization: Bearer tok_live_987654321 x-api-key: my-super-secret-value sk-ant-api03-abcdefgh12345678",
            "apiKey": "plain_secret_value",
            "ok": true,
            "count": 42
        })
        .to_string();

        let (redacted, count) = redact_secrets_in_text(&raw);
        assert!(count >= 5, "expected >=5 redactions, got {count}");
        assert!(!redacted.contains("hunter2"));
        assert!(!redacted.contains("tok_live_987654321"));
        assert!(!redacted.contains("my-super-secret-value"));
        assert!(!redacted.contains("sk-ant-api03-abcdefgh12345678"));
        assert!(!redacted.contains("plain_secret_value"));
        let parsed: serde_json::Value =
            serde_json::from_str(&redacted).expect("redacted output must stay valid JSON");
        assert_eq!(parsed["ok"], true);
        assert_eq!(parsed["count"], 42);

        // Regression: JSON-escaped inner quotes in log strings must neither corrupt JSON nor leak secrets
        let escaped_json = serde_json::json!({
            "logs": [
                r#"DEBUG header="Authorization: Bearer my_secret_bearer_123""#,
                r#"DEBUG json={"api_key": "non_sk_api_key_99999", "password": "hunter2_pass"}"#,
                r#"DEBUG kv password="super_secret_pw""#,
            ]
        })
        .to_string();
        let (redacted2, count2) = redact_secrets_in_text(&escaped_json);
        assert!(count2 >= 4, "expected >=4 redactions on JSON-escaped logs, got {count2}");
        for leaked in [
            "my_secret_bearer_123",
            "non_sk_api_key_99999",
            "hunter2_pass",
            "super_secret_pw",
        ] {
            assert!(!redacted2.contains(leaked), "leaked secret: {leaked}");
        }
        serde_json::from_str::<serde_json::Value>(&redacted2)
            .expect("JSON-escaped redacted output must remain valid JSON");
    }

    #[test]
    fn sanitize_secret_redacts_raw_and_normalized_keys() {
        assert_eq!(
            sanitize_secret("HTTP 401 with sk-abc123", "Bearer sk-abc123"),
            "HTTP 401 with [secret]"
        );
        assert_eq!(
            sanitize_secret("bad Bearer sk-abc123 token", "Bearer sk-abc123"),
            "bad [secret] token"
        );
    }

    #[test]
    fn build_enriched_path_merges_homebrew_toolchains_and_nvm() {
        let dir = tempdir().unwrap();
        let nvm_v20 = dir.path().join(".nvm/versions/node/v20.11.0/bin");
        let nvm_v22 = dir.path().join(".nvm/versions/node/v22.5.0/bin");
        fs::create_dir_all(&nvm_v20).unwrap();
        fs::create_dir_all(&nvm_v22).unwrap();

        let path = build_enriched_path(Some("/usr/bin:/bin"), Some(dir.path()));
        #[cfg(not(windows))]
        {
            assert!(path.contains("/opt/homebrew/bin"));
            assert!(path.contains("/usr/local/bin"));
            assert!(path.contains(".cargo/bin"));
            assert!(path.contains(".volta/bin"));
            assert!(path.contains(".local/bin"));
            let idx22 = path.find("v22.5.0/bin").unwrap();
            let idx20 = path.find("v20.11.0/bin").unwrap();
            assert!(idx22 < idx20, "newer nvm node should appear first");
        }
    }

    #[test]
    fn sensitive_system_path_blocks_system_and_credential_dirs() {
        let fake_home = tempdir().unwrap();
        let ssh_dir = fake_home.path().join(".ssh");
        let aws_dir = fake_home.path().join(".aws");
        let proj_dir = fake_home.path().join("project");
        fs::create_dir_all(&ssh_dir).unwrap();
        fs::create_dir_all(&aws_dir).unwrap();
        fs::create_dir_all(&proj_dir).unwrap();

        assert!(is_sensitive_system_path_with_home(
            &ssh_dir.join("id_rsa"),
            Some(fake_home.path())
        ));
        assert!(is_sensitive_system_path_with_home(
            &aws_dir.join("credentials"),
            Some(fake_home.path())
        ));
        assert!(!is_sensitive_system_path_with_home(
            &proj_dir.join("main.rs"),
            Some(fake_home.path())
        ));

        #[cfg(unix)]
        {
            assert!(is_sensitive_system_path_with_home(
                Path::new("/"),
                Some(fake_home.path())
            ));
            assert!(is_sensitive_system_path_with_home(
                Path::new("/etc/hosts"),
                Some(fake_home.path())
            ));
            assert!(is_sensitive_system_path_with_home(
                Path::new("/System/Library"),
                Some(fake_home.path())
            ));
            assert!(!is_safe_workspace_root(Path::new("/")));
        }
    }
}
