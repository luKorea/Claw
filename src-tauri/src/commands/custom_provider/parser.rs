use std::collections::HashMap;

use serde_json::Value;

use crate::commands::minimax::{
    parse_minimax_sse_block, MiniMaxParseState, MiniMaxStreamEvent, MiniMaxUsage,
};

use super::types::CustomProviderProtocol;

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

/// 流式 `<think>...</think>` 拆分状态机（大小写不敏感，支持跨 chunk 标签边界与流末 flush）。
#[derive(Default)]
pub(super) struct ThinkTagSplitter {
    in_think: bool,
    pending: String,
}

impl ThinkTagSplitter {
    const OPEN_TAG: &'static str = "<think>";
    const CLOSE_TAG: &'static str = "</think>";

    pub(super) fn push(&mut self, chunk: &str) -> Vec<MiniMaxStreamEvent> {
        if chunk.is_empty() {
            return Vec::new();
        }
        let mut combined = std::mem::take(&mut self.pending);
        combined.push_str(chunk);

        let mut events = Vec::new();
        let mut cursor = 0usize;

        while cursor < combined.len() {
            let slice = &combined[cursor..];
            let target = if self.in_think {
                Self::CLOSE_TAG
            } else {
                Self::OPEN_TAG
            };

            if let Some(rel_pos) = find_ascii_case_insensitive(slice, target) {
                let piece = &slice[..rel_pos];
                if !piece.is_empty() {
                    events.push(self.make_event(piece));
                }
                self.in_think = !self.in_think;
                cursor += rel_pos + target.len();
                continue;
            }

            let keep_len = trailing_tag_prefix_len(slice, target);
            let emit_end = slice.len() - keep_len;
            if emit_end > 0 {
                events.push(self.make_event(&slice[..emit_end]));
            }
            if keep_len > 0 {
                self.pending.push_str(&slice[emit_end..]);
            }
            break;
        }

        events
    }

    pub(super) fn finish(&mut self) -> Vec<MiniMaxStreamEvent> {
        if self.pending.is_empty() {
            return Vec::new();
        }
        let tail = std::mem::take(&mut self.pending);
        vec![self.make_event(&tail)]
    }

    fn make_event(&self, text: &str) -> MiniMaxStreamEvent {
        if self.in_think {
            MiniMaxStreamEvent::ThinkingDelta {
                thinking: text.to_string(),
            }
        } else {
            MiniMaxStreamEvent::TextDelta {
                text: text.to_string(),
            }
        }
    }
}

fn find_ascii_case_insensitive(haystack: &str, needle_lower: &str) -> Option<usize> {
    let h = haystack.as_bytes();
    let n = needle_lower.as_bytes();
    if n.is_empty() || h.len() < n.len() {
        return None;
    }
    for start in 0..=(h.len() - n.len()) {
        if h[start..start + n.len()]
            .iter()
            .zip(n.iter())
            .all(|(hb, nb)| hb.to_ascii_lowercase() == *nb)
        {
            return Some(start);
        }
    }
    None
}

fn trailing_tag_prefix_len(slice: &str, tag_lower: &str) -> usize {
    let bytes = slice.as_bytes();
    let tag = tag_lower.as_bytes();
    let max_len = bytes.len().min(tag.len().saturating_sub(1));
    for len in (1..=max_len).rev() {
        let tail = &bytes[bytes.len() - len..];
        if tail
            .iter()
            .zip(tag[..len].iter())
            .all(|(hb, nb)| hb.to_ascii_lowercase() == *nb)
        {
            return len;
        }
    }
    0
}

#[derive(Default)]
pub(super) struct OaiParseState {
    pub(super) tool_acc: HashMap<i64, OaiToolAcc>,
    pub(super) pending_stop_reason: Option<String>,
    pub(super) think_splitter: ThinkTagSplitter,
}

#[derive(Default)]
pub(super) struct OaiToolAcc {
    pub(super) id: Option<String>,
    pub(super) name: Option<String>,
    pub(super) args: String,
    pub(super) started: bool,
}

#[derive(Default)]
pub(super) struct CustomResponseOutcome {
    pub(super) has_text: bool,
    pub(super) has_thinking: bool,
    pub(super) has_tool_use: bool,
    pub(super) stop_reason: Option<String>,
}

impl CustomResponseOutcome {
    #[cfg(test)]
    pub(super) fn has_visible_result(&self) -> bool {
        self.has_text || self.has_tool_use
    }

    pub(super) fn has_any_progress(&self) -> bool {
        self.has_text || self.has_thinking || self.has_tool_use
    }
}

pub(super) fn flush_oai_tools(state: &mut OaiParseState) -> Vec<MiniMaxStreamEvent> {
    let mut entries: Vec<(i64, OaiToolAcc)> = state.tool_acc.drain().collect();
    entries.sort_by_key(|(index, _)| *index);

    let mut events = Vec::new();
    for (index, acc) in entries {
        let id = acc
            .id
            .filter(|s| !s.trim().is_empty())
            .or_else(|| acc.name.as_ref().map(|_| format!("call_{index}")));
        let Some(id) = id else {
            continue;
        };
        if !acc.started {
            if let Some(name) = acc.name.filter(|s| !s.trim().is_empty()) {
                events.push(MiniMaxStreamEvent::ToolUseStart {
                    id: id.clone(),
                    name,
                });
                if !acc.args.is_empty() {
                    events.push(MiniMaxStreamEvent::ToolUseDelta {
                        id: id.clone(),
                        input_delta: acc.args.clone(),
                    });
                }
            } else {
                continue;
            }
        }
        let input = if acc.args.is_empty() {
            Value::Object(serde_json::Map::new())
        } else {
            serde_json::from_str::<Value>(&acc.args)
                .unwrap_or_else(|_| serde_json::json!({ "__raw": acc.args }))
        };
        events.push(MiniMaxStreamEvent::ToolUseEnd { id, input });
    }
    events
}

fn text_from_content(value: &Value) -> String {
    if let Some(text) = value.as_str() {
        return text.to_string();
    }
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    if let Some(s) = item.as_str() {
                        return Some(s);
                    }
                    if item.get("type").and_then(Value::as_str) == Some("thinking") {
                        return None;
                    }
                    item.get("text")
                        .and_then(Value::as_str)
                        .or_else(|| item.pointer("/text/value").and_then(Value::as_str))
                })
                .collect::<Vec<_>>()
                .join("")
        })
        .unwrap_or_default()
}

fn thinking_from_content_array(value: &Value) -> String {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    if item.get("type").and_then(Value::as_str) == Some("thinking") {
                        item.get("thinking")
                            .or_else(|| item.get("text"))
                            .and_then(Value::as_str)
                    } else {
                        None
                    }
                })
                .collect::<Vec<_>>()
                .join("")
        })
        .unwrap_or_default()
}

fn oai_usage_from_value(usage: &Value) -> MiniMaxUsage {
    MiniMaxUsage {
        input_tokens: usage
            .get("prompt_tokens")
            .and_then(Value::as_u64)
            .unwrap_or(0),
        output_tokens: usage
            .get("completion_tokens")
            .and_then(Value::as_u64)
            .unwrap_or(0),
        reasoning_tokens: usage
            .pointer("/completion_tokens_details/reasoning_tokens")
            .or_else(|| usage.get("reasoning_tokens"))
            .and_then(Value::as_u64),
        cache_read_input_tokens: usage
            .get("cache_read_input_tokens")
            .or_else(|| usage.pointer("/prompt_tokens_details/cached_tokens"))
            .and_then(Value::as_u64),
        cache_creation_input_tokens: None,
    }
}

fn parse_openai_non_stream(value: &Value) -> Vec<MiniMaxStreamEvent> {
    let mut events = Vec::new();
    let message = value.pointer("/choices/0/message").unwrap_or(&Value::Null);

    for field in ["reasoning_content", "reasoning", "thinking"] {
        let thinking = message
            .get(field)
            .map(text_from_content)
            .unwrap_or_default();
        if !thinking.is_empty() {
            events.push(MiniMaxStreamEvent::ThinkingDelta { thinking });
            break;
        }
    }

    let text = message
        .get("content")
        .map(text_from_content)
        .unwrap_or_default();
    if let Some(content_val) = message.get("content") {
        let array_thinking = thinking_from_content_array(content_val);
        if !array_thinking.is_empty() {
            events.push(MiniMaxStreamEvent::ThinkingDelta {
                thinking: array_thinking,
            });
        }
    }
    if !text.is_empty() {
        let mut splitter = ThinkTagSplitter::default();
        events.extend(splitter.push(&text));
        events.extend(splitter.finish());
    }

    if let Some(tool_calls) = message.get("tool_calls").and_then(Value::as_array) {
        for (index, tool_call) in tool_calls.iter().enumerate() {
            let id = tool_call
                .get("id")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| format!("custom_tool_{index}"));
            let function = tool_call.get("function").unwrap_or(&Value::Null);
            let name = function
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("unknown_tool")
                .to_string();
            let raw = function
                .get("arguments")
                .and_then(Value::as_str)
                .unwrap_or("");
            let input = if raw.is_empty() {
                Value::Object(serde_json::Map::new())
            } else {
                serde_json::from_str::<Value>(raw)
                    .unwrap_or_else(|_| serde_json::json!({ "__raw": raw }))
            };
            events.push(MiniMaxStreamEvent::ToolUseStart {
                id: id.clone(),
                name,
            });
            events.push(MiniMaxStreamEvent::ToolUseEnd { id, input });
        }
    }

    if let Some(usage) = value.get("usage").filter(|u| u.is_object()) {
        events.push(MiniMaxStreamEvent::Usage {
            usage: oai_usage_from_value(usage),
        });
    }

    events.push(MiniMaxStreamEvent::Done {
        stop_reason: value
            .pointer("/choices/0/finish_reason")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
    });
    events
}

fn parse_anthropic_non_stream(value: &Value) -> Vec<MiniMaxStreamEvent> {
    let mut events = Vec::new();
    if let Some(content) = value.get("content").and_then(Value::as_array) {
        for (index, block) in content.iter().enumerate() {
            match block.get("type").and_then(Value::as_str) {
                Some("text") => {
                    let text = block.get("text").map(text_from_content).unwrap_or_default();
                    if !text.is_empty() {
                        events.push(MiniMaxStreamEvent::TextDelta { text });
                    }
                }
                Some("thinking") => {
                    let thinking = block
                        .get("thinking")
                        .map(text_from_content)
                        .unwrap_or_default();
                    if !thinking.is_empty() {
                        events.push(MiniMaxStreamEvent::ThinkingDelta { thinking });
                    }
                    if let Some(sig) = block
                        .get("signature")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                    {
                        events.push(MiniMaxStreamEvent::ThinkingSignatureDelta {
                            signature: sig.to_string(),
                        });
                    }
                }
                Some("redacted_thinking") => {
                    if let Some(data) = block
                        .get("data")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                    {
                        events.push(MiniMaxStreamEvent::RedactedThinking {
                            data: data.to_string(),
                        });
                    }
                }
                Some("tool_use") => {
                    let id = block
                        .get("id")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned)
                        .unwrap_or_else(|| format!("custom_tool_{index}"));
                    let name = block
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("unknown_tool")
                        .to_string();
                    let input = block
                        .get("input")
                        .cloned()
                        .unwrap_or_else(|| Value::Object(serde_json::Map::new()));
                    events.push(MiniMaxStreamEvent::ToolUseStart {
                        id: id.clone(),
                        name,
                    });
                    events.push(MiniMaxStreamEvent::ToolUseEnd { id, input });
                }
                _ => {}
            }
        }
    }

    if let Some(usage) = value.get("usage").filter(|u| u.is_object()) {
        events.push(MiniMaxStreamEvent::Usage {
            usage: MiniMaxUsage {
                input_tokens: usage
                    .get("input_tokens")
                    .and_then(Value::as_u64)
                    .unwrap_or(0),
                output_tokens: usage
                    .get("output_tokens")
                    .and_then(Value::as_u64)
                    .unwrap_or(0),
                reasoning_tokens: usage.get("reasoning_tokens").and_then(Value::as_u64),
                cache_read_input_tokens: usage
                    .get("cache_read_input_tokens")
                    .and_then(Value::as_u64),
                cache_creation_input_tokens: usage
                    .get("cache_creation_input_tokens")
                    .and_then(Value::as_u64),
            },
        });
    }

    events.push(MiniMaxStreamEvent::Done {
        stop_reason: value
            .get("stop_reason")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
    });
    events
}

pub(super) fn parse_custom_non_stream_response(
    protocol: CustomProviderProtocol,
    value: &Value,
) -> Vec<MiniMaxStreamEvent> {
    match protocol {
        CustomProviderProtocol::OpenAiCompatible => {
            if value.get("choices").is_some() {
                parse_openai_non_stream(value)
            } else {
                parse_anthropic_non_stream(value)
            }
        }
        CustomProviderProtocol::AnthropicCompatible => parse_anthropic_non_stream(value),
    }
}

fn is_anthropic_sse_event_type(event_type: &str) -> bool {
    matches!(
        event_type,
        "message_start"
            | "content_block_start"
            | "content_block_delta"
            | "content_block_stop"
            | "message_delta"
            | "message_stop"
            | "ping"
            | "error"
    )
}

pub(super) fn parse_oai_sse_block(
    state: &mut OaiParseState,
    block: &str,
) -> Vec<MiniMaxStreamEvent> {
    let Some(data) = data_payload(block) else {
        if block.lines().any(|line| line.trim() == "data: [DONE]") {
            let mut events = state.think_splitter.finish();
            events.extend(flush_oai_tools(state));
            events.push(MiniMaxStreamEvent::Done {
                stop_reason: state.pending_stop_reason.take(),
            });
            return events;
        }
        return Vec::new();
    };
    let Ok(value) = serde_json::from_str::<Value>(&data) else {
        return Vec::new();
    };
    let mut events = Vec::new();

    // OpenAI / NewAPI 中间 chunk 常返回 `"usage": null`，仅在对象存在时产出 Usage。
    if let Some(usage) = value.get("usage").filter(|u| u.is_object()) {
        events.push(MiniMaxStreamEvent::Usage {
            usage: oai_usage_from_value(usage),
        });
    }

    let Some(choices) = value.get("choices").and_then(Value::as_array) else {
        return events;
    };
    for choice in choices {
        let delta = choice.get("delta").unwrap_or(&Value::Null);
        for field in ["reasoning_content", "reasoning", "thinking"] {
            if let Some(field_val) = delta.get(field) {
                let thinking = text_from_content(field_val);
                if !thinking.is_empty() {
                    events.push(MiniMaxStreamEvent::ThinkingDelta { thinking });
                    break;
                }
            }
        }
        if let Some(content_val) = delta.get("content") {
            let array_thinking = thinking_from_content_array(content_val);
            if !array_thinking.is_empty() {
                events.push(MiniMaxStreamEvent::ThinkingDelta {
                    thinking: array_thinking,
                });
            }
            let text = text_from_content(content_val);
            if !text.is_empty() {
                events.extend(state.think_splitter.push(&text));
            }
        }
        if let Some(tool_calls) = delta.get("tool_calls").and_then(Value::as_array) {
            for tool_call in tool_calls {
                let Some(index) = tool_call.get("index").and_then(Value::as_i64) else {
                    continue;
                };
                let acc = state.tool_acc.entry(index).or_default();
                let function = tool_call.get("function").unwrap_or(&Value::Null);
                let id = tool_call
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let name = function
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                if acc.id.is_none() {
                    acc.id = id.map(ToOwned::to_owned);
                }
                if acc.name.is_none() {
                    acc.name = name.map(ToOwned::to_owned);
                }

                let prev_args_len = acc.args.len();
                if let Some(args) = function.get("arguments").and_then(Value::as_str) {
                    if !args.is_empty() {
                        acc.args.push_str(args);
                    }
                }

                if let (Some(id), Some(name)) = (&acc.id, &acc.name) {
                    if !acc.started {
                        acc.started = true;
                        events.push(MiniMaxStreamEvent::ToolUseStart {
                            id: id.clone(),
                            name: name.clone(),
                        });
                        if !acc.args.is_empty() {
                            events.push(MiniMaxStreamEvent::ToolUseDelta {
                                id: id.clone(),
                                input_delta: acc.args.clone(),
                            });
                        }
                    } else if acc.args.len() > prev_args_len {
                        events.push(MiniMaxStreamEvent::ToolUseDelta {
                            id: id.clone(),
                            input_delta: acc.args[prev_args_len..].to_string(),
                        });
                    }
                }
            }
        }
        if let Some(stop_reason) = choice.get("finish_reason").and_then(Value::as_str) {
            // 先 flush <think> 尾部残留与工具调用，并暂存 stop_reason，不提前发 Done，
            // 以便继续接收 stream_options.include_usage 尾部独立 usage chunk，再于 [DONE] / EOF 发出 Done。
            events.extend(state.think_splitter.finish());
            events.extend(flush_oai_tools(state));
            state.pending_stop_reason = Some(stop_reason.to_string());
        }
    }

    events
}

pub(super) fn parse_openai_compatible_sse_block(
    oai_state: &mut OaiParseState,
    anthropic_state: &mut MiniMaxParseState,
    block: &str,
) -> Vec<MiniMaxStreamEvent> {
    if let Some(data) = data_payload(block) {
        if let Ok(value) = serde_json::from_str::<Value>(&data) {
            if value.get("choices").is_none()
                && value
                    .get("type")
                    .and_then(Value::as_str)
                    .is_some_and(is_anthropic_sse_event_type)
            {
                return parse_minimax_sse_block(anthropic_state, block);
            }
        }
    }

    parse_oai_sse_block(oai_state, block)
}
