use std::collections::HashSet;
use std::time::Duration;

use serde_json::Value;
use sqlx::SqlitePool;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::util::normalize_openai_api_key;

use super::types::{
    base_url_has_empty_path, now_ms, protocol_from_db, protocol_to_db, stream_mode_from_db,
    stream_mode_to_db, validate_custom_base_url, CustomProviderConfig, CustomProviderConfigInput,
    CustomProviderConfigPatch, CustomProviderModelsInput, CustomProviderProtocol,
    CUSTOM_PROVIDER_USER_AGENT,
};

fn make_custom_provider_id() -> String {
    format!("custom:{}", Uuid::new_v4())
}

fn is_custom_provider_id(id: &str) -> bool {
    let Some(suffix) = id.strip_prefix("custom:") else {
        return false;
    };
    !suffix.is_empty()
        && suffix
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn normalize_model_ids(ids: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for id in ids {
        let id = id.trim();
        if id.is_empty() || !seen.insert(id.to_string()) {
            continue;
        }
        out.push(id.to_string());
    }
    out
}

fn validate_custom_provider_config(config: &CustomProviderConfig) -> AppResult<()> {
    if !is_custom_provider_id(&config.id) {
        return Err(AppError::InvalidInput(
            "自定义 Provider ID 无效".to_string(),
        ));
    }
    if config.name.trim().is_empty() {
        return Err(AppError::InvalidInput("模型名称不能为空".to_string()));
    }
    if config.model_ids.is_empty() {
        return Err(AppError::InvalidInput("至少需要一个 Model ID".to_string()));
    }
    if config.selected_model_id.trim().is_empty() {
        return Err(AppError::InvalidInput("默认 Model ID 不能为空".to_string()));
    }
    if !config.model_ids.contains(&config.selected_model_id) {
        return Err(AppError::InvalidInput(
            "默认 Model ID 必须在模型列表中".to_string(),
        ));
    }
    validate_custom_base_url(&config.base_url)?;
    Ok(())
}

pub(super) fn config_from_input(input: CustomProviderConfigInput) -> CustomProviderConfig {
    let model_ids = normalize_model_ids(input.model_ids);
    let selected_model_id = input.selected_model_id.trim().to_string();
    let selected_model_id = if !selected_model_id.is_empty() {
        selected_model_id
    } else {
        model_ids.first().cloned().unwrap_or_default()
    };
    let timestamp = now_ms();
    CustomProviderConfig {
        id: input.id.unwrap_or_else(make_custom_provider_id),
        name: input.name.trim().to_string(),
        protocol: input.protocol,
        base_url: input.base_url.trim().trim_end_matches('/').to_string(),
        model_ids,
        selected_model_id,
        enabled: true,
        supports_thinking: input.supports_thinking,
        supports_tools: input.supports_tools,
        stream_mode: input.stream_mode,
        created_at: timestamp,
        updated_at: timestamp,
    }
}

pub(super) fn apply_config_patch(
    current: CustomProviderConfig,
    patch: CustomProviderConfigPatch,
) -> CustomProviderConfig {
    let model_ids = patch
        .model_ids
        .map(normalize_model_ids)
        .unwrap_or(current.model_ids);
    let selected_model_id = patch
        .selected_model_id
        .map(|value| value.trim().to_string())
        .unwrap_or_else(|| current.selected_model_id.clone());
    let selected_model_id = if selected_model_id.is_empty() {
        model_ids.first().cloned().unwrap_or_default()
    } else {
        selected_model_id
    };

    CustomProviderConfig {
        id: current.id,
        name: patch
            .name
            .map(|value| value.trim().to_string())
            .unwrap_or(current.name),
        protocol: patch.protocol.unwrap_or(current.protocol),
        base_url: patch
            .base_url
            .map(|value| value.trim().trim_end_matches('/').to_string())
            .unwrap_or(current.base_url),
        model_ids,
        selected_model_id,
        enabled: patch.enabled.unwrap_or(current.enabled),
        supports_thinking: patch.supports_thinking.unwrap_or(current.supports_thinking),
        supports_tools: patch.supports_tools.unwrap_or(current.supports_tools),
        stream_mode: patch.stream_mode.unwrap_or(current.stream_mode),
        created_at: current.created_at,
        updated_at: now_ms(),
    }
}

pub(super) async fn upsert_custom_provider(
    pool: &SqlitePool,
    config: &CustomProviderConfig,
) -> AppResult<()> {
    validate_custom_provider_config(config)?;
    let model_ids = serde_json::to_string(&config.model_ids)?;
    sqlx::query(
        "INSERT INTO custom_providers
          (id, name, protocol, base_url, model_ids, selected_model_id, enabled,
           supports_thinking, supports_tools, stream_mode, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
         ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          protocol = excluded.protocol,
          base_url = excluded.base_url,
          model_ids = excluded.model_ids,
          selected_model_id = excluded.selected_model_id,
          enabled = excluded.enabled,
          supports_thinking = excluded.supports_thinking,
          supports_tools = excluded.supports_tools,
          stream_mode = excluded.stream_mode,
          updated_at = excluded.updated_at",
    )
    .bind(&config.id)
    .bind(&config.name)
    .bind(protocol_to_db(config.protocol))
    .bind(&config.base_url)
    .bind(model_ids)
    .bind(&config.selected_model_id)
    .bind(if config.enabled { 1_i64 } else { 0_i64 })
    .bind(if config.supports_thinking {
        1_i64
    } else {
        0_i64
    })
    .bind(if config.supports_tools { 1_i64 } else { 0_i64 })
    .bind(stream_mode_to_db(config.stream_mode))
    .bind(config.created_at)
    .bind(config.updated_at)
    .execute(pool)
    .await?;
    Ok(())
}

type CustomProviderRow = (
    String,
    String,
    String,
    String,
    String,
    String,
    i64,
    i64,
    i64,
    String,
    i64,
    i64,
);

fn custom_provider_from_row(row: CustomProviderRow) -> AppResult<CustomProviderConfig> {
    let (
        id,
        name,
        protocol,
        base_url,
        model_ids,
        selected_model_id,
        enabled,
        supports_thinking,
        supports_tools,
        stream_mode,
        created_at,
        updated_at,
    ) = row;
    Ok(CustomProviderConfig {
        id,
        name,
        protocol: protocol_from_db(&protocol)?,
        base_url,
        model_ids: serde_json::from_str(&model_ids)?,
        selected_model_id,
        enabled: enabled != 0,
        supports_thinking: supports_thinking != 0,
        supports_tools: supports_tools != 0,
        stream_mode: stream_mode_from_db(&stream_mode)?,
        created_at,
        updated_at,
    })
}

pub(super) async fn get_custom_provider_from_pool(
    pool: &SqlitePool,
    id: &str,
) -> AppResult<Option<CustomProviderConfig>> {
    if !is_custom_provider_id(id) {
        return Err(AppError::InvalidInput(
            "自定义 Provider ID 无效".to_string(),
        ));
    }
    let row = sqlx::query_as::<_, CustomProviderRow>(
        "SELECT id, name, protocol, base_url, model_ids, selected_model_id, enabled,
                supports_thinking, supports_tools, stream_mode, created_at, updated_at
         FROM custom_providers
         WHERE id = ?1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?;
    match row {
        Some(row) => Ok(Some(custom_provider_from_row(row)?)),
        None => Ok(None),
    }
}

pub(super) async fn list_custom_providers_from_pool(
    pool: &SqlitePool,
) -> AppResult<Vec<CustomProviderConfig>> {
    let rows = sqlx::query_as::<_, CustomProviderRow>(
        "SELECT id, name, protocol, base_url, model_ids, selected_model_id, enabled,
                supports_thinking, supports_tools, stream_mode, created_at, updated_at
         FROM custom_providers
         ORDER BY created_at ASC",
    )
    .fetch_all(pool)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(custom_provider_from_row(row)?);
    }
    Ok(out)
}

pub(super) async fn delete_custom_provider_from_pool(
    pool: &SqlitePool,
    id: &str,
) -> AppResult<()> {
    if !is_custom_provider_id(id) {
        return Err(AppError::InvalidInput(
            "自定义 Provider ID 无效".to_string(),
        ));
    }
    let mut tx = pool.begin().await?;
    sqlx::query("DELETE FROM custom_providers WHERE id = ?1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM api_keys WHERE provider = ?1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO api_key_metadata
          (provider, configured, preview, metadata_known, updated_at)
         VALUES (?1, 0, NULL, 1, ?2)
         ON CONFLICT(provider) DO UPDATE SET
          configured = 0,
          preview = NULL,
          metadata_known = 1,
          updated_at = excluded.updated_at",
    )
    .bind(id)
    .bind(now_ms())
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

pub(super) fn models_endpoints(protocol: CustomProviderProtocol, base_url: &str) -> Vec<String> {
    match protocol {
        CustomProviderProtocol::OpenAiCompatible => openai_model_endpoints(base_url),
        CustomProviderProtocol::AnthropicCompatible => anthropic_model_endpoints(base_url),
    }
}

fn openai_model_endpoints(base_url: &str) -> Vec<String> {
    let base = base_url.trim_end_matches('/');
    let lower = base.to_ascii_lowercase();
    if lower.ends_with("/models") {
        return vec![base.to_string()];
    }
    if lower.ends_with("/chat/completions") {
        let prefix = &base[..base.len() - "/chat/completions".len()];
        return vec![format!("{prefix}/models")];
    }
    if base_url_has_empty_path(base_url) {
        vec![format!("{base}/v1/models"), format!("{base}/models")]
    } else {
        vec![format!("{base}/models")]
    }
}

fn anthropic_model_endpoints(base_url: &str) -> Vec<String> {
    let base = base_url.trim_end_matches('/');
    let lower = base.to_ascii_lowercase();
    if lower.ends_with("/models") {
        return vec![base.to_string()];
    }
    if lower.ends_with("/v1") {
        return vec![format!("{base}/models")];
    }
    if base_url_has_empty_path(base_url) {
        return vec![format!("{base}/v1/models"), format!("{base}/models")];
    }
    vec![format!("{base}/v1/models"), format!("{base}/models")]
}

pub(super) fn apply_custom_model_auth_headers(
    request: reqwest::RequestBuilder,
    api_key: &str,
) -> reqwest::RequestBuilder {
    let key = normalize_openai_api_key(api_key);
    request
        .bearer_auth(&key)
        .header("api-key", key.clone())
        .header("x-api-key", key)
        .header("anthropic-version", "2023-06-01")
        .header("Accept", "application/json")
        .header("User-Agent", CUSTOM_PROVIDER_USER_AGENT)
}

pub(super) fn custom_models_http_error(
    status: reqwest::StatusCode,
    url: &str,
    body: &str,
) -> String {
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return format!(
            "Custom provider models HTTP {status} ({url}): 鉴权失败，请检查 API Key 是否正确传入"
        );
    }
    let body = body.trim();
    if body.is_empty() {
        format!("Custom provider models HTTP {status} ({url})")
    } else {
        format!(
            "Custom provider models HTTP {status} ({url}): {}",
            body.chars().take(240).collect::<String>()
        )
    }
}

pub fn parse_custom_model_ids(value: &Value) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut ids = Vec::new();

    let mut push_id = |id: &str| {
        let trimmed = id.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
            ids.push(trimmed.to_string());
        }
    };

    let mut collect_array = |items: &[Value]| {
        for item in items {
            if let Some(id) = item.as_str() {
                push_id(id);
                continue;
            }
            if let Some(id) = item.get("id").and_then(Value::as_str) {
                push_id(id);
            }
        }
    };

    if let Some(data) = value.get("data").and_then(Value::as_array) {
        collect_array(data);
    }
    if let Some(models) = value.get("models").and_then(Value::as_array) {
        collect_array(models);
    }
    if let Some(items) = value.as_array() {
        collect_array(items);
    }
    ids
}

pub(super) async fn list_custom_provider_models_inner(
    input: &CustomProviderModelsInput,
) -> AppResult<Vec<String>> {
    if input.api_key.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "自定义模型 API Key 不能为空".to_string(),
        ));
    }

    let base_url = validate_custom_base_url(&input.base_url)?;
    let urls = models_endpoints(input.protocol, &base_url);
    let client = crate::util::apply_configured_proxy(reqwest::Client::builder())
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| AppError::Other(format!("Custom provider client build failed: {e}")))?;

    let mut last_error = None;
    for url in urls {
        let request = apply_custom_model_auth_headers(client.get(&url), &input.api_key);

        let response = match request.send().await {
            Ok(response) => response,
            Err(err) => {
                last_error = Some(format!(
                    "Custom provider models request failed ({url}): {err}"
                ));
                continue;
            }
        };

        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            last_error = Some(custom_models_http_error(status, &url, &body));
            continue;
        }

        let value = match response.json::<Value>().await {
            Ok(value) => value,
            Err(err) => {
                last_error = Some(format!(
                    "Custom provider models JSON invalid ({url}): {err}"
                ));
                continue;
            }
        };
        let ids = parse_custom_model_ids(&value);
        if !ids.is_empty() {
            return Ok(ids);
        }
        last_error = Some(format!("未获取到可用模型: {url}"));
    }

    Err(AppError::Other(format!(
        "自定义模型获取失败，请检查 API Key 或 Base URL。{}",
        last_error.unwrap_or_else(|| "代理未返回可用模型".to_string())
    )))
}
