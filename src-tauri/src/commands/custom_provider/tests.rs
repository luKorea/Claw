use std::time::Duration;

use sqlx::sqlite::SqlitePoolOptions;
use sqlx::SqlitePool;

use crate::commands::minimax::{MiniMaxParseState, MiniMaxStreamEvent, MiniMaxUsage};
use crate::util::normalize_openai_api_key;

use super::chat::{
    is_non_retryable_auto_error, next_stream_chunk_timeout, protocol_fallback_input,
    should_abort_auto_stream_for_no_progress,
};
use super::probe::summarize_chat_test_events;
use super::models::{
    apply_config_patch, apply_custom_model_auth_headers, config_from_input,
    custom_models_http_error, delete_custom_provider_from_pool, get_custom_provider_from_pool,
    list_custom_providers_from_pool, models_endpoints, upsert_custom_provider,
};
use super::parser::{
    parse_custom_non_stream_response, parse_oai_sse_block, parse_openai_compatible_sse_block,
    CustomResponseOutcome, OaiParseState,
};
use super::types::{
    alternate_protocol, apply_anthropic_auth_headers, apply_openai_auth_headers, chat_endpoint,
    now_ms, sanitize_error, AUTO_VISIBLE_OUTPUT_TIMEOUT, CUSTOM_PROVIDER_USER_AGENT,
    STREAM_CHUNK_IDLE_TIMEOUT,
};
use super::*;

async fn fresh_pool() -> (SqlitePool, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("test.db");
    let url = format!("sqlite://{}?mode=rwc", db_path.display());
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await
        .unwrap();
    let init_sql = include_str!("../../db/migrations/0001_init.sql");
    sqlx::query(init_sql).execute(&pool).await.unwrap();
    (pool, dir)
}

#[test]
fn validate_custom_base_url_accepts_https_and_local_http() {
    assert_eq!(
        validate_custom_base_url("https://example.com/v1/").unwrap(),
        "https://example.com/v1"
    );
    assert!(validate_custom_base_url("http://localhost:11434/v1").is_ok());
    assert!(validate_custom_base_url("http://127.0.0.1:11434/v1").is_ok());
}

#[test]
fn validate_custom_base_url_rejects_remote_http() {
    let err = validate_custom_base_url("http://example.com/v1").unwrap_err();
    assert!(err.to_string().contains("https"));
}

#[test]
fn openai_model_endpoints_root_prefers_v1_then_legacy_models() {
    assert_eq!(
        models_endpoints(
            CustomProviderProtocol::OpenAiCompatible,
            "https://llm.example.com"
        ),
        vec![
            "https://llm.example.com/v1/models".to_string(),
            "https://llm.example.com/models".to_string(),
        ]
    );
}

#[test]
fn openai_model_endpoints_existing_path_uses_path_models() {
    assert_eq!(
        models_endpoints(
            CustomProviderProtocol::OpenAiCompatible,
            "https://llm.example.com/v1"
        ),
        vec!["https://llm.example.com/v1/models".to_string()]
    );
    assert_eq!(
        chat_endpoint(
            CustomProviderProtocol::OpenAiCompatible,
            "https://llm.example.com"
        ),
        "https://llm.example.com/v1/chat/completions"
    );
}

#[test]
fn alternate_protocol_switches_between_supported_compatibility_modes() {
    assert_eq!(
        alternate_protocol(CustomProviderProtocol::AnthropicCompatible),
        CustomProviderProtocol::OpenAiCompatible
    );
    assert_eq!(
        alternate_protocol(CustomProviderProtocol::OpenAiCompatible),
        CustomProviderProtocol::AnthropicCompatible
    );
}

#[test]
fn protocol_fallback_input_uses_alternate_body_without_recursive_fallback() {
    let input = CustomProviderStreamInput {
        request_id: "req-1".to_string(),
        protocol: CustomProviderProtocol::AnthropicCompatible,
        stream_mode: CustomProviderStreamMode::Auto,
        fallback_protocol: Some(CustomProviderProtocol::OpenAiCompatible),
        base_url: "https://llm.example.com".to_string(),
        api_key: "sk-secret".to_string(),
        body: serde_json::json!({
            "model": "qwen3-max",
            "messages": [{"role": "user", "content": "hello"}],
            "stream": true
        }),
        fallback_body: Some(serde_json::json!({
            "model": "qwen3-max",
            "messages": [{"role": "user", "content": "hello"}],
            "stream": true
        })),
    };

    let fallback = protocol_fallback_input(&input).unwrap();

    assert_eq!(fallback.protocol, CustomProviderProtocol::OpenAiCompatible);
    assert_eq!(fallback.stream_mode, CustomProviderStreamMode::Auto);
    assert_eq!(fallback.body["model"], "qwen3-max");
    assert!(fallback.fallback_protocol.is_none());
    assert!(fallback.fallback_body.is_none());
}

#[test]
fn openai_model_endpoints_accepts_direct_models_and_chat_completion_urls() {
    assert_eq!(
        models_endpoints(
            CustomProviderProtocol::OpenAiCompatible,
            "https://llm.example.com/v1/models"
        ),
        vec!["https://llm.example.com/v1/models".to_string()]
    );
    assert_eq!(
        models_endpoints(
            CustomProviderProtocol::OpenAiCompatible,
            "https://llm.example.com/v1/chat/completions"
        ),
        vec!["https://llm.example.com/v1/models".to_string()]
    );
}

#[test]
fn anthropic_model_endpoints_support_gateway_root_and_v1_base_urls() {
    assert_eq!(
        models_endpoints(
            CustomProviderProtocol::AnthropicCompatible,
            "https://llm.example.com"
        ),
        vec![
            "https://llm.example.com/v1/models".to_string(),
            "https://llm.example.com/models".to_string(),
        ]
    );
    assert_eq!(
        models_endpoints(
            CustomProviderProtocol::AnthropicCompatible,
            "https://llm.example.com/v1"
        ),
        vec!["https://llm.example.com/v1/models".to_string()]
    );
}

#[test]
fn chat_endpoint_accepts_root_v1_and_direct_urls() {
    assert_eq!(
        chat_endpoint(
            CustomProviderProtocol::OpenAiCompatible,
            "https://llm.example.com"
        ),
        "https://llm.example.com/v1/chat/completions"
    );
    assert_eq!(
        chat_endpoint(
            CustomProviderProtocol::OpenAiCompatible,
            "https://llm.example.com/v1"
        ),
        "https://llm.example.com/v1/chat/completions"
    );
    assert_eq!(
        chat_endpoint(
            CustomProviderProtocol::OpenAiCompatible,
            "https://llm.example.com/v1/chat/completions"
        ),
        "https://llm.example.com/v1/chat/completions"
    );
    assert_eq!(
        chat_endpoint(
            CustomProviderProtocol::AnthropicCompatible,
            "https://llm.example.com"
        ),
        "https://llm.example.com/v1/messages"
    );
    assert_eq!(
        chat_endpoint(
            CustomProviderProtocol::AnthropicCompatible,
            "https://llm.example.com/v1"
        ),
        "https://llm.example.com/v1/messages"
    );
    assert_eq!(
        chat_endpoint(
            CustomProviderProtocol::AnthropicCompatible,
            "https://llm.example.com/v1/messages"
        ),
        "https://llm.example.com/v1/messages"
    );
}

#[test]
fn normalize_openai_api_key_accepts_raw_bearer_and_quoted_values() {
    assert_eq!(normalize_openai_api_key(" sk-test "), "sk-test");
    assert_eq!(normalize_openai_api_key("Bearer sk-test"), "sk-test");
    assert_eq!(
        normalize_openai_api_key("authorization: Bearer sk-test"),
        "sk-test"
    );
    assert_eq!(normalize_openai_api_key("\"sk-test\""), "sk-test");
}

#[test]
fn apply_openai_auth_headers_sets_bearer_and_gateway_aliases() {
    let request = apply_openai_auth_headers(
        reqwest::Client::new().get("https://example.com/v1/models"),
        "Bearer sk-test",
    )
    .build()
    .unwrap();
    let headers = request.headers();

    assert_eq!(headers.get("authorization").unwrap(), "Bearer sk-test");
    assert_eq!(headers.get("api-key").unwrap(), "sk-test");
    assert_eq!(headers.get("x-api-key").unwrap(), "sk-test");
}

#[test]
fn apply_custom_model_auth_headers_sets_bearer_and_gateway_aliases() {
    let request = apply_custom_model_auth_headers(
        reqwest::Client::new().get("https://example.com/v1/models"),
        "Bearer sk-test",
    )
    .build()
    .unwrap();
    let headers = request.headers();

    assert_eq!(headers.get("authorization").unwrap(), "Bearer sk-test");
    assert_eq!(headers.get("api-key").unwrap(), "sk-test");
    assert_eq!(headers.get("x-api-key").unwrap(), "sk-test");
    assert_eq!(headers.get("anthropic-version").unwrap(), "2023-06-01");
}

#[test]
fn custom_models_http_error_summarizes_unauthorized() {
    let message = custom_models_http_error(
        reqwest::StatusCode::UNAUTHORIZED,
        "https://example.com/v1/models",
        r#"{"error":{"message":"请提供请求API-Key"}}"#,
    );

    assert!(message.contains("401"));
    assert!(message.contains("鉴权失败"));
    assert!(!message.contains("请提供请求API-Key"));
}

#[test]
fn parses_openai_text_usage_and_done() {
    let mut state = OaiParseState::default();
    let mut events = parse_oai_sse_block(
        &mut state,
        r#"data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}],"usage":null}"#,
    );
    events.extend(parse_oai_sse_block(
        &mut state,
        r#"data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":5,"prompt_tokens_details":{"cached_tokens":1},"completion_tokens_details":{"reasoning_tokens":4}}}"#,
    ));
    events.extend(parse_oai_sse_block(&mut state, "data: [DONE]"));
    assert_eq!(
        events,
        vec![
            MiniMaxStreamEvent::TextDelta {
                text: "OK".to_string(),
            },
            MiniMaxStreamEvent::Usage {
                usage: MiniMaxUsage {
                    input_tokens: 3,
                    output_tokens: 5,
                    reasoning_tokens: Some(4),
                    cache_read_input_tokens: Some(1),
                    cache_creation_input_tokens: None,
                }
            },
            MiniMaxStreamEvent::Done {
                stop_reason: Some("stop".to_string()),
            },
        ]
    );
}

#[test]
fn openai_compatible_parser_accepts_anthropic_style_gateway_events() {
    let mut oai_state = OaiParseState::default();
    let mut anthropic_state = MiniMaxParseState::default();
    let events = parse_openai_compatible_sse_block(
        &mut oai_state,
        &mut anthropic_state,
        r#"event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"分析"}}"#,
    );

    assert_eq!(
        events,
        vec![MiniMaxStreamEvent::ThinkingDelta {
            thinking: "分析".to_string(),
        }]
    );
}

#[test]
fn openai_parser_turns_done_marker_into_done_event() {
    let mut state = OaiParseState::default();
    let events = parse_oai_sse_block(&mut state, "data: [DONE]");

    assert_eq!(events, vec![MiniMaxStreamEvent::Done { stop_reason: None }]);
}

#[test]
fn parses_openai_non_stream_text_reasoning_usage_and_tool_calls() {
    let events = parse_custom_non_stream_response(
        CustomProviderProtocol::OpenAiCompatible,
        &serde_json::json!({
            "choices": [{
                "message": {
                    "reasoning_content": "分析",
                    "content": "OK",
                    "tool_calls": [{
                        "id": "call_1",
                        "function": {
                            "name": "read_text_file",
                            "arguments": "{\"path\":\"/tmp/a\"}"
                        }
                    }]
                },
                "finish_reason": "stop"
            }],
            "usage": { "prompt_tokens": 3, "completion_tokens": 2 }
        }),
    );

    assert!(events.contains(&MiniMaxStreamEvent::ThinkingDelta {
        thinking: "分析".to_string()
    }));
    assert!(events.contains(&MiniMaxStreamEvent::TextDelta {
        text: "OK".to_string()
    }));
    assert!(events.contains(&MiniMaxStreamEvent::ToolUseStart {
        id: "call_1".to_string(),
        name: "read_text_file".to_string()
    }));
    assert!(matches!(
        events.last(),
        Some(MiniMaxStreamEvent::Done { .. })
    ));
}

#[test]
fn parses_anthropic_like_non_stream_content_blocks() {
    let events = parse_custom_non_stream_response(
        CustomProviderProtocol::OpenAiCompatible,
        &serde_json::json!({
            "content": [
                { "type": "thinking", "thinking": "分析" },
                { "type": "text", "text": "OK" }
            ],
            "usage": { "input_tokens": 1, "output_tokens": 2 },
            "stop_reason": "end_turn"
        }),
    );

    assert!(events.contains(&MiniMaxStreamEvent::ThinkingDelta {
        thinking: "分析".to_string()
    }));
    assert!(events.contains(&MiniMaxStreamEvent::TextDelta {
        text: "OK".to_string()
    }));
    assert_eq!(
        events.last(),
        Some(&MiniMaxStreamEvent::Done {
            stop_reason: Some("end_turn".to_string())
        })
    );
}

#[test]
fn parses_openai_tool_calls() {
    let mut state = OaiParseState::default();
    let mut events = parse_oai_sse_block(
        &mut state,
        r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_file","arguments":"{\"path\":\"/tmp/a\"}"}}]},"finish_reason":"tool_calls"}],"usage":null}"#,
    );
    events.extend(parse_oai_sse_block(&mut state, "data: [DONE]"));
    assert_eq!(
        events,
        vec![
            MiniMaxStreamEvent::ToolUseStart {
                id: "call_1".to_string(),
                name: "read_file".to_string(),
            },
            MiniMaxStreamEvent::ToolUseDelta {
                id: "call_1".to_string(),
                input_delta: r#"{"path":"/tmp/a"}"#.to_string(),
            },
            MiniMaxStreamEvent::ToolUseEnd {
                id: "call_1".to_string(),
                input: serde_json::json!({ "path": "/tmp/a" }),
            },
            MiniMaxStreamEvent::Done {
                stop_reason: Some("tool_calls".to_string()),
            },
        ]
    );
}

#[test]
fn custom_cancel_registry_tracks_state() {
    let request_id = "custom-cancel-registry";
    clear_custom_stream(request_id).unwrap();
    register_custom_stream(request_id).unwrap();
    assert!(!is_custom_stream_cancelled(request_id).unwrap());
    mark_custom_stream_cancelled(request_id).unwrap();
    assert!(is_custom_stream_cancelled(request_id).unwrap());
    clear_custom_stream(request_id).unwrap();
    assert!(!is_custom_stream_cancelled(request_id).unwrap());
}

#[test]
fn parses_custom_model_ids_from_common_data_response() {
    let ids = parse_custom_model_ids(&serde_json::json!({
        "data": [
            { "id": "gpt-4o-mini" },
            { "id": " deepseek-chat " },
            { "id": "gpt-4o-mini" },
            { "object": "model" }
        ]
    }));
    assert_eq!(ids, vec!["gpt-4o-mini", "deepseek-chat"]);
}

#[test]
fn parses_custom_model_ids_from_proxy_models_response() {
    let ids = parse_custom_model_ids(&serde_json::json!({
        "models": [
            "model-a",
            { "id": "model-b" },
            " model-a "
        ]
    }));
    assert_eq!(ids, vec!["model-a", "model-b"]);

    let ids = parse_custom_model_ids(&serde_json::json!(["x", { "id": "y" }]));
    assert_eq!(ids, vec!["x", "y"]);
}

#[tokio::test]
async fn custom_provider_crud_roundtrip_uses_sqlite() {
    let (pool, _dir) = fresh_pool().await;
    let config = config_from_input(CustomProviderConfigInput {
        id: Some("custom:test_provider".to_string()),
        name: " 公司网关 ".to_string(),
        protocol: CustomProviderProtocol::OpenAiCompatible,
        base_url: "https://llm.example.com/v1/".to_string(),
        model_ids: vec![" model-a ".to_string(), "model-a".to_string()],
        selected_model_id: "model-a".to_string(),
        supports_thinking: true,
        supports_tools: false,
        stream_mode: CustomProviderStreamMode::Auto,
    });

    upsert_custom_provider(&pool, &config).await.unwrap();
    let listed = list_custom_providers_from_pool(&pool).await.unwrap();

    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, "custom:test_provider");
    assert_eq!(listed[0].name, "公司网关");
    assert_eq!(listed[0].base_url, "https://llm.example.com/v1");
    assert_eq!(listed[0].model_ids, vec!["model-a"]);
    assert_eq!(listed[0].stream_mode, CustomProviderStreamMode::Auto);
}

#[tokio::test]
async fn custom_provider_update_and_delete_cascades_api_key_config() {
    let (pool, _dir) = fresh_pool().await;
    let config = config_from_input(CustomProviderConfigInput {
        id: Some("custom:test_provider".to_string()),
        name: "网关".to_string(),
        protocol: CustomProviderProtocol::OpenAiCompatible,
        base_url: "https://llm.example.com/v1".to_string(),
        model_ids: vec!["model-a".to_string()],
        selected_model_id: "model-a".to_string(),
        supports_thinking: false,
        supports_tools: false,
        stream_mode: CustomProviderStreamMode::Auto,
    });
    upsert_custom_provider(&pool, &config).await.unwrap();
    sqlx::query(
        "INSERT INTO api_keys (provider, api_key, storage, preview, updated_at)
         VALUES (?1, ?2, 'plain', ?3, ?4)",
    )
    .bind("custom:test_provider")
    .bind("sk-custom")
    .bind("…stom")
    .bind(now_ms())
    .execute(&pool)
    .await
    .unwrap();

    let updated = apply_config_patch(
        config,
        CustomProviderConfigPatch {
            name: Some("新网关".to_string()),
            enabled: Some(false),
            model_ids: Some(vec!["model-b".to_string()]),
            selected_model_id: Some("model-b".to_string()),
            stream_mode: Some(CustomProviderStreamMode::NonStream),
            ..Default::default()
        },
    );
    upsert_custom_provider(&pool, &updated).await.unwrap();
    assert_eq!(
        get_custom_provider_from_pool(&pool, "custom:test_provider")
            .await
            .unwrap()
            .unwrap()
            .name,
        "新网关"
    );

    delete_custom_provider_from_pool(&pool, "custom:test_provider")
        .await
        .unwrap();
    assert!(get_custom_provider_from_pool(&pool, "custom:test_provider")
        .await
        .unwrap()
        .is_none());
    let key =
        sqlx::query_as::<_, (String,)>("SELECT api_key FROM api_keys WHERE provider = ?1")
            .bind("custom:test_provider")
            .fetch_optional(&pool)
            .await
            .unwrap();
    assert!(key.is_none());
}

#[test]
fn custom_provider_protocol_serde_uses_openai_compatible_wire_name() {
    let parsed: CustomProviderProtocol =
        serde_json::from_str("\"openai-compatible\"").unwrap();
    assert_eq!(parsed, CustomProviderProtocol::OpenAiCompatible);
    assert_eq!(
        serde_json::to_string(&CustomProviderProtocol::OpenAiCompatible).unwrap(),
        "\"openai-compatible\""
    );
    let legacy: CustomProviderProtocol =
        serde_json::from_str("\"open-ai-compatible\"").unwrap();
    assert_eq!(legacy, CustomProviderProtocol::OpenAiCompatible);
}

#[test]
fn sanitize_error_replaces_api_key() {
    let message = "upstream rejected sk-test-secret";
    assert_eq!(
        sanitize_error(message, "sk-test-secret"),
        "upstream rejected [secret]"
    );
}

#[test]
fn custom_provider_user_agent_is_v2_and_applied_to_headers() {
    assert_eq!(CUSTOM_PROVIDER_USER_AGENT, "claw-client/2.0");

    let openai_req = apply_openai_auth_headers(
        reqwest::Client::new().post("https://example.com/v1/chat/completions"),
        "sk-test",
    )
    .build()
    .unwrap();
    assert_eq!(
        openai_req.headers().get("user-agent").unwrap(),
        "claw-client/2.0"
    );

    let anthropic_req = apply_anthropic_auth_headers(
        reqwest::Client::new().post("https://example.com/v1/messages"),
        "sk-test",
    )
    .build()
    .unwrap();
    assert_eq!(
        anthropic_req.headers().get("user-agent").unwrap(),
        "claw-client/2.0"
    );
}

#[test]
fn custom_response_outcome_tracks_any_progress_separately_from_visible_result() {
    let empty = CustomResponseOutcome::default();
    assert!(!empty.has_any_progress());
    assert!(!empty.has_visible_result());

    let thinking_only = CustomResponseOutcome {
        has_thinking: true,
        ..Default::default()
    };
    assert!(thinking_only.has_any_progress());
    assert!(!thinking_only.has_visible_result());

    let text_only = CustomResponseOutcome {
        has_text: true,
        ..Default::default()
    };
    assert!(text_only.has_any_progress());
    assert!(text_only.has_visible_result());

    let tool_only = CustomResponseOutcome {
        has_tool_use: true,
        ..Default::default()
    };
    assert!(tool_only.has_any_progress());
    assert!(tool_only.has_visible_result());
}

#[test]
fn stream_timeouts_protect_active_reasoning_streams_and_abort_stalled_auto_streams() {
    let empty = CustomResponseOutcome::default();
    let thinking = CustomResponseOutcome {
        has_thinking: true,
        ..Default::default()
    };
    let text = CustomResponseOutcome {
        has_text: true,
        ..Default::default()
    };

    // Stream mode always uses 90s per-chunk idle timeout
    assert_eq!(
        next_stream_chunk_timeout(false, &empty),
        STREAM_CHUNK_IDLE_TIMEOUT
    );
    // Auto mode uses 45s before any delta, then upgrades to 90s once thinking/text/tool_use arrives
    assert_eq!(
        next_stream_chunk_timeout(true, &empty),
        AUTO_VISIBLE_OUTPUT_TIMEOUT
    );
    assert_eq!(
        next_stream_chunk_timeout(true, &thinking),
        STREAM_CHUNK_IDLE_TIMEOUT
    );
    assert_eq!(
        next_stream_chunk_timeout(true, &text),
        STREAM_CHUNK_IDLE_TIMEOUT
    );

    // Auto mode aborts only when no progress has arrived after 45s; active thinking is never killed
    assert!(!should_abort_auto_stream_for_no_progress(
        true,
        &empty,
        Duration::from_secs(44)
    ));
    assert!(should_abort_auto_stream_for_no_progress(
        true,
        &empty,
        Duration::from_secs(45)
    ));
    assert!(!should_abort_auto_stream_for_no_progress(
        true,
        &thinking,
        Duration::from_secs(180)
    ));
    assert!(!should_abort_auto_stream_for_no_progress(
        true,
        &text,
        Duration::from_secs(180)
    ));
    assert!(!should_abort_auto_stream_for_no_progress(
        false,
        &empty,
        Duration::from_secs(180)
    ));
}

#[test]
fn think_tag_splitter_splits_across_chunk_boundaries_and_preserves_html() {
    let mut oai_state = OaiParseState::default();
    let chunks = [
        r#"data: {"choices":[{"delta":{"content":"前缀<th"}}]}"#,
        r#"data: {"choices":[{"delta":{"content":"ink>推理一步</th"}}]}"#,
        r#"data: {"choices":[{"delta":{"content":"ink>正文<th>表头</th>"}}]}"#,
        "data: [DONE]",
    ];
    let mut events = Vec::new();
    for c in chunks {
        events.extend(parse_oai_sse_block(&mut oai_state, c));
    }

    let thinking: String = events
        .iter()
        .filter_map(|e| match e {
            MiniMaxStreamEvent::ThinkingDelta { thinking } => Some(thinking.as_str()),
            _ => None,
        })
        .collect();
    let text: String = events
        .iter()
        .filter_map(|e| match e {
            MiniMaxStreamEvent::TextDelta { text } => Some(text.as_str()),
            _ => None,
        })
        .collect();

    assert_eq!(thinking, "推理一步");
    assert_eq!(text, "前缀正文<th>表头</th>");
}

#[test]
fn oai_sse_handles_empty_tool_id_split_chunks_and_array_delta_content() {
    let mut oai_state = OaiParseState::default();
    let mut events = Vec::new();
    events.extend(parse_oai_sse_block(
        &mut oai_state,
        r#"data: {"choices":[{"delta":{"content":[{"type":"thinking","thinking":"先想"},{"type":"text","text":"答案"}]}}]}"#,
    ));
    events.extend(parse_oai_sse_block(
        &mut oai_state,
        r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"","function":{"name":"read_file","arguments":"{\"path\":"}}]}}]}"#,
    ));
    events.extend(parse_oai_sse_block(
        &mut oai_state,
        r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_real","function":{"arguments":"\"/tmp/b\"}"}}]}}]}"#,
    ));
    events.extend(parse_oai_sse_block(&mut oai_state, "data: [DONE]"));

    assert!(events.contains(&MiniMaxStreamEvent::ThinkingDelta {
        thinking: "先想".to_string()
    }));
    assert!(events.contains(&MiniMaxStreamEvent::TextDelta {
        text: "答案".to_string()
    }));
    assert!(events.contains(&MiniMaxStreamEvent::ToolUseStart {
        id: "call_real".to_string(),
        name: "read_file".to_string()
    }));
    assert!(events.contains(&MiniMaxStreamEvent::ToolUseEnd {
        id: "call_real".to_string(),
        input: serde_json::json!({ "path": "/tmp/b" })
    }));
}

#[test]
fn openai_compatible_sse_does_not_misclassify_oai_json_with_type_field() {
    let mut oai_state = OaiParseState::default();
    let mut anthropic_state = MiniMaxParseState::default();
    let events = parse_openai_compatible_sse_block(
        &mut oai_state,
        &mut anthropic_state,
        r#"data: {"type":"chat.completion.chunk","choices":[{"delta":{"content":"hello"}}]}"#,
    );
    assert_eq!(
        events,
        vec![MiniMaxStreamEvent::TextDelta {
            text: "hello".to_string()
        }]
    );
}

#[test]
fn non_retryable_auto_errors_fail_fast_and_chat_test_prefers_text_preview() {
    assert!(is_non_retryable_auto_error(
        "Custom provider chat HTTP 401 (https://llm.example.com): unauthorized"
    ));
    assert!(is_non_retryable_auto_error("HTTP 429 rate_limit exceeded"));
    assert!(is_non_retryable_auto_error(
        "HTTP 400: model_not_found: bad-model"
    ));
    assert!(!is_non_retryable_auto_error(
        "Custom provider chat HTTP 404 (https://llm.example.com/v1/messages): Not Found"
    ));

    let (has_text, has_thinking, preview) = summarize_chat_test_events(&[
        MiniMaxStreamEvent::ThinkingDelta {
            thinking: "内部思考草稿...".to_string(),
        },
        MiniMaxStreamEvent::TextDelta {
            text: "OK".to_string(),
        },
    ]);
    assert!(has_text);
    assert!(has_thinking);
    assert_eq!(preview.as_deref(), Some("OK"));
}
