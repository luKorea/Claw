use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::ipc::Channel;

use crate::commands::minimax::{
    find_sse_separator, parse_minimax_sse_block, MiniMaxParseState, MiniMaxStreamEvent,
    StreamCancelHandle,
};
use crate::error::{AppError, AppResult};
use crate::util::Utf8StreamDecoder;

use super::parser::{
    flush_oai_tools, parse_custom_non_stream_response, parse_openai_compatible_sse_block,
    CustomResponseOutcome, OaiParseState,
};
use super::types::{
    apply_chat_auth_headers, chat_endpoint, protocol_to_db, sanitize_error, stream_mode_to_db,
    validate_custom_base_url, CustomProviderProtocol, CustomProviderStreamInput,
    CustomProviderStreamMode, AUTO_VISIBLE_OUTPUT_TIMEOUT, CUSTOM_PROVIDER_CONNECT_TIMEOUT,
    NON_STREAM_READ_TIMEOUT, STREAM_CHUNK_IDLE_TIMEOUT,
};

static CANCEL_HANDLES: OnceLock<Mutex<HashMap<String, Arc<StreamCancelHandle>>>> = OnceLock::new();

fn cancel_registry() -> &'static Mutex<HashMap<String, Arc<StreamCancelHandle>>> {
    CANCEL_HANDLES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn with_cancel_registry<T>(
    f: impl FnOnce(&mut HashMap<String, Arc<StreamCancelHandle>>) -> T,
) -> AppResult<T> {
    let mut guard = cancel_registry()
        .lock()
        .map_err(|_| AppError::Other("Custom provider cancel registry poisoned".to_string()))?;
    Ok(f(&mut guard))
}

fn register_custom_stream_handle(request_id: &str) -> AppResult<Arc<StreamCancelHandle>> {
    with_cancel_registry(|map| {
        let handle = Arc::new(StreamCancelHandle::new(false));
        map.insert(request_id.to_string(), handle.clone());
        handle
    })
}

#[cfg(test)]
pub fn register_custom_stream(request_id: &str) -> AppResult<()> {
    let _ = register_custom_stream_handle(request_id)?;
    Ok(())
}

pub fn mark_custom_stream_cancelled(request_id: &str) -> AppResult<()> {
    with_cancel_registry(|map| {
        if let Some(handle) = map.get(request_id) {
            handle.cancel();
        } else {
            map.insert(
                request_id.to_string(),
                Arc::new(StreamCancelHandle::new(true)),
            );
        }
    })
}

pub fn clear_custom_stream(request_id: &str) -> AppResult<()> {
    with_cancel_registry(|map| {
        map.remove(request_id);
    })
}

#[cfg(test)]
pub fn is_custom_stream_cancelled(request_id: &str) -> AppResult<bool> {
    with_cancel_registry(|map| {
        map.get(request_id)
            .map(|h| h.is_cancelled())
            .unwrap_or(false)
    })
}

fn ensure_streaming_body(body: &Value) -> AppResult<Value> {
    let mut body = body.clone();
    let Some(obj) = body.as_object_mut() else {
        return Err(AppError::InvalidInput(
            "Custom provider request body must be an object".to_string(),
        ));
    };
    obj.insert("stream".to_string(), Value::Bool(true));
    Ok(body)
}

fn non_streaming_body(body: &Value) -> AppResult<Value> {
    let mut body = body.clone();
    let Some(obj) = body.as_object_mut() else {
        return Err(AppError::InvalidInput(
            "Custom provider request body must be an object".to_string(),
        ));
    };
    obj.insert("stream".to_string(), Value::Bool(false));
    obj.remove("stream_options");
    Ok(body)
}

fn send_event(on_event: &Channel<MiniMaxStreamEvent>, event: MiniMaxStreamEvent) -> AppResult<()> {
    on_event
        .send(event)
        .map_err(|e| AppError::Other(format!("Custom provider channel send failed: {e}")))
}

pub(super) fn is_non_retryable_auto_error(err_msg: &str) -> bool {
    let lower = err_msg.to_ascii_lowercase();
    for code in ["http 401", "http 402", "http 403", "http 429"] {
        if lower.contains(code) {
            return true;
        }
    }
    const NON_RETRYABLE_KEYWORDS: &[&str] = &[
        "invalid_api_key",
        "incorrect api key",
        "unauthorized",
        "authentication_error",
        "permission_error",
        "insufficient_quota",
        "insufficient balance",
        "quota exceeded",
        "balance",
        "rate_limit",
        "too many requests",
        "model_not_found",
        "model does not exist",
        "does not exist",
        "no available channel",
        "closedendpoint",
        "model_price_error",
        "鉴权失败",
    ];
    NON_RETRYABLE_KEYWORDS
        .iter()
        .any(|needle| lower.contains(needle))
}

pub(super) fn next_stream_chunk_timeout(
    enforce_visible_output_timeout: bool,
    outcome: &CustomResponseOutcome,
) -> Duration {
    if enforce_visible_output_timeout && !outcome.has_any_progress() {
        AUTO_VISIBLE_OUTPUT_TIMEOUT
    } else {
        STREAM_CHUNK_IDLE_TIMEOUT
    }
}

pub(super) fn should_abort_auto_stream_for_no_progress(
    enforce_visible_output_timeout: bool,
    outcome: &CustomResponseOutcome,
    elapsed: Duration,
) -> bool {
    enforce_visible_output_timeout
        && !outcome.has_any_progress()
        && elapsed >= AUTO_VISIBLE_OUTPUT_TIMEOUT
}

pub(super) fn custom_chat_http_error(status: reqwest::StatusCode, url: &str, body: &str) -> String {
    let detail = body.trim().chars().take(300).collect::<String>();
    if detail.is_empty() {
        format!("Custom provider chat HTTP {status} ({url})")
    } else {
        format!("Custom provider chat HTTP {status} ({url}): {detail}")
    }
}

fn observe_and_send_events(
    on_event: &Channel<MiniMaxStreamEvent>,
    events: Vec<MiniMaxStreamEvent>,
    outcome: &mut CustomResponseOutcome,
    emit_done: bool,
    skip_thinking: bool,
) -> AppResult<bool> {
    for event in events {
        match &event {
            MiniMaxStreamEvent::TextDelta { text } if !text.is_empty() => {
                outcome.has_text = true;
            }
            MiniMaxStreamEvent::ThinkingDelta { thinking } if !thinking.is_empty() => {
                outcome.has_thinking = true;
                if skip_thinking {
                    continue;
                }
            }
            MiniMaxStreamEvent::ToolUseStart { .. } => {
                outcome.has_tool_use = true;
            }
            MiniMaxStreamEvent::Done { stop_reason } => {
                outcome.stop_reason = stop_reason.clone();
                if emit_done {
                    send_event(on_event, event)?;
                }
                return Ok(true);
            }
            _ => {}
        }
        send_event(on_event, event)?;
    }
    Ok(false)
}

#[derive(Clone, Copy)]
struct StreamRequestOptions {
    emit_done: bool,
    enforce_visible_output_timeout: bool,
}

async fn stream_custom_request(
    input: &CustomProviderStreamInput,
    on_event: &Channel<MiniMaxStreamEvent>,
    client: &reqwest::Client,
    base_url: &str,
    opts: StreamRequestOptions,
    outcome: &mut CustomResponseOutcome,
    cancel: &StreamCancelHandle,
) -> AppResult<()> {
    let StreamRequestOptions {
        emit_done,
        enforce_visible_output_timeout,
    } = opts;
    if cancel.is_cancelled() {
        return Ok(());
    }
    let body = ensure_streaming_body(&input.body)?;
    let url = chat_endpoint(input.protocol, base_url);
    let request = apply_chat_auth_headers(
        input.protocol,
        client.post(&url).json(&body),
        &input.api_key,
    );

    let initial_timeout = next_stream_chunk_timeout(enforce_visible_output_timeout, outcome);
    let response = tokio::select! {
        biased;
        _ = cancel.wait_cancelled() => return Ok(()),
        res = tokio::time::timeout(initial_timeout, request.send()) => {
            res.map_err(|_| {
                AppError::Other(format!(
                    "Custom provider stream timed out waiting for response headers after {}s",
                    initial_timeout.as_secs()
                ))
            })?
            .map_err(|e| AppError::Other(format!("Custom provider request failed: {e}")))?
        }
    };
    if !response.status().is_success() {
        let status = response.status();
        let body = tokio::select! {
            biased;
            _ = cancel.wait_cancelled() => return Ok(()),
            res = tokio::time::timeout(Duration::from_secs(30), response.text()) => {
                res.ok().and_then(|r| r.ok()).unwrap_or_default()
            }
        };
        return Err(AppError::Other(custom_chat_http_error(status, &url, &body)));
    }

    let mut response = response;
    let mut buffer = String::new();
    let mut decoder = Utf8StreamDecoder::new();
    let started_at = Instant::now();
    let mut anthropic_state = MiniMaxParseState::default();
    let mut openai_anthropic_state = MiniMaxParseState::default();
    let mut oai_state = OaiParseState::default();

    loop {
        let chunk_timeout = next_stream_chunk_timeout(enforce_visible_output_timeout, outcome);
        let chunk_opt = tokio::select! {
            biased;
            _ = cancel.wait_cancelled() => return Ok(()),
            res = tokio::time::timeout(chunk_timeout, response.chunk()) => {
                res.map_err(|_| {
                    if enforce_visible_output_timeout && !outcome.has_any_progress() {
                        AppError::Other(
                            "Custom provider stream produced no chunks before fallback timeout"
                                .to_string(),
                        )
                    } else {
                        AppError::Other(format!(
                            "Custom provider stream idle timeout after {}s without chunks",
                            chunk_timeout.as_secs()
                        ))
                    }
                })?
                .map_err(|e| AppError::Other(format!("Custom provider stream read failed: {e}")))?
            }
        };
        let Some(chunk) = chunk_opt else {
            break;
        };
        if cancel.is_cancelled() {
            return Ok(());
        }
        buffer.push_str(&decoder.push(&chunk));
        while let Some((sep, sep_len)) = find_sse_separator(&buffer) {
            let block = buffer[..sep].to_string();
            buffer = buffer[sep + sep_len..].to_string();
            let events = match input.protocol {
                CustomProviderProtocol::OpenAiCompatible => parse_openai_compatible_sse_block(
                    &mut oai_state,
                    &mut openai_anthropic_state,
                    &block,
                ),
                CustomProviderProtocol::AnthropicCompatible => {
                    parse_minimax_sse_block(&mut anthropic_state, &block)
                }
            };
            if observe_and_send_events(on_event, events, outcome, emit_done, false)? {
                return Ok(());
            }
            if should_abort_auto_stream_for_no_progress(
                enforce_visible_output_timeout,
                outcome,
                started_at.elapsed(),
            ) {
                return Err(AppError::Other(
                    "Custom provider stream produced no progress before fallback timeout"
                        .to_string(),
                ));
            }
        }
        if should_abort_auto_stream_for_no_progress(
            enforce_visible_output_timeout,
            outcome,
            started_at.elapsed(),
        ) {
            return Err(AppError::Other(
                "Custom provider stream produced no progress before fallback timeout".to_string(),
            ));
        }
    }

    buffer.push_str(&decoder.finish());
    if !buffer.trim().is_empty() {
        let events = match input.protocol {
            CustomProviderProtocol::OpenAiCompatible => parse_openai_compatible_sse_block(
                &mut oai_state,
                &mut openai_anthropic_state,
                &buffer,
            ),
            CustomProviderProtocol::AnthropicCompatible => {
                parse_minimax_sse_block(&mut anthropic_state, &buffer)
            }
        };
        if observe_and_send_events(on_event, events, outcome, emit_done, false)? {
            return Ok(());
        }
    }

    let remaining_think = oai_state.think_splitter.finish();
    if !remaining_think.is_empty() {
        observe_and_send_events(on_event, remaining_think, outcome, emit_done, false)?;
    }

    let remaining_tools = flush_oai_tools(&mut oai_state);
    if !remaining_tools.is_empty() {
        observe_and_send_events(on_event, remaining_tools, outcome, emit_done, false)?;
    }

    let final_stop_reason = oai_state
        .pending_stop_reason
        .take()
        .or_else(|| outcome.stop_reason.clone());
    outcome.stop_reason = final_stop_reason.clone();

    if emit_done {
        send_event(
            on_event,
            MiniMaxStreamEvent::Done {
                stop_reason: final_stop_reason,
            },
        )?;
    }
    Ok(())
}

async fn non_stream_custom_request(
    input: &CustomProviderStreamInput,
    on_event: &Channel<MiniMaxStreamEvent>,
    client: &reqwest::Client,
    base_url: &str,
    skip_thinking: bool,
    cancel: &StreamCancelHandle,
) -> AppResult<CustomResponseOutcome> {
    if cancel.is_cancelled() {
        return Ok(CustomResponseOutcome::default());
    }
    let body = non_streaming_body(&input.body)?;
    let url = chat_endpoint(input.protocol, base_url);
    let request = apply_chat_auth_headers(
        input.protocol,
        client.post(&url).json(&body),
        &input.api_key,
    );
    let response = tokio::select! {
        biased;
        _ = cancel.wait_cancelled() => return Ok(CustomResponseOutcome::default()),
        res = tokio::time::timeout(NON_STREAM_READ_TIMEOUT, request.send()) => {
            res.map_err(|_| {
                AppError::Other(format!(
                    "Custom provider non-stream request timed out after {}s ({url})",
                    NON_STREAM_READ_TIMEOUT.as_secs()
                ))
            })?
            .map_err(|e| AppError::Other(format!("Custom provider request failed: {e}")))?
        }
    };
    if !response.status().is_success() {
        let status = response.status();
        let body = tokio::select! {
            biased;
            _ = cancel.wait_cancelled() => return Ok(CustomResponseOutcome::default()),
            res = tokio::time::timeout(Duration::from_secs(30), response.text()) => {
                res.ok().and_then(|r| r.ok()).unwrap_or_default()
            }
        };
        return Err(AppError::Other(custom_chat_http_error(status, &url, &body)));
    }

    let value = tokio::select! {
        biased;
        _ = cancel.wait_cancelled() => return Ok(CustomResponseOutcome::default()),
        res = tokio::time::timeout(NON_STREAM_READ_TIMEOUT, response.json::<Value>()) => {
            res.map_err(|_| {
                AppError::Other(format!(
                    "Custom provider non-stream body read timed out after {}s ({url})",
                    NON_STREAM_READ_TIMEOUT.as_secs()
                ))
            })?
            .map_err(|e| AppError::Other(format!("Custom provider JSON invalid ({url}): {e}")))?
        }
    };
    if cancel.is_cancelled() {
        return Ok(CustomResponseOutcome::default());
    }
    let events = parse_custom_non_stream_response(input.protocol, &value);
    let mut outcome = CustomResponseOutcome::default();
    observe_and_send_events(on_event, events, &mut outcome, true, skip_thinking)?;
    Ok(outcome)
}

async fn auto_custom_request(
    input: &CustomProviderStreamInput,
    on_event: &Channel<MiniMaxStreamEvent>,
    client: &reqwest::Client,
    base_url: &str,
    cancel: &StreamCancelHandle,
    emitted_progress: &mut bool,
) -> AppResult<()> {
    let mut outcome = CustomResponseOutcome::default();
    let stream_result = stream_custom_request(
        input,
        on_event,
        client,
        base_url,
        StreamRequestOptions {
            emit_done: false,
            enforce_visible_output_timeout: true,
        },
        &mut outcome,
        cancel,
    )
    .await;
    if outcome.has_any_progress() {
        *emitted_progress = true;
    }
    if cancel.is_cancelled() {
        return Ok(());
    }

    match stream_result {
        Ok(()) if outcome.has_any_progress() => {
            send_event(
                on_event,
                MiniMaxStreamEvent::Done {
                    stop_reason: outcome.stop_reason.clone(),
                },
            )?;
            Ok(())
        }
        Ok(()) => {
            // 流正常结束但未产出任何内容（0 进度），尝试非流式回退
            let ns_outcome =
                non_stream_custom_request(input, on_event, client, base_url, false, cancel)
                    .await?;
            if ns_outcome.has_any_progress() {
                *emitted_progress = true;
            }
            Ok(())
        }
        Err(stream_error) => {
            // 一旦已向前端发过任何 ThinkingDelta/ToolUseStart/TextDelta，绝不触发回退重发重复块
            if outcome.has_any_progress() {
                return Err(stream_error);
            }
            // 明确认证 / 余额 / 限流 / 模型不存在等非协议错误直接止损，不做无意义重试
            if is_non_retryable_auto_error(&stream_error.to_string()) {
                return Err(stream_error);
            }
            let ns_outcome =
                non_stream_custom_request(input, on_event, client, base_url, false, cancel)
                    .await
                    .map_err(|fallback_error| {
                        AppError::Other(format!(
                            "Custom provider auto mode failed. Stream: {stream_error}; fallback: {fallback_error}"
                        ))
                    })?;
            if ns_outcome.has_any_progress() {
                *emitted_progress = true;
            }
            Ok(())
        }
    }
}

pub(super) fn protocol_fallback_input(
    input: &CustomProviderStreamInput,
) -> Option<CustomProviderStreamInput> {
    let protocol = input.fallback_protocol?;
    let body = input.fallback_body.clone()?;
    if protocol == input.protocol || !body.is_object() {
        return None;
    }
    Some(CustomProviderStreamInput {
        request_id: input.request_id.clone(),
        protocol,
        stream_mode: CustomProviderStreamMode::Auto,
        fallback_protocol: None,
        base_url: input.base_url.clone(),
        api_key: input.api_key.clone(),
        body,
        fallback_body: None,
    })
}

async fn stream_custom_inner(
    input: &CustomProviderStreamInput,
    on_event: &Channel<MiniMaxStreamEvent>,
    cancel: &StreamCancelHandle,
) -> AppResult<()> {
    if input.request_id.trim().is_empty() {
        return Err(AppError::InvalidInput("requestId 不能为空".to_string()));
    }
    if input.api_key.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "自定义模型 API Key 不能为空".to_string(),
        ));
    }
    if cancel.is_cancelled() {
        return Ok(());
    }

    let base_url = validate_custom_base_url(&input.base_url)?;
    // 不设置总时长 timeout（避免推理模型长输出 >120s 被中途掐断），改为建连超时 + 逐块空闲超时
    let client = crate::util::apply_configured_proxy(reqwest::Client::builder())
        .connect_timeout(CUSTOM_PROVIDER_CONNECT_TIMEOUT)
        .build()
        .map_err(|e| AppError::Other(format!("Custom provider client build failed: {e}")))?;

    match input.stream_mode {
        CustomProviderStreamMode::Stream => {
            let mut outcome = CustomResponseOutcome::default();
            stream_custom_request(
                input,
                on_event,
                &client,
                &base_url,
                StreamRequestOptions {
                    emit_done: true,
                    enforce_visible_output_timeout: false,
                },
                &mut outcome,
                cancel,
            )
            .await?;
        }
        CustomProviderStreamMode::NonStream => {
            non_stream_custom_request(input, on_event, &client, &base_url, false, cancel).await?;
        }
        CustomProviderStreamMode::Auto => {
            let mut emitted_progress = false;
            let primary_result = auto_custom_request(
                input,
                on_event,
                &client,
                &base_url,
                cancel,
                &mut emitted_progress,
            )
            .await;
            if let Err(primary_error) = primary_result {
                if !cancel.is_cancelled()
                    && !emitted_progress
                    && !is_non_retryable_auto_error(&primary_error.to_string())
                {
                    if let Some(fallback_input) = protocol_fallback_input(input) {
                        auto_custom_request(
                            &fallback_input,
                            on_event,
                            &client,
                            &base_url,
                            cancel,
                            &mut emitted_progress,
                        )
                        .await
                        .map_err(|fallback_error| {
                            AppError::Other(format!(
                                "Custom provider protocol fallback failed. Primary {}: {primary_error}; fallback {}: {fallback_error}",
                                protocol_to_db(input.protocol),
                                protocol_to_db(fallback_input.protocol),
                            ))
                        })?;
                    } else {
                        return Err(primary_error);
                    }
                } else if !cancel.is_cancelled() {
                    return Err(primary_error);
                }
            }
        }
    }
    Ok(())
}

pub(super) async fn stream_custom_provider_exec(
    input: CustomProviderStreamInput,
    on_event: Channel<MiniMaxStreamEvent>,
) -> AppResult<()> {
    let cancel_handle = register_custom_stream_handle(&input.request_id)?;
    let result = stream_custom_inner(&input, &on_event, &cancel_handle).await;
    let _ = clear_custom_stream(&input.request_id);

    if let Err(err) = result {
        if !cancel_handle.is_cancelled() {
            let endpoint = chat_endpoint(input.protocol, &input.base_url);
            let model = input
                .body
                .get("model")
                .and_then(Value::as_str)
                .unwrap_or("unknown");
            let detail = format!(
                "{err} [protocol={}, model={model}, endpoint={endpoint}, streamMode={}]",
                protocol_to_db(input.protocol),
                stream_mode_to_db(input.stream_mode),
            );
            let message = sanitize_error(&detail, &input.api_key);
            send_event(&on_event, MiniMaxStreamEvent::Error { message })?;
        }
    }

    Ok(())
}
