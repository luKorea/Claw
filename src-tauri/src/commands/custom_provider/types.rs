use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::util::{normalize_openai_api_key, sanitize_secret};

pub(super) const CUSTOM_PROVIDER_USER_AGENT: &str = "claw-client/2.0";
pub(super) const CUSTOM_PROVIDER_CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
pub(super) const AUTO_VISIBLE_OUTPUT_TIMEOUT: Duration = Duration::from_secs(45);
pub(super) const STREAM_CHUNK_IDLE_TIMEOUT: Duration = Duration::from_secs(90);
pub(super) const NON_STREAM_READ_TIMEOUT: Duration = Duration::from_secs(180);

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomProviderStreamInput {
    pub(super) request_id: String,
    pub(super) protocol: CustomProviderProtocol,
    pub(super) stream_mode: CustomProviderStreamMode,
    #[serde(default)]
    pub(super) fallback_protocol: Option<CustomProviderProtocol>,
    pub(super) base_url: String,
    pub(super) api_key: String,
    pub(super) body: Value,
    #[serde(default)]
    pub(super) fallback_body: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomProviderModelsInput {
    pub(super) protocol: CustomProviderProtocol,
    pub(super) base_url: String,
    pub(super) api_key: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub enum CustomProviderProtocol {
    #[serde(rename = "openai-compatible", alias = "open-ai-compatible")]
    OpenAiCompatible,
    #[serde(rename = "anthropic-compatible")]
    AnthropicCompatible,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum CustomProviderStreamMode {
    #[default]
    Auto,
    Stream,
    NonStream,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomProviderConfigInput {
    #[serde(default)]
    pub(super) id: Option<String>,
    pub(super) name: String,
    pub(super) protocol: CustomProviderProtocol,
    pub(super) base_url: String,
    pub(super) model_ids: Vec<String>,
    pub(super) selected_model_id: String,
    pub(super) supports_thinking: bool,
    pub(super) supports_tools: bool,
    #[serde(default)]
    pub(super) stream_mode: CustomProviderStreamMode,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CustomProviderConfigPatch {
    pub(super) name: Option<String>,
    pub(super) protocol: Option<CustomProviderProtocol>,
    pub(super) base_url: Option<String>,
    pub(super) model_ids: Option<Vec<String>>,
    pub(super) selected_model_id: Option<String>,
    pub(super) enabled: Option<bool>,
    pub(super) supports_thinking: Option<bool>,
    pub(super) supports_tools: Option<bool>,
    pub(super) stream_mode: Option<CustomProviderStreamMode>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomProviderConfig {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) protocol: CustomProviderProtocol,
    pub(super) base_url: String,
    pub(super) model_ids: Vec<String>,
    pub(super) selected_model_id: String,
    pub(super) enabled: bool,
    pub(super) supports_thinking: bool,
    pub(super) supports_tools: bool,
    pub(super) stream_mode: CustomProviderStreamMode,
    pub(super) created_at: i64,
    pub(super) updated_at: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomProviderChatTestInput {
    pub(super) protocol: CustomProviderProtocol,
    pub(super) stream_mode: CustomProviderStreamMode,
    pub(super) base_url: String,
    pub(super) api_key: String,
    pub(super) model: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomProviderChatTestResult {
    pub(super) endpoint: String,
    pub(super) protocol: CustomProviderProtocol,
    pub(super) stream_mode: CustomProviderStreamMode,
    pub(super) has_text: bool,
    pub(super) has_thinking: bool,
    pub(super) preview: Option<String>,
}

pub(super) fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub(super) fn protocol_to_db(protocol: CustomProviderProtocol) -> &'static str {
    match protocol {
        CustomProviderProtocol::OpenAiCompatible => "openai-compatible",
        CustomProviderProtocol::AnthropicCompatible => "anthropic-compatible",
    }
}

pub(super) fn protocol_from_db(raw: &str) -> AppResult<CustomProviderProtocol> {
    match raw {
        "openai-compatible" => Ok(CustomProviderProtocol::OpenAiCompatible),
        "anthropic-compatible" => Ok(CustomProviderProtocol::AnthropicCompatible),
        _ => Err(AppError::InvalidInput(format!(
            "未知自定义 Provider 协议: {raw}"
        ))),
    }
}

pub(super) fn stream_mode_to_db(mode: CustomProviderStreamMode) -> &'static str {
    match mode {
        CustomProviderStreamMode::Auto => "auto",
        CustomProviderStreamMode::Stream => "stream",
        CustomProviderStreamMode::NonStream => "non-stream",
    }
}

pub(super) fn stream_mode_from_db(raw: &str) -> AppResult<CustomProviderStreamMode> {
    match raw {
        "auto" => Ok(CustomProviderStreamMode::Auto),
        "stream" => Ok(CustomProviderStreamMode::Stream),
        "non-stream" => Ok(CustomProviderStreamMode::NonStream),
        _ => Err(AppError::InvalidInput(format!(
            "未知自定义 Provider 流模式: {raw}"
        ))),
    }
}

pub fn validate_custom_base_url(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| AppError::InvalidInput(format!("自定义 Base URL 无效: {e}")))?;
    let host = parsed.host_str().unwrap_or_default();
    let is_local_http =
        parsed.scheme() == "http" && matches!(host, "localhost" | "127.0.0.1" | "::1");
    if parsed.scheme() != "https" && !is_local_http {
        return Err(AppError::InvalidInput(
            "自定义 Base URL 必须使用 https，或本地 localhost http".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

pub(super) fn base_url_has_empty_path(base_url: &str) -> bool {
    reqwest::Url::parse(base_url)
        .ok()
        .map(|url| url.path().trim_matches('/').is_empty())
        .unwrap_or(false)
}

pub(super) fn chat_endpoint(protocol: CustomProviderProtocol, base_url: &str) -> String {
    match protocol {
        CustomProviderProtocol::OpenAiCompatible => openai_chat_endpoint(base_url),
        CustomProviderProtocol::AnthropicCompatible => anthropic_chat_endpoint(base_url),
    }
}

pub(super) fn alternate_protocol(protocol: CustomProviderProtocol) -> CustomProviderProtocol {
    match protocol {
        CustomProviderProtocol::OpenAiCompatible => CustomProviderProtocol::AnthropicCompatible,
        CustomProviderProtocol::AnthropicCompatible => CustomProviderProtocol::OpenAiCompatible,
    }
}

fn openai_chat_endpoint(base_url: &str) -> String {
    let base = base_url.trim_end_matches('/');
    let lower = base.to_ascii_lowercase();
    if lower.ends_with("/chat/completions") {
        return base.to_string();
    }
    if lower.ends_with("/models") {
        let prefix = &base[..base.len() - "/models".len()];
        return format!("{prefix}/chat/completions");
    }
    if base_url_has_empty_path(base_url) {
        return format!("{base}/v1/chat/completions");
    }
    format!("{base}/chat/completions")
}

fn anthropic_chat_endpoint(base_url: &str) -> String {
    let base = base_url.trim_end_matches('/');
    let lower = base.to_ascii_lowercase();
    if lower.ends_with("/messages") {
        return base.to_string();
    }
    if lower.ends_with("/models") {
        let prefix = &base[..base.len() - "/models".len()];
        return format!("{prefix}/messages");
    }
    if lower.ends_with("/v1") {
        return format!("{base}/messages");
    }
    format!("{base}/v1/messages")
}

pub(super) fn sanitize_error(message: &str, api_key: &str) -> String {
    sanitize_secret(message, api_key)
}

pub(super) fn apply_openai_auth_headers(
    request: reqwest::RequestBuilder,
    api_key: &str,
) -> reqwest::RequestBuilder {
    let key = normalize_openai_api_key(api_key);
    request
        .bearer_auth(&key)
        .header("api-key", key.clone())
        .header("x-api-key", key)
        .header("Accept", "application/json")
        .header("User-Agent", CUSTOM_PROVIDER_USER_AGENT)
}

pub(super) fn apply_anthropic_auth_headers(
    request: reqwest::RequestBuilder,
    api_key: &str,
) -> reqwest::RequestBuilder {
    request
        .header("x-api-key", api_key.trim())
        .header("anthropic-version", "2023-06-01")
        .header("Accept", "application/json")
        .header("User-Agent", CUSTOM_PROVIDER_USER_AGENT)
}

pub(super) fn apply_chat_auth_headers(
    protocol: CustomProviderProtocol,
    request: reqwest::RequestBuilder,
    api_key: &str,
) -> reqwest::RequestBuilder {
    match protocol {
        CustomProviderProtocol::OpenAiCompatible => apply_openai_auth_headers(request, api_key),
        CustomProviderProtocol::AnthropicCompatible => {
            apply_anthropic_auth_headers(request, api_key)
        }
    }
}
