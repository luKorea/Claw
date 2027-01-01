use std::collections::HashMap;
use std::net::IpAddr;
use std::path::Path;
use std::str::FromStr;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT};
use ring::digest::{self, SHA256};
use ring::hmac;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sqlx::{FromRow, SqlitePool};
use tauri::{AppHandle, Emitter};
use tokio::sync::watch;
use tokio::task::JoinHandle;
use tokio_tungstenite::{connect_async, tungstenite::protocol::Message};
use uuid::Uuid;

use crate::commands::settings::{
    decrypt_api_key_with_key, encrypt_api_key_with_key, load_or_create_master_key_at,
};
use crate::commands::web::{html_to_markdown, is_blocked_ssrf_ip, validate_public_fetch_url_lexical};
use crate::db;
use crate::error::{AppError, AppResult};
use crate::util::{
    apply_configured_proxy, encode_base64, is_sensitive_system_path, redact_secrets_in_text,
    sanitize_secret,
};

pub const IM_MESSAGE_EVENT: &str = "claw:im-message";
pub const IM_STATUS_EVENT: &str = "claw:im-status";
pub const IM_APPROVAL_EVENT: &str = "claw:im-approval";

const MASTER_KEY_LEN: usize = 32;
const HTTP_TIMEOUT_SECS: u64 = 20;
const MAX_WEB_DIFF_BODY_BYTES: usize = 2 * 1024 * 1024;
const MAX_FILE_WATCH_HASH_BYTES: usize = 4 * 1024 * 1024;
const MAX_BACKOFF_SECS: u64 = 60;

const SECRET_CONFIG_FIELDS: &[&str] = &[
    "appSecret",
    "clientSecret",
    "botToken",
    "token",
    "webhookSecret",
    "encryptKey",
    "verificationToken",
    "corpSecret",
    "signingSecret",
    "apiKey",
];

static IM_MASTER_KEY: OnceLock<[u8; MASTER_KEY_LEN]> = OnceLock::new();
static IM_SESSIONS: OnceLock<Mutex<HashMap<String, ImRuntimeHandle>>> = OnceLock::new();

struct ImRuntimeHandle {
    shutdown_tx: watch::Sender<bool>,
    task: JoinHandle<()>,
}

fn sessions_map() -> &'static Mutex<HashMap<String, ImRuntimeHandle>> {
    IM_SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

fn runtime_master_key() -> AppResult<[u8; MASTER_KEY_LEN]> {
    if let Some(key) = IM_MASTER_KEY.get() {
        return Ok(*key);
    }
    let path = db::master_key_path()?;
    let key = load_or_create_master_key_at(&path)?;
    let _ = IM_MASTER_KEY.set(key);
    Ok(*IM_MASTER_KEY.get().unwrap_or(&key))
}

fn channel_aad(channel_id: &str) -> String {
    format!("im-channel:{channel_id}")
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = digest::digest(&SHA256, bytes);
    hex_encode(digest.as_ref())
}

// =========================================================================
// Domain Types & CamelCase DTOs
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImChannelRecord {
    pub id: String,
    pub platform: String,
    pub name: String,
    pub config_redacted: Value,
    pub configured_secret_keys: Vec<String>,
    pub allowed_chat_ids: Vec<String>,
    pub enabled: bool,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImChannelUpsertInput {
    #[serde(default)]
    pub id: Option<String>,
    pub platform: String,
    pub name: String,
    #[serde(default)]
    pub config: Value,
    #[serde(default)]
    pub allowed_chat_ids: Vec<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImChannelTestResult {
    pub ok: bool,
    pub platform: String,
    pub latency_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bot_identity: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImSendMessageInput {
    pub channel_id: String,
    #[serde(default)]
    pub chat_id: String,
    pub text: String,
    #[serde(default)]
    pub approval_id: Option<String>,
    #[serde(default)]
    pub idempotency_key: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImSendMessageResult {
    pub ok: bool,
    pub platform: String,
    pub chat_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EventTriggerRecord {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub config: Value,
    pub mission_template_goal: String,
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_fired_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_status: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventTriggerUpsertInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub kind: String,
    #[serde(default)]
    pub config: Value,
    pub mission_template_goal: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EventTriggerRunResult {
    pub trigger_id: String,
    pub kind: String,
    pub changed: bool,
    pub fired: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_hash: Option<String>,
    pub summary: String,
    pub mission_goal: String,
    pub fired_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImApprovalRequestRecord {
    pub id: String,
    pub idempotency_key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channel_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chat_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mission_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub node_id: Option<String>,
    pub title: String,
    pub summary: String,
    pub risk_level: String,
    pub payload: Value,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decision_by: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decision_note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_at: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveImApprovalInput {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub idempotency_key: Option<String>,
    pub decision: String,
    #[serde(default, alias = "decidedBy")]
    pub decision_by: Option<String>,
    #[serde(default)]
    pub decision_note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InboundImMessageEvent {
    pub channel_id: String,
    pub platform: String,
    pub chat_id: String,
    pub sender_id: String,
    pub text: String,
    pub received_at: i64,
}

#[derive(Debug, Clone, FromRow)]
struct ImChannelRow {
    id: String,
    platform: String,
    name: String,
    config_enc: String,
    allowed_chat_ids_json: String,
    enabled: i64,
    status: String,
    last_error: Option<String>,
    created_at: i64,
    updated_at: i64,
}

#[derive(Debug, Clone, FromRow)]
struct EventTriggerRow {
    id: String,
    name: String,
    kind: String,
    config_json: String,
    mission_template_goal: String,
    enabled: i64,
    last_fired_at: Option<i64>,
    last_hash: Option<String>,
    last_status: Option<String>,
    created_at: i64,
    updated_at: i64,
}

#[derive(Debug, Clone, FromRow)]
struct ImApprovalRow {
    id: String,
    idempotency_key: String,
    channel_id: Option<String>,
    chat_id: Option<String>,
    mission_id: Option<String>,
    node_id: Option<String>,
    title: String,
    summary: String,
    risk_level: String,
    payload_json: String,
    status: String,
    decision_by: Option<String>,
    decision_note: Option<String>,
    expires_at: Option<i64>,
    resolved_at: Option<i64>,
    created_at: i64,
    updated_at: i64,
}

fn default_true() -> bool {
    true
}

// =========================================================================
// Validation, Secret Redaction & Allowed-Chat Guardrails
// =========================================================================

pub fn validate_im_platform(raw: &str) -> AppResult<String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "feishu" | "dingtalk" | "telegram" | "discord" | "wecom" => {
            Ok(raw.trim().to_ascii_lowercase())
        }
        other => Err(AppError::InvalidInput(format!(
            "不支持的 IM 平台: {other}（可选: feishu, dingtalk, telegram, discord, wecom）"
        ))),
    }
}

pub fn validate_trigger_kind(raw: &str) -> AppResult<String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "file_watch" | "web_diff" | "webhook" | "cron" => Ok(raw.trim().to_ascii_lowercase()),
        other => Err(AppError::InvalidInput(format!(
            "不支持的事件触发类型: {other}（可选: file_watch, web_diff, webhook, cron）"
        ))),
    }
}

fn validate_approval_decision(raw: &str) -> AppResult<String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "approved" | "approve" => Ok("approved".to_string()),
        "rejected" | "reject" | "denied" => Ok("rejected".to_string()),
        other => Err(AppError::InvalidInput(format!(
            "无效审批决定: {other}（可选: approved, rejected）"
        ))),
    }
}

fn normalize_chat_ids(ids: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    for raw in ids {
        let trimmed = raw.trim().to_string();
        if !trimmed.is_empty() && !out.contains(&trimmed) {
            out.push(trimmed);
        }
    }
    out
}

/// 入站遥控安全闸门：默认 fail-closed，仅允许已配对在 `allowed_chat_ids` 白名单中的会话触发任务。
pub fn is_inbound_chat_allowed(allowed_chat_ids: &[String], chat_id: &str) -> bool {
    let target = chat_id.trim();
    if target.is_empty() || allowed_chat_ids.is_empty() {
        return false;
    }
    allowed_chat_ids.iter().any(|allowed| allowed.trim() == target)
}

/// 出站发消息安全闸门：若已配置 `allowed_chat_ids`，则目标 `chat_id` 必须命中白名单。
pub fn check_outbound_chat_allowed(
    platform: &str,
    allowed_chat_ids: &[String],
    chat_id: &str,
) -> AppResult<()> {
    let target = chat_id.trim();
    if target.is_empty() {
        if platform == "wecom" || platform == "dingtalk" {
            return Ok(());
        }
        return Err(AppError::InvalidInput("目标 chatId 不能为空".into()));
    }
    if !allowed_chat_ids.is_empty()
        && !allowed_chat_ids.iter().any(|allowed| allowed.trim() == target)
    {
        return Err(AppError::InvalidInput(format!(
            "安全限制：目标会话 {target} 未在渠道 allowed_chat_ids 白名单中"
        )));
    }
    Ok(())
}

fn is_secret_config_key(key: &str) -> bool {
    if SECRET_CONFIG_FIELDS
        .iter()
        .any(|f| f.eq_ignore_ascii_case(key))
    {
        return true;
    }
    let upper = key.to_ascii_uppercase();
    upper.contains("SECRET") || upper.contains("TOKEN") || upper.contains("PASSWORD")
}

fn mask_secret_preview(value: &str) -> String {
    let trimmed = value.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 4 {
        "****".to_string()
    } else {
        let tail: String = chars[chars.len() - 4..].iter().collect();
        format!("****{tail}")
    }
}

fn redact_channel_config(config: &Value) -> (Value, Vec<String>) {
    let mut redacted = Map::new();
    let mut secret_keys = Vec::new();
    if let Some(obj) = config.as_object() {
        for (k, v) in obj {
            if is_secret_config_key(k) {
                if let Some(s) = v.as_str() {
                    if !s.trim().is_empty() {
                        secret_keys.push(k.clone());
                        redacted.insert(k.clone(), Value::String(mask_secret_preview(s)));
                    }
                }
            } else if k.eq_ignore_ascii_case("webhookUrl") {
                if let Some(url) = v.as_str() {
                    let (clean, _) = redact_secrets_in_text(url);
                    redacted.insert(k.clone(), Value::String(clean));
                } else {
                    redacted.insert(k.clone(), v.clone());
                }
            } else {
                redacted.insert(k.clone(), v.clone());
            }
        }
    }
    secret_keys.sort();
    (Value::Object(redacted), secret_keys)
}

fn merge_channel_config_secrets(incoming: &Value, existing: Option<&Value>) -> Value {
    let mut merged = incoming.as_object().cloned().unwrap_or_default();
    if let Some(prev) = existing.and_then(Value::as_object) {
        for (k, prev_v) in prev {
            if !is_secret_config_key(k) {
                continue;
            }
            let should_preserve = match merged.get(k) {
                None => true,
                Some(Value::Null) => true,
                Some(Value::String(s)) => {
                    let t = s.trim();
                    t.is_empty() || t.starts_with("****")
                }
                _ => false,
            };
            if should_preserve {
                merged.insert(k.clone(), prev_v.clone());
            }
        }
    }
    Value::Object(merged)
}

fn config_str<'a>(config: &'a Value, key: &str) -> Option<&'a str> {
    config
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn collect_config_secrets(config: &Value) -> Vec<String> {
    let mut secrets = Vec::new();
    if let Some(obj) = config.as_object() {
        for (k, v) in obj {
            if is_secret_config_key(k) || k.eq_ignore_ascii_case("webhookUrl") {
                if let Some(s) = v.as_str() {
                    let t = s.trim();
                    if !t.is_empty() {
                        secrets.push(t.to_string());
                    }
                }
            }
        }
    }
    secrets
}

fn sanitize_with_secrets(message: &str, secrets: &[String]) -> String {
    let mut out = message.to_string();
    for s in secrets {
        out = sanitize_secret(&out, s);
    }
    redact_secrets_in_text(&out).0
}

async fn validate_public_url(raw: &str) -> AppResult<reqwest::Url> {
    let parsed = validate_public_fetch_url_lexical(raw)?;
    let host = parsed
        .host_str()
        .unwrap_or_default()
        .trim_matches(|c| c == '[' || c == ']');
    let port = parsed.port_or_known_default().unwrap_or(443);

    if host.parse::<IpAddr>().is_err() {
        let lookup = tokio::time::timeout(
            Duration::from_secs(5),
            tokio::net::lookup_host((host, port)),
        )
        .await
        .map_err(|_| AppError::Other(format!("DNS 解析超时: {host}")))?
        .map_err(|e| AppError::Other(format!("DNS 解析失败 ({host}): {e}")))?;

        for addr in lookup {
            if is_blocked_ssrf_ip(addr.ip()) {
                return Err(AppError::InvalidInput(format!(
                    "安全限制：域名 {host} 解析到受限内网/回环地址 ({})",
                    addr.ip()
                )));
            }
        }
    }
    Ok(parsed)
}

fn build_http_client(timeout_secs: u64) -> AppResult<reqwest::Client> {
    let redirect_policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 5 {
            return attempt.error("too many redirects");
        }
        if let Err(err) = validate_public_fetch_url_lexical(attempt.url().as_str()) {
            return attempt.error(err.to_string());
        }
        attempt.follow()
    });

    apply_configured_proxy(reqwest::Client::builder())
        .timeout(Duration::from_secs(timeout_secs))
        .redirect(redirect_policy)
        .build()
        .map_err(|e| AppError::Other(format!("构建 HTTP 客户端失败: {e}")))
}

// =========================================================================
// Interactive Approval Card Builders (Multi-Platform)
// =========================================================================

pub fn build_approval_card_payload(
    platform: &str,
    title: &str,
    summary: &str,
    approval_id: &str,
    idempotency_key: &str,
) -> Value {
    match platform {
        "feishu" => json!({
            "schema": "2.0",
            "config": { "wide_screen_mode": true },
            "header": {
                "title": { "tag": "plain_text", "content": title },
                "template": "orange"
            },
            "body": {
                "elements": [
                    { "tag": "markdown", "content": summary },
                    {
                        "tag": "action",
                        "actions": [
                            {
                                "tag": "button",
                                "text": { "tag": "plain_text", "content": "批准执行" },
                                "type": "primary",
                                "value": {
                                    "action": "approve",
                                    "approvalId": approval_id,
                                    "idempotencyKey": idempotency_key
                                }
                            },
                            {
                                "tag": "button",
                                "text": { "tag": "plain_text", "content": "拒绝" },
                                "type": "danger",
                                "value": {
                                    "action": "reject",
                                    "approvalId": approval_id,
                                    "idempotencyKey": idempotency_key
                                }
                            }
                        ]
                    }
                ]
            }
        }),
        "dingtalk" => json!({
            "msgtype": "actionCard",
            "actionCard": {
                "title": title,
                "text": format!("### {title}\n\n{summary}\n\n> 幂等键：`{idempotency_key}`"),
                "btnOrientation": "1",
                "btns": [
                    {
                        "title": "批准执行",
                        "actionURL": format!("claw://approval/approve/{idempotency_key}")
                    },
                    {
                        "title": "拒绝",
                        "actionURL": format!("claw://approval/reject/{idempotency_key}")
                    }
                ]
            }
        }),
        "telegram" => json!({
            "text": format!("⚠️ {title}\n\n{summary}"),
            "reply_markup": {
                "inline_keyboard": [[
                    {
                        "text": "✅ 批准执行",
                        "callback_data": format!("approve:{idempotency_key}")
                    },
                    {
                        "text": "⛔ 拒绝",
                        "callback_data": format!("reject:{idempotency_key}")
                    }
                ]]
            }
        }),
        "discord" => json!({
            "content": format!("**{title}**\n{summary}"),
            "components": [{
                "type": 1,
                "components": [
                    {
                        "type": 2,
                        "style": 3,
                        "label": "Approve",
                        "custom_id": format!("approve:{idempotency_key}")
                    },
                    {
                        "type": 2,
                        "style": 4,
                        "label": "Reject",
                        "custom_id": format!("reject:{idempotency_key}")
                    }
                ]
            }]
        }),
        "wecom" => json!({
            "msgtype": "markdown",
            "markdown": {
                "content": format!(
                    "### ⚠️ {title}\n{summary}\n\n- 审批单号：`{approval_id}`\n- 幂等键：`{idempotency_key}`"
                )
            }
        }),
        _ => json!({
            "title": title,
            "summary": summary,
            "approvalId": approval_id,
            "idempotencyKey": idempotency_key
        }),
    }
}

/// 生成钉钉机器人 Webhook 加签查询参数 (`timestamp` + `sign`)。
pub fn compute_dingtalk_webhook_signature(secret: &str, timestamp_ms: i64) -> String {
    let string_to_sign = format!("{timestamp_ms}\n{secret}");
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
    let sig = hmac::sign(&key, string_to_sign.as_bytes());
    encode_base64(sig.as_ref())
}

/// 解析入站 IM 审批动作字符串（如 `approve:<idempotency_key>` 或 `reject:<idempotency_key>`）。
pub fn parse_approval_callback_action(raw: &str) -> Option<(String, String)> {
    let trimmed = raw.trim();
    if let Some(key) = trimmed.strip_prefix("approve:") {
        let k = key.trim();
        if !k.is_empty() {
            return Some(("approved".to_string(), k.to_string()));
        }
    }
    if let Some(key) = trimmed.strip_prefix("reject:") {
        let k = key.trim();
        if !k.is_empty() {
            return Some(("rejected".to_string(), k.to_string()));
        }
    }
    None
}

// =========================================================================
// DB Mapping & CRUD (Testable with explicit pool + master_key)
// =========================================================================

fn channel_from_row(
    row: ImChannelRow,
    master_key: &[u8; MASTER_KEY_LEN],
) -> AppResult<(ImChannelRecord, Value)> {
    let decrypted_str = decrypt_api_key_with_key(&channel_aad(&row.id), &row.config_enc, master_key)?;
    let config: Value = serde_json::from_str(&decrypted_str)
        .map_err(|e| AppError::Other(format!("解析 IM 渠道配置 JSON 失败: {e}")))?;
    let (config_redacted, configured_secret_keys) = redact_channel_config(&config);
    let allowed_chat_ids: Vec<String> =
        serde_json::from_str(&row.allowed_chat_ids_json).unwrap_or_default();

    let is_running_in_mem = sessions_map()
        .lock()
        .map(|m| m.contains_key(&row.id))
        .unwrap_or(false);
    let effective_status = if is_running_in_mem && row.status == "disconnected" {
        "connected".to_string()
    } else {
        row.status
    };

    let record = ImChannelRecord {
        id: row.id,
        platform: row.platform,
        name: row.name,
        config_redacted,
        configured_secret_keys,
        allowed_chat_ids,
        enabled: row.enabled != 0,
        status: effective_status,
        last_error: row.last_error,
        created_at: row.created_at,
        updated_at: row.updated_at,
    };
    Ok((record, config))
}

fn trigger_from_row(row: EventTriggerRow) -> EventTriggerRecord {
    let config = serde_json::from_str(&row.config_json).unwrap_or_else(|_| json!({}));
    EventTriggerRecord {
        id: row.id,
        name: row.name,
        kind: row.kind,
        config,
        mission_template_goal: row.mission_template_goal,
        enabled: row.enabled != 0,
        last_fired_at: row.last_fired_at,
        last_hash: row.last_hash,
        last_status: row.last_status,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }
}

fn approval_from_row(row: ImApprovalRow) -> ImApprovalRequestRecord {
    let payload = serde_json::from_str(&row.payload_json).unwrap_or_else(|_| json!({}));
    ImApprovalRequestRecord {
        id: row.id,
        idempotency_key: row.idempotency_key,
        channel_id: row.channel_id,
        chat_id: row.chat_id,
        mission_id: row.mission_id,
        node_id: row.node_id,
        title: row.title,
        summary: row.summary,
        risk_level: row.risk_level,
        payload,
        status: row.status,
        decision_by: row.decision_by,
        decision_note: row.decision_note,
        expires_at: row.expires_at,
        resolved_at: row.resolved_at,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }
}

async fn load_channel_with_config(
    pool: &SqlitePool,
    id: &str,
    master_key: &[u8; MASTER_KEY_LEN],
) -> AppResult<(ImChannelRecord, Value)> {
    let row = sqlx::query_as::<_, ImChannelRow>(
        "SELECT id, platform, name, config_enc, allowed_chat_ids_json, enabled, status, last_error, created_at, updated_at
         FROM im_channels
         WHERE id = ?1",
    )
    .bind(id.trim())
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("IM 渠道不存在: {id}")))?;
    channel_from_row(row, master_key)
}

pub(crate) async fn list_im_channels_in_pool(
    pool: &SqlitePool,
    master_key: &[u8; MASTER_KEY_LEN],
) -> AppResult<Vec<ImChannelRecord>> {
    let rows = sqlx::query_as::<_, ImChannelRow>(
        "SELECT id, platform, name, config_enc, allowed_chat_ids_json, enabled, status, last_error, created_at, updated_at
         FROM im_channels
         ORDER BY updated_at DESC",
    )
    .fetch_all(pool)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        match channel_from_row(row.clone(), master_key) {
            Ok((rec, _)) => out.push(rec),
            Err(err) => {
                // 避免单个受损密钥阻塞整个列表视图
                let allowed_chat_ids =
                    serde_json::from_str(&row.allowed_chat_ids_json).unwrap_or_default();
                out.push(ImChannelRecord {
                    id: row.id,
                    platform: row.platform,
                    name: row.name,
                    config_redacted: json!({}),
                    configured_secret_keys: Vec::new(),
                    allowed_chat_ids,
                    enabled: row.enabled != 0,
                    status: "error".to_string(),
                    last_error: Some(err.to_string()),
                    created_at: row.created_at,
                    updated_at: row.updated_at,
                });
            }
        }
    }
    Ok(out)
}

pub(crate) async fn upsert_im_channel_in_pool(
    pool: &SqlitePool,
    input: ImChannelUpsertInput,
    master_key: &[u8; MASTER_KEY_LEN],
) -> AppResult<ImChannelRecord> {
    let platform = validate_im_platform(&input.platform)?;
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::InvalidInput("IM 渠道名称不能为空".into()));
    }

    let id = input
        .id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("im_{}", Uuid::new_v4().simple()));

    let existing = sqlx::query_as::<_, ImChannelRow>(
        "SELECT id, platform, name, config_enc, allowed_chat_ids_json, enabled, status, last_error, created_at, updated_at
         FROM im_channels
         WHERE id = ?1",
    )
    .bind(&id)
    .fetch_optional(pool)
    .await?;

    let (prev_config, created_at, prev_status, prev_error) = match existing {
        Some(row) => {
            let prev_cfg = decrypt_api_key_with_key(&channel_aad(&id), &row.config_enc, master_key)
                .ok()
                .and_then(|s| serde_json::from_str::<Value>(&s).ok());
            (prev_cfg, row.created_at, row.status, row.last_error)
        }
        None => (None, now_ms(), "disconnected".to_string(), None),
    };

    let merged_config = merge_channel_config_secrets(&input.config, prev_config.as_ref());
    // 若配置了 webhookUrl 或 apiBaseUrl，先做词法 SSRF 校验
    for url_key in ["webhookUrl", "apiBaseUrl"] {
        if let Some(raw_url) = config_str(&merged_config, url_key) {
            validate_public_fetch_url_lexical(raw_url)?;
        }
    }

    let config_plain = serde_json::to_string(&merged_config)?;
    let config_enc = encrypt_api_key_with_key(&channel_aad(&id), &config_plain, master_key)?;
    let allowed_chat_ids = normalize_chat_ids(input.allowed_chat_ids);
    let allowed_json = serde_json::to_string(&allowed_chat_ids)?;
    let updated_at = now_ms();

    sqlx::query(
        "INSERT INTO im_channels
          (id, platform, name, config_enc, allowed_chat_ids_json, enabled, status, last_error, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(id) DO UPDATE SET
          platform = excluded.platform,
          name = excluded.name,
          config_enc = excluded.config_enc,
          allowed_chat_ids_json = excluded.allowed_chat_ids_json,
          enabled = excluded.enabled,
          updated_at = excluded.updated_at",
    )
    .bind(&id)
    .bind(&platform)
    .bind(&name)
    .bind(&config_enc)
    .bind(&allowed_json)
    .bind(if input.enabled { 1_i64 } else { 0_i64 })
    .bind(&prev_status)
    .bind(&prev_error)
    .bind(created_at)
    .bind(updated_at)
    .execute(pool)
    .await?;

    let (record, _) = load_channel_with_config(pool, &id, master_key).await?;
    Ok(record)
}

async fn update_channel_status_in_pool(
    pool: &SqlitePool,
    id: &str,
    status: &str,
    last_error: Option<&str>,
) -> AppResult<()> {
    sqlx::query(
        "UPDATE im_channels
         SET status = ?2, last_error = ?3, updated_at = ?4
         WHERE id = ?1",
    )
    .bind(id)
    .bind(status)
    .bind(last_error)
    .bind(now_ms())
    .execute(pool)
    .await?;
    Ok(())
}

async fn delete_im_channel_in_pool(pool: &SqlitePool, id: &str) -> AppResult<()> {
    stop_channel_runtime_task(id);
    let res = sqlx::query("DELETE FROM im_channels WHERE id = ?1")
        .bind(id.trim())
        .execute(pool)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound(format!("IM 渠道不存在: {id}")));
    }
    Ok(())
}

fn stop_channel_runtime_task(channel_id: &str) {
    let maybe_handle = sessions_map()
        .lock()
        .ok()
        .and_then(|mut map| map.remove(channel_id));
    if let Some(handle) = maybe_handle {
        let _ = handle.shutdown_tx.send(true);
        handle.task.abort();
    }
}

/// 在应用退出 (`tauri::RunEvent::Exit`) 时安全终止所有后台 IM 出站连接任务。
pub fn cleanup_all_im_bridges() {
    let handles: Vec<ImRuntimeHandle> = sessions_map()
        .lock()
        .map(|mut map| map.drain().map(|(_, h)| h).collect())
        .unwrap_or_default();
    for handle in handles {
        let _ = handle.shutdown_tx.send(true);
        handle.task.abort();
    }
}

// =========================================================================
// Platform Protocol Implementations (Test, Outbound Bridge, Send)
// =========================================================================

async fn fetch_feishu_tenant_token(
    client: &reqwest::Client,
    base_url: &str,
    app_id: &str,
    app_secret: &str,
    secrets: &[String],
) -> AppResult<String> {
    let url = format!(
        "{}/open-apis/auth/v3/tenant_access_token/internal",
        base_url.trim_end_matches('/')
    );
    validate_public_url(&url).await?;
    let resp = client
        .post(&url)
        .json(&json!({
            "app_id": app_id,
            "app_secret": app_secret
        }))
        .send()
        .await
        .map_err(|e| AppError::Other(sanitize_with_secrets(&format!("飞书鉴权请求失败: {e}"), secrets)))?;
    let status = resp.status();
    let body: Value = resp
        .json()
        .await
        .map_err(|e| AppError::Other(sanitize_with_secrets(&format!("飞书鉴权响应解析失败: {e}"), secrets)))?;
    if !status.is_success() || body.get("code").and_then(Value::as_i64).unwrap_or(-1) != 0 {
        let msg = body
            .get("msg")
            .and_then(Value::as_str)
            .unwrap_or("unknown feishu error");
        return Err(AppError::Other(sanitize_with_secrets(
            &format!("飞书鉴权失败 ({status}): {msg}"),
            secrets,
        )));
    }
    body.get("tenant_access_token")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned)
        .ok_or_else(|| AppError::Other("飞书未返回 tenant_access_token".into()))
}

async fn test_channel_connection(
    platform: &str,
    config: &Value,
) -> AppResult<ImChannelTestResult> {
    let started = Instant::now();
    let client = build_http_client(HTTP_TIMEOUT_SECS)?;
    let secrets = collect_config_secrets(config);

    match platform {
        "feishu" => {
            let app_id = config_str(config, "appId")
                .ok_or_else(|| AppError::InvalidInput("飞书渠道缺少 appId".into()))?;
            let app_secret = config_str(config, "appSecret")
                .ok_or_else(|| AppError::InvalidInput("飞书渠道缺少 appSecret".into()))?;
            let base = config_str(config, "apiBaseUrl").unwrap_or("https://open.feishu.cn");
            let _token = fetch_feishu_tenant_token(&client, base, app_id, app_secret, &secrets).await?;
            Ok(ImChannelTestResult {
                ok: true,
                platform: platform.to_string(),
                latency_ms: started.elapsed().as_millis() as u64,
                bot_identity: Some(app_id.to_string()),
                message: "飞书 tenant_access_token 校验通过，可建立出站 WS 长连接".to_string(),
            })
        }
        "dingtalk" => {
            let client_id = config_str(config, "clientId")
                .or_else(|| config_str(config, "appKey"));
            let client_secret = config_str(config, "clientSecret")
                .or_else(|| config_str(config, "appSecret"));
            if let (Some(cid), Some(csec)) = (client_id, client_secret) {
                let url = "https://api.dingtalk.com/v1.0/oauth2/accessToken";
                validate_public_url(url).await?;
                let resp = client
                    .post(url)
                    .json(&json!({ "appKey": cid, "appSecret": csec }))
                    .send()
                    .await
                    .map_err(|e| {
                        AppError::Other(sanitize_with_secrets(
                            &format!("钉钉鉴权请求失败: {e}"),
                            &secrets,
                        ))
                    })?;
                let status = resp.status();
                let body: Value = resp.json().await.unwrap_or(Value::Null);
                if !status.is_success() || body.get("accessToken").and_then(Value::as_str).is_none()
                {
                    return Err(AppError::Other(sanitize_with_secrets(
                        &format!("钉钉鉴权失败 ({status}): {body}"),
                        &secrets,
                    )));
                }
                Ok(ImChannelTestResult {
                    ok: true,
                    platform: platform.to_string(),
                    latency_ms: started.elapsed().as_millis() as u64,
                    bot_identity: Some(cid.to_string()),
                    message: "钉钉 Stream 凭证校验通过".to_string(),
                })
            } else if let Some(webhook_url) = config_str(config, "webhookUrl") {
                validate_public_url(webhook_url).await?;
                Ok(ImChannelTestResult {
                    ok: true,
                    platform: platform.to_string(),
                    latency_ms: started.elapsed().as_millis() as u64,
                    bot_identity: Some("dingtalk-webhook".to_string()),
                    message: "钉钉 Webhook URL 格式与安全校验通过".to_string(),
                })
            } else {
                Err(AppError::InvalidInput(
                    "钉钉渠道需要配置 clientId + clientSecret（Stream 模式）或 webhookUrl".into(),
                ))
            }
        }
        "telegram" => {
            let bot_token = config_str(config, "botToken")
                .ok_or_else(|| AppError::InvalidInput("Telegram 渠道缺少 botToken".into()))?;
            let base = config_str(config, "apiBaseUrl").unwrap_or("https://api.telegram.org");
            let url = format!("{}/bot{bot_token}/getMe", base.trim_end_matches('/'));
            validate_public_url(&url).await?;
            let resp = client
                .get(&url)
                .send()
                .await
                .map_err(|e| AppError::Other(sanitize_with_secrets(&format!("Telegram getMe 请求失败: {e}"), &secrets)))?;
            let status = resp.status();
            let body: Value = resp.json().await.unwrap_or(Value::Null);
            if !status.is_success() || body.get("ok").and_then(Value::as_bool) != Some(true) {
                return Err(AppError::Other(sanitize_with_secrets(
                    &format!("Telegram getMe 失败 ({status})"),
                    &secrets,
                )));
            }
            let username = body
                .pointer("/result/username")
                .and_then(Value::as_str)
                .map(|u| format!("@{u}"));
            Ok(ImChannelTestResult {
                ok: true,
                platform: platform.to_string(),
                latency_ms: started.elapsed().as_millis() as u64,
                bot_identity: username,
                message: "Telegram Bot Token 校验通过，支持零公网 Long-Polling".to_string(),
            })
        }
        "discord" => {
            let bot_token = config_str(config, "botToken")
                .ok_or_else(|| AppError::InvalidInput("Discord 渠道缺少 botToken".into()))?;
            let url = "https://discord.com/api/v10/users/@me";
            validate_public_url(url).await?;
            let resp = client
                .get(url)
                .header("Authorization", format!("Bot {bot_token}"))
                .send()
                .await
                .map_err(|e| AppError::Other(sanitize_with_secrets(&format!("Discord 鉴权失败: {e}"), &secrets)))?;
            let status = resp.status();
            let body: Value = resp.json().await.unwrap_or(Value::Null);
            if !status.is_success() {
                return Err(AppError::Other(sanitize_with_secrets(
                    &format!("Discord Bot Token 校验失败 ({status})"),
                    &secrets,
                )));
            }
            let username = body
                .get("username")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            Ok(ImChannelTestResult {
                ok: true,
                platform: platform.to_string(),
                latency_ms: started.elapsed().as_millis() as u64,
                bot_identity: username,
                message: "Discord Gateway Bot 校验通过".to_string(),
            })
        }
        "wecom" => {
            if let Some(webhook_url) = config_str(config, "webhookUrl") {
                validate_public_url(webhook_url).await?;
                Ok(ImChannelTestResult {
                    ok: true,
                    platform: platform.to_string(),
                    latency_ms: started.elapsed().as_millis() as u64,
                    bot_identity: Some("wecom-webhook".to_string()),
                    message: "企业微信 Webhook 地址安全校验通过".to_string(),
                })
            } else if let (Some(corp_id), Some(corp_secret)) = (
                config_str(config, "corpId"),
                config_str(config, "corpSecret"),
            ) {
                let url = format!(
                    "https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid={corp_id}&corpsecret={corp_secret}"
                );
                validate_public_url(&url).await?;
                let resp = client
                    .get(&url)
                    .send()
                    .await
                    .map_err(|e| AppError::Other(sanitize_with_secrets(&format!("企业微信鉴权失败: {e}"), &secrets)))?;
                let body: Value = resp.json().await.unwrap_or(Value::Null);
                if body.get("errcode").and_then(Value::as_i64).unwrap_or(-1) != 0 {
                    return Err(AppError::Other(sanitize_with_secrets(
                        &format!("企业微信 gettoken 失败: {body}"),
                        &secrets,
                    )));
                }
                Ok(ImChannelTestResult {
                    ok: true,
                    platform: platform.to_string(),
                    latency_ms: started.elapsed().as_millis() as u64,
                    bot_identity: Some(corp_id.to_string()),
                    message: "企业微信应用凭证校验通过".to_string(),
                })
            } else {
                Err(AppError::InvalidInput(
                    "企业微信渠道需要配置 webhookUrl 或 corpId + corpSecret".into(),
                ))
            }
        }
        other => Err(AppError::InvalidInput(format!("不支持的 IM 平台: {other}"))),
    }
}

async fn dispatch_im_message(
    platform: &str,
    config: &Value,
    input: &ImSendMessageInput,
) -> AppResult<ImSendMessageResult> {
    let client = build_http_client(HTTP_TIMEOUT_SECS)?;
    let secrets = collect_config_secrets(config);
    let is_approval = input.approval_id.is_some() || input.idempotency_key.is_some();
    let approval_id = input.approval_id.as_deref().unwrap_or("");
    let idempotency_key = input.idempotency_key.as_deref().unwrap_or(approval_id);
    let title = input.title.as_deref().unwrap_or("Claw 高危操作审批请求");

    match platform {
        "feishu" => {
            let app_id = config_str(config, "appId")
                .ok_or_else(|| AppError::InvalidInput("飞书渠道缺少 appId".into()))?;
            let app_secret = config_str(config, "appSecret")
                .ok_or_else(|| AppError::InvalidInput("飞书渠道缺少 appSecret".into()))?;
            let base = config_str(config, "apiBaseUrl").unwrap_or("https://open.feishu.cn");
            let token = fetch_feishu_tenant_token(&client, base, app_id, app_secret, &secrets).await?;
            let url = format!(
                "{}/open-apis/im/v1/messages?receive_id_type=chat_id",
                base.trim_end_matches('/')
            );
            validate_public_url(&url).await?;
            let (msg_type, content_str) = if is_approval {
                let card = build_approval_card_payload(
                    "feishu",
                    title,
                    &input.text,
                    approval_id,
                    idempotency_key,
                );
                ("interactive", serde_json::to_string(&card)?)
            } else {
                ("text", serde_json::to_string(&json!({ "text": input.text }))?)
            };
            let resp = client
                .post(&url)
                .bearer_auth(&token)
                .json(&json!({
                    "receive_id": input.chat_id,
                    "msg_type": msg_type,
                    "content": content_str
                }))
                .send()
                .await
                .map_err(|e| AppError::Other(sanitize_with_secrets(&format!("飞书消息发送失败: {e}"), &secrets)))?;
            let body: Value = resp.json().await.unwrap_or(Value::Null);
            if body.get("code").and_then(Value::as_i64).unwrap_or(-1) != 0 {
                return Err(AppError::Other(sanitize_with_secrets(
                    &format!("飞书发送失败: {body}"),
                    &secrets,
                )));
            }
            let message_id = body
                .pointer("/data/message_id")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            Ok(ImSendMessageResult {
                ok: true,
                platform: platform.to_string(),
                chat_id: input.chat_id.clone(),
                message_id,
                message: "飞书消息发送成功".to_string(),
            })
        }
        "dingtalk" => {
            let webhook_url = config_str(config, "webhookUrl")
                .ok_or_else(|| AppError::InvalidInput("钉钉发送消息需要配置 webhookUrl".into()))?;
            let mut target_url = webhook_url.to_string();
            if let Some(secret) = config_str(config, "webhookSecret") {
                let ts = now_ms();
                let sign = compute_dingtalk_webhook_signature(secret, ts);
                let sep = if target_url.contains('?') { "&" } else { "?" };
                target_url = format!("{target_url}{sep}timestamp={ts}&sign={sign}");
            }
            validate_public_url(&target_url).await?;
            let payload = if is_approval {
                build_approval_card_payload("dingtalk", title, &input.text, approval_id, idempotency_key)
            } else {
                json!({ "msgtype": "text", "text": { "content": input.text } })
            };
            let resp = client
                .post(&target_url)
                .json(&payload)
                .send()
                .await
                .map_err(|e| AppError::Other(sanitize_with_secrets(&format!("钉钉发送失败: {e}"), &secrets)))?;
            let body: Value = resp.json().await.unwrap_or(Value::Null);
            if body.get("errcode").and_then(Value::as_i64).unwrap_or(-1) != 0 {
                return Err(AppError::Other(sanitize_with_secrets(
                    &format!("钉钉返回错误: {body}"),
                    &secrets,
                )));
            }
            Ok(ImSendMessageResult {
                ok: true,
                platform: platform.to_string(),
                chat_id: input.chat_id.clone(),
                message_id: None,
                message: "钉钉消息发送成功".to_string(),
            })
        }
        "telegram" => {
            let bot_token = config_str(config, "botToken")
                .ok_or_else(|| AppError::InvalidInput("Telegram 渠道缺少 botToken".into()))?;
            let base = config_str(config, "apiBaseUrl").unwrap_or("https://api.telegram.org");
            let url = format!("{}/bot{bot_token}/sendMessage", base.trim_end_matches('/'));
            validate_public_url(&url).await?;
            let mut payload = if is_approval {
                build_approval_card_payload("telegram", title, &input.text, approval_id, idempotency_key)
            } else {
                json!({ "text": input.text })
            };
            if let Some(obj) = payload.as_object_mut() {
                obj.insert("chat_id".to_string(), Value::String(input.chat_id.clone()));
            }
            let resp = client
                .post(&url)
                .json(&payload)
                .send()
                .await
                .map_err(|e| AppError::Other(sanitize_with_secrets(&format!("Telegram 发送失败: {e}"), &secrets)))?;
            let body: Value = resp.json().await.unwrap_or(Value::Null);
            if body.get("ok").and_then(Value::as_bool) != Some(true) {
                return Err(AppError::Other(sanitize_with_secrets(
                    &format!("Telegram 发送失败: {body}"),
                    &secrets,
                )));
            }
            let message_id = body
                .pointer("/result/message_id")
                .and_then(Value::as_i64)
                .map(|id| id.to_string());
            Ok(ImSendMessageResult {
                ok: true,
                platform: platform.to_string(),
                chat_id: input.chat_id.clone(),
                message_id,
                message: "Telegram 消息发送成功".to_string(),
            })
        }
        "discord" => {
            let bot_token = config_str(config, "botToken")
                .ok_or_else(|| AppError::InvalidInput("Discord 渠道缺少 botToken".into()))?;
            let url = format!(
                "https://discord.com/api/v10/channels/{}/messages",
                input.chat_id.trim()
            );
            validate_public_url(&url).await?;
            let payload = if is_approval {
                build_approval_card_payload("discord", title, &input.text, approval_id, idempotency_key)
            } else {
                json!({ "content": input.text })
            };
            let resp = client
                .post(&url)
                .header("Authorization", format!("Bot {bot_token}"))
                .json(&payload)
                .send()
                .await
                .map_err(|e| AppError::Other(sanitize_with_secrets(&format!("Discord 发送失败: {e}"), &secrets)))?;
            let status = resp.status();
            let body: Value = resp.json().await.unwrap_or(Value::Null);
            if !status.is_success() {
                return Err(AppError::Other(sanitize_with_secrets(
                    &format!("Discord 发送失败 ({status})"),
                    &secrets,
                )));
            }
            let message_id = body.get("id").and_then(Value::as_str).map(ToOwned::to_owned);
            Ok(ImSendMessageResult {
                ok: true,
                platform: platform.to_string(),
                chat_id: input.chat_id.clone(),
                message_id,
                message: "Discord 消息发送成功".to_string(),
            })
        }
        "wecom" => {
            let webhook_url = config_str(config, "webhookUrl")
                .ok_or_else(|| AppError::InvalidInput("企业微信发送消息需要配置 webhookUrl".into()))?;
            validate_public_url(webhook_url).await?;
            let payload = if is_approval {
                build_approval_card_payload("wecom", title, &input.text, approval_id, idempotency_key)
            } else {
                json!({ "msgtype": "markdown", "markdown": { "content": input.text } })
            };
            let resp = client
                .post(webhook_url)
                .json(&payload)
                .send()
                .await
                .map_err(|e| AppError::Other(sanitize_with_secrets(&format!("企业微信发送失败: {e}"), &secrets)))?;
            let body: Value = resp.json().await.unwrap_or(Value::Null);
            if body.get("errcode").and_then(Value::as_i64).unwrap_or(-1) != 0 {
                return Err(AppError::Other(sanitize_with_secrets(
                    &format!("企业微信返回错误: {body}"),
                    &secrets,
                )));
            }
            Ok(ImSendMessageResult {
                ok: true,
                platform: platform.to_string(),
                chat_id: input.chat_id.clone(),
                message_id: None,
                message: "企业微信消息发送成功".to_string(),
            })
        }
        other => Err(AppError::InvalidInput(format!("不支持的 IM 平台: {other}"))),
    }
}

fn emit_im_status(app: &AppHandle, channel_id: &str, platform: &str, status: &str, error: Option<&str>) {
    let _ = app.emit(
        IM_STATUS_EVENT,
        json!({
            "channelId": channel_id,
            "platform": platform,
            "status": status,
            "error": error,
            "updatedAt": now_ms(),
        }),
    );
}

async fn persist_and_emit_status(
    app: &AppHandle,
    channel_id: &str,
    platform: &str,
    status: &str,
    error: Option<&str>,
) {
    if let Ok(pool) = db::pool() {
        let _ = update_channel_status_in_pool(&pool, channel_id, status, error).await;
    }
    emit_im_status(app, channel_id, platform, status, error);
}

async fn handle_inbound_event(
    app: &AppHandle,
    channel_id: &str,
    platform: &str,
    allowed_chat_ids: &[String],
    chat_id: &str,
    sender_id: &str,
    text: &str,
) {
    if !is_inbound_chat_allowed(allowed_chat_ids, chat_id) {
        log::warn!(
            "im_bridge dropped inbound message from unallowed chat_id={chat_id} on channel={channel_id}"
        );
        return;
    }

    // 检查是否为审批回调指令
    if let Some((decision, idempotency_key)) = parse_approval_callback_action(text) {
        if let Ok(pool) = db::pool() {
            if let Ok(resolved) = resolve_im_approval_in_pool(
                &pool,
                ResolveImApprovalInput {
                    id: None,
                    idempotency_key: Some(idempotency_key),
                    decision,
                    decision_by: Some(format!("{platform}:{sender_id}")),
                    decision_note: Some("Resolved via IM remote callback".to_string()),
                },
            )
            .await
            {
                let _ = app.emit(IM_APPROVAL_EVENT, &resolved);
                return;
            }
        }
    }

    let payload = InboundImMessageEvent {
        channel_id: channel_id.to_string(),
        platform: platform.to_string(),
        chat_id: chat_id.to_string(),
        sender_id: sender_id.to_string(),
        text: text.to_string(),
        received_at: now_ms(),
    };
    let _ = app.emit(IM_MESSAGE_EVENT, &payload);
}

/// 后台出站长连接驱动循环（严格遵循 `ImBridgeConnection` 状态机：
/// `DISCONNECTED -> CONNECTING -> CONNECTED -> BACKOFF_RETRY -> STOPPED`）。
async fn run_outbound_bridge_loop(
    app: AppHandle,
    channel_id: String,
    platform: String,
    config: Value,
    allowed_chat_ids: Vec<String>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let secrets = collect_config_secrets(&config);
    let mut backoff_secs: u64 = 2;

    loop {
        if *shutdown_rx.borrow() {
            break;
        }
        persist_and_emit_status(&app, &channel_id, &platform, "connecting", None).await;

        let run_result = match platform.as_str() {
            "telegram" => {
                run_telegram_long_poll(
                    &app,
                    &channel_id,
                    &config,
                    &allowed_chat_ids,
                    &mut shutdown_rx,
                )
                .await
            }
            "discord" => {
                run_discord_gateway(
                    &app,
                    &channel_id,
                    &config,
                    &allowed_chat_ids,
                    &mut shutdown_rx,
                )
                .await
            }
            "feishu" => {
                run_feishu_ws_bridge(
                    &app,
                    &channel_id,
                    &config,
                    &allowed_chat_ids,
                    &mut shutdown_rx,
                )
                .await
            }
            "dingtalk" => {
                run_dingtalk_stream_bridge(
                    &app,
                    &channel_id,
                    &config,
                    &allowed_chat_ids,
                    &mut shutdown_rx,
                )
                .await
            }
            "wecom" => {
                // 企业微信 Webhook 中转模式：就绪待命直到收到停止信号
                persist_and_emit_status(&app, &channel_id, &platform, "connected", None).await;
                let _ = shutdown_rx.changed().await;
                Ok(())
            }
            other => Err(format!("不支持的平台: {other}")),
        };

        if *shutdown_rx.borrow() {
            break;
        }

        match run_result {
            Ok(()) => {
                backoff_secs = 2;
            }
            Err(err) => {
                let safe_err = sanitize_with_secrets(&err, &secrets);
                persist_and_emit_status(
                    &app,
                    &channel_id,
                    &platform,
                    "backoff_retry",
                    Some(&safe_err),
                )
                .await;
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
                    _ = shutdown_rx.changed() => { break; }
                }
                backoff_secs = (backoff_secs * 2).min(MAX_BACKOFF_SECS);
            }
        }
    }

    persist_and_emit_status(&app, &channel_id, &platform, "stopped", None).await;
}

async fn run_telegram_long_poll(
    app: &AppHandle,
    channel_id: &str,
    config: &Value,
    allowed_chat_ids: &[String],
    shutdown_rx: &mut watch::Receiver<bool>,
) -> Result<(), String> {
    let bot_token = config_str(config, "botToken").ok_or("缺少 botToken")?;
    let base = config_str(config, "apiBaseUrl").unwrap_or("https://api.telegram.org");
    let client = build_http_client(35).map_err(|e| e.to_string())?;
    let mut offset: i64 = 0;

    persist_and_emit_status(app, channel_id, "telegram", "connected", None).await;

    loop {
        if *shutdown_rx.borrow() {
            return Ok(());
        }
        let url = format!(
            "{}/bot{bot_token}/getUpdates?timeout=20&offset={offset}",
            base.trim_end_matches('/')
        );
        let req = client.get(&url).send();
        let resp = tokio::select! {
            res = req => res.map_err(|e| format!("Telegram poll 请求失败: {e}"))?,
            _ = shutdown_rx.changed() => return Ok(()),
        };
        if !resp.status().is_success() {
            return Err(format!("Telegram poll 返回 HTTP {}", resp.status()));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| format!("Telegram poll JSON 解析失败: {e}"))?;
        if let Some(updates) = body.get("result").and_then(Value::as_array) {
            for upd in updates {
                if let Some(uid) = upd.get("update_id").and_then(Value::as_i64) {
                    offset = offset.max(uid + 1);
                }
                if let Some(msg) = upd.get("message") {
                    let chat_id = msg
                        .pointer("/chat/id")
                        .and_then(|v| v.as_i64().map(|n| n.to_string()).or_else(|| v.as_str().map(ToOwned::to_owned)))
                        .unwrap_or_default();
                    let sender_id = msg
                        .pointer("/from/id")
                        .and_then(|v| v.as_i64().map(|n| n.to_string()))
                        .unwrap_or_default();
                    let text = msg.get("text").and_then(Value::as_str).unwrap_or("");
                    if !chat_id.is_empty() && !text.is_empty() {
                        handle_inbound_event(
                            app,
                            channel_id,
                            "telegram",
                            allowed_chat_ids,
                            &chat_id,
                            &sender_id,
                            text,
                        )
                        .await;
                    }
                } else if let Some(cb) = upd.get("callback_query") {
                    let chat_id = cb
                        .pointer("/message/chat/id")
                        .and_then(|v| v.as_i64().map(|n| n.to_string()))
                        .unwrap_or_default();
                    let sender_id = cb
                        .pointer("/from/id")
                        .and_then(|v| v.as_i64().map(|n| n.to_string()))
                        .unwrap_or_default();
                    let data = cb.get("data").and_then(Value::as_str).unwrap_or("");
                    if !chat_id.is_empty() && !data.is_empty() {
                        handle_inbound_event(
                            app,
                            channel_id,
                            "telegram",
                            allowed_chat_ids,
                            &chat_id,
                            &sender_id,
                            data,
                        )
                        .await;
                    }
                }
            }
        }
    }
}

async fn run_discord_gateway(
    app: &AppHandle,
    channel_id: &str,
    config: &Value,
    allowed_chat_ids: &[String],
    shutdown_rx: &mut watch::Receiver<bool>,
) -> Result<(), String> {
    let bot_token = config_str(config, "botToken").ok_or("缺少 botToken")?;
    let client = build_http_client(HTTP_TIMEOUT_SECS).map_err(|e| e.to_string())?;
    let gw_resp = client
        .get("https://discord.com/api/v10/gateway/bot")
        .header("Authorization", format!("Bot {bot_token}"))
        .send()
        .await
        .map_err(|e| format!("Discord gateway discovery 失败: {e}"))?;
    if !gw_resp.status().is_success() {
        return Err(format!("Discord gateway 返回 HTTP {}", gw_resp.status()));
    }
    let gw_body: Value = gw_resp
        .json()
        .await
        .map_err(|e| format!("Discord gateway JSON 解析失败: {e}"))?;
    let base_ws = gw_body
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("wss://gateway.discord.gg");
    let ws_url = format!("{}/?v=10&encoding=json", base_ws.trim_end_matches('/'));

    let (mut ws, _) = connect_async(&ws_url)
        .await
        .map_err(|e| format!("Discord Gateway WS 连接失败: {e}"))?;

    // 发送 Identify (OP 2)
    let identify = json!({
        "op": 2,
        "d": {
            "token": bot_token,
            "intents": 33281,
            "properties": { "os": std::env::consts::OS, "browser": "claw", "device": "claw" }
        }
    });
    ws.send(Message::Text(identify.to_string().into()))
        .await
        .map_err(|e| format!("Discord Identify 发送失败: {e}"))?;

    persist_and_emit_status(app, channel_id, "discord", "connected", None).await;

    let mut heartbeat = tokio::time::interval(Duration::from_secs(41));
    let mut last_seq: Option<i64> = None;

    loop {
        tokio::select! {
            _ = shutdown_rx.changed() => {
                let _ = ws.close(None).await;
                return Ok(());
            }
            _ = heartbeat.tick() => {
                let hb = json!({ "op": 1, "d": last_seq });
                ws.send(Message::Text(hb.to_string().into()))
                    .await
                    .map_err(|e| format!("Discord heartbeat 发送失败: {e}"))?;
            }
            frame = ws.next() => {
                let Some(frame) = frame else {
                    return Err("Discord Gateway WS 连接被远端关闭".to_string());
                };
                let msg = frame.map_err(|e| format!("Discord WS 读取错误: {e}"))?;
                if let Message::Text(txt) = msg {
                    if let Ok(val) = serde_json::from_str::<Value>(&txt) {
                        if let Some(s) = val.get("s").and_then(Value::as_i64) {
                            last_seq = Some(s);
                        }
                        if val.get("t").and_then(Value::as_str) == Some("MESSAGE_CREATE") {
                            let is_bot = val.pointer("/d/author/bot").and_then(Value::as_bool).unwrap_or(false);
                            if !is_bot {
                                let chat_id = val.pointer("/d/channel_id").and_then(Value::as_str).unwrap_or("");
                                let sender_id = val.pointer("/d/author/id").and_then(Value::as_str).unwrap_or("");
                                let content = val.pointer("/d/content").and_then(Value::as_str).unwrap_or("");
                                if !chat_id.is_empty() && !content.is_empty() {
                                    handle_inbound_event(app, channel_id, "discord", allowed_chat_ids, chat_id, sender_id, content).await;
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

async fn run_feishu_ws_bridge(
    app: &AppHandle,
    channel_id: &str,
    config: &Value,
    allowed_chat_ids: &[String],
    shutdown_rx: &mut watch::Receiver<bool>,
) -> Result<(), String> {
    let app_id = config_str(config, "appId").ok_or("缺少 appId")?;
    let app_secret = config_str(config, "appSecret").ok_or("缺少 appSecret")?;
    let base = config_str(config, "apiBaseUrl").unwrap_or("https://open.feishu.cn");
    let client = build_http_client(HTTP_TIMEOUT_SECS).map_err(|e| e.to_string())?;

    let ep_url = format!("{}/callback/ws/endpoint", base.trim_end_matches('/'));
    validate_public_url(&ep_url).await.map_err(|e| e.to_string())?;
    let resp = client
        .post(&ep_url)
        .json(&json!({ "AppID": app_id, "AppSecret": app_secret }))
        .send()
        .await
        .map_err(|e| format!("飞书 WS Endpoint 获取失败: {e}"))?;
    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("飞书 WS Endpoint 响应解析失败: {e}"))?;
    let ws_url = body
        .pointer("/data/URL")
        .and_then(Value::as_str)
        .ok_or_else(|| format!("飞书未返回有效 WS URL: {body}"))?;

    let (mut ws, _) = connect_async(ws_url)
        .await
        .map_err(|e| format!("飞书出站 WS 连接失败: {e}"))?;

    persist_and_emit_status(app, channel_id, "feishu", "connected", None).await;

    loop {
        tokio::select! {
            _ = shutdown_rx.changed() => {
                let _ = ws.close(None).await;
                return Ok(());
            }
            frame = ws.next() => {
                let Some(frame) = frame else {
                    return Err("飞书 WS 连接断开".to_string());
                };
                let msg = frame.map_err(|e| format!("飞书 WS 读取错误: {e}"))?;
                match msg {
                    Message::Ping(data) => {
                        let _ = ws.send(Message::Pong(data)).await;
                    }
                    Message::Text(txt) => {
                        if let Ok(val) = serde_json::from_str::<Value>(&txt) {
                            let chat_id = val
                                .pointer("/event/message/chat_id")
                                .and_then(Value::as_str)
                                .unwrap_or("");
                            let sender_id = val
                                .pointer("/event/sender/sender_id/open_id")
                                .and_then(Value::as_str)
                                .unwrap_or("");
                            let content = val
                                .pointer("/event/message/content")
                                .and_then(Value::as_str)
                                .unwrap_or("");
                            if !chat_id.is_empty() && !content.is_empty() {
                                let text = serde_json::from_str::<Value>(content)
                                    .ok()
                                    .and_then(|v| v.get("text").and_then(Value::as_str).map(ToOwned::to_owned))
                                    .unwrap_or_else(|| content.to_string());
                                handle_inbound_event(app, channel_id, "feishu", allowed_chat_ids, chat_id, sender_id, &text).await;
                            }
                        }
                    }
                    Message::Close(_) => return Err("飞书 WS 远端关闭".to_string()),
                    _ => {}
                }
            }
        }
    }
}

async fn run_dingtalk_stream_bridge(
    app: &AppHandle,
    channel_id: &str,
    config: &Value,
    allowed_chat_ids: &[String],
    shutdown_rx: &mut watch::Receiver<bool>,
) -> Result<(), String> {
    let client_id = config_str(config, "clientId")
        .or_else(|| config_str(config, "appKey"))
        .ok_or("缺少 clientId / appKey")?;
    let client_secret = config_str(config, "clientSecret")
        .or_else(|| config_str(config, "appSecret"))
        .ok_or("缺少 clientSecret / appSecret")?;
    let client = build_http_client(HTTP_TIMEOUT_SECS).map_err(|e| e.to_string())?;
    let open_url = "https://api.dingtalk.com/v1.0/gateway/connections/open";
    validate_public_url(open_url)
        .await
        .map_err(|e| e.to_string())?;

    let resp = client
        .post(open_url)
        .json(&json!({
            "clientId": client_id,
            "clientSecret": client_secret,
            "subscriptions": [{ "type": "CALLBACK", "topic": "/v1.0/im/bot/messages/get" }]
        }))
        .send()
        .await
        .map_err(|e| format!("钉钉 Stream 建连请求失败: {e}"))?;
    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("钉钉 Stream 响应解析失败: {e}"))?;
    let endpoint = body
        .get("endpoint")
        .and_then(Value::as_str)
        .ok_or("钉钉 Stream 未返回 endpoint")?;
    let ticket = body
        .get("ticket")
        .and_then(Value::as_str)
        .ok_or("钉钉 Stream 未返回 ticket")?;
    let ws_url = format!("{endpoint}?ticket={ticket}");

    let (mut ws, _) = connect_async(&ws_url)
        .await
        .map_err(|e| format!("钉钉 Stream WS 连接失败: {e}"))?;

    persist_and_emit_status(app, channel_id, "dingtalk", "connected", None).await;

    loop {
        tokio::select! {
            _ = shutdown_rx.changed() => {
                let _ = ws.close(None).await;
                return Ok(());
            }
            frame = ws.next() => {
                let Some(frame) = frame else {
                    return Err("钉钉 Stream WS 连接断开".to_string());
                };
                let msg = frame.map_err(|e| format!("钉钉 Stream 读取错误: {e}"))?;
                if let Message::Text(txt) = msg {
                    if let Ok(val) = serde_json::from_str::<Value>(&txt) {
                        let msg_type = val.get("type").and_then(Value::as_str).unwrap_or("");
                        let message_id = val.pointer("/headers/messageId").and_then(Value::as_str).unwrap_or("");
                        if msg_type == "SYSTEM" {
                            let ack = json!({
                                "code": 200,
                                "headers": { "contentType": "application/json", "messageId": message_id },
                                "message": "OK",
                                "data": val.get("data").cloned().unwrap_or(Value::String("{}".into()))
                            });
                            let _ = ws.send(Message::Text(ack.to_string().into())).await;
                        } else if msg_type == "CALLBACK" {
                            if let Some(data_str) = val.get("data").and_then(Value::as_str) {
                                if let Ok(data) = serde_json::from_str::<Value>(data_str) {
                                    let chat_id = data.get("conversationId").and_then(Value::as_str).unwrap_or("");
                                    let sender_id = data.get("senderStaffId").and_then(Value::as_str).unwrap_or("");
                                    let text = data.pointer("/text/content").and_then(Value::as_str).unwrap_or("");
                                    if !chat_id.is_empty() && !text.is_empty() {
                                        handle_inbound_event(app, channel_id, "dingtalk", allowed_chat_ids, chat_id, sender_id, text).await;
                                    }
                                }
                            }
                            let ack = json!({
                                "code": 200,
                                "headers": { "contentType": "application/json", "messageId": message_id },
                                "message": "OK",
                                "data": "{}"
                            });
                            let _ = ws.send(Message::Text(ack.to_string().into())).await;
                        }
                    }
                }
            }
        }
    }
}

// =========================================================================
// Event Triggers CRUD & Execution (`file_watch` / `web_diff` / `webhook` / `cron`)
// =========================================================================

pub(crate) async fn list_event_triggers_in_pool(
    pool: &SqlitePool,
) -> AppResult<Vec<EventTriggerRecord>> {
    let rows = sqlx::query_as::<_, EventTriggerRow>(
        "SELECT id, name, kind, config_json, mission_template_goal, enabled, last_fired_at, last_hash, last_status, created_at, updated_at
         FROM event_triggers
         ORDER BY updated_at DESC",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(trigger_from_row).collect())
}

pub(crate) async fn upsert_event_trigger_in_pool(
    pool: &SqlitePool,
    input: EventTriggerUpsertInput,
) -> AppResult<EventTriggerRecord> {
    let kind = validate_trigger_kind(&input.kind)?;
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::InvalidInput("触发器名称不能为空".into()));
    }
    let goal = input.mission_template_goal.trim().to_string();
    if goal.is_empty() {
        return Err(AppError::InvalidInput("任务模板目标不能为空".into()));
    }

    // 针对不同类型的配置安全校验
    match kind.as_str() {
        "file_watch" => {
            let path = config_str(&input.config, "path")
                .ok_or_else(|| AppError::InvalidInput("file_watch 触发器必须提供 path".into()))?;
            if is_sensitive_system_path(Path::new(path)) {
                return Err(AppError::InvalidInput(format!(
                    "安全限制：禁止监控敏感系统或凭据路径 ({path})"
                )));
            }
        }
        "web_diff" => {
            let url = config_str(&input.config, "url")
                .ok_or_else(|| AppError::InvalidInput("web_diff 触发器必须提供 url".into()))?;
            validate_public_fetch_url_lexical(url)?;
        }
        "cron" => {
            let expr = config_str(&input.config, "expression")
                .or_else(|| config_str(&input.config, "cron"))
                .ok_or_else(|| AppError::InvalidInput("cron 触发器必须提供 expression".into()))?;
            parse_cron_expression(expr)?;
        }
        "webhook" => {}
        _ => {}
    }

    let id = input
        .id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("trg_{}", Uuid::new_v4().simple()));

    let existing = sqlx::query_as::<_, EventTriggerRow>(
        "SELECT id, name, kind, config_json, mission_template_goal, enabled, last_fired_at, last_hash, last_status, created_at, updated_at
         FROM event_triggers
         WHERE id = ?1",
    )
    .bind(&id)
    .fetch_optional(pool)
    .await?;

    let created_at = existing.as_ref().map(|r| r.created_at).unwrap_or_else(now_ms);
    let updated_at = now_ms();
    let config_json = serde_json::to_string(&input.config)?;

    sqlx::query(
        "INSERT INTO event_triggers
          (id, name, kind, config_json, mission_template_goal, enabled, last_fired_at, last_hash, last_status, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, NULL, NULL, ?7, ?8)
         ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          kind = excluded.kind,
          config_json = excluded.config_json,
          mission_template_goal = excluded.mission_template_goal,
          enabled = excluded.enabled,
          updated_at = excluded.updated_at",
    )
    .bind(&id)
    .bind(&name)
    .bind(&kind)
    .bind(&config_json)
    .bind(&goal)
    .bind(if input.enabled { 1_i64 } else { 0_i64 })
    .bind(created_at)
    .bind(updated_at)
    .execute(pool)
    .await?;

    let row = sqlx::query_as::<_, EventTriggerRow>(
        "SELECT id, name, kind, config_json, mission_template_goal, enabled, last_fired_at, last_hash, last_status, created_at, updated_at
         FROM event_triggers
         WHERE id = ?1",
    )
    .bind(&id)
    .fetch_one(pool)
    .await?;

    Ok(trigger_from_row(row))
}

pub(crate) async fn delete_event_trigger_in_pool(pool: &SqlitePool, id: &str) -> AppResult<()> {
    let res = sqlx::query("DELETE FROM event_triggers WHERE id = ?1")
        .bind(id.trim())
        .execute(pool)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound(format!("事件触发器不存在: {id}")));
    }
    Ok(())
}

fn parse_cron_expression(expr: &str) -> AppResult<cron::Schedule> {
    let trimmed = expr.trim();
    // 支持标准 5 段 Unix cron（自动补齐秒位 `0 `）和 6/7 段 cron
    let normalized = if trimmed.split_whitespace().count() == 5 {
        format!("0 {trimmed}")
    } else {
        trimmed.to_string()
    };
    cron::Schedule::from_str(&normalized)
        .map_err(|e| AppError::InvalidInput(format!("无效的 Cron 表达式 '{trimmed}': {e}")))
}

fn compute_path_content_hash(path: &Path) -> AppResult<(String, String)> {
    if is_sensitive_system_path(path) {
        return Err(AppError::InvalidInput(format!(
            "安全限制：禁止读取敏感路径 ({})",
            path.display()
        )));
    }
    if !path.exists() {
        return Err(AppError::NotFound(format!(
            "监控路径不存在: {}",
            path.display()
        )));
    }
    if path.is_file() {
        let data = std::fs::read(path)?;
        let bounded = &data[..data.len().min(MAX_FILE_WATCH_HASH_BYTES)];
        let hash = sha256_hex(bounded);
        Ok((
            hash,
            format!("文件 {} ({} bytes)", path.display(), data.len()),
        ))
    } else {
        let mut entries: Vec<String> = Vec::new();
        for entry in std::fs::read_dir(path)? {
            let entry = entry?;
            let meta = entry.metadata()?;
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            entries.push(format!(
                "{}:{}:{}",
                entry.file_name().to_string_lossy(),
                meta.len(),
                mtime
            ));
        }
        entries.sort();
        let joined = entries.join("\n");
        let hash = sha256_hex(joined.as_bytes());
        Ok((
            hash,
            format!("目录 {} ({} 项)", path.display(), entries.len()),
        ))
    }
}

pub(crate) async fn run_event_trigger_now_in_pool(
    pool: &SqlitePool,
    id: &str,
) -> AppResult<EventTriggerRunResult> {
    let row = sqlx::query_as::<_, EventTriggerRow>(
        "SELECT id, name, kind, config_json, mission_template_goal, enabled, last_fired_at, last_hash, last_status, created_at, updated_at
         FROM event_triggers
         WHERE id = ?1",
    )
    .bind(id.trim())
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("事件触发器不存在: {id}")))?;

    let trigger = trigger_from_row(row);
    let previous_hash = trigger.last_hash.clone();
    let fired_at = now_ms();

    let (current_hash, changed, summary) = match trigger.kind.as_str() {
        "file_watch" => {
            let raw_path = config_str(&trigger.config, "path")
                .ok_or_else(|| AppError::InvalidInput("file_watch 缺少 path".into()))?;
            let (hash, desc) = compute_path_content_hash(Path::new(raw_path))?;
            let changed = previous_hash.as_deref() != Some(hash.as_str());
            let msg = if changed {
                format!("检测到变更：{desc}")
            } else {
                format!("内容无变化：{desc}")
            };
            (Some(hash), changed, msg)
        }
        "web_diff" => {
            let raw_url = config_str(&trigger.config, "url")
                .ok_or_else(|| AppError::InvalidInput("web_diff 缺少 url".into()))?;
            let validated = validate_public_url(raw_url).await?;
            let client = build_http_client(HTTP_TIMEOUT_SECS)?;
            let mut headers = HeaderMap::new();
            headers.insert(ACCEPT, HeaderValue::from_static("text/html,application/json,*/*;q=0.8"));
            let mut resp = client
                .get(validated.as_str())
                .headers(headers)
                .send()
                .await
                .map_err(|e| AppError::Other(format!("网页监控抓取失败: {e}")))?;
            let _ = validate_public_fetch_url_lexical(resp.url().as_str())?;
            let mut bytes = Vec::new();
            while let Some(chunk) = resp
                .chunk()
                .await
                .map_err(|e| AppError::Other(format!("读取网页监控内容失败: {e}")))?
            {
                if bytes.len() + chunk.len() > MAX_WEB_DIFF_BODY_BYTES {
                    let take = MAX_WEB_DIFF_BODY_BYTES.saturating_sub(bytes.len());
                    bytes.extend_from_slice(&chunk[..take]);
                    break;
                }
                bytes.extend_from_slice(&chunk);
            }
            let body = String::from_utf8_lossy(&bytes);
            let (title, md) = html_to_markdown(&body);
            let hash = sha256_hex(md.as_bytes());
            let changed = previous_hash.as_deref() != Some(hash.as_str());
            let label = if title.is_empty() {
                validated.as_str().to_string()
            } else {
                title
            };
            let msg = if changed {
                format!("网页内容已更新：{label} ({} chars)", md.chars().count())
            } else {
                format!("网页内容无变化：{label}")
            };
            (Some(hash), changed, msg)
        }
        "cron" => {
            let expr = config_str(&trigger.config, "expression")
                .or_else(|| config_str(&trigger.config, "cron"))
                .ok_or_else(|| AppError::InvalidInput("cron 缺少 expression".into()))?;
            let schedule = parse_cron_expression(expr)?;
            let next_run = schedule
                .upcoming(Utc)
                .next()
                .map(|dt| dt.to_rfc3339())
                .unwrap_or_else(|| "unknown".to_string());
            let hash = sha256_hex(format!("cron:{expr}:{fired_at}").as_bytes());
            (
                Some(hash),
                true,
                format!("Cron 定时触发完成（下次计划时间：{next_run}）"),
            )
        }
        "webhook" => {
            let event_name = config_str(&trigger.config, "eventName").unwrap_or("manual");
            let hash = sha256_hex(format!("webhook:{event_name}:{fired_at}").as_bytes());
            (
                Some(hash),
                true,
                format!("Webhook 触发器 ({event_name}) 已执行"),
            )
        }
        other => return Err(AppError::InvalidInput(format!("未知触发器类型: {other}"))),
    };

    let last_status = if changed { "fired" } else { "unchanged" };
    sqlx::query(
        "UPDATE event_triggers
         SET last_fired_at = ?2, last_hash = ?3, last_status = ?4, updated_at = ?2
         WHERE id = ?1",
    )
    .bind(&trigger.id)
    .bind(fired_at)
    .bind(&current_hash)
    .bind(last_status)
    .execute(pool)
    .await?;

    Ok(EventTriggerRunResult {
        trigger_id: trigger.id,
        kind: trigger.kind,
        changed,
        fired: changed,
        previous_hash,
        current_hash,
        summary,
        mission_goal: trigger.mission_template_goal,
        fired_at,
    })
}

// =========================================================================
// Idempotent IM Approval Requests
// =========================================================================

#[allow(dead_code)]
pub(crate) struct NewImApprovalParams<'a> {
    pub idempotency_key: &'a str,
    pub channel_id: &'a str,
    pub chat_id: &'a str,
    pub mission_id: Option<&'a str>,
    pub node_id: Option<&'a str>,
    pub title: &'a str,
    pub summary: &'a str,
    pub risk_level: &'a str,
    pub payload: Value,
}

#[allow(dead_code)]
pub(crate) async fn create_im_approval_in_pool(
    pool: &SqlitePool,
    params: NewImApprovalParams<'_>,
) -> AppResult<ImApprovalRequestRecord> {
    let key = params.idempotency_key.trim();
    if key.is_empty() {
        return Err(AppError::InvalidInput("idempotencyKey 不能为空".into()));
    }

    if let Some(existing) = sqlx::query_as::<_, ImApprovalRow>(
        "SELECT id, idempotency_key, channel_id, chat_id, mission_id, node_id, title, summary, risk_level, payload_json, status, decision_by, decision_note, expires_at, resolved_at, created_at, updated_at
         FROM im_approval_requests
         WHERE idempotency_key = ?1",
    )
    .bind(key)
    .fetch_optional(pool)
    .await?
    {
        return Ok(approval_from_row(existing));
    }

    let id = format!("apr_{}", Uuid::new_v4().simple());
    let ts = now_ms();
    let payload_json = serde_json::to_string(&params.payload)?;

    sqlx::query(
        "INSERT INTO im_approval_requests
          (id, idempotency_key, channel_id, chat_id, mission_id, node_id, title, summary, risk_level, payload_json, status, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'pending', ?11, ?11)",
    )
    .bind(&id)
    .bind(key)
    .bind(params.channel_id.trim())
    .bind(params.chat_id.trim())
    .bind(params.mission_id)
    .bind(params.node_id)
    .bind(params.title.trim())
    .bind(params.summary.trim())
    .bind(params.risk_level.trim())
    .bind(&payload_json)
    .bind(ts)
    .execute(pool)
    .await?;

    let row = sqlx::query_as::<_, ImApprovalRow>(
        "SELECT id, idempotency_key, channel_id, chat_id, mission_id, node_id, title, summary, risk_level, payload_json, status, decision_by, decision_note, expires_at, resolved_at, created_at, updated_at
         FROM im_approval_requests
         WHERE id = ?1",
    )
    .bind(&id)
    .fetch_one(pool)
    .await?;

    Ok(approval_from_row(row))
}

pub(crate) async fn list_im_approvals_in_pool(
    pool: &SqlitePool,
    status: Option<&str>,
) -> AppResult<Vec<ImApprovalRequestRecord>> {
    let rows = match status.map(str::trim).filter(|s| !s.is_empty()) {
        Some(st) => {
            sqlx::query_as::<_, ImApprovalRow>(
                "SELECT id, idempotency_key, channel_id, chat_id, mission_id, node_id, title, summary, risk_level, payload_json, status, decision_by, decision_note, expires_at, resolved_at, created_at, updated_at
                 FROM im_approval_requests
                 WHERE status = ?1
                 ORDER BY created_at DESC",
            )
            .bind(st)
            .fetch_all(pool)
            .await?
        }
        None => {
            sqlx::query_as::<_, ImApprovalRow>(
                "SELECT id, idempotency_key, channel_id, chat_id, mission_id, node_id, title, summary, risk_level, payload_json, status, decision_by, decision_note, expires_at, resolved_at, created_at, updated_at
                 FROM im_approval_requests
                 ORDER BY created_at DESC",
            )
            .fetch_all(pool)
            .await?
        }
    };
    Ok(rows.into_iter().map(approval_from_row).collect())
}

pub(crate) async fn resolve_im_approval_in_pool(
    pool: &SqlitePool,
    input: ResolveImApprovalInput,
) -> AppResult<ImApprovalRequestRecord> {
    let decision = validate_approval_decision(&input.decision)?;
    let id = input.id.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let idem_key = input
        .idempotency_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if id.is_none() && idem_key.is_none() {
        return Err(AppError::InvalidInput(
            "必须提供 id 或 idempotencyKey 以定位审批单".into(),
        ));
    }

    let existing = if let Some(target_id) = id {
        sqlx::query_as::<_, ImApprovalRow>(
            "SELECT id, idempotency_key, channel_id, chat_id, mission_id, node_id, title, summary, risk_level, payload_json, status, decision_by, decision_note, expires_at, resolved_at, created_at, updated_at
             FROM im_approval_requests
             WHERE id = ?1",
        )
        .bind(target_id)
        .fetch_optional(pool)
        .await?
    } else {
        sqlx::query_as::<_, ImApprovalRow>(
            "SELECT id, idempotency_key, channel_id, chat_id, mission_id, node_id, title, summary, risk_level, payload_json, status, decision_by, decision_note, expires_at, resolved_at, created_at, updated_at
             FROM im_approval_requests
             WHERE idempotency_key = ?1",
        )
        .bind(idem_key.unwrap_or_default())
        .fetch_optional(pool)
        .await?
    }
    .ok_or_else(|| AppError::NotFound("审批请求不存在".into()))?;

    let now = now_ms();
    if existing.status == "pending" {
        if let Some(exp) = existing.expires_at {
            if exp > 0 && now > exp {
                let _ = sqlx::query(
                    "UPDATE im_approval_requests SET status = 'expired', updated_at = ?2 WHERE id = ?1 AND status = 'pending'",
                )
                .bind(&existing.id)
                .bind(now)
                .execute(pool)
                .await;
                return Err(AppError::InvalidInput("该审批单已过期".into()));
            }
        }

        let decision_by = input
            .decision_by
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("desktop_user");
        let decision_note = input
            .decision_note
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let updated = sqlx::query(
            "UPDATE im_approval_requests
             SET status = ?2, decision_by = ?3, decision_note = ?4, resolved_at = ?5, updated_at = ?5
             WHERE id = ?1 AND status = 'pending'",
        )
        .bind(&existing.id)
        .bind(&decision)
        .bind(decision_by)
        .bind(decision_note)
        .bind(now)
        .execute(pool)
        .await?;

        if updated.rows_affected() == 1 {
            let fresh = sqlx::query_as::<_, ImApprovalRow>(
                "SELECT id, idempotency_key, channel_id, chat_id, mission_id, node_id, title, summary, risk_level, payload_json, status, decision_by, decision_note, expires_at, resolved_at, created_at, updated_at
                 FROM im_approval_requests
                 WHERE id = ?1",
            )
            .bind(&existing.id)
            .fetch_one(pool)
            .await?;
            return Ok(approval_from_row(fresh));
        }
    }

    // 幂等重放校验：重新读取当前最新状态
    let current = sqlx::query_as::<_, ImApprovalRow>(
        "SELECT id, idempotency_key, channel_id, chat_id, mission_id, node_id, title, summary, risk_level, payload_json, status, decision_by, decision_note, expires_at, resolved_at, created_at, updated_at
         FROM im_approval_requests
         WHERE id = ?1",
    )
    .bind(&existing.id)
    .fetch_one(pool)
    .await?;

    if current.status == decision {
        // 同结果重放：幂等返回原结果，不覆写 resolved_at / decision_by
        Ok(approval_from_row(current))
    } else {
        Err(AppError::InvalidInput(format!(
            "审批单已终态为 {}，不可重复修改为 {decision}",
            current.status
        )))
    }
}

// =========================================================================
// 13 Tauri Commands
// =========================================================================

#[tauri::command]
pub async fn list_im_channels() -> AppResult<Vec<ImChannelRecord>> {
    let pool = db::pool()?;
    let key = runtime_master_key()?;
    list_im_channels_in_pool(&pool, &key).await
}

#[tauri::command]
pub async fn upsert_im_channel(input: ImChannelUpsertInput) -> AppResult<ImChannelRecord> {
    let pool = db::pool()?;
    let key = runtime_master_key()?;
    upsert_im_channel_in_pool(&pool, input, &key).await
}

#[tauri::command]
pub async fn delete_im_channel(id: String) -> AppResult<()> {
    let pool = db::pool()?;
    delete_im_channel_in_pool(&pool, &id).await
}

#[tauri::command]
pub async fn test_im_channel(id: String) -> AppResult<ImChannelTestResult> {
    let pool = db::pool()?;
    let key = runtime_master_key()?;
    let (record, config) = load_channel_with_config(&pool, &id, &key).await?;
    test_channel_connection(&record.platform, &config).await
}

#[tauri::command]
pub async fn start_im_channel(app: AppHandle, id: String) -> AppResult<ImChannelRecord> {
    let pool = db::pool()?;
    let key = runtime_master_key()?;
    let (record, config) = load_channel_with_config(&pool, &id, &key).await?;
    if !record.enabled {
        return Err(AppError::InvalidInput("该 IM 渠道已禁用，请先启用".into()));
    }

    stop_channel_runtime_task(&record.id);
    update_channel_status_in_pool(&pool, &record.id, "connecting", None).await?;

    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let cid = record.id.clone();
    let platform = record.platform.clone();
    let allowed = record.allowed_chat_ids.clone();
    let app_clone = app.clone();
    let task = tokio::spawn(async move {
        run_outbound_bridge_loop(app_clone, cid, platform, config, allowed, shutdown_rx).await;
    });

    if let Ok(mut map) = sessions_map().lock() {
        map.insert(record.id.clone(), ImRuntimeHandle { shutdown_tx, task });
    }

    let (fresh, _) = load_channel_with_config(&pool, &record.id, &key).await?;
    Ok(fresh)
}

#[tauri::command]
pub async fn stop_im_channel(id: String) -> AppResult<ImChannelRecord> {
    let pool = db::pool()?;
    let key = runtime_master_key()?;
    stop_channel_runtime_task(id.trim());
    update_channel_status_in_pool(&pool, id.trim(), "stopped", None).await?;
    let (fresh, _) = load_channel_with_config(&pool, id.trim(), &key).await?;
    Ok(fresh)
}

#[tauri::command]
pub async fn send_im_message(input: ImSendMessageInput) -> AppResult<ImSendMessageResult> {
    let pool = db::pool()?;
    let key = runtime_master_key()?;
    let (record, config) = load_channel_with_config(&pool, &input.channel_id, &key).await?;
    if !record.enabled {
        return Err(AppError::InvalidInput("该 IM 渠道已禁用".into()));
    }
    check_outbound_chat_allowed(&record.platform, &record.allowed_chat_ids, &input.chat_id)?;
    dispatch_im_message(&record.platform, &config, &input).await
}

#[tauri::command]
pub async fn list_event_triggers() -> AppResult<Vec<EventTriggerRecord>> {
    let pool = db::pool()?;
    list_event_triggers_in_pool(&pool).await
}

#[tauri::command]
pub async fn upsert_event_trigger(input: EventTriggerUpsertInput) -> AppResult<EventTriggerRecord> {
    let pool = db::pool()?;
    upsert_event_trigger_in_pool(&pool, input).await
}

#[tauri::command]
pub async fn delete_event_trigger(id: String) -> AppResult<()> {
    let pool = db::pool()?;
    delete_event_trigger_in_pool(&pool, &id).await
}

#[tauri::command]
pub async fn run_event_trigger_now(id: String) -> AppResult<EventTriggerRunResult> {
    let pool = db::pool()?;
    run_event_trigger_now_in_pool(&pool, &id).await
}

#[tauri::command]
pub async fn list_im_approvals(status: Option<String>) -> AppResult<Vec<ImApprovalRequestRecord>> {
    let pool = db::pool()?;
    list_im_approvals_in_pool(&pool, status.as_deref()).await
}

#[tauri::command]
pub async fn resolve_im_approval(
    input: ResolveImApprovalInput,
) -> AppResult<ImApprovalRequestRecord> {
    let pool = db::pool()?;
    resolve_im_approval_in_pool(&pool, input).await
}

// =========================================================================
// Unit Tests
// =========================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn test_pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        crate::db::apply_migrations(&pool).await.unwrap();
        pool
    }

    fn test_master_key() -> [u8; MASTER_KEY_LEN] {
        [0x42u8; MASTER_KEY_LEN]
    }

    #[test]
    fn inbound_allowed_chat_ids_is_fail_closed() {
        assert!(!is_inbound_chat_allowed(&[], "chat_1"));
        assert!(!is_inbound_chat_allowed(&["chat_1".into()], ""));
        assert!(!is_inbound_chat_allowed(&["chat_1".into()], "chat_2"));
        assert!(is_inbound_chat_allowed(
            &["chat_1".into(), "chat_2".into()],
            " chat_2 "
        ));
    }

    #[test]
    fn outbound_allowed_chat_ids_enforced() {
        assert!(check_outbound_chat_allowed("telegram", &["1001".into()], "1001").is_ok());
        assert!(check_outbound_chat_allowed("telegram", &["1001".into()], "9999").is_err());
        assert!(check_outbound_chat_allowed("telegram", &[], "").is_err());
        assert!(check_outbound_chat_allowed("wecom", &[], "").is_ok());
    }

    #[test]
    fn approval_card_builders_cover_all_five_platforms() {
        for platform in ["feishu", "dingtalk", "telegram", "discord", "wecom"] {
            let card = build_approval_card_payload(
                platform,
                "执行高危命令",
                "即将运行 rm -rf dist",
                "apr_1",
                "idem_xyz",
            );
            let serialized = serde_json::to_string(&card).unwrap();
            assert!(
                serialized.contains("idem_xyz"),
                "{platform} card must carry idempotency key"
            );
        }
        assert_eq!(
            parse_approval_callback_action("approve:idem_123"),
            Some(("approved".to_string(), "idem_123".to_string()))
        );
        assert_eq!(
            parse_approval_callback_action("reject:idem_123"),
            Some(("rejected".to_string(), "idem_123".to_string()))
        );
        assert_eq!(parse_approval_callback_action("hello"), None);
    }

    #[test]
    fn dingtalk_hmac_signature_is_deterministic_base64() {
        let sig1 = compute_dingtalk_webhook_signature("SEC_test_secret", 1_700_000_000_000);
        let sig2 = compute_dingtalk_webhook_signature("SEC_test_secret", 1_700_000_000_000);
        assert_eq!(sig1, sig2);
        assert!(!sig1.is_empty());
    }

    #[tokio::test]
    async fn channel_crud_encrypts_secrets_at_rest_and_preserves_on_update() {
        let pool = test_pool().await;
        let key = test_master_key();

        let created = upsert_im_channel_in_pool(
            &pool,
            ImChannelUpsertInput {
                id: None,
                platform: "feishu".into(),
                name: "研发群机器人".into(),
                config: json!({
                    "appId": "cli_a1b2c3",
                    "appSecret": "super_secret_feishu_9876"
                }),
                allowed_chat_ids: vec!["oc_12345".into(), "oc_12345".into()],
                enabled: true,
            },
            &key,
        )
        .await
        .unwrap();

        assert_eq!(created.platform, "feishu");
        assert_eq!(created.allowed_chat_ids, vec!["oc_12345"]);
        assert_eq!(created.configured_secret_keys, vec!["appSecret"]);
        assert_eq!(
            created.config_redacted.get("appSecret").and_then(Value::as_str),
            Some("****9876")
        );

        // Confirm raw DB row does NOT contain plaintext secret
        let raw_enc: String =
            sqlx::query_scalar("SELECT config_enc FROM im_channels WHERE id = ?1")
                .bind(&created.id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(raw_enc.starts_with("v1:"));
        assert!(!raw_enc.contains("super_secret_feishu_9876"));

        // Update with masked secret preserves original secret
        let updated = upsert_im_channel_in_pool(
            &pool,
            ImChannelUpsertInput {
                id: Some(created.id.clone()),
                platform: "feishu".into(),
                name: "研发群机器人 v2".into(),
                config: json!({
                    "appId": "cli_a1b2c3",
                    "appSecret": "****9876"
                }),
                allowed_chat_ids: vec!["oc_12345".into(), "oc_67890".into()],
                enabled: true,
            },
            &key,
        )
        .await
        .unwrap();
        assert_eq!(updated.name, "研发群机器人 v2");

        let (_, decrypted) = load_channel_with_config(&pool, &created.id, &key)
            .await
            .unwrap();
        assert_eq!(
            decrypted.get("appSecret").and_then(Value::as_str),
            Some("super_secret_feishu_9876")
        );

        delete_im_channel_in_pool(&pool, &created.id).await.unwrap();
        assert!(list_im_channels_in_pool(&pool, &key).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn channel_upsert_rejects_ssrf_webhook_url() {
        let pool = test_pool().await;
        let key = test_master_key();

        let err = upsert_im_channel_in_pool(
            &pool,
            ImChannelUpsertInput {
                id: None,
                platform: "wecom".into(),
                name: "bad".into(),
                config: json!({ "webhookUrl": "http://169.254.169.254/latest/meta-data" }),
                allowed_chat_ids: vec![],
                enabled: true,
            },
            &key,
        )
        .await
        .unwrap_err();
        assert!(err.to_string().contains("安全限制"));
    }

    #[tokio::test]
    async fn file_watch_event_trigger_detects_content_hash_change() {
        let pool = test_pool().await;
        let dir = tempfile::tempdir().unwrap();
        let watched = dir.path().join("notes.txt");
        std::fs::write(&watched, "version 1").unwrap();

        let trigger = upsert_event_trigger_in_pool(
            &pool,
            EventTriggerUpsertInput {
                id: None,
                name: "监控需求文档".into(),
                kind: "file_watch".into(),
                config: json!({ "path": watched.to_string_lossy() }),
                mission_template_goal: "分析最新需求变更并输出 Diff 摘要".into(),
                enabled: true,
            },
        )
        .await
        .unwrap();

        // First run: initial hash computed -> changed=true
        let run1 = run_event_trigger_now_in_pool(&pool, &trigger.id)
            .await
            .unwrap();
        assert!(run1.changed);
        assert!(run1.fired);
        assert!(run1.previous_hash.is_none());
        assert!(run1.current_hash.is_some());

        // Second run with same file content -> changed=false
        let run2 = run_event_trigger_now_in_pool(&pool, &trigger.id)
            .await
            .unwrap();
        assert!(!run2.changed);
        assert!(!run2.fired);
        assert_eq!(run2.previous_hash, run2.current_hash);

        // Modify file -> changed=true
        std::fs::write(&watched, "version 2 updated").unwrap();
        let run3 = run_event_trigger_now_in_pool(&pool, &trigger.id)
            .await
            .unwrap();
        assert!(run3.changed);
        assert!(run3.fired);
        assert_ne!(run3.previous_hash, run3.current_hash);
    }

    #[tokio::test]
    async fn event_trigger_blocks_sensitive_path_and_ssrf_url() {
        let pool = test_pool().await;

        let bad_web = upsert_event_trigger_in_pool(
            &pool,
            EventTriggerUpsertInput {
                id: None,
                name: "bad web".into(),
                kind: "web_diff".into(),
                config: json!({ "url": "http://127.0.0.1:8080/secret" }),
                mission_template_goal: "goal".into(),
                enabled: true,
            },
        )
        .await;
        assert!(bad_web.is_err());

        let bad_cron = upsert_event_trigger_in_pool(
            &pool,
            EventTriggerUpsertInput {
                id: None,
                name: "bad cron".into(),
                kind: "cron".into(),
                config: json!({ "expression": "not-a-cron" }),
                mission_template_goal: "goal".into(),
                enabled: true,
            },
        )
        .await;
        assert!(bad_cron.is_err());

        let ok_cron = upsert_event_trigger_in_pool(
            &pool,
            EventTriggerUpsertInput {
                id: None,
                name: "daily digest".into(),
                kind: "cron".into(),
                config: json!({ "expression": "0 9 * * *" }),
                mission_template_goal: "生成早报".into(),
                enabled: true,
            },
        )
        .await
        .unwrap();
        let res = run_event_trigger_now_in_pool(&pool, &ok_cron.id)
            .await
            .unwrap();
        assert!(res.fired);
    }

    #[tokio::test]
    async fn approval_resolution_is_idempotent_and_rejects_conflicting_flip() {
        let pool = test_pool().await;

        let created = create_im_approval_in_pool(
            &pool,
            NewImApprovalParams {
                idempotency_key: "idem_deploy_001",
                channel_id: "im_ch1",
                chat_id: "chat_001",
                mission_id: Some("mission_1"),
                node_id: Some("node_2"),
                title: "执行生产部署脚本",
                summary: "将在主分支运行 deploy.sh",
                risk_level: "high",
                payload: json!({ "command": "deploy.sh" }),
            },
        )
        .await
        .unwrap();
        assert_eq!(created.status, "pending");

        // Duplicate create with same idempotency_key returns existing record
        let dup = create_im_approval_in_pool(
            &pool,
            NewImApprovalParams {
                idempotency_key: "idem_deploy_001",
                channel_id: "im_ch1",
                chat_id: "chat_001",
                mission_id: None,
                node_id: None,
                title: "ignored",
                summary: "ignored",
                risk_level: "high",
                payload: json!({}),
            },
        )
        .await
        .unwrap();
        assert_eq!(dup.id, created.id);

        // Approve once
        let approved = resolve_im_approval_in_pool(
            &pool,
            ResolveImApprovalInput {
                id: None,
                idempotency_key: Some("idem_deploy_001".into()),
                decision: "approved".into(),
                decision_by: Some("feishu:ou_123".into()),
                decision_note: Some("LGTM".into()),
            },
        )
        .await
        .unwrap();
        assert_eq!(approved.status, "approved");
        assert_eq!(approved.decision_by.as_deref(), Some("feishu:ou_123"));
        assert!(approved.resolved_at.is_some());

        // Idempotent replay with same decision succeeds without mutating resolved_at
        let replay = resolve_im_approval_in_pool(
            &pool,
            ResolveImApprovalInput {
                id: Some(created.id.clone()),
                idempotency_key: None,
                decision: "approved".into(),
                decision_by: Some("another_user".into()),
                decision_note: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(replay.status, "approved");
        assert_eq!(replay.decision_by, approved.decision_by);
        assert_eq!(replay.resolved_at, approved.resolved_at);

        // Conflicting decision must fail
        let conflict = resolve_im_approval_in_pool(
            &pool,
            ResolveImApprovalInput {
                id: Some(created.id.clone()),
                idempotency_key: None,
                decision: "rejected".into(),
                decision_by: Some("attacker".into()),
                decision_note: None,
            },
        )
        .await;
        assert!(conflict.is_err());

        let pending_list = list_im_approvals_in_pool(&pool, Some("pending"))
            .await
            .unwrap();
        assert!(pending_list.is_empty());
        let approved_list = list_im_approvals_in_pool(&pool, Some("approved"))
            .await
            .unwrap();
        assert_eq!(approved_list.len(), 1);
    }
}
