use std::time::Duration;

use serde_json::Value;

use crate::commands::minimax::MiniMaxStreamEvent;
use crate::error::{AppError, AppResult};

use super::chat::{custom_chat_http_error, is_non_retryable_auto_error};
use super::parser::parse_custom_non_stream_response;
use super::types::{
    alternate_protocol, apply_chat_auth_headers, chat_endpoint, protocol_to_db, stream_mode_to_db,
    validate_custom_base_url, CustomProviderChatTestInput, CustomProviderChatTestResult,
    CustomProviderProtocol, CustomProviderStreamMode,
};

fn test_chat_body(input: &CustomProviderChatTestInput) -> Value {
    match input.protocol {
        CustomProviderProtocol::OpenAiCompatible => serde_json::json!({
            "model": input.model.trim(),
            "messages": [{ "role": "user", "content": "Reply exactly: OK" }],
            "max_tokens": 32,
            "stream": false
        }),
        CustomProviderProtocol::AnthropicCompatible => serde_json::json!({
            "model": input.model.trim(),
            "messages": [{ "role": "user", "content": "Reply exactly: OK" }],
            "max_tokens": 32,
            "stream": false
        }),
    }
}

pub(super) fn summarize_chat_test_events(
    events: &[MiniMaxStreamEvent],
) -> (bool, bool, Option<String>) {
    let mut has_text = false;
    let mut has_thinking = false;
    let mut text_preview = None;
    let mut thinking_preview = None;
    for event in events {
        match event {
            MiniMaxStreamEvent::TextDelta { text } if !text.trim().is_empty() => {
                has_text = true;
                if text_preview.is_none() {
                    text_preview = Some(text.trim().chars().take(120).collect());
                }
            }
            MiniMaxStreamEvent::ThinkingDelta { thinking } if !thinking.trim().is_empty() => {
                has_thinking = true;
                if thinking_preview.is_none() {
                    thinking_preview = Some(thinking.trim().chars().take(120).collect());
                }
            }
            _ => {}
        }
    }
    (has_text, has_thinking, text_preview.or(thinking_preview))
}

pub(super) async fn test_custom_provider_chat_inner(
    input: &CustomProviderChatTestInput,
) -> AppResult<CustomProviderChatTestResult> {
    if input.api_key.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "自定义模型 API Key 不能为空".to_string(),
        ));
    }
    if input.model.trim().is_empty() {
        return Err(AppError::InvalidInput("Model ID 不能为空".to_string()));
    }

    let primary_result = test_custom_provider_chat_protocol(input, input.protocol).await;
    if primary_result.is_ok() || input.stream_mode != CustomProviderStreamMode::Auto {
        return primary_result;
    }

    let primary_error = primary_result.unwrap_err();
    if is_non_retryable_auto_error(&primary_error.to_string()) {
        return Err(primary_error);
    }
    let fallback_protocol = alternate_protocol(input.protocol);
    test_custom_provider_chat_protocol(input, fallback_protocol)
        .await
        .map_err(|fallback_error| {
            AppError::Other(format!(
                "Custom provider test protocol fallback failed. Primary {}: {primary_error}; fallback {}: {fallback_error}",
                protocol_to_db(input.protocol),
                protocol_to_db(fallback_protocol),
            ))
        })
}

async fn test_custom_provider_chat_protocol(
    input: &CustomProviderChatTestInput,
    protocol: CustomProviderProtocol,
) -> AppResult<CustomProviderChatTestResult> {
    let base_url = validate_custom_base_url(&input.base_url)?;
    let endpoint = chat_endpoint(protocol, &base_url);
    let client = crate::util::apply_configured_proxy(reqwest::Client::builder())
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(|e| AppError::Other(format!("Custom provider client build failed: {e}")))?;
    let request = apply_chat_auth_headers(
        protocol,
        client.post(&endpoint).json(&test_chat_body(input)),
        &input.api_key,
    );
    let response = request
        .send()
        .await
        .map_err(|e| AppError::Other(format!("Custom provider test request failed: {e}")))?;
    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(AppError::Other(custom_chat_http_error(
            status, &endpoint, &body,
        )));
    }

    let value = response.json::<Value>().await.map_err(|e| {
        AppError::Other(format!(
            "Custom provider test JSON invalid ({endpoint}): {e}"
        ))
    })?;
    let events = parse_custom_non_stream_response(protocol, &value);
    let (has_text, has_thinking, preview) = summarize_chat_test_events(&events);

    if !has_text && !has_thinking {
        return Err(AppError::Other(format!(
            "Custom provider test returned no text or thinking [protocol={}, model={}, endpoint={}, streamMode={}]",
            protocol_to_db(protocol),
            input.model.trim(),
            endpoint,
            stream_mode_to_db(input.stream_mode),
        )));
    }

    Ok(CustomProviderChatTestResult {
        endpoint,
        protocol,
        stream_mode: input.stream_mode,
        has_text,
        has_thinking,
        preview,
    })
}
