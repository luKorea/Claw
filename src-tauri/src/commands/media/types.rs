use std::time::Duration;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::SqlitePool;

use crate::error::{AppError, AppResult};
use crate::util::{normalize_openai_api_key, sanitize_secret};

const OPENAI_MEDIA_BASE_URL: &str = "https://api.openai.com/v1";
const MINIMAX_MEDIA_BASE_URL: &str = "https://api.minimax.io/v1";
const MEDIA_USER_AGENT: &str = "claw-client/2.0";
const MEDIA_REQUEST_TIMEOUT_SECS: u64 = 120;

pub(super) fn now_ms() -> i64 {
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
pub(super) struct MediaGenerationRow {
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

pub async fn resolve_media_provider(
    pool: &SqlitePool,
    provider: &str,
    base_url_override: Option<&str>,
) -> AppResult<ResolvedMediaProvider> {
    resolve_media_provider_inner(pool, provider, base_url_override, None).await
}

pub(super) async fn resolve_media_provider_inner(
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

// ── Shared HTTP & Error Utilities ───────────────────────────────────────────

pub(super) fn sanitize_error(message: &str, api_key: &str) -> String {
    sanitize_secret(message, api_key)
}

pub(super) fn build_http_client() -> AppResult<reqwest::Client> {
    crate::util::apply_configured_proxy(reqwest::Client::builder())
        .timeout(Duration::from_secs(MEDIA_REQUEST_TIMEOUT_SECS))
        .user_agent(MEDIA_USER_AGENT)
        .build()
        .map_err(|e| AppError::Other(format!("初始化 HTTP 客户端失败: {e}")))
}

pub(super) fn extract_remote_error_message(body: &Value, status_code: Option<u16>) -> String {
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
