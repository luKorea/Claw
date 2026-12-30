use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sqlx::SqlitePool;
use uuid::Uuid;

use crate::db;
use crate::error::{AppError, AppResult};
use crate::util::{normalize_openai_api_key, sanitize_secret};

const OPENAI_MEDIA_BASE_URL: &str = "https://api.openai.com/v1";
const MINIMAX_MEDIA_BASE_URL: &str = "https://api.minimax.io/v1";
const MEDIA_USER_AGENT: &str = "claw-client/2.0";
const MEDIA_REQUEST_TIMEOUT_SECS: u64 = 120;

static VIDEO_TASK_BASE_URL_OVERRIDES: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

fn remember_video_base_url_override(record_id: &str, base_url_override: Option<&str>) {
    let Some(raw) = base_url_override.map(str::trim).filter(|s| !s.is_empty()) else {
        return;
    };
    let map = VIDEO_TASK_BASE_URL_OVERRIDES.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut guard) = map.lock() {
        guard.insert(record_id.to_string(), raw.to_string());
    }
}

fn get_video_base_url_override(record_id: &str) -> Option<String> {
    let map = VIDEO_TASK_BASE_URL_OVERRIDES.get()?;
    map.lock().ok()?.get(record_id).cloned()
}

fn clear_video_base_url_override(record_id: &str) {
    if let Some(map) = VIDEO_TASK_BASE_URL_OVERRIDES.get() {
        if let Ok(mut guard) = map.lock() {
            guard.remove(record_id);
        }
    }
}

fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

fn default_image_count() -> i64 {
    1
}

fn default_video_duration() -> i64 {
    5
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MediaGeneration {
    pub id: String,
    pub kind: String,
    pub mode: String,
    pub provider: String,
    pub model: String,
    pub prompt: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub negative_prompt: Option<String>,
    pub aspect_ratio: String,
    pub resolution: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_secs: Option<i64>,
    pub status: String,
    pub progress: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote_task_id: Option<String>,
    pub output_urls: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_image_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_url_override: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, sqlx::FromRow)]
struct MediaGenerationRow {
    id: String,
    kind: String,
    mode: String,
    provider: String,
    model: String,
    prompt: String,
    negative_prompt: Option<String>,
    aspect_ratio: String,
    resolution: String,
    duration_secs: Option<i64>,
    status: String,
    progress: i64,
    remote_task_id: Option<String>,
    output_urls_json: String,
    thumbnail_url: Option<String>,
    source_image_url: Option<String>,
    error_message: Option<String>,
    base_url_override: Option<String>,
    created_at: i64,
    updated_at: i64,
}

impl From<MediaGenerationRow> for MediaGeneration {
    fn from(row: MediaGenerationRow) -> Self {
        let output_urls =
            serde_json::from_str::<Vec<String>>(&row.output_urls_json).unwrap_or_default();
        Self {
            id: row.id,
            kind: row.kind,
            mode: row.mode,
            provider: row.provider,
            model: row.model,
            prompt: row.prompt,
            negative_prompt: row.negative_prompt,
            aspect_ratio: row.aspect_ratio,
            resolution: row.resolution,
            duration_secs: row.duration_secs,
            status: row.status,
            progress: row.progress,
            remote_task_id: row.remote_task_id,
            output_urls,
            thumbnail_url: row.thumbnail_url,
            source_image_url: row.source_image_url,
            error_message: row.error_message,
            base_url_override: row.base_url_override,
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateImageInput {
    pub provider: String,
    pub model: String,
    pub mode: String,
    pub prompt: String,
    #[serde(default)]
    pub negative_prompt: Option<String>,
    pub aspect_ratio: String,
    pub resolution: String,
    #[serde(default = "default_image_count")]
    pub count: i64,
    #[serde(default)]
    pub source_image_data_url: Option<String>,
    #[serde(default)]
    pub strength: Option<f64>,
    #[serde(default)]
    pub base_url_override: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateVideoInput {
    pub provider: String,
    pub model: String,
    pub mode: String,
    pub prompt: String,
    pub aspect_ratio: String,
    pub resolution: String,
    #[serde(default = "default_video_duration")]
    pub duration_secs: i64,
    #[serde(default)]
    pub camera_motion: Option<String>,
    #[serde(default)]
    pub first_frame_data_url: Option<String>,
    #[serde(default)]
    pub last_frame_data_url: Option<String>,
    #[serde(default)]
    pub base_url_override: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedMediaProvider {
    pub provider_id: String,
    pub base_url: String,
    pub api_key: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VideoSubmitOutcome {
    AsyncTask {
        task_id: String,
    },
    Immediate {
        output_urls: Vec<String>,
        thumbnail_url: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VideoPollOutcome {
    pub status: String,
    pub progress: i64,
    pub output_urls: Vec<String>,
    pub thumbnail_url: Option<String>,
    pub minimax_file_id: Option<String>,
    pub error_message: Option<String>,
}

// ── Provider & URL Resolution ───────────────────────────────────────────────

fn is_valid_custom_provider_id(provider: &str) -> bool {
    let Some(suffix) = provider.strip_prefix("custom:") else {
        return false;
    };
    !suffix.is_empty()
        && suffix
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// 规范化自定义或内置媒体接口的 Base URL（剥离误填的完整端点路径，空路径自动补 `/v1`）。
pub fn normalize_media_base_url(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| AppError::InvalidInput(format!("媒体接口 Base URL 无效: {e}")))?;
    let host = parsed.host_str().unwrap_or_default();
    let is_local_http =
        parsed.scheme() == "http" && matches!(host, "localhost" | "127.0.0.1" | "::1");
    if parsed.scheme() != "https" && !is_local_http {
        return Err(AppError::InvalidInput(
            "媒体接口 Base URL 必须使用 https，或本地 localhost http".to_string(),
        ));
    }

    let mut base = trimmed.to_string();
    let suffixes = [
        "/chat/completions",
        "/messages",
        "/models",
        "/images/generations",
        "/image_generation",
        "/video_generation",
        "/videos/generations",
        "/videos",
    ];
    let lower = base.to_ascii_lowercase();
    for suffix in suffixes {
        if lower.ends_with(suffix) {
            let cut = base.len() - suffix.len();
            base.truncate(cut);
            base = base.trim_end_matches('/').to_string();
            break;
        }
    }

    let has_empty_path = reqwest::Url::parse(&base)
        .ok()
        .map(|u| u.path().trim_matches('/').is_empty())
        .unwrap_or(false);
    if has_empty_path {
        Ok(format!("{base}/v1"))
    } else {
        Ok(base)
    }
}

pub fn is_minimax_image_target(provider: &str, model: &str) -> bool {
    let trimmed = provider.trim();
    if trimmed.starts_with("custom:") {
        return false;
    }
    trimmed == "minimaxi" || model.trim().to_ascii_lowercase().starts_with("image-01")
}

pub fn is_minimax_video_target(provider: &str, model: &str) -> bool {
    let trimmed = provider.trim();
    if trimmed.starts_with("custom:") {
        return false;
    }
    trimmed == "minimaxi"
        || model
            .trim()
            .to_ascii_lowercase()
            .starts_with("minimax-hailuo")
}

/// 判断视频提交/轮询在某个兼容路由失败后是否应继续尝试下一条兼容端点。
///
/// 鉴权、余额、配额与限流错误始终不切换路由；路由缺失与路由/协议/分发器不匹配允许自动回退。
pub fn should_try_next_video_endpoint(status_code: u16, err_msg: &str) -> bool {
    if matches!(status_code, 401 | 402 | 403 | 429) {
        return false;
    }
    let lower = err_msg.to_ascii_lowercase();
    const NON_RETRYABLE_KEYWORDS: [&str; 6] = [
        "insufficient",
        "balance",
        "quota",
        "invalid_api_key",
        "unauthorized",
        "rate_limit",
    ];
    if NON_RETRYABLE_KEYWORDS
        .iter()
        .any(|keyword| lower.contains(keyword))
    {
        return false;
    }
    matches!(status_code, 400 | 404 | 405 | 422 | 500 | 501 | 502 | 503)
        || lower.contains("invalid url")
        || lower.contains("unrecognized request url")
}

pub fn is_missing_video_route_error(status_code: u16, err_msg: &str) -> bool {
    if matches!(status_code, 404 | 405 | 501) {
        return true;
    }
    let lower = err_msg.to_ascii_lowercase();
    lower.contains("invalid url") || lower.contains("unrecognized request url")
}

/// 在多路由回退链路中，优先保留来自真实有效端点的业务/参数校验错误（如 400/422），
/// 避免后续尝试不存在路由返回 404/405/501 `Invalid URL` 把真实根因吞掉。
pub fn record_video_route_error(
    preferred_business_err: &mut Option<String>,
    status_code: u16,
    err_msg: &str,
) {
    if !is_missing_video_route_error(status_code, err_msg) && preferred_business_err.is_none() {
        *preferred_business_err = Some(err_msg.to_string());
    }
}

/// 识别万相 3.x（`wan3.0-video` / `wan-3` / `wanx-3`）模型，其图生视频需通过 `metadata.input.media` 传递首尾帧，
/// 且 `size` 字段必须为 `480P` / `720P` / `1080P`（不可传 `1280x720`）。
pub fn is_wan3_video_model(model: &str) -> bool {
    let lower = model.trim().to_ascii_lowercase();
    lower.starts_with("wan3")
        || lower.starts_with("wan-3")
        || lower.starts_with("wanx3")
        || lower.starts_with("wanx-3")
        || lower.contains("/wan3")
        || lower.contains("-wan3")
}

pub fn map_wan3_video_size(resolution: &str) -> &'static str {
    let lower = resolution.trim().to_ascii_lowercase();
    if lower.contains("1080") {
        "1080P"
    } else if lower.contains("480") {
        "480P"
    } else {
        "720P"
    }
}

pub fn map_video_size_for_model(
    model: &str,
    aspect_ratio: &str,
    resolution: &str,
) -> &'static str {
    if is_wan3_video_model(model) {
        map_wan3_video_size(resolution)
    } else {
        map_video_aspect_to_size(aspect_ratio, resolution)
    }
}

pub fn map_video_aspect_to_size(aspect_ratio: &str, resolution: &str) -> &'static str {
    let high_res = resolution.to_ascii_lowercase().contains("1080");
    match (aspect_ratio.trim(), high_res) {
        ("9:16", true) => "1080x1920",
        ("1:1", true) => "1080x1080",
        (_, true) => "1920x1080",
        ("9:16", false) => "720x1280",
        ("1:1", false) => "720x720",
        _ => "1280x720",
    }
}

fn is_valid_media_url(raw: &str) -> bool {
    let t = raw.trim();
    t.starts_with("https://") || t.starts_with("http://") || t.starts_with("data:")
}

fn parse_progress_value(v: &Value) -> Option<i64> {
    if let Some(n) = v.as_i64() {
        return Some(n.clamp(0, 100));
    }
    if let Some(f) = v.as_f64() {
        let pct = if (0.0..=1.0).contains(&f) {
            (f * 100.0).round() as i64
        } else {
            f.round() as i64
        };
        return Some(pct.clamp(0, 100));
    }
    if let Some(s) = v.as_str() {
        let trimmed = s.trim();
        let has_pct = trimmed.ends_with('%');
        let num_str = trimmed.trim_end_matches('%').trim();
        if let Ok(f) = num_str.parse::<f64>() {
            let pct = if !has_pct && (0.0..=1.0).contains(&f) {
                (f * 100.0).round() as i64
            } else {
                f.round() as i64
            };
            return Some(pct.clamp(0, 100));
        }
    }
    None
}

pub async fn resolve_media_provider(
    pool: &SqlitePool,
    provider: &str,
    base_url_override: Option<&str>,
) -> AppResult<ResolvedMediaProvider> {
    resolve_media_provider_inner(pool, provider, base_url_override, None).await
}

async fn resolve_media_provider_inner(
    pool: &SqlitePool,
    provider: &str,
    base_url_override: Option<&str>,
    master_key_override: Option<&[u8; 32]>,
) -> AppResult<ResolvedMediaProvider> {
    let trimmed = provider.trim();
    let override_url = base_url_override.map(str::trim).filter(|s| !s.is_empty());
    let base_url = match trimmed {
        "openai" => match override_url {
            Some(url) => normalize_media_base_url(url)?,
            None => OPENAI_MEDIA_BASE_URL.to_string(),
        },
        "minimaxi" => match override_url {
            Some(url) => normalize_media_base_url(url)?,
            None => MINIMAX_MEDIA_BASE_URL.to_string(),
        },
        p if is_valid_custom_provider_id(p) => {
            let row = sqlx::query_as::<_, (String,)>(
                "SELECT base_url FROM custom_providers WHERE id = ?1",
            )
            .bind(p)
            .fetch_optional(pool)
            .await?;
            let Some((raw_base,)) = row else {
                return Err(AppError::NotFound(format!("未找到自定义 Provider: {p}")));
            };
            normalize_media_base_url(&raw_base)?
        }
        other => {
            return Err(AppError::InvalidInput(format!(
                "Provider {other} 暂不支持图像/视频生成，请选择 openai、minimaxi 或自定义 OpenAI 兼容服务"
            )));
        }
    };

    let raw_key = match master_key_override {
        Some(master_key) => {
            crate::commands::settings::get_api_key_from_pool_with_key(pool, trimmed, master_key)
                .await?
        }
        None => crate::commands::settings::get_api_key_from_pool(pool, trimmed).await?,
    };

    let api_key = raw_key
        .map(|k| normalize_openai_api_key(&k))
        .filter(|k| !k.is_empty())
        .ok_or_else(|| {
            AppError::NotFound(format!(
                "未配置 {trimmed} 的 API Key，请先在设置中配置后再生成"
            ))
        })?;

    Ok(ResolvedMediaProvider {
        provider_id: trimmed.to_string(),
        base_url,
        api_key,
    })
}

// ── Aspect Ratio & Parameter Mapping ────────────────────────────────────────

/// 将画面比例与清晰度映射为 OpenAI / 兼容接口标准 `size` 字符串。
///
/// - `gpt-image-*` 家族仅支持 `1024x1024` / `1536x1024` / `1024x1536`（绝不可传 `1792x1024`，官方必 400）；
/// - `dall-e-3` 保留 `1792x1024` / `1024x1792`。
pub fn map_openai_image_size(aspect_ratio: &str, resolution: &str, model: &str) -> &'static str {
    let model_lower = model.trim().to_ascii_lowercase();
    let is_gpt_image = model_lower.starts_with("gpt-image") || model_lower.contains("/gpt-image");
    if is_gpt_image {
        return match aspect_ratio.trim() {
            "1:1" => "1024x1024",
            "16:9" | "21:9" | "4:3" => "1536x1024",
            "9:16" | "3:4" => "1024x1536",
            _ => "1024x1024",
        };
    }

    let res_upper = resolution.trim().to_ascii_uppercase();
    let high_res = res_upper.contains("2K") || res_upper.contains("HD");
    let is_dalle3 = model_lower.contains("dall-e-3");

    match aspect_ratio.trim() {
        "1:1" => "1024x1024",
        "16:9" => {
            if is_dalle3 || high_res {
                "1792x1024"
            } else {
                "1536x1024"
            }
        }
        "21:9" => "1792x1024",
        "4:3" => {
            if is_dalle3 {
                "1792x1024"
            } else {
                "1536x1024"
            }
        }
        "9:16" => {
            if is_dalle3 || high_res {
                "1024x1792"
            } else {
                "1024x1536"
            }
        }
        "3:4" => {
            if is_dalle3 {
                "1024x1792"
            } else {
                "1024x1536"
            }
        }
        _ => "1024x1024",
    }
}

pub fn normalize_minimax_aspect_ratio(aspect_ratio: &str) -> &'static str {
    match aspect_ratio.trim() {
        "1:1" => "1:1",
        "16:9" => "16:9",
        "4:3" => "4:3",
        "3:2" => "3:2",
        "2:3" => "2:3",
        "3:4" => "3:4",
        "9:16" => "9:16",
        "21:9" => "21:9",
        _ => "1:1",
    }
}

pub fn normalize_minimax_duration(duration_secs: i64) -> i64 {
    if duration_secs >= 8 {
        10
    } else {
        6
    }
}

pub fn normalize_minimax_resolution(resolution: &str) -> &'static str {
    if resolution.to_ascii_lowercase().contains("1080") {
        "1080P"
    } else {
        "768P"
    }
}

fn sanitize_error(message: &str, api_key: &str) -> String {
    sanitize_secret(message, api_key)
}

fn build_http_client() -> AppResult<reqwest::Client> {
    crate::util::apply_configured_proxy(reqwest::Client::builder())
        .timeout(Duration::from_secs(MEDIA_REQUEST_TIMEOUT_SECS))
        .user_agent(MEDIA_USER_AGENT)
        .build()
        .map_err(|e| AppError::Other(format!("初始化 HTTP 客户端失败: {e}")))
}

fn extract_remote_error_message(body: &Value, status_code: Option<u16>) -> String {
    for ptr in [
        "/error/message",
        "/data/fail_reason",
        "/fail_reason",
        "/data/error/message",
        "/base_resp/status_msg",
        "/message",
    ] {
        if let Some(msg) = body
            .pointer(ptr)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return match status_code {
                Some(code) => format!("上游返回 HTTP {code}: {msg}"),
                None => msg.to_string(),
            };
        }
    }

    let snippet: String = body.to_string().chars().take(240).collect();
    match status_code {
        Some(code) => format!("上游返回 HTTP {code}: {snippet}"),
        None => format!("上游响应异常: {snippet}"),
    }
}

fn format_b64_as_data_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.starts_with("data:") {
        trimmed.to_string()
    } else {
        format!("data:image/png;base64,{trimmed}")
    }
}

// ── Response Parsers ────────────────────────────────────────────────────────

pub fn parse_minimax_image_outputs(body: &Value) -> AppResult<Vec<String>> {
    if let Some(code) = body.pointer("/base_resp/status_code").and_then(Value::as_i64) {
        if code != 0 {
            let msg = body
                .pointer("/base_resp/status_msg")
                .and_then(Value::as_str)
                .unwrap_or("MiniMax 图像生成失败");
            return Err(AppError::Other(format!("MiniMax 错误 ({code}): {msg}")));
        }
    }

    let mut urls = Vec::new();
    if let Some(arr) = body.pointer("/data/image_urls").and_then(Value::as_array) {
        for item in arr {
            if let Some(u) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                urls.push(u.to_string());
            }
        }
    }
    if urls.is_empty() {
        if let Some(arr) = body.pointer("/data/image_base64").and_then(Value::as_array) {
            for item in arr {
                if let Some(b64) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    urls.push(format_b64_as_data_url(b64));
                }
            }
        }
    }

    if urls.is_empty() {
        return Err(AppError::Other(format!(
            "MiniMax 响应中未包含图片数据: {}",
            body.to_string().chars().take(240).collect::<String>()
        )));
    }
    Ok(urls)
}

pub fn parse_openai_image_outputs(body: &Value) -> AppResult<Vec<String>> {
    let mut urls = Vec::new();

    if let Some(arr) = body.get("data").and_then(Value::as_array) {
        for item in arr {
            if let Some(b64) = item
                .get("b64_json")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                urls.push(format_b64_as_data_url(b64));
            } else if let Some(u) = item
                .get("url")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                urls.push(u.to_string());
            }
        }
    }

    if urls.is_empty() {
        if let Some(arr) = body.get("images").and_then(Value::as_array) {
            for item in arr {
                if let Some(u) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    urls.push(u.to_string());
                } else if let Some(u) = item
                    .get("url")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    urls.push(u.to_string());
                } else if let Some(b64) = item
                    .get("b64_json")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    urls.push(format_b64_as_data_url(b64));
                }
            }
        }
    }

    if urls.is_empty() {
        return Err(AppError::Other(extract_remote_error_message(body, None)));
    }
    Ok(urls)
}

pub fn parse_video_submit_response(body: &Value, is_minimax: bool) -> AppResult<VideoSubmitOutcome> {
    if is_minimax {
        if let Some(code) = body.pointer("/base_resp/status_code").and_then(Value::as_i64) {
            if code != 0 {
                let msg = body
                    .pointer("/base_resp/status_msg")
                    .and_then(Value::as_str)
                    .unwrap_or("MiniMax 视频任务提交失败");
                return Err(AppError::Other(format!("MiniMax 错误 ({code}): {msg}")));
            }
        }
        if let Some(task_id) = body
            .get("task_id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Ok(VideoSubmitOutcome::AsyncTask {
                task_id: task_id.to_string(),
            });
        }
        return Err(AppError::Other(format!(
            "MiniMax 未返回 task_id: {}",
            body.to_string().chars().take(240).collect::<String>()
        )));
    }

    // OpenAI / Custom OpenAI-compatible: check immediate URL first
    let mut immediate_urls = Vec::new();
    for ptr in ["/video_url", "/url", "/output_url"] {
        if let Some(u) = body
            .pointer(ptr)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            immediate_urls.push(u.to_string());
        }
    }
    if immediate_urls.is_empty() {
        if let Some(arr) = body.get("data").and_then(Value::as_array) {
            for item in arr {
                if let Some(u) = item
                    .get("url")
                    .or_else(|| item.get("video_url"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    immediate_urls.push(u.to_string());
                }
            }
        }
    }
    if !immediate_urls.is_empty() {
        let thumb = body
            .get("thumbnail_url")
            .or_else(|| body.get("poster_url"))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        return Ok(VideoSubmitOutcome::Immediate {
            output_urls: immediate_urls,
            thumbnail_url: thumb,
        });
    }

    // Async task ID lookup
    for ptr in ["/task_id", "/id", "/data/task_id", "/data/id"] {
        if let Some(task_id) = body
            .pointer(ptr)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Ok(VideoSubmitOutcome::AsyncTask {
                task_id: task_id.to_string(),
            });
        }
    }

    Err(AppError::Other(extract_remote_error_message(body, None)))
}

pub fn parse_video_poll_response(
    body: &Value,
    is_minimax: bool,
    prev_progress: i64,
) -> VideoPollOutcome {
    if is_minimax {
        if let Some(code) = body.pointer("/base_resp/status_code").and_then(Value::as_i64) {
            if code != 0 {
                let msg = body
                    .pointer("/base_resp/status_msg")
                    .and_then(Value::as_str)
                    .unwrap_or("MiniMax 视频查询失败");
                return VideoPollOutcome {
                    status: "failed".to_string(),
                    progress: prev_progress,
                    output_urls: Vec::new(),
                    thumbnail_url: None,
                    minimax_file_id: None,
                    error_message: Some(format!("MiniMax 错误 ({code}): {msg}")),
                };
            }
        }
        let raw_status = body
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("Processing")
            .trim();
        let file_id = body
            .get("file_id")
            .and_then(|v| {
                v.as_str()
                    .map(|s| s.to_string())
                    .or_else(|| v.as_i64().map(|n| n.to_string()))
            })
            .filter(|s| !s.is_empty());
        let direct_url = body
            .get("video_url")
            .or_else(|| body.get("download_url"))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        return match raw_status.to_ascii_lowercase().as_str() {
            "preparing" | "queueing" | "queued" => VideoPollOutcome {
                status: "queued".to_string(),
                progress: prev_progress.max(20),
                output_urls: Vec::new(),
                thumbnail_url: None,
                minimax_file_id: None,
                error_message: None,
            },
            "processing" | "running" => VideoPollOutcome {
                status: "running".to_string(),
                progress: (prev_progress + 18).clamp(35, 90),
                output_urls: Vec::new(),
                thumbnail_url: None,
                minimax_file_id: None,
                error_message: None,
            },
            "success" | "succeeded" | "completed" => VideoPollOutcome {
                status: "succeeded".to_string(),
                progress: 100,
                output_urls: direct_url.into_iter().collect(),
                thumbnail_url: None,
                minimax_file_id: file_id,
                error_message: None,
            },
            "fail" | "failed" | "error" => VideoPollOutcome {
                status: "failed".to_string(),
                progress: prev_progress,
                output_urls: Vec::new(),
                thumbnail_url: None,
                minimax_file_id: None,
                error_message: Some(extract_remote_error_message(body, None)),
            },
            _ => VideoPollOutcome {
                status: "running".to_string(),
                progress: (prev_progress + 10).clamp(25, 90),
                output_urls: Vec::new(),
                thumbnail_url: None,
                minimax_file_id: None,
                error_message: None,
            },
        };
    }

    // OpenAI / Custom OpenAI-compatible / NewAPI poll parser
    let raw_status = body
        .get("status")
        .or_else(|| body.pointer("/data/status"))
        .or_else(|| body.pointer("/data/data/output/task_status"))
        .or_else(|| body.pointer("/output/task_status"))
        .and_then(Value::as_str)
        .unwrap_or("running")
        .trim()
        .to_ascii_lowercase();

    let reported_progress = body
        .get("progress")
        .or_else(|| body.pointer("/data/progress"))
        .and_then(parse_progress_value);

    let mut urls = Vec::new();
    for ptr in [
        "/video_url",
        "/url",
        "/output_url",
        "/result_url",
        "/metadata/url",
        "/metadata/video_url",
        "/data/video_url",
        "/data/url",
        "/data/result_url",
        "/data/output/video_url",
        "/data/data/video_url",
        "/data/data/url",
        "/data/data/output/video_url",
        "/output/video_url",
    ] {
        if let Some(u) = body
            .pointer(ptr)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| is_valid_media_url(s))
        {
            if !urls.iter().any(|existing| existing == u) {
                urls.push(u.to_string());
            }
        }
    }
    if let Some(arr) = body
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| body.get("outputs").and_then(Value::as_array))
    {
        for item in arr {
            if let Some(u) = item
                .as_str()
                .or_else(|| item.get("url").and_then(Value::as_str))
                .or_else(|| item.get("video_url").and_then(Value::as_str))
                .map(str::trim)
                .filter(|s| is_valid_media_url(s))
            {
                if !urls.iter().any(|existing| existing == u) {
                    urls.push(u.to_string());
                }
            }
        }
    }

    let thumbnail = body
        .get("thumbnail_url")
        .or_else(|| body.get("poster_url"))
        .or_else(|| body.pointer("/data/thumbnail_url"))
        .or_else(|| body.pointer("/metadata/thumbnail_url"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| is_valid_media_url(s))
        .map(str::to_string);

    match raw_status.as_str() {
        "queued" | "queue" | "pending" | "submitted" | "waiting" | "not_start" | "created" => {
            VideoPollOutcome {
                status: "queued".to_string(),
                progress: reported_progress.unwrap_or(prev_progress.max(15)).clamp(5, 40),
                output_urls: Vec::new(),
                thumbnail_url: thumbnail,
                minimax_file_id: None,
                error_message: None,
            }
        }
        "completed" | "complete" | "succeeded" | "succeed" | "success" | "successful" | "done"
        | "finished" => VideoPollOutcome {
            status: "succeeded".to_string(),
            progress: 100,
            output_urls: urls,
            thumbnail_url: thumbnail,
            minimax_file_id: None,
            error_message: None,
        },
        "failed" | "failure" | "error" | "cancelled" | "canceled" | "expired" | "rejected"
        | "timeout" => VideoPollOutcome {
            status: "failed".to_string(),
            progress: prev_progress,
            output_urls: Vec::new(),
            thumbnail_url: thumbnail,
            minimax_file_id: None,
            error_message: Some(extract_remote_error_message(body, None)),
        },
        _ => {
            if !urls.is_empty() {
                VideoPollOutcome {
                    status: "succeeded".to_string(),
                    progress: 100,
                    output_urls: urls,
                    thumbnail_url: thumbnail,
                    minimax_file_id: None,
                    error_message: None,
                }
            } else {
                VideoPollOutcome {
                    status: "running".to_string(),
                    progress: reported_progress
                        .unwrap_or((prev_progress + 20).min(90))
                        .clamp(15, 95),
                    output_urls: Vec::new(),
                    thumbnail_url: thumbnail,
                    minimax_file_id: None,
                    error_message: None,
                }
            }
        }
    }
}

// ── SQLite Persistence ──────────────────────────────────────────────────────

pub async fn insert_media_generation(pool: &SqlitePool, item: &MediaGeneration) -> AppResult<()> {
    let output_urls_json = serde_json::to_string(&item.output_urls)?;
    sqlx::query(
        "INSERT INTO media_generations (
           id, kind, mode, provider, model, prompt, negative_prompt,
           aspect_ratio, resolution, duration_secs, status, progress,
           remote_task_id, output_urls_json, thumbnail_url, source_image_url,
           error_message, base_url_override, created_at, updated_at
         ) VALUES (
           ?1, ?2, ?3, ?4, ?5, ?6, ?7,
           ?8, ?9, ?10, ?11, ?12,
           ?13, ?14, ?15, ?16,
           ?17, ?18, ?19, ?20
         )",
    )
    .bind(&item.id)
    .bind(&item.kind)
    .bind(&item.mode)
    .bind(&item.provider)
    .bind(&item.model)
    .bind(&item.prompt)
    .bind(&item.negative_prompt)
    .bind(&item.aspect_ratio)
    .bind(&item.resolution)
    .bind(item.duration_secs)
    .bind(&item.status)
    .bind(item.progress)
    .bind(&item.remote_task_id)
    .bind(&output_urls_json)
    .bind(&item.thumbnail_url)
    .bind(&item.source_image_url)
    .bind(&item.error_message)
    .bind(&item.base_url_override)
    .bind(item.created_at)
    .bind(item.updated_at)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn get_media_generation_by_id(
    pool: &SqlitePool,
    id: &str,
) -> AppResult<Option<MediaGeneration>> {
    let row = sqlx::query_as::<_, MediaGenerationRow>(
        "SELECT id, kind, mode, provider, model, prompt, negative_prompt,
                aspect_ratio, resolution, duration_secs, status, progress,
                remote_task_id, output_urls_json, thumbnail_url, source_image_url,
                error_message, base_url_override, created_at, updated_at
         FROM media_generations
         WHERE id = ?1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?;
    Ok(row.map(MediaGeneration::from))
}

pub async fn list_media_generations_from_pool(
    pool: &SqlitePool,
    kind: Option<&str>,
    limit: Option<i64>,
) -> AppResult<Vec<MediaGeneration>> {
    let clamped_limit = limit.unwrap_or(50).clamp(1, 200);
    let rows = match kind.map(str::trim).filter(|k| !k.is_empty()) {
        Some(k) => {
            sqlx::query_as::<_, MediaGenerationRow>(
                "SELECT id, kind, mode, provider, model, prompt, negative_prompt,
                        aspect_ratio, resolution, duration_secs, status, progress,
                        remote_task_id, output_urls_json, thumbnail_url, source_image_url,
                        error_message, base_url_override, created_at, updated_at
                 FROM media_generations
                 WHERE kind = ?1
                 ORDER BY created_at DESC
                 LIMIT ?2",
            )
            .bind(k)
            .bind(clamped_limit)
            .fetch_all(pool)
            .await?
        }
        None => {
            sqlx::query_as::<_, MediaGenerationRow>(
                "SELECT id, kind, mode, provider, model, prompt, negative_prompt,
                        aspect_ratio, resolution, duration_secs, status, progress,
                        remote_task_id, output_urls_json, thumbnail_url, source_image_url,
                        error_message, base_url_override, created_at, updated_at
                 FROM media_generations
                 ORDER BY created_at DESC
                 LIMIT ?1",
            )
            .bind(clamped_limit)
            .fetch_all(pool)
            .await?
        }
    };
    Ok(rows.into_iter().map(MediaGeneration::from).collect())
}

pub async fn update_media_generation_state(
    pool: &SqlitePool,
    item: &MediaGeneration,
) -> AppResult<()> {
    let output_urls_json = serde_json::to_string(&item.output_urls)?;
    sqlx::query(
        "UPDATE media_generations
         SET status = ?1,
             progress = ?2,
             output_urls_json = ?3,
             thumbnail_url = ?4,
             error_message = ?5,
             updated_at = ?6
         WHERE id = ?7",
    )
    .bind(&item.status)
    .bind(item.progress)
    .bind(&output_urls_json)
    .bind(&item.thumbnail_url)
    .bind(&item.error_message)
    .bind(item.updated_at)
    .bind(&item.id)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn delete_media_generation_from_pool(pool: &SqlitePool, id: &str) -> AppResult<()> {
    sqlx::query("DELETE FROM media_generations WHERE id = ?1")
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

// ── Data URL Decoding & Safe File Export ────────────────────────────────────

fn base64_char_value(byte: u8) -> Option<u8> {
    match byte {
        b'A'..=b'Z' => Some(byte - b'A'),
        b'a'..=b'z' => Some(byte - b'a' + 26),
        b'0'..=b'9' => Some(byte - b'0' + 52),
        b'+' | b'-' => Some(62),
        b'/' | b'_' => Some(63),
        _ => None,
    }
}

/// 纯 Rust RFC 4648 Base64 解码器（兼容标准与 URL-Safe 字符集，忽略空白符）。
pub fn decode_base64(input: &str) -> AppResult<Vec<u8>> {
    let filtered: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();

    if filtered.is_empty() {
        return Ok(Vec::new());
    }
    if filtered.len() % 4 == 1 {
        return Err(AppError::InvalidInput("无效的 Base64 数据长度".to_string()));
    }

    let mut out = Vec::with_capacity((filtered.len() / 4) * 3 + 3);
    let mut idx = 0;
    while idx < filtered.len() {
        let remaining = filtered.len() - idx;
        let b0 = filtered[idx];
        let b1 = filtered[idx + 1];
        let b2 = if remaining > 2 { filtered[idx + 2] } else { b'=' };
        let b3 = if remaining > 3 { filtered[idx + 3] } else { b'=' };

        let v0 = base64_char_value(b0)
            .ok_or_else(|| AppError::InvalidInput("Base64 包含非法字符".to_string()))?;
        let v1 = base64_char_value(b1)
            .ok_or_else(|| AppError::InvalidInput("Base64 包含非法字符".to_string()))?;

        out.push((v0 << 2) | (v1 >> 4));

        if b2 != b'=' {
            let v2 = base64_char_value(b2)
                .ok_or_else(|| AppError::InvalidInput("Base64 包含非法字符".to_string()))?;
            out.push((v1 << 4) | (v2 >> 2));

            if b3 != b'=' {
                let v3 = base64_char_value(b3)
                    .ok_or_else(|| AppError::InvalidInput("Base64 包含非法字符".to_string()))?;
                out.push((v2 << 6) | v3);
            }
        } else if b3 != b'=' {
            return Err(AppError::InvalidInput("Base64 padding 非法".to_string()));
        }

        idx += 4;
    }

    Ok(out)
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode_bytes(input: &str) -> Vec<u8> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_nibble(bytes[i + 1]), hex_nibble(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    out
}

/// 解析 `data:<mime>[;charset=...][;base64],<payload>`，返回 `(bytes, mime_type)`。
pub fn decode_data_url(data_url: &str) -> AppResult<(Vec<u8>, String)> {
    let Some(rest) = data_url.strip_prefix("data:") else {
        return Err(AppError::InvalidInput("不是合法的 data URL".to_string()));
    };
    let Some((meta, payload)) = rest.split_once(',') else {
        return Err(AppError::InvalidInput("data URL 缺少逗号分隔符".to_string()));
    };

    let mut is_base64 = false;
    let mut mime = "application/octet-stream".to_string();
    for (idx, part) in meta.split(';').enumerate() {
        let token = part.trim();
        if idx == 0 && !token.is_empty() && !token.eq_ignore_ascii_case("base64") {
            mime = token.to_ascii_lowercase();
        } else if token.eq_ignore_ascii_case("base64") {
            is_base64 = true;
        }
    }

    let bytes = if is_base64 {
        decode_base64(payload)?
    } else {
        percent_decode_bytes(payload)
    };
    Ok((bytes, mime))
}

pub fn extension_for_mime(mime: &str) -> &'static str {
    let base = mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match base.as_str() {
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "image/svg+xml" => "svg",
        "video/mp4" => "mp4",
        "video/webm" => "webm",
        "video/quicktime" => "mov",
        _ => "bin",
    }
}

/// 净化用户/调用方建议的文件名：防止目录穿越与非法字符，并自动补全安全后缀。
pub fn sanitize_download_filename(suggested_name: &str, default_ext: &str) -> String {
    let last_segment = suggested_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim();

    let mut cleaned = String::with_capacity(last_segment.len());
    for ch in last_segment.chars() {
        if matches!(
            ch,
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0'
        ) || ch.is_control()
        {
            cleaned.push('-');
        } else {
            cleaned.push(ch);
        }
    }
    let cleaned = cleaned.replace("..", "");
    let cleaned = cleaned.trim_start_matches('.').trim().to_string();

    let safe_base = if cleaned.is_empty() {
        format!("claw-media-{}", now_ms())
    } else {
        cleaned
    };

    let has_extension = safe_base
        .rsplit_once('.')
        .map(|(stem, ext)| {
            !stem.is_empty()
                && (2..=5).contains(&ext.len())
                && ext.bytes().all(|b| b.is_ascii_alphanumeric())
        })
        .unwrap_or(false);

    if has_extension || default_ext.is_empty() {
        safe_base
    } else {
        format!("{safe_base}.{default_ext}")
    }
}

fn unique_destination_path(dir: &Path, filename: &str) -> PathBuf {
    let initial = dir.join(filename);
    if !initial.exists() {
        return initial;
    }

    let (stem, ext) = match filename.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s.to_string(), Some(e.to_string())),
        _ => (filename.to_string(), None),
    };

    for idx in 1..=999 {
        let candidate = match &ext {
            Some(e) => dir.join(format!("{stem}-{idx}.{e}")),
            None => dir.join(format!("{stem}-{idx}")),
        };
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!("{stem}-{}.bin", now_ms()))
}

pub async fn save_media_to_dir(
    dir: &Path,
    url_or_data: &str,
    suggested_name: &str,
) -> AppResult<String> {
    let trimmed = url_or_data.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("媒体链接或数据为空".to_string()));
    }

    let (bytes, inferred_ext) = if trimmed.starts_with("data:") {
        let (bytes, mime) = decode_data_url(trimmed)?;
        (bytes, extension_for_mime(&mime).to_string())
    } else if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        let parsed = reqwest::Url::parse(trimmed)
            .map_err(|e| AppError::InvalidInput(format!("媒体下载链接无效: {e}")))?;
        let client = build_http_client()?;
        let resp = client
            .get(parsed.clone())
            .send()
            .await
            .map_err(|e| AppError::Other(format!("下载媒体失败: {e}")))?;
        if !resp.status().is_success() {
            return Err(AppError::Other(format!(
                "下载媒体返回 HTTP {}",
                resp.status()
            )));
        }
        let header_ext = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(extension_for_mime)
            .filter(|ext| *ext != "bin");
        let url_ext = parsed
            .path_segments()
            .and_then(|mut s| s.next_back())
            .and_then(|seg| seg.rsplit_once('.'))
            .map(|(_, ext)| ext.to_ascii_lowercase())
            .filter(|ext| (2..=5).contains(&ext.len()) && ext.bytes().all(|b| b.is_ascii_alphanumeric()));

        let bytes = resp
            .bytes()
            .await
            .map_err(|e| AppError::Other(format!("读取媒体字节流失败: {e}")))?
            .to_vec();
        let ext = header_ext
            .map(|s| s.to_string())
            .or(url_ext)
            .unwrap_or_else(|| "png".to_string());
        (bytes, ext)
    } else {
        return Err(AppError::InvalidInput(
            "仅支持 data: URL 或 http(s):// 媒体链接".to_string(),
        ));
    };

    tokio::fs::create_dir_all(dir).await?;
    let filename = sanitize_download_filename(suggested_name, &inferred_ext);
    let dest = unique_destination_path(dir, &filename);
    tokio::fs::write(&dest, &bytes).await?;
    Ok(dest.to_string_lossy().to_string())
}

// ── Tauri Commands ──────────────────────────────────────────────────────────

#[tauri::command]
pub async fn list_media_generations(
    kind: Option<String>,
    limit: Option<i64>,
) -> AppResult<Vec<MediaGeneration>> {
    let pool = db::pool()?;
    list_media_generations_from_pool(&pool, kind.as_deref(), limit).await
}

#[tauri::command]
pub async fn generate_image(input: GenerateImageInput) -> AppResult<MediaGeneration> {
    let prompt = input.prompt.trim().to_string();
    if prompt.is_empty() {
        return Err(AppError::InvalidInput("画面描述 (Prompt) 不能为空".to_string()));
    }
    let mode = match input.mode.trim() {
        "i2i" => "i2i".to_string(),
        _ => "t2i".to_string(),
    };
    let count = input.count.clamp(1, 4);
    let negative_prompt = input
        .negative_prompt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let now = now_ms();
    let id = format!("media_{}", Uuid::new_v4());
    let pool = db::pool()?;

    let base_url_override = input
        .base_url_override
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let mut record = MediaGeneration {
        id,
        kind: "image".to_string(),
        mode: mode.clone(),
        provider: input.provider.trim().to_string(),
        model: input.model.trim().to_string(),
        prompt: prompt.clone(),
        negative_prompt: negative_prompt.clone(),
        aspect_ratio: input.aspect_ratio.trim().to_string(),
        resolution: input.resolution.trim().to_string(),
        duration_secs: None,
        status: "running".to_string(),
        progress: 10,
        remote_task_id: None,
        output_urls: Vec::new(),
        thumbnail_url: None,
        source_image_url: input.source_image_data_url.clone(),
        error_message: None,
        base_url_override: base_url_override.clone(),
        created_at: now,
        updated_at: now,
    };

    let resolved = match resolve_media_provider(
        &pool,
        &record.provider,
        base_url_override.as_deref(),
    )
    .await
    {
        Ok(r) => r,
        Err(e) => {
            record.status = "failed".to_string();
            record.progress = 0;
            record.error_message = Some(e.to_string());
            record.updated_at = now_ms();
            insert_media_generation(&pool, &record).await?;
            return Ok(record);
        }
    };

    let is_minimax = is_minimax_image_target(&resolved.provider_id, &record.model);
    let result = call_image_api(
        &resolved,
        is_minimax,
        &record,
        count,
        input.source_image_data_url.as_deref(),
        input.strength,
    )
    .await;

    match result {
        Ok(urls) => {
            record.status = "succeeded".to_string();
            record.progress = 100;
            // b64_json 返回的 data: URI 不再双份写入 thumbnail_url，减少 50% SQLite 膨胀
            record.thumbnail_url = urls
                .first()
                .filter(|u| !u.starts_with("data:"))
                .cloned();
            record.output_urls = urls;
            record.error_message = None;
            record.updated_at = now_ms();
        }
        Err(err) => {
            record.status = "failed".to_string();
            record.progress = 0;
            record.error_message = Some(sanitize_error(&err.to_string(), &resolved.api_key));
            record.updated_at = now_ms();
        }
    }

    insert_media_generation(&pool, &record).await?;
    Ok(record)
}

pub(crate) struct OpenAiImageEditMultipart<'a> {
    pub boundary: &'a str,
    pub model: &'a str,
    pub prompt: &'a str,
    pub count: i64,
    pub size: &'a str,
    pub image_bytes: &'a [u8],
    pub image_mime: &'a str,
    pub image_filename: &'a str,
}

pub(crate) fn build_openai_image_edits_multipart(
    part: &OpenAiImageEditMultipart<'_>,
) -> (String, Vec<u8>) {
    let boundary = part.boundary;
    let mut body = Vec::with_capacity(part.image_bytes.len() + 1024);
    let push_text = |buf: &mut Vec<u8>, name: &str, value: &str| {
        buf.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        buf.extend_from_slice(
            format!("Content-Disposition: form-data; name=\"{name}\"\r\n\r\n").as_bytes(),
        );
        buf.extend_from_slice(value.as_bytes());
        buf.extend_from_slice(b"\r\n");
    };

    push_text(&mut body, "model", part.model);
    push_text(&mut body, "prompt", part.prompt);
    push_text(&mut body, "n", &part.count.to_string());
    push_text(&mut body, "size", part.size);

    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        format!(
            "Content-Disposition: form-data; name=\"image\"; filename=\"{}\"\r\n",
            part.image_filename
        )
        .as_bytes(),
    );
    body.extend_from_slice(format!("Content-Type: {}\r\n\r\n", part.image_mime).as_bytes());
    body.extend_from_slice(part.image_bytes);
    body.extend_from_slice(b"\r\n");
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());

    let content_type = format!("multipart/form-data; boundary={boundary}");
    (content_type, body)
}

async fn load_source_image_bytes(
    client: &reqwest::Client,
    source_image: &str,
) -> AppResult<(Vec<u8>, String, String)> {
    let trimmed = source_image.trim();
    if trimmed.starts_with("data:") {
        let (bytes, mime) = decode_data_url(trimmed)?;
        let ext = extension_for_mime(&mime);
        let safe_mime = if mime.starts_with("image/") {
            mime
        } else {
            "image/png".to_string()
        };
        return Ok((bytes, safe_mime, format!("source.{ext}")));
    }
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        let resp = client
            .get(trimmed)
            .send()
            .await
            .map_err(|e| AppError::Other(format!("拉取参考图失败: {e}")))?;
        if !resp.status().is_success() {
            return Err(AppError::Other(format!(
                "拉取参考图返回 HTTP {}",
                resp.status()
            )));
        }
        let mime = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.split(';').next().unwrap_or("image/png").trim().to_string())
            .filter(|s| s.starts_with("image/"))
            .unwrap_or_else(|| "image/png".to_string());
        let ext = extension_for_mime(&mime);
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| AppError::Other(format!("读取参考图字节失败: {e}")))?
            .to_vec();
        return Ok((bytes, mime, format!("source.{ext}")));
    }
    Err(AppError::InvalidInput("参考图必须是 data: URL 或 http(s):// 链接".into()))
}

async fn call_image_api(
    resolved: &ResolvedMediaProvider,
    is_minimax: bool,
    record: &MediaGeneration,
    count: i64,
    source_image: Option<&str>,
    strength: Option<f64>,
) -> AppResult<Vec<String>> {
    let client = build_http_client()?;

    if is_minimax {
        let url = format!("{}/image_generation", resolved.base_url);
        let mut effective_prompt = record.prompt.clone();
        if let Some(neg) = &record.negative_prompt {
            effective_prompt.push_str(&format!("\nAvoid: {neg}"));
        }
        let mut payload = Map::new();
        payload.insert("model".to_string(), json!(record.model));
        payload.insert("prompt".to_string(), json!(effective_prompt));
        payload.insert(
            "aspect_ratio".to_string(),
            json!(normalize_minimax_aspect_ratio(&record.aspect_ratio)),
        );
        payload.insert("n".to_string(), json!(count));
        payload.insert("response_format".to_string(), json!("url"));
        payload.insert("prompt_optimizer".to_string(), json!(true));
        if record.mode == "i2i" {
            if let Some(img) = source_image.filter(|s| !s.trim().is_empty()) {
                payload.insert(
                    "subject_reference".to_string(),
                    json!([{ "type": "character", "image_file": img }]),
                );
            }
        }

        let resp = client
            .post(&url)
            .bearer_auth(&resolved.api_key)
            .json(&Value::Object(payload))
            .send()
            .await
            .map_err(|e| AppError::Other(format!("MiniMax 生图请求失败: {e}")))?;

        let status = resp.status();
        let text = resp
            .text()
            .await
            .map_err(|e| AppError::Other(format!("读取 MiniMax 生图响应失败: {e}")))?;
        let json_body: Value = serde_json::from_str(&text)
            .unwrap_or_else(|_| json!({ "message": text.chars().take(240).collect::<String>() }));
        if !status.is_success() {
            return Err(AppError::Other(extract_remote_error_message(
                &json_body,
                Some(status.as_u16()),
            )));
        }
        return parse_minimax_image_outputs(&json_body);
    }

    // OpenAI / Custom OpenAI-compatible
    let size = map_openai_image_size(&record.aspect_ratio, &record.resolution, &record.model);
    let mut effective_prompt = record.prompt.clone();
    let is_official_openai = resolved.provider_id == "openai";
    let model_lower = record.model.trim().to_ascii_lowercase();
    let prefer_multipart_edits = is_official_openai
        || model_lower.starts_with("gpt-image")
        || model_lower.starts_with("dall-e");

    if let Some(neg) = &record.negative_prompt {
        if is_official_openai {
            effective_prompt.push_str(&format!("\nAvoid: {neg}"));
        }
    }

    // OpenAI 官方 / gpt-image / dall-e 图生图走 multipart/form-data `/images/edits`
    // （兼容中转不支持 `/images/edits` 返回 404/405 时自动回退 JSON `/images/generations`）
    if record.mode == "i2i" && prefer_multipart_edits {
        if let Some(img) = source_image.map(str::trim).filter(|s| !s.is_empty()) {
            let (image_bytes, image_mime, image_filename) =
                load_source_image_bytes(&client, img).await?;
            let boundary = format!("ClawMediaBoundary{}", Uuid::new_v4().simple());
            let (content_type, body_bytes) =
                build_openai_image_edits_multipart(&OpenAiImageEditMultipart {
                    boundary: &boundary,
                    model: &record.model,
                    prompt: &effective_prompt,
                    count,
                    size,
                    image_bytes: &image_bytes,
                    image_mime: &image_mime,
                    image_filename: &image_filename,
                });
            let edits_url = format!("{}/images/edits", resolved.base_url);
            let resp = client
                .post(&edits_url)
                .bearer_auth(&resolved.api_key)
                .header(reqwest::header::CONTENT_TYPE, content_type)
                .body(body_bytes)
                .send()
                .await
                .map_err(|e| AppError::Other(format!("图生图 /images/edits 请求失败: {e}")))?;

            let status = resp.status();
            let text = resp
                .text()
                .await
                .map_err(|e| AppError::Other(format!("读取图生图响应失败: {e}")))?;
            if status.is_success() {
                let json_body: Value = serde_json::from_str(&text).unwrap_or_else(|_| {
                    json!({ "message": text.chars().take(240).collect::<String>() })
                });
                return parse_openai_image_outputs(&json_body);
            }
            if !matches!(status.as_u16(), 404 | 405) {
                let json_body: Value = serde_json::from_str(&text).unwrap_or_else(|_| {
                    json!({ "message": text.chars().take(240).collect::<String>() })
                });
                return Err(AppError::Other(extract_remote_error_message(
                    &json_body,
                    Some(status.as_u16()),
                )));
            }
        }
    }

    let url = format!("{}/images/generations", resolved.base_url);
    let mut payload = Map::new();
    payload.insert("model".to_string(), json!(record.model));
    payload.insert("prompt".to_string(), json!(effective_prompt));
    payload.insert("n".to_string(), json!(count));
    payload.insert("size".to_string(), json!(size));

    if !is_official_openai {
        if let Some(neg) = &record.negative_prompt {
            payload.insert("negative_prompt".to_string(), json!(neg));
        }
    }

    if record.mode == "i2i" {
        if let Some(img) = source_image.filter(|s| !s.trim().is_empty()) {
            payload.insert("image".to_string(), json!(img));
            payload.insert("reference_image".to_string(), json!(img));
            if let Some(s) = strength {
                payload.insert("strength".to_string(), json!(s.clamp(0.1, 1.0)));
            }
        }
    }

    let resp = client
        .post(&url)
        .bearer_auth(&resolved.api_key)
        .json(&Value::Object(payload))
        .send()
        .await
        .map_err(|e| AppError::Other(format!("生图请求失败: {e}")))?;

    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| AppError::Other(format!("读取生图响应失败: {e}")))?;
    let json_body: Value = serde_json::from_str(&text)
        .unwrap_or_else(|_| json!({ "message": text.chars().take(240).collect::<String>() }));
    if !status.is_success() {
        return Err(AppError::Other(extract_remote_error_message(
            &json_body,
            Some(status.as_u16()),
        )));
    }
    parse_openai_image_outputs(&json_body)
}

#[tauri::command]
pub async fn generate_video(input: GenerateVideoInput) -> AppResult<MediaGeneration> {
    let prompt = input.prompt.trim().to_string();
    if prompt.is_empty() {
        return Err(AppError::InvalidInput("分镜描述 (Prompt) 不能为空".to_string()));
    }
    let mode = match input.mode.trim() {
        "i2v" => "i2v".to_string(),
        _ => "t2v".to_string(),
    };
    let duration_secs = input.duration_secs.clamp(3, 30);
    let now = now_ms();
    let id = format!("media_{}", Uuid::new_v4());
    let pool = db::pool()?;

    let mut effective_prompt = prompt.clone();
    if let Some(motion) = input
        .camera_motion
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if !effective_prompt.contains(motion) {
            effective_prompt.push_str(&format!("，运镜：{motion}"));
        }
    }

    let base_url_override = input
        .base_url_override
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let mut record = MediaGeneration {
        id,
        kind: "video".to_string(),
        mode: mode.clone(),
        provider: input.provider.trim().to_string(),
        model: input.model.trim().to_string(),
        prompt,
        negative_prompt: None,
        aspect_ratio: input.aspect_ratio.trim().to_string(),
        resolution: input.resolution.trim().to_string(),
        duration_secs: Some(duration_secs),
        status: "queued".to_string(),
        progress: 10,
        remote_task_id: None,
        output_urls: Vec::new(),
        thumbnail_url: input
            .first_frame_data_url
            .as_ref()
            .filter(|u| !u.starts_with("data:"))
            .cloned(),
        source_image_url: input.first_frame_data_url.clone(),
        error_message: None,
        base_url_override: base_url_override.clone(),
        created_at: now,
        updated_at: now,
    };

    let resolved = match resolve_media_provider(
        &pool,
        &record.provider,
        base_url_override.as_deref(),
    )
    .await
    {
        Ok(r) => r,
        Err(e) => {
            record.status = "failed".to_string();
            record.progress = 0;
            record.error_message = Some(e.to_string());
            record.updated_at = now_ms();
            insert_media_generation(&pool, &record).await?;
            return Ok(record);
        }
    };

    let is_minimax = is_minimax_video_target(&resolved.provider_id, &record.model);
    let result = submit_video_api(
        &resolved,
        is_minimax,
        &record,
        &effective_prompt,
        duration_secs,
        input.first_frame_data_url.as_deref(),
        input.last_frame_data_url.as_deref(),
    )
    .await;

    match result {
        Ok(VideoSubmitOutcome::AsyncTask { task_id }) => {
            record.remote_task_id = Some(task_id);
            record.status = "running".to_string();
            record.progress = 15;
            record.error_message = None;
            record.updated_at = now_ms();
            remember_video_base_url_override(&record.id, input.base_url_override.as_deref());
        }
        Ok(VideoSubmitOutcome::Immediate {
            output_urls,
            thumbnail_url,
        }) => {
            record.status = "succeeded".to_string();
            record.progress = 100;
            record.output_urls = output_urls;
            if thumbnail_url.is_some() {
                record.thumbnail_url = thumbnail_url;
            }
            record.error_message = None;
            record.updated_at = now_ms();
        }
        Err(err) => {
            record.status = "failed".to_string();
            record.progress = 0;
            record.error_message = Some(sanitize_error(&err.to_string(), &resolved.api_key));
            record.updated_at = now_ms();
        }
    }

    insert_media_generation(&pool, &record).await?;
    Ok(record)
}

async fn submit_video_api(
    resolved: &ResolvedMediaProvider,
    is_minimax: bool,
    record: &MediaGeneration,
    effective_prompt: &str,
    duration_secs: i64,
    first_frame: Option<&str>,
    last_frame: Option<&str>,
) -> AppResult<VideoSubmitOutcome> {
    let client = build_http_client()?;

    if is_minimax {
        let url = format!("{}/video_generation", resolved.base_url);
        let mut payload = Map::new();
        payload.insert("model".to_string(), json!(record.model));
        payload.insert("prompt".to_string(), json!(effective_prompt));
        payload.insert(
            "duration".to_string(),
            json!(normalize_minimax_duration(duration_secs)),
        );
        payload.insert(
            "resolution".to_string(),
            json!(normalize_minimax_resolution(&record.resolution)),
        );
        payload.insert("prompt_optimizer".to_string(), json!(true));
        if record.mode == "i2v" {
            if let Some(first) = first_frame.filter(|s| !s.trim().is_empty()) {
                payload.insert("first_frame_image".to_string(), json!(first));
            }
        }
        if let Some(last) = last_frame.filter(|s| !s.trim().is_empty()) {
            payload.insert("last_frame_image".to_string(), json!(last));
        }

        let resp = client
            .post(&url)
            .bearer_auth(&resolved.api_key)
            .json(&Value::Object(payload))
            .send()
            .await
            .map_err(|e| AppError::Other(format!("MiniMax 视频任务提交失败: {e}")))?;

        let status = resp.status();
        let text = resp
            .text()
            .await
            .map_err(|e| AppError::Other(format!("读取 MiniMax 视频响应失败: {e}")))?;
        let json_body: Value = serde_json::from_str(&text)
            .unwrap_or_else(|_| json!({ "message": text.chars().take(240).collect::<String>() }));
        if !status.is_success() {
            return Err(AppError::Other(extract_remote_error_message(
                &json_body,
                Some(status.as_u16()),
            )));
        }
        return parse_video_submit_response(&json_body, true);
    }

    // OpenAI / Custom OpenAI-compatible / NewAPI: try /video/generations -> /videos -> /videos/generations
    let endpoints = [
        ("video/generations", format!("{}/video/generations", resolved.base_url)),
        ("videos", format!("{}/videos", resolved.base_url)),
        ("videos/generations", format!("{}/videos/generations", resolved.base_url)),
    ];

    let build_payload = |route: &str, image_mode: &str| -> Value {
        let mut payload = Map::new();
        payload.insert("model".to_string(), json!(record.model));
        payload.insert("prompt".to_string(), json!(effective_prompt));
        payload.insert("aspect_ratio".to_string(), json!(record.aspect_ratio));
        payload.insert("duration".to_string(), json!(duration_secs));
        payload.insert("resolution".to_string(), json!(record.resolution));
        payload.insert(
            "size".to_string(),
            json!(map_video_size_for_model(
                &record.model,
                &record.aspect_ratio,
                &record.resolution
            )),
        );
        if route == "videos" {
            payload.insert("seconds".to_string(), json!(duration_secs.to_string()));
        }
        let first_opt = first_frame.map(str::trim).filter(|s| !s.is_empty());
        let last_opt = last_frame.map(str::trim).filter(|s| !s.is_empty());
        match image_mode {
            "wan3_media" => {
                let mut media_items = Vec::new();
                if let Some(first) = first_opt {
                    media_items.push(json!({ "type": "first_frame", "url": first }));
                }
                if let Some(last) = last_opt {
                    media_items.push(json!({ "type": "last_frame", "url": last }));
                }
                if !media_items.is_empty() {
                    payload.insert(
                        "metadata".to_string(),
                        json!({ "input": { "media": media_items } }),
                    );
                }
            }
            "input_reference" => {
                if let Some(first) = first_opt {
                    payload.insert("input_reference".to_string(), json!(first));
                }
                if let Some(last) = last_opt {
                    payload.insert("last_frame_image".to_string(), json!(last));
                }
            }
            _ => {
                if let Some(first) = first_opt {
                    payload.insert("image".to_string(), json!(first));
                    payload.insert("first_frame_image".to_string(), json!(first));
                }
                if let Some(last) = last_opt {
                    payload.insert("last_frame_image".to_string(), json!(last));
                }
            }
        }
        Value::Object(payload)
    };

    let default_image_mode = if is_wan3_video_model(&record.model) {
        "wan3_media"
    } else {
        "standard"
    };

    let mut last_err = AppError::Other("视频任务提交失败".to_string());
    let mut preferred_business_err: Option<String> = None;
    for (idx, (route, endpoint)) in endpoints.iter().enumerate() {
        let mut image_mode = default_image_mode;
        let mut tried_wan3 = image_mode == "wan3_media";
        let mut tried_input_ref = image_mode == "input_reference";

        loop {
            let body_value = build_payload(route, image_mode);
            let resp = client
                .post(endpoint)
                .bearer_auth(&resolved.api_key)
                .json(&body_value)
                .send()
                .await
                .map_err(|e| AppError::Other(format!("视频任务请求失败: {e}")))?;

            let status = resp.status();
            let text = resp
                .text()
                .await
                .map_err(|e| AppError::Other(format!("读取视频任务响应失败: {e}")))?;
            let json_body: Value = serde_json::from_str(&text)
                .unwrap_or_else(|_| json!({ "message": text.chars().take(240).collect::<String>() }));

            if status.is_success() {
                return parse_video_submit_response(&json_body, false);
            }

            let err_msg = extract_remote_error_message(&json_body, Some(status.as_u16()));
            let lower_err = err_msg.to_ascii_lowercase();

            // 网关要求 wan3 metadata.input.media 或 input_reference 传图协议时自动切换重试
            if status.as_u16() == 400 && first_frame.map(str::trim).filter(|s| !s.is_empty()).is_some() {
                if lower_err.contains("metadata.input.media") && !tried_wan3 {
                    image_mode = "wan3_media";
                    tried_wan3 = true;
                    continue;
                }
                if lower_err.contains("input_reference") && !tried_input_ref {
                    image_mode = "input_reference";
                    tried_input_ref = true;
                    continue;
                }
            }

            record_video_route_error(&mut preferred_business_err, status.as_u16(), &err_msg);
            let try_next = should_try_next_video_endpoint(status.as_u16(), &err_msg);
            last_err = AppError::Other(err_msg);
            if idx + 1 < endpoints.len() && try_next {
                break;
            }
            return Err(preferred_business_err
                .map(AppError::Other)
                .unwrap_or(last_err));
        }
    }

    Err(preferred_business_err
        .map(AppError::Other)
        .unwrap_or(last_err))
}

#[tauri::command]
pub async fn poll_video_generation(id: String) -> AppResult<MediaGeneration> {
    let pool = db::pool()?;
    let Some(mut record) = get_media_generation_by_id(&pool, &id).await? else {
        return Err(AppError::NotFound(format!("未找到媒体生成记录: {id}")));
    };

    if record.status == "succeeded" || record.status == "failed" {
        return Ok(record);
    }

    let Some(task_id) = record.remote_task_id.clone() else {
        record.status = "failed".to_string();
        record.error_message = Some("缺少远程视频任务 ID".to_string());
        record.updated_at = now_ms();
        update_media_generation_state(&pool, &record).await?;
        return Ok(record);
    };

    let base_url_override = record
        .base_url_override
        .clone()
        .or_else(|| get_video_base_url_override(&record.id));
    let resolved = resolve_media_provider(
        &pool,
        &record.provider,
        base_url_override.as_deref(),
    )
    .await?;
    let is_minimax = is_minimax_video_target(&resolved.provider_id, &record.model);
    let client = build_http_client()?;

    let poll_result = if is_minimax {
        poll_minimax_video(&client, &resolved, &task_id, record.progress).await
    } else {
        poll_openai_video(&client, &resolved, &task_id, record.progress).await
    };

    match poll_result {
        Ok(outcome) => {
            record.status = outcome.status;
            record.progress = outcome.progress;
            if !outcome.output_urls.is_empty() {
                record.output_urls = outcome.output_urls;
            }
            if outcome.thumbnail_url.is_some() {
                record.thumbnail_url = outcome.thumbnail_url;
            }
            record.error_message = outcome
                .error_message
                .map(|m| sanitize_error(&m, &resolved.api_key));
            record.updated_at = now_ms();
            if record.status == "succeeded" || record.status == "failed" {
                clear_video_base_url_override(&record.id);
            }
            update_media_generation_state(&pool, &record).await?;
            Ok(record)
        }
        Err(err) => Err(AppError::Other(sanitize_error(
            &err.to_string(),
            &resolved.api_key,
        ))),
    }
}

async fn poll_minimax_video(
    client: &reqwest::Client,
    resolved: &ResolvedMediaProvider,
    task_id: &str,
    prev_progress: i64,
) -> AppResult<VideoPollOutcome> {
    let mut url = reqwest::Url::parse(&format!("{}/query/video_generation", resolved.base_url))
        .map_err(|e| AppError::Other(format!("构建 MiniMax 轮询 URL 失败: {e}")))?;
    url.query_pairs_mut().append_pair("task_id", task_id);

    let resp = client
        .get(url)
        .bearer_auth(&resolved.api_key)
        .send()
        .await
        .map_err(|e| AppError::Other(format!("MiniMax 视频轮询失败: {e}")))?;

    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| AppError::Other(format!("读取 MiniMax 轮询响应失败: {e}")))?;
    let json_body: Value = serde_json::from_str(&text)
        .unwrap_or_else(|_| json!({ "message": text.chars().take(240).collect::<String>() }));
    if !status.is_success() {
        return Err(AppError::Other(extract_remote_error_message(
            &json_body,
            Some(status.as_u16()),
        )));
    }

    let mut outcome = parse_video_poll_response(&json_body, true, prev_progress);

    if outcome.status == "succeeded" && outcome.output_urls.is_empty() {
        if let Some(file_id) = outcome.minimax_file_id.as_deref() {
            let mut file_url =
                reqwest::Url::parse(&format!("{}/files/retrieve", resolved.base_url))
                    .map_err(|e| AppError::Other(format!("构建 MiniMax 文件下载 URL 失败: {e}")))?;
            file_url.query_pairs_mut().append_pair("file_id", file_id);

            let file_resp = client
                .get(file_url)
                .bearer_auth(&resolved.api_key)
                .send()
                .await
                .map_err(|e| AppError::Other(format!("获取 MiniMax 视频下载地址失败: {e}")))?;
            if file_resp.status().is_success() {
                let file_text = file_resp.text().await.unwrap_or_default();
                if let Ok(file_json) = serde_json::from_str::<Value>(&file_text) {
                    if let Some(download_url) = file_json
                        .pointer("/file/download_url")
                        .or_else(|| file_json.get("download_url"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        outcome.output_urls.push(download_url.to_string());
                    }
                }
            }
        }
    }

    Ok(outcome)
}

async fn poll_openai_video(
    client: &reqwest::Client,
    resolved: &ResolvedMediaProvider,
    task_id: &str,
    prev_progress: i64,
) -> AppResult<VideoPollOutcome> {
    let endpoints = [
        format!("{}/videos/{task_id}", resolved.base_url),
        format!("{}/video/generations/{task_id}", resolved.base_url),
        format!("{}/videos/generations/{task_id}", resolved.base_url),
    ];

    let mut last_err = AppError::Other("轮询视频任务失败".to_string());
    let mut preferred_business_err: Option<String> = None;
    let mut fallback_succeeded: Option<VideoPollOutcome> = None;

    for (idx, endpoint) in endpoints.iter().enumerate() {
        let resp = client
            .get(endpoint)
            .bearer_auth(&resolved.api_key)
            .send()
            .await
            .map_err(|e| AppError::Other(format!("轮询视频状态失败: {e}")))?;

        let status = resp.status();
        let text = resp
            .text()
            .await
            .map_err(|e| AppError::Other(format!("读取视频轮询响应失败: {e}")))?;
        let json_body: Value = serde_json::from_str(&text)
            .unwrap_or_else(|_| json!({ "message": text.chars().take(240).collect::<String>() }));

        if status.is_success() {
            let outcome = parse_video_poll_response(&json_body, false, prev_progress);
            // 若该路由标记成功但尚未给出直链，继续尝试下一个兼容路由（如 /video/generations/{id}）补齐视频地址
            if outcome.status == "succeeded" && outcome.output_urls.is_empty() && idx + 1 < endpoints.len() {
                fallback_succeeded = Some(outcome);
                continue;
            }
            return Ok(outcome);
        }

        let err_msg = extract_remote_error_message(&json_body, Some(status.as_u16()));
        record_video_route_error(&mut preferred_business_err, status.as_u16(), &err_msg);
        let try_next = should_try_next_video_endpoint(status.as_u16(), &err_msg);
        last_err = AppError::Other(err_msg);
        if idx + 1 < endpoints.len() && try_next {
            continue;
        }
        if let Some(prev) = fallback_succeeded {
            return Ok(prev);
        }
        return Err(preferred_business_err
            .map(AppError::Other)
            .unwrap_or(last_err));
    }

    if let Some(prev) = fallback_succeeded {
        return Ok(prev);
    }
    Err(preferred_business_err
        .map(AppError::Other)
        .unwrap_or(last_err))
}

#[tauri::command]
pub async fn delete_media_generation(id: String) -> AppResult<()> {
    let pool = db::pool()?;
    delete_media_generation_from_pool(&pool, &id).await
}

#[tauri::command]
pub async fn save_media_to_disk(url_or_data: String, suggested_name: String) -> AppResult<String> {
    let target_dir = dirs::download_dir()
        .or_else(dirs::home_dir)
        .ok_or_else(|| AppError::Other("无法定位本机 Downloads 目录".to_string()))?;
    save_media_to_dir(&target_dir, &url_or_data, &suggested_name).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn setup_test_pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        db::apply_migrations(&pool).await.unwrap();
        pool
    }

    fn make_record(id: &str, kind: &str, created_at: i64) -> MediaGeneration {
        MediaGeneration {
            id: id.to_string(),
            kind: kind.to_string(),
            mode: if kind == "image" { "t2i" } else { "t2v" }.to_string(),
            provider: "openai".to_string(),
            model: if kind == "image" {
                "gpt-image-1"
            } else {
                "sora-2"
            }
            .to_string(),
            prompt: "Architectural studio daylight".to_string(),
            negative_prompt: Some("blurry".to_string()),
            aspect_ratio: "16:9".to_string(),
            resolution: if kind == "image" { "2K" } else { "1080p" }.to_string(),
            duration_secs: if kind == "video" { Some(5) } else { None },
            status: if kind == "image" {
                "succeeded"
            } else {
                "running"
            }
            .to_string(),
            progress: if kind == "image" { 100 } else { 15 },
            remote_task_id: if kind == "video" {
                Some("task_123".to_string())
            } else {
                None
            },
            output_urls: if kind == "image" {
                vec!["data:image/png;base64,iVBORw0KGgo=".to_string()]
            } else {
                Vec::new()
            },
            thumbnail_url: None,
            source_image_url: None,
            error_message: None,
            base_url_override: if kind == "video" {
                Some("https://relay.example.com/v1".to_string())
            } else {
                None
            },
            created_at,
            updated_at: created_at,
        }
    }

    #[tokio::test]
    async fn sqlite_media_generations_crud_and_filtering() {
        let pool = setup_test_pool().await;

        let img = make_record("m_img_1", "image", 1000);
        let vid = make_record("m_vid_1", "video", 2000);
        insert_media_generation(&pool, &img).await.unwrap();
        insert_media_generation(&pool, &vid).await.unwrap();

        let all = list_media_generations_from_pool(&pool, None, Some(10))
            .await
            .unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].id, "m_vid_1");
        assert_eq!(all[1].id, "m_img_1");

        let only_images = list_media_generations_from_pool(&pool, Some("image"), None)
            .await
            .unwrap();
        assert_eq!(only_images.len(), 1);
        assert_eq!(only_images[0].output_urls, vec!["data:image/png;base64,iVBORw0KGgo="]);

        // Update video record after poll
        let mut updated_vid = vid.clone();
        updated_vid.status = "succeeded".to_string();
        updated_vid.progress = 100;
        updated_vid.output_urls = vec!["https://cdn.example.com/demo.mp4".to_string()];
        updated_vid.updated_at = 3000;
        update_media_generation_state(&pool, &updated_vid)
            .await
            .unwrap();

        let fetched = get_media_generation_by_id(&pool, "m_vid_1")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(fetched.status, "succeeded");
        assert_eq!(fetched.progress, 100);
        assert_eq!(
            fetched.output_urls,
            vec!["https://cdn.example.com/demo.mp4".to_string()]
        );

        delete_media_generation_from_pool(&pool, "m_img_1")
            .await
            .unwrap();
        assert!(get_media_generation_by_id(&pool, "m_img_1")
            .await
            .unwrap()
            .is_none());
    }

    #[tokio::test]
    async fn resolves_openai_minimax_and_custom_provider_urls() {
        let pool = setup_test_pool().await;

        sqlx::query(
            "INSERT INTO api_keys (provider, api_key, storage, preview, updated_at)
             VALUES ('openai', 'sk-openai-1234', 'plain', 'sk-…1234', 1),
                    ('minimaxi', 'sk-cp-5678', 'plain', 'sk-…5678', 1),
                    ('custom:relay_1', 'sk-relay-9999', 'plain', '…9999', 1)",
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO custom_providers
             (id, name, protocol, base_url, model_ids, selected_model_id, enabled,
              supports_thinking, supports_tools, stream_mode, created_at, updated_at)
             VALUES
             ('custom:relay_1', 'Relay', 'openai-compatible', 'https://relay.example.com/v1/chat/completions',
              '[\"flux-pro-1.1\"]', 'flux-pro-1.1', 1, 0, 0, 'auto', 1, 1)",
        )
        .execute(&pool)
        .await
        .unwrap();

        let openai = resolve_media_provider(&pool, "openai", None).await.unwrap();
        assert_eq!(openai.base_url, "https://api.openai.com/v1");
        assert_eq!(openai.api_key, "sk-openai-1234");

        let minimax = resolve_media_provider(&pool, "minimaxi", None)
            .await
            .unwrap();
        assert_eq!(minimax.base_url, "https://api.minimax.io/v1");
        assert!(is_minimax_image_target("minimaxi", "image-01"));
        assert!(is_minimax_video_target("openai", "MiniMax-Hailuo-02"));

        let custom = resolve_media_provider(&pool, "custom:relay_1", None)
            .await
            .unwrap();
        assert_eq!(custom.base_url, "https://relay.example.com/v1");
        assert_eq!(custom.api_key, "sk-relay-9999");

        // Built-in openai & minimaxi honor base_url_override and normalize it
        let openai_override = resolve_media_provider(
            &pool,
            "openai",
            Some("https://llm.quwork.cn/"),
        )
        .await
        .unwrap();
        assert_eq!(openai_override.base_url, "https://llm.quwork.cn/v1");
        assert_eq!(openai_override.api_key, "sk-openai-1234");

        let minimax_override = resolve_media_provider(
            &pool,
            "minimaxi",
            Some("https://api.minimaxi.com/v1/chat/completions"),
        )
        .await
        .unwrap();
        assert_eq!(minimax_override.base_url, "https://api.minimaxi.com/v1");
        assert_eq!(minimax_override.api_key, "sk-cp-5678");

        // Blank override falls back to official default URL
        let blank_override = resolve_media_provider(&pool, "openai", Some("   "))
            .await
            .unwrap();
        assert_eq!(blank_override.base_url, "https://api.openai.com/v1");

        // Invalid non-https override is rejected
        assert!(resolve_media_provider(
            &pool,
            "openai",
            Some("http://remote-insecure.example.com/v1")
        )
        .await
        .is_err());

        // Root gateway without /v1 gets normalized to /v1
        assert_eq!(
            normalize_media_base_url("https://gateway.example.com/").unwrap(),
            "https://gateway.example.com/v1"
        );
        assert!(normalize_media_base_url("http://remote-insecure.example.com/v1").is_err());
        assert!(normalize_media_base_url("http://localhost:8080").is_ok());
    }

    #[test]
    fn custom_providers_are_never_routed_to_minimax_native_endpoints() {
        assert!(!is_minimax_image_target("custom:relay_1", "image-01"));
        assert!(!is_minimax_image_target(" custom:quwork ", "image-01-live"));
        assert!(!is_minimax_video_target(
            "custom:relay_1",
            "MiniMax-Hailuo-02"
        ));
        assert!(!is_minimax_video_target(
            " custom:quwork ",
            "minimax-hailuo-2.3"
        ));

        // Built-in minimaxi and non-custom providers keep native MiniMax detection
        assert!(is_minimax_image_target("minimaxi", "image-01"));
        assert!(is_minimax_image_target("minimaxi", "any-model"));
        assert!(is_minimax_image_target("openai", "image-01-live"));
        assert!(!is_minimax_image_target("openai", "gpt-image-1"));

        assert!(is_minimax_video_target("minimaxi", "MiniMax-Hailuo-02"));
        assert!(is_minimax_video_target("minimaxi", "any-video"));
        assert!(is_minimax_video_target("openai", "MiniMax-Hailuo-02"));
        assert!(!is_minimax_video_target("openai", "sora-2"));
    }

    #[test]
    fn should_try_next_video_endpoint_respects_auth_billing_and_route_mismatches() {
        // Auth, billing, quota, and rate-limit errors must never retry another endpoint
        assert!(!should_try_next_video_endpoint(401, "Unauthorized"));
        assert!(!should_try_next_video_endpoint(402, "Insufficient Balance"));
        assert!(!should_try_next_video_endpoint(403, "Forbidden"));
        assert!(!should_try_next_video_endpoint(429, "Too Many Requests"));
        assert!(!should_try_next_video_endpoint(
            400,
            "上游返回 HTTP 400: insufficient quota for model"
        ));
        assert!(!should_try_next_video_endpoint(
            500,
            "Upstream balance depleted"
        ));
        assert!(!should_try_next_video_endpoint(
            400,
            "invalid_api_key provided"
        ));
        assert!(!should_try_next_video_endpoint(
            500,
            "rate_limit reached on upstream"
        ));
        assert!(!should_try_next_video_endpoint(
            400,
            "Unauthorized token"
        ));

        // Missing routes and route/schema/upstream-distributor mismatches retry next route
        assert!(should_try_next_video_endpoint(404, "Not Found"));
        assert!(should_try_next_video_endpoint(405, "Method Not Allowed"));
        assert!(should_try_next_video_endpoint(501, "Not Implemented"));
        assert!(should_try_next_video_endpoint(
            418,
            "Invalid URL (POST /v1/video/generations)"
        ));
        assert!(should_try_next_video_endpoint(
            418,
            "Unrecognized request URL"
        ));
        assert!(should_try_next_video_endpoint(
            400,
            "invalid field for /v1/video/generations"
        ));
        assert!(should_try_next_video_endpoint(
            422,
            "unprocessable entity"
        ));
        assert!(should_try_next_video_endpoint(
            500,
            "channel distributor mismatch on /v1/video/generations"
        ));
        assert!(should_try_next_video_endpoint(502, "Bad Gateway"));
        assert!(should_try_next_video_endpoint(503, "Service Unavailable"));

        // Non-retryable unrelated client errors stay false
        assert!(!should_try_next_video_endpoint(413, "Payload Too Large"));
    }

    #[test]
    fn media_inputs_deserialize_optional_base_url_override() {
        let img_without: GenerateImageInput = serde_json::from_value(json!({
            "provider": "openai",
            "model": "gpt-image-1",
            "mode": "t2i",
            "prompt": "hello",
            "aspectRatio": "1:1",
            "resolution": "1K"
        }))
        .unwrap();
        assert!(img_without.base_url_override.is_none());

        let img_with: GenerateImageInput = serde_json::from_value(json!({
            "provider": "openai",
            "model": "gpt-image-1",
            "mode": "t2i",
            "prompt": "hello",
            "aspectRatio": "1:1",
            "resolution": "1K",
            "baseUrlOverride": "https://llm.quwork.cn"
        }))
        .unwrap();
        assert_eq!(
            img_with.base_url_override.as_deref(),
            Some("https://llm.quwork.cn")
        );

        let vid_with: GenerateVideoInput = serde_json::from_value(json!({
            "provider": "openai",
            "model": "sora-2",
            "mode": "t2v",
            "prompt": "hello",
            "aspectRatio": "16:9",
            "resolution": "720p",
            "baseUrlOverride": "https://llm.quwork.cn/v1"
        }))
        .unwrap();
        assert_eq!(
            vid_with.base_url_override.as_deref(),
            Some("https://llm.quwork.cn/v1")
        );
    }

    #[test]
    fn maps_aspect_ratio_and_resolution_to_standard_sizes() {
        assert_eq!(map_openai_image_size("1:1", "1K", "gpt-image-1"), "1024x1024");
        assert_eq!(map_openai_image_size("16:9", "1K", "gpt-image-1"), "1536x1024");
        assert_eq!(map_openai_image_size("16:9", "2K", "gpt-image-1"), "1536x1024");
        assert_eq!(map_openai_image_size("9:16", "1K", "gpt-image-1"), "1024x1536");
        assert_eq!(map_openai_image_size("9:16", "2K", "gpt-image-1"), "1024x1536");
        assert_eq!(map_openai_image_size("3:4", "1K", "gpt-image-1"), "1024x1536");
        assert_eq!(map_openai_image_size("21:9", "1K", "gpt-image-1"), "1536x1024");
        assert_eq!(map_openai_image_size("16:9", "2K", "gpt-image-2.5"), "1536x1024");
        assert_eq!(map_openai_image_size("4:3", "1K", "dall-e-3"), "1792x1024");
        assert_eq!(map_openai_image_size("16:9", "2K", "dall-e-3"), "1792x1024");
        assert_eq!(map_openai_image_size("9:16", "2K", "dall-e-3"), "1024x1792");
        assert_eq!(map_openai_image_size("16:9", "2K", "flux-pro"), "1792x1024");
        assert_eq!(normalize_minimax_aspect_ratio("21:9"), "21:9");
        assert_eq!(normalize_minimax_aspect_ratio("weird"), "1:1");
        assert_eq!(normalize_minimax_duration(5), 6);
        assert_eq!(normalize_minimax_duration(10), 10);
        assert_eq!(normalize_minimax_resolution("1080p"), "1080P");
        assert_eq!(normalize_minimax_resolution("720p"), "768P");
    }

    #[test]
    fn builds_valid_multipart_body_for_openai_image_edits() {
        let (ct, body) = build_openai_image_edits_multipart(&OpenAiImageEditMultipart {
            boundary: "TestBound",
            model: "gpt-image-1",
            prompt: "make it sunny",
            count: 1,
            size: "1536x1024",
            image_bytes: b"\x89PNG",
            image_mime: "image/png",
            image_filename: "source.png",
        });
        assert_eq!(ct, "multipart/form-data; boundary=TestBound");
        let text = String::from_utf8_lossy(&body);
        assert!(text.contains("name=\"model\"\r\n\r\ngpt-image-1"));
        assert!(text.contains("name=\"size\"\r\n\r\n1536x1024"));
        assert!(text.contains("name=\"image\"; filename=\"source.png\""));
        assert!(text.contains("Content-Type: image/png"));
        assert!(text.ends_with("--TestBound--\r\n"));
    }

    #[tokio::test]
    async fn persists_base_url_override_and_normalizes_api_key_in_sqlite() {
        let pool = setup_test_pool().await;
        sqlx::query(
            "INSERT INTO api_keys (provider, api_key, storage, preview, updated_at)
             VALUES ('openai', '  Bearer sk-norm-9999  ', 'plain', 'sk-…9999', 1)",
        )
        .execute(&pool)
        .await
        .unwrap();

        let resolved = resolve_media_provider(&pool, "openai", None).await.unwrap();
        assert_eq!(resolved.api_key, "sk-norm-9999");

        let vid = make_record("m_vid_persist", "video", 5000);
        insert_media_generation(&pool, &vid).await.unwrap();
        let loaded = get_media_generation_by_id(&pool, "m_vid_persist")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            loaded.base_url_override.as_deref(),
            Some("https://relay.example.com/v1")
        );
    }

    #[tokio::test]
    async fn resolves_encrypted_enc_v1_api_key_for_media_provider() {
        let pool = setup_test_pool().await;
        let dir = tempfile::tempdir().unwrap();
        let master_key = crate::commands::settings::load_or_create_master_key_at(
            &dir.path().join("claw.master.key"),
        )
        .unwrap();

        crate::commands::settings::write_api_key_to_pool_with_key(
            &pool,
            "openai",
            "Bearer sk-media-enc-4321",
            &master_key,
        )
        .await
        .unwrap();

        let resolved = resolve_media_provider_inner(&pool, "openai", None, Some(&master_key))
            .await
            .unwrap();
        assert_eq!(resolved.api_key, "sk-media-enc-4321");
    }

    #[test]
    fn parses_openai_and_minimax_media_payloads() {
        let oai_b64 = json!({ "data": [{ "b64_json": "aGVsbG8=" }] });
        assert_eq!(
            parse_openai_image_outputs(&oai_b64).unwrap(),
            vec!["data:image/png;base64,aGVsbG8=".to_string()]
        );

        let mm_urls = json!({
            "base_resp": { "status_code": 0, "status_msg": "success" },
            "data": { "image_urls": ["https://minimax.example/1.png"] }
        });
        assert_eq!(
            parse_minimax_image_outputs(&mm_urls).unwrap(),
            vec!["https://minimax.example/1.png".to_string()]
        );

        let mm_video_submit = json!({
            "task_id": "mm_task_42",
            "base_resp": { "status_code": 0, "status_msg": "success" }
        });
        assert_eq!(
            parse_video_submit_response(&mm_video_submit, true).unwrap(),
            VideoSubmitOutcome::AsyncTask {
                task_id: "mm_task_42".to_string()
            }
        );

        let oai_video_done = json!({
            "status": "completed",
            "video_url": "https://cdn.example.com/out.mp4",
            "thumbnail_url": "https://cdn.example.com/thumb.jpg"
        });
        let polled = parse_video_poll_response(&oai_video_done, false, 40);
        assert_eq!(polled.status, "succeeded");
        assert_eq!(polled.progress, 100);
        assert_eq!(
            polled.output_urls,
            vec!["https://cdn.example.com/out.mp4".to_string()]
        );

        // NewAPI / QuWork /v1/videos/{id} completed payload with metadata.url
        let quwork_done = json!({
            "id": "task_123",
            "status": "completed",
            "progress": 100,
            "metadata": { "url": "https://oss.example.com/wan3.mp4" }
        });
        let polled_qw = parse_video_poll_response(&quwork_done, false, 30);
        assert_eq!(polled_qw.status, "succeeded");
        assert_eq!(polled_qw.output_urls, vec!["https://oss.example.com/wan3.mp4"]);

        // NewAPI /v1/video/generations/{id} IN_PROGRESS with "30%" string & FAILURE with JSON result_url
        let newapi_progress = json!({
            "code": "success",
            "data": { "status": "IN_PROGRESS", "progress": "30%" }
        });
        let polled_prog = parse_video_poll_response(&newapi_progress, false, 10);
        assert_eq!(polled_prog.status, "running");
        assert_eq!(polled_prog.progress, 30);

        let newapi_failure = json!({
            "code": "success",
            "data": {
                "status": "FAILURE",
                "fail_reason": "Image resolution must be at least 240x240",
                "result_url": "{\"error\":{\"message\":\"bad\"}}"
            }
        });
        let polled_fail = parse_video_poll_response(&newapi_failure, false, 30);
        assert_eq!(polled_fail.status, "failed");
        assert!(polled_fail.output_urls.is_empty());
        assert!(polled_fail
            .error_message
            .as_deref()
            .unwrap()
            .contains("240x240"));

        assert!(is_wan3_video_model("wan3.0-video"));
        assert!(!is_wan3_video_model("sora-2"));

        assert_eq!(map_video_size_for_model("wan3.0-video", "16:9", "480p"), "480P");
        assert_eq!(map_video_size_for_model("wan3.0-video", "16:9", "720p"), "720P");
        assert_eq!(map_video_size_for_model("wan3.0-video", "16:9", "1080p"), "1080P");
        assert_eq!(map_video_size_for_model("wan3.0-video", "9:16", "auto"), "720P");
        assert_eq!(map_video_size_for_model("MiniMax-H3", "16:9", "720p"), "1280x720");
        assert_eq!(map_video_size_for_model("sora-2", "16:9", "1080p"), "1920x1080");

        let mut preferred: Option<String> = None;
        record_video_route_error(
            &mut preferred,
            400,
            "上游返回 HTTP 400: Wan3 size must be 480P, 720P, or 1080P",
        );
        record_video_route_error(
            &mut preferred,
            404,
            "上游返回 HTTP 404: Invalid URL (POST /v1/videos/generations)",
        );
        assert_eq!(
            preferred.as_deref(),
            Some("上游返回 HTTP 400: Wan3 size must be 480P, 720P, or 1080P")
        );
    }

    #[tokio::test]
    async fn decodes_data_urls_sanitizes_filenames_and_saves_to_disk() {
        // Base64 decoding
        let (raw_png, mime_png) = decode_data_url("data:image/png;base64,aGVsbG8=").unwrap();
        assert_eq!(raw_png, b"hello");
        assert_eq!(mime_png, "image/png");

        // UTF-8 percent-encoded SVG decoding
        let (raw_svg, mime_svg) =
            decode_data_url("data:image/svg+xml;charset=utf-8,%3Csvg%3Eok%3C%2Fsvg%3E").unwrap();
        assert_eq!(raw_svg, b"<svg>ok</svg>");
        assert_eq!(mime_svg, "image/svg+xml");

        // Filename sanitization prevents path traversal
        assert_eq!(
            sanitize_download_filename("../../etc/passwd", "png"),
            "passwd.png"
        );
        assert_eq!(
            sanitize_download_filename("my:art*01", "svg"),
            "my-art-01.svg"
        );

        // Saving to temp directory
        let dir = tempfile::tempdir().unwrap();
        let saved_path = save_media_to_dir(
            dir.path(),
            "data:image/png;base64,aGVsbG8=",
            "../unsafe/studio-shot",
        )
        .await
        .unwrap();
        let path = PathBuf::from(&saved_path);
        assert!(path.starts_with(dir.path()));
        assert_eq!(path.file_name().unwrap().to_str().unwrap(), "studio-shot.png");
        assert_eq!(std::fs::read(&path).unwrap(), b"hello");

        // Duplicate filename gets numeric suffix instead of overwriting
        let saved_second = save_media_to_dir(
            dir.path(),
            "data:image/png;base64,d29ybGQ=",
            "studio-shot.png",
        )
        .await
        .unwrap();
        let second_path = PathBuf::from(&saved_second);
        assert_eq!(
            second_path.file_name().unwrap().to_str().unwrap(),
            "studio-shot-1.png"
        );
        assert_eq!(std::fs::read(&second_path).unwrap(), b"world");
    }
}
