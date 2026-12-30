use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::ipc::Channel;
use tokio::sync::Notify;

use crate::error::{AppError, AppResult};
use crate::util::{sanitize_secret, Utf8StreamDecoder};

pub const MINIMAX_ANTHROPIC_MESSAGES_URL: &str = "https://api.minimax.io/anthropic/v1/messages";
const MINIMAX_CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const MINIMAX_CHUNK_IDLE_TIMEOUT: Duration = Duration::from_secs(180);

pub(crate) struct StreamCancelHandle {
    cancelled: AtomicBool,
    notify: Notify,
}

impl StreamCancelHandle {
    pub(crate) fn new(cancelled: bool) -> Self {
        Self {
            cancelled: AtomicBool::new(cancelled),
            notify: Notify::new(),
        }
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    pub(crate) fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
    }

    pub(crate) async fn wait_cancelled(&self) {
        if self.is_cancelled() {
            return;
        }
        let notified = self.notify.notified();
        if self.is_cancelled() {
            return;
        }
        notified.await;
    }
}

static CANCEL_HANDLES: OnceLock<Mutex<HashMap<String, Arc<StreamCancelHandle>>>> = OnceLock::new();

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MiniMaxStreamInput {
    request_id: String,
    api_key: String,
    body: Value,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct MiniMaxUsage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_read_input_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_creation_input_tokens: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "event",
    content = "data"
)]
pub enum MiniMaxStreamEvent {
    TextDelta { text: String },
    ThinkingDelta { thinking: String },
    ThinkingSignatureDelta { signature: String },
    RedactedThinking { data: String },
    ToolUseStart { id: String, name: String },
    ToolUseDelta { id: String, input_delta: String },
    ToolUseEnd { id: String, input: Value },
    Usage { usage: MiniMaxUsage },
    Done { stop_reason: Option<String> },
    Error { message: String },
}

#[derive(Default)]
pub struct MiniMaxParseState {
    index_to_tool_id: HashMap<i64, String>,
    tool_input_acc: HashMap<String, String>,
    done_seen: bool,
    last_input_tokens: u64,
    last_cache_read_input_tokens: Option<u64>,
    last_cache_creation_input_tokens: Option<u64>,
}

fn cancel_registry() -> &'static Mutex<HashMap<String, Arc<StreamCancelHandle>>> {
    CANCEL_HANDLES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn with_cancel_registry<T>(
    f: impl FnOnce(&mut HashMap<String, Arc<StreamCancelHandle>>) -> T,
) -> AppResult<T> {
    let mut guard = cancel_registry()
        .lock()
        .map_err(|_| AppError::Other("MiniMax cancel registry poisoned".to_string()))?;
    Ok(f(&mut guard))
}

fn register_minimax_stream_handle(request_id: &str) -> AppResult<Arc<StreamCancelHandle>> {
    with_cancel_registry(|map| {
        let handle = Arc::new(StreamCancelHandle::new(false));
        map.insert(request_id.to_string(), handle.clone());
        handle
    })
}

#[cfg(test)]
pub fn register_minimax_stream(request_id: &str) -> AppResult<()> {
    let _ = register_minimax_stream_handle(request_id)?;
    Ok(())
}

pub fn mark_minimax_stream_cancelled(request_id: &str) -> AppResult<()> {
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

pub fn clear_minimax_stream(request_id: &str) -> AppResult<()> {
    with_cancel_registry(|map| {
        map.remove(request_id);
    })
}

#[cfg(test)]
pub fn is_minimax_stream_cancelled(request_id: &str) -> AppResult<bool> {
    with_cancel_registry(|map| {
        map.get(request_id)
            .map(|h| h.is_cancelled())
            .unwrap_or(false)
    })
}

fn send_event(on_event: &Channel<MiniMaxStreamEvent>, event: MiniMaxStreamEvent) -> AppResult<()> {
    on_event
        .send(event)
        .map_err(|e| AppError::Other(format!("MiniMax stream channel send failed: {e}")))
}

fn sanitize_error(message: &str, api_key: &str) -> String {
    sanitize_secret(message, api_key)
}

fn ensure_streaming_body(body: &Value) -> AppResult<Value> {
    let mut body = body.clone();
    let Some(obj) = body.as_object_mut() else {
        return Err(AppError::InvalidInput(
            "MiniMax request body must be an object".to_string(),
        ));
    };
    obj.insert("stream".to_string(), Value::Bool(true));
    Ok(body)
}

pub fn find_sse_separator(buffer: &str) -> Option<(usize, usize)> {
    match (buffer.find("\n\n"), buffer.find("\r\n\r\n")) {
        (Some(lf), Some(crlf)) if lf < crlf => Some((lf, 2)),
        (Some(_), Some(crlf)) => Some((crlf, 4)),
        (Some(lf), None) => Some((lf, 2)),
        (None, Some(crlf)) => Some((crlf, 4)),
        (None, None) => None,
    }
}

fn data_payload(block: &str) -> Option<String> {
    let data = block
        .lines()
        .filter_map(|line| line.strip_prefix("data:"))
        .map(str::trim_start)
        .collect::<Vec<_>>()
        .join("\n");
    if data.is_empty() || data == "[DONE]" {
        return None;
    }
    Some(data)
}

fn usage_from_value(value: &Value) -> MiniMaxUsage {
    MiniMaxUsage {
        input_tokens: value
            .get("input_tokens")
            .and_then(Value::as_u64)
            .unwrap_or(0),
        output_tokens: value
            .get("output_tokens")
            .and_then(Value::as_u64)
            .unwrap_or(0),
        reasoning_tokens: value
            .pointer("/completion_tokens_details/reasoning_tokens")
            .or_else(|| value.get("reasoning_tokens"))
            .and_then(Value::as_u64),
        cache_read_input_tokens: value.get("cache_read_input_tokens").and_then(Value::as_u64),
        cache_creation_input_tokens: value
            .get("cache_creation_input_tokens")
            .and_then(Value::as_u64),
    }
}

pub fn parse_minimax_sse_block(
    state: &mut MiniMaxParseState,
    block: &str,
) -> Vec<MiniMaxStreamEvent> {
    let Some(data) = data_payload(block) else {
        return Vec::new();
    };
    let Ok(value) = serde_json::from_str::<Value>(&data) else {
        return Vec::new();
    };

    let event_type = value.get("type").and_then(Value::as_str).unwrap_or("");
    match event_type {
        "message_start" => value
            .pointer("/message/usage")
            .map(|usage| {
                let parsed = usage_from_value(usage);
                if parsed.input_tokens > 0 {
                    state.last_input_tokens = parsed.input_tokens;
                }
                if parsed.cache_read_input_tokens.is_some() {
                    state.last_cache_read_input_tokens = parsed.cache_read_input_tokens;
                }
                if parsed.cache_creation_input_tokens.is_some() {
                    state.last_cache_creation_input_tokens = parsed.cache_creation_input_tokens;
                }
                vec![MiniMaxStreamEvent::Usage { usage: parsed }]
            })
            .unwrap_or_default(),
        "content_block_start" => parse_content_block_start(state, &value),
        "content_block_delta" => parse_content_block_delta(state, &value),
        "content_block_stop" => parse_content_block_stop(state, &value),
        "message_delta" => parse_message_delta(state, &value),
        "message_stop" => {
            state.done_seen = true;
            vec![MiniMaxStreamEvent::Done { stop_reason: None }]
        }
        "error" => {
            let message = value
                .pointer("/error/message")
                .and_then(Value::as_str)
                .unwrap_or("MiniMax stream error")
                .to_string();
            vec![MiniMaxStreamEvent::Error { message }]
        }
        _ => Vec::new(),
    }
}

fn parse_content_block_start(
    state: &mut MiniMaxParseState,
    value: &Value,
) -> Vec<MiniMaxStreamEvent> {
    let block = value.get("content_block").unwrap_or(&Value::Null);
    match block.get("type").and_then(Value::as_str) {
        Some("text") => block
            .get("text")
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
            .map(|text| {
                vec![MiniMaxStreamEvent::TextDelta {
                    text: text.to_string(),
                }]
            })
            .unwrap_or_default(),
        Some("thinking") => {
            let mut events = Vec::new();
            if let Some(thinking) = block
                .get("thinking")
                .and_then(Value::as_str)
                .filter(|thinking| !thinking.is_empty())
            {
                events.push(MiniMaxStreamEvent::ThinkingDelta {
                    thinking: thinking.to_string(),
                });
            }
            if let Some(signature) = block
                .get("signature")
                .and_then(Value::as_str)
                .filter(|sig| !sig.is_empty())
            {
                events.push(MiniMaxStreamEvent::ThinkingSignatureDelta {
                    signature: signature.to_string(),
                });
            }
            events
        }
        Some("redacted_thinking") => block
            .get("data")
            .and_then(Value::as_str)
            .filter(|data| !data.is_empty())
            .map(|data| {
                vec![MiniMaxStreamEvent::RedactedThinking {
                    data: data.to_string(),
                }]
            })
            .unwrap_or_default(),
        Some("tool_use") => {
            let Some(id) = block
                .get("id")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
            else {
                return Vec::new();
            };
            let Some(name) = block
                .get("name")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
            else {
                return Vec::new();
            };
            if let Some(index) = value.get("index").and_then(Value::as_i64) {
                state.index_to_tool_id.insert(index, id.to_string());
                state.tool_input_acc.insert(id.to_string(), String::new());
            }
            vec![MiniMaxStreamEvent::ToolUseStart {
                id: id.to_string(),
                name: name.to_string(),
            }]
        }
        _ => Vec::new(),
    }
}

fn parse_content_block_delta(
    state: &mut MiniMaxParseState,
    value: &Value,
) -> Vec<MiniMaxStreamEvent> {
    let delta = value.get("delta").unwrap_or(&Value::Null);
    match delta.get("type").and_then(Value::as_str) {
        Some("text_delta") => delta
            .get("text")
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
            .map(|text| {
                vec![MiniMaxStreamEvent::TextDelta {
                    text: text.to_string(),
                }]
            })
            .unwrap_or_default(),
        Some("thinking_delta") => delta
            .get("thinking")
            .and_then(Value::as_str)
            .filter(|thinking| !thinking.is_empty())
            .map(|thinking| {
                vec![MiniMaxStreamEvent::ThinkingDelta {
                    thinking: thinking.to_string(),
                }]
            })
            .unwrap_or_default(),
        Some("signature_delta") => delta
            .get("signature")
            .and_then(Value::as_str)
            .filter(|sig| !sig.is_empty())
            .map(|sig| {
                vec![MiniMaxStreamEvent::ThinkingSignatureDelta {
                    signature: sig.to_string(),
                }]
            })
            .unwrap_or_default(),
        Some("input_json_delta") => {
            let Some(index) = value.get("index").and_then(Value::as_i64) else {
                return Vec::new();
            };
            let Some(id) = state.index_to_tool_id.get(&index).cloned() else {
                return Vec::new();
            };
            let input_delta = delta
                .get("partial_json")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let acc = state.tool_input_acc.entry(id.clone()).or_default();
            acc.push_str(&input_delta);
            vec![MiniMaxStreamEvent::ToolUseDelta { id, input_delta }]
        }
        _ => Vec::new(),
    }
}

fn parse_content_block_stop(
    state: &mut MiniMaxParseState,
    value: &Value,
) -> Vec<MiniMaxStreamEvent> {
    let Some(index) = value.get("index").and_then(Value::as_i64) else {
        return Vec::new();
    };
    let Some(id) = state.index_to_tool_id.remove(&index) else {
        return Vec::new();
    };
    let raw = state.tool_input_acc.remove(&id).unwrap_or_default();
    let input = if raw.is_empty() {
        Value::Object(serde_json::Map::new())
    } else {
        serde_json::from_str::<Value>(&raw).unwrap_or_else(|_| serde_json::json!({ "__raw": raw }))
    };
    vec![MiniMaxStreamEvent::ToolUseEnd { id, input }]
}

fn parse_message_delta(state: &mut MiniMaxParseState, value: &Value) -> Vec<MiniMaxStreamEvent> {
    let mut events = Vec::new();
    if let Some(usage) = value.get("usage") {
        let mut merged = usage_from_value(usage);
        if merged.input_tokens == 0 && state.last_input_tokens > 0 {
            merged.input_tokens = state.last_input_tokens;
        } else if merged.input_tokens > 0 {
            state.last_input_tokens = merged.input_tokens;
        }
        if merged.cache_read_input_tokens.is_none() {
            merged.cache_read_input_tokens = state.last_cache_read_input_tokens;
        } else {
            state.last_cache_read_input_tokens = merged.cache_read_input_tokens;
        }
        if merged.cache_creation_input_tokens.is_none() {
            merged.cache_creation_input_tokens = state.last_cache_creation_input_tokens;
        } else {
            state.last_cache_creation_input_tokens = merged.cache_creation_input_tokens;
        }
        events.push(MiniMaxStreamEvent::Usage { usage: merged });
    }
    if let Some(stop_reason) = value.pointer("/delta/stop_reason") {
        state.done_seen = true;
        events.push(MiniMaxStreamEvent::Done {
            stop_reason: stop_reason.as_str().map(ToOwned::to_owned),
        });
    }
    events
}

async fn stream_minimax_inner(
    input: &MiniMaxStreamInput,
    on_event: &Channel<MiniMaxStreamEvent>,
    cancel: &StreamCancelHandle,
) -> AppResult<()> {
    if input.request_id.trim().is_empty() {
        return Err(AppError::InvalidInput("requestId 不能为空".to_string()));
    }
    if input.api_key.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "MiniMax API Key 不能为空".to_string(),
        ));
    }
    if cancel.is_cancelled() {
        return Ok(());
    }

    let body = ensure_streaming_body(&input.body)?;
    // 不设置 120s 总时长上限（避免深度推理中途被掐断），改为建连 30s + 逐块 180s 空闲超时
    let client = crate::util::apply_configured_proxy(reqwest::Client::builder())
        .connect_timeout(MINIMAX_CONNECT_TIMEOUT)
        .build()
        .map_err(|e| AppError::Other(format!("MiniMax reqwest client build failed: {e}")))?;

    let send_fut = client
        .post(MINIMAX_ANTHROPIC_MESSAGES_URL)
        .header("x-api-key", input.api_key.trim())
        .header("anthropic-version", "2023-06-01")
        .json(&body)
        .send();

    let response = tokio::select! {
        biased;
        _ = cancel.wait_cancelled() => return Ok(()),
        res = tokio::time::timeout(MINIMAX_CHUNK_IDLE_TIMEOUT, send_fut) => {
            res.map_err(|_| {
                AppError::Other(format!(
                    "MiniMax request timed out waiting for response headers after {}s",
                    MINIMAX_CHUNK_IDLE_TIMEOUT.as_secs()
                ))
            })?
            .map_err(|e| AppError::Other(format!("MiniMax request failed: {e}")))?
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
        return Err(AppError::Other(format!(
            "MiniMax HTTP {status}: {}",
            body.chars().take(500).collect::<String>()
        )));
    }

    let mut buffer = String::new();
    let mut decoder = Utf8StreamDecoder::new();
    let mut state = MiniMaxParseState::default();
    let mut response = response;

    loop {
        let chunk_opt = tokio::select! {
            biased;
            _ = cancel.wait_cancelled() => return Ok(()),
            res = tokio::time::timeout(MINIMAX_CHUNK_IDLE_TIMEOUT, response.chunk()) => {
                res.map_err(|_| {
                    AppError::Other(format!(
                        "MiniMax stream idle timeout after {}s without chunks",
                        MINIMAX_CHUNK_IDLE_TIMEOUT.as_secs()
                    ))
                })?
                .map_err(|e| AppError::Other(format!("MiniMax stream read failed: {e}")))?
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
            for event in parse_minimax_sse_block(&mut state, &block) {
                send_event(on_event, event)?;
            }
        }
    }

    buffer.push_str(&decoder.finish());
    if !buffer.trim().is_empty() {
        for event in parse_minimax_sse_block(&mut state, &buffer) {
            send_event(on_event, event)?;
        }
    }

    if !state.done_seen {
        send_event(on_event, MiniMaxStreamEvent::Done { stop_reason: None })?;
    }

    Ok(())
}

#[tauri::command]
pub async fn stream_minimax_anthropic(
    input: MiniMaxStreamInput,
    on_event: Channel<MiniMaxStreamEvent>,
) -> AppResult<()> {
    let cancel_handle = register_minimax_stream_handle(&input.request_id)?;
    let result = stream_minimax_inner(&input, &on_event, &cancel_handle).await;
    let _ = clear_minimax_stream(&input.request_id);

    if let Err(err) = result {
        if !cancel_handle.is_cancelled() {
            let message = sanitize_error(&err.to_string(), &input.api_key);
            send_event(&on_event, MiniMaxStreamEvent::Error { message })?;
        }
    }

    Ok(())
}

#[tauri::command]
pub async fn cancel_minimax_stream(request_id: String) -> AppResult<()> {
    mark_minimax_stream_cancelled(&request_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_text_delta_events() {
        let mut state = MiniMaxParseState::default();
        let events = parse_minimax_sse_block(
            &mut state,
            r#"data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"OK"}}"#,
        );
        assert_eq!(
            events,
            vec![MiniMaxStreamEvent::TextDelta {
                text: "OK".to_string()
            }]
        );
    }

    #[test]
    fn parses_thinking_delta_signature_and_redacted_thinking_events() {
        let mut state = MiniMaxParseState::default();
        let events = parse_minimax_sse_block(
            &mut state,
            r#"data: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"hmm"}}"#,
        );
        assert_eq!(
            events,
            vec![MiniMaxStreamEvent::ThinkingDelta {
                thinking: "hmm".to_string()
            }]
        );

        let sig_events = parse_minimax_sse_block(
            &mut state,
            r#"data: {"type":"content_block_delta","delta":{"type":"signature_delta","signature":"sig_abc123"}}"#,
        );
        assert_eq!(
            sig_events,
            vec![MiniMaxStreamEvent::ThinkingSignatureDelta {
                signature: "sig_abc123".to_string()
            }]
        );

        let redacted_events = parse_minimax_sse_block(
            &mut state,
            r#"data: {"type":"content_block_start","index":1,"content_block":{"type":"redacted_thinking","data":"encrypted_blob"}}"#,
        );
        assert_eq!(
            redacted_events,
            vec![MiniMaxStreamEvent::RedactedThinking {
                data: "encrypted_blob".to_string()
            }]
        );
    }

    #[test]
    fn preserves_input_tokens_and_cache_fields_across_message_start_and_message_delta() {
        let mut state = MiniMaxParseState::default();
        let start_events = parse_minimax_sse_block(
            &mut state,
            r#"data: {"type":"message_start","message":{"usage":{"input_tokens":1250,"output_tokens":1,"cache_read_input_tokens":400,"cache_creation_input_tokens":200}}}"#,
        );
        assert_eq!(
            start_events,
            vec![MiniMaxStreamEvent::Usage {
                usage: MiniMaxUsage {
                    input_tokens: 1250,
                    output_tokens: 1,
                    reasoning_tokens: None,
                    cache_read_input_tokens: Some(400),
                    cache_creation_input_tokens: Some(200),
                }
            }]
        );

        let delta_events = parse_minimax_sse_block(
            &mut state,
            r#"data: {"type":"message_delta","usage":{"output_tokens":88},"delta":{"stop_reason":"end_turn"}}"#,
        );
        assert_eq!(
            delta_events,
            vec![
                MiniMaxStreamEvent::Usage {
                    usage: MiniMaxUsage {
                        input_tokens: 1250,
                        output_tokens: 88,
                        reasoning_tokens: None,
                        cache_read_input_tokens: Some(400),
                        cache_creation_input_tokens: Some(200),
                    }
                },
                MiniMaxStreamEvent::Done {
                    stop_reason: Some("end_turn".to_string())
                }
            ]
        );
    }

    #[test]
    fn parses_tool_use_start_delta_and_end() {
        let mut state = MiniMaxParseState::default();
        let start = parse_minimax_sse_block(
            &mut state,
            r#"data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"tool_1","name":"read_file"}}"#,
        );
        assert_eq!(
            start,
            vec![MiniMaxStreamEvent::ToolUseStart {
                id: "tool_1".to_string(),
                name: "read_file".to_string()
            }]
        );

        let delta = parse_minimax_sse_block(
            &mut state,
            r#"data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"path\":\"/tmp/a\"}"}}"#,
        );
        assert_eq!(
            delta,
            vec![MiniMaxStreamEvent::ToolUseDelta {
                id: "tool_1".to_string(),
                input_delta: r#"{"path":"/tmp/a"}"#.to_string()
            }]
        );

        let end = parse_minimax_sse_block(
            &mut state,
            r#"data: {"type":"content_block_stop","index":0}"#,
        );
        assert_eq!(
            end,
            vec![MiniMaxStreamEvent::ToolUseEnd {
                id: "tool_1".to_string(),
                input: json!({ "path": "/tmp/a" })
            }]
        );
    }

    #[test]
    fn parses_usage_and_done() {
        let mut state = MiniMaxParseState::default();
        let events = parse_minimax_sse_block(
            &mut state,
            r#"data: {"type":"message_delta","usage":{"input_tokens":3,"output_tokens":4},"delta":{"stop_reason":"end_turn"}}"#,
        );
        assert_eq!(
            events,
            vec![
                MiniMaxStreamEvent::Usage {
                    usage: MiniMaxUsage {
                        input_tokens: 3,
                        output_tokens: 4,
                        reasoning_tokens: None,
                        cache_read_input_tokens: None,
                        cache_creation_input_tokens: None,
                    }
                },
                MiniMaxStreamEvent::Done {
                    stop_reason: Some("end_turn".to_string())
                }
            ]
        );
        assert!(state.done_seen);
    }

    #[test]
    fn sanitize_error_redacts_api_key() {
        let msg = sanitize_error("bad sk-cp-secret value", "sk-cp-secret");
        assert_eq!(msg, "bad [secret] value");
    }

    #[test]
    fn cancel_registry_tracks_state() {
        let request_id = "test-cancel-registry";
        clear_minimax_stream(request_id).unwrap();
        register_minimax_stream(request_id).unwrap();
        assert!(!is_minimax_stream_cancelled(request_id).unwrap());
        mark_minimax_stream_cancelled(request_id).unwrap();
        assert!(is_minimax_stream_cancelled(request_id).unwrap());
        clear_minimax_stream(request_id).unwrap();
        assert!(!is_minimax_stream_cancelled(request_id).unwrap());
    }

    #[tokio::test]
    async fn cancel_handle_wakes_waiter_immediately() {
        let handle = register_minimax_stream_handle("test-notify-wake").unwrap();
        let waiter = tokio::spawn({
            let h = handle.clone();
            async move {
                h.wait_cancelled().await;
                true
            }
        });
        tokio::task::yield_now().await;
        mark_minimax_stream_cancelled("test-notify-wake").unwrap();
        let woken = tokio::time::timeout(Duration::from_millis(200), waiter)
            .await
            .unwrap()
            .unwrap();
        assert!(woken);
        clear_minimax_stream("test-notify-wake").unwrap();
    }
}
