use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::{Duration, Utc};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use sqlx::{FromRow, SqlitePool};

use crate::db::{self, extract_message_plain_text, normalize_for_fts};
use crate::error::{AppError, AppResult};

fn default_approval_mode() -> String {
    "ask".to_string()
}

fn sanitize_approval_mode(raw: Option<String>) -> String {
    match raw.as_deref() {
        Some("read-only") => "read-only".to_string(),
        Some("ask") => "ask".to_string(),
        Some("workspace-auto") => "workspace-auto".to_string(),
        Some("full-auto") => "full-auto".to_string(),
        _ => "ask".to_string(),
    }
}

/// 支持字段省略 (`None`)、显式 `null` (`Some(None)`) 与显式值 (`Some(Some(T))`)。
fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

/// 兼容 `pinned` 字段传入 `bool` (`true`/`false`) 或 `i64` (`1`/`0`)。
fn deserialize_opt_bool_or_i64<'de, D>(deserializer: D) -> Result<Option<i64>, D::Error>
where
    D: Deserializer<'de>,
{
    let val = Option::<Value>::deserialize(deserializer)?;
    match val {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(if b { 1 } else { 0 })),
        Some(Value::Number(n)) => Ok(Some(if n.as_i64().unwrap_or(0) != 0 { 1 } else { 0 })),
        Some(other) => Err(serde::de::Error::custom(format!(
            "expected bool or integer for pinned, got {other}"
        ))),
    }
}

// ---------- DTO ----------

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct Conversation {
    pub id: String,
    pub title: String,
    pub model: String,
    pub system_prompt: Option<String>,
    pub thinking_enabled: i64,
    pub thinking_budget: Option<i64>,
    #[serde(default)]
    pub workspace_id: Option<String>,
    #[serde(default)]
    pub agent_profile_id: Option<String>,
    #[serde(default = "default_approval_mode")]
    pub approval_mode: String,
    #[serde(default)]
    pub pinned: i64,
    #[serde(default)]
    pub tags: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct Message {
    pub id: String,
    pub conversation_id: String,
    pub parent_id: Option<String>,
    pub role: String,
    pub content: String,
    pub thinking: Option<String>,
    pub tool_calls: Option<String>,
    pub tool_results: Option<String>,
    pub model: Option<String>,
    pub usage: Option<String>,
    #[serde(default)]
    pub attachments: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Deserialize)]
pub struct NewConversation {
    pub title: String,
    pub model: String,
    pub system_prompt: Option<String>,
    pub thinking_enabled: bool,
    pub thinking_budget: Option<i64>,
    #[serde(default)]
    pub workspace_id: Option<String>,
    #[serde(default)]
    pub agent_profile_id: Option<String>,
    #[serde(default)]
    pub approval_mode: Option<String>,
    #[serde(default, deserialize_with = "deserialize_opt_bool_or_i64")]
    pub pinned: Option<i64>,
    #[serde(default)]
    pub tags: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateConversation {
    pub id: String,
    pub title: Option<String>,
    pub model: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub system_prompt: Option<Option<String>>,
    pub thinking_enabled: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub thinking_budget: Option<Option<i64>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub workspace_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub agent_profile_id: Option<Option<String>>,
    #[serde(default)]
    pub approval_mode: Option<String>,
    #[serde(default, deserialize_with = "deserialize_opt_bool_or_i64")]
    pub pinned: Option<i64>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub tags: Option<Option<String>>,
}

#[derive(Debug, Deserialize)]
pub struct NewMessage {
    pub id: String,
    pub conversation_id: String,
    pub parent_id: Option<String>,
    pub role: String,
    pub content: String,
    pub thinking: Option<String>,
    pub tool_calls: Option<String>,
    pub tool_results: Option<String>,
    pub model: Option<String>,
    pub usage: Option<String>,
    #[serde(default)]
    pub attachments: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageSearchHit {
    pub message_id: String,
    pub conversation_id: String,
    pub conversation_title: String,
    pub role: String,
    pub snippet: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageByDay {
    pub date: String,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub requests: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageByModel {
    pub model: String,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cache_read_tokens: i64,
    pub requests: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageAnalytics {
    pub total_input_tokens: i64,
    pub total_output_tokens: i64,
    pub total_reasoning_tokens: i64,
    pub total_cache_read_tokens: i64,
    pub total_requests: i64,
    pub by_day: Vec<UsageByDay>,
    pub by_model: Vec<UsageByModel>,
}

// ---------- Helpers ----------

const CONVERSATION_SELECT: &str =
    "SELECT id, title, model, system_prompt, thinking_enabled, thinking_budget,
            workspace_id, agent_profile_id, approval_mode, pinned, tags, created_at, updated_at
     FROM conversations";

const MESSAGE_SELECT: &str =
    "SELECT id, conversation_id, parent_id, role, content, thinking, tool_calls, tool_results,
            model, usage, attachments, created_at
     FROM messages";

pub async fn save_message_in_pool(pool: &SqlitePool, input: NewMessage) -> AppResult<Message> {
    let now = Utc::now().timestamp_millis();
    let plain = extract_message_plain_text(&input.content, input.thinking.as_deref());
    let indexed = normalize_for_fts(&plain);

    let mut tx = pool.begin().await?;

    // 原子 UPSERT：避免前端先 delete 再 insert 的竞态丢消息，且更新 tool_results/content 时保留原 created_at
    sqlx::query(
        "INSERT INTO messages
         (id, conversation_id, parent_id, role, content, thinking, tool_calls, tool_results, model, usage, attachments, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
         ON CONFLICT(id) DO UPDATE SET
          parent_id = excluded.parent_id,
          role = excluded.role,
          content = excluded.content,
          thinking = excluded.thinking,
          tool_calls = excluded.tool_calls,
          tool_results = excluded.tool_results,
          model = excluded.model,
          usage = excluded.usage,
          attachments = excluded.attachments",
    )
    .bind(&input.id)
    .bind(&input.conversation_id)
    .bind(&input.parent_id)
    .bind(&input.role)
    .bind(&input.content)
    .bind(&input.thinking)
    .bind(&input.tool_calls)
    .bind(&input.tool_results)
    .bind(&input.model)
    .bind(&input.usage)
    .bind(&input.attachments)
    .bind(now)
    .execute(&mut *tx)
    .await?;

    let stored_created_at: i64 =
        sqlx::query_scalar("SELECT created_at FROM messages WHERE id = ?1")
            .bind(&input.id)
            .fetch_one(&mut *tx)
            .await?;

    // touch 会话 updated_at
    sqlx::query("UPDATE conversations SET updated_at = ?1 WHERE id = ?2")
        .bind(now)
        .bind(&input.conversation_id)
        .execute(&mut *tx)
        .await?;

    // 同一事务内原子更新 FTS5 索引
    sqlx::query("DELETE FROM messages_fts WHERE message_id = ?1")
        .bind(&input.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO messages_fts (message_id, conversation_id, role, body)
         VALUES (?1, ?2, ?3, ?4)",
    )
    .bind(&input.id)
    .bind(&input.conversation_id)
    .bind(&input.role)
    .bind(indexed)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    Ok(Message {
        id: input.id,
        conversation_id: input.conversation_id,
        parent_id: input.parent_id,
        role: input.role,
        content: input.content,
        thinking: input.thinking,
        tool_calls: input.tool_calls,
        tool_results: input.tool_results,
        model: input.model,
        usage: input.usage,
        attachments: input.attachments,
        created_at: stored_created_at,
    })
}

/// 将用户查询转换为安全的 FTS5 MATCH 表达式。
pub(crate) fn build_fts5_query(raw: &str) -> Option<String> {
    let normalized = normalize_for_fts(raw);
    let tokens: Vec<String> = normalized
        .split_whitespace()
        .filter_map(|part| {
            let cleaned: String = part
                .chars()
                .filter(|c| c.is_alphanumeric() || *c == '_' || db::is_cjk_char(*c))
                .collect();
            if cleaned.is_empty() {
                None
            } else {
                Some(format!("\"{cleaned}\"*"))
            }
        })
        .take(12)
        .collect();
    if tokens.is_empty() {
        None
    } else {
        Some(tokens.join(" AND "))
    }
}

fn make_snippet(plain_text: &str, query: &str) -> String {
    let trimmed = plain_text.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let lower_text = trimmed.to_lowercase();
    let lower_query = query.trim().to_lowercase();

    let match_char_idx = if !lower_query.is_empty() {
        lower_text
            .find(&lower_query)
            .or_else(|| {
                lower_query
                    .split_whitespace()
                    .find_map(|tok| lower_text.find(tok))
            })
            .map(|byte_idx| lower_text[..byte_idx].chars().count())
    } else {
        None
    };

    let chars: Vec<char> = trimmed.chars().collect();
    let total = chars.len();
    let window = 140;

    if total <= window {
        return trimmed.replace('\n', " ");
    }

    let center = match_char_idx.unwrap_or(0);
    let start = center.saturating_sub(45);
    let end = (start + window).min(total);
    let slice: String = chars[start..end].iter().collect();
    let clean = slice.replace('\n', " ");
    let prefix = if start > 0 { "…" } else { "" };
    let suffix = if end < total { "…" } else { "" };
    format!("{prefix}{clean}{suffix}")
}

fn read_u64_any(obj: &Value, keys: &[&str]) -> i64 {
    for key in keys {
        if let Some(v) = obj.get(*key).and_then(Value::as_i64) {
            return v.max(0);
        }
        if let Some(v) = obj.get(*key).and_then(Value::as_u64) {
            return (v.min(i64::MAX as u64)) as i64;
        }
    }
    0
}

pub async fn search_messages_in_pool(
    pool: &SqlitePool,
    query: &str,
    limit: Option<i64>,
) -> AppResult<Vec<MessageSearchHit>> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let limit = limit.unwrap_or(30).clamp(1, 200);
    let mut seen: HashSet<String> = HashSet::new();
    let mut hits: Vec<MessageSearchHit> = Vec::new();

    // 1. FTS5 优先检索
    if let Some(fts_query) = build_fts5_query(trimmed) {
        let fts_rows = sqlx::query_as::<_, (String, String, String, String, String, Option<String>, i64)>(
            "SELECT m.id, m.conversation_id, c.title, m.role, m.content, m.thinking, m.created_at
             FROM messages_fts f
             INNER JOIN messages m ON m.id = f.message_id
             INNER JOIN conversations c ON c.id = m.conversation_id
             WHERE messages_fts MATCH ?1
             ORDER BY bm25(messages_fts), m.created_at DESC
             LIMIT ?2",
        )
        .bind(&fts_query)
        .bind(limit)
        .fetch_all(pool)
        .await;

        if let Ok(rows) = fts_rows {
            for (msg_id, conv_id, title, role, content, thinking, created_at) in rows {
                if seen.insert(msg_id.clone()) {
                    let plain = extract_message_plain_text(&content, thinking.as_deref());
                    hits.push(MessageSearchHit {
                        message_id: msg_id,
                        conversation_id: conv_id,
                        conversation_title: title,
                        role,
                        snippet: make_snippet(&plain, trimmed),
                        created_at,
                    });
                }
            }
        }
    }

    // 2. LIKE 回退补全（覆盖特殊符号、URL、未建索引的历史记录或会话标题命中）
    if (hits.len() as i64) < limit {
        let remaining = limit - hits.len() as i64;
        let like_pattern = format!("%{}%", trimmed.replace('%', "\\%").replace('_', "\\_"));
        let like_rows = sqlx::query_as::<
            _,
            (String, String, String, String, String, Option<String>, i64),
        >(
            "SELECT m.id, m.conversation_id, c.title, m.role, m.content, m.thinking, m.created_at
             FROM messages m
             INNER JOIN conversations c ON c.id = m.conversation_id
             WHERE m.content LIKE ?1 ESCAPE '\\'
                OR COALESCE(m.thinking, '') LIKE ?1 ESCAPE '\\'
                OR c.title LIKE ?1 ESCAPE '\\'
             ORDER BY m.created_at DESC
             LIMIT ?2",
        )
        .bind(&like_pattern)
        .bind(remaining + hits.len() as i64)
        .fetch_all(pool)
        .await?;

        for (msg_id, conv_id, title, role, content, thinking, created_at) in like_rows {
            if (hits.len() as i64) >= limit {
                break;
            }
            if seen.insert(msg_id.clone()) {
                let plain = extract_message_plain_text(&content, thinking.as_deref());
                hits.push(MessageSearchHit {
                    message_id: msg_id,
                    conversation_id: conv_id,
                    conversation_title: title,
                    role,
                    snippet: make_snippet(&plain, trimmed),
                    created_at,
                });
            }
        }
    }

    Ok(hits)
}

pub async fn get_usage_analytics_in_pool(
    pool: &SqlitePool,
    days: Option<i64>,
) -> AppResult<UsageAnalytics> {
    let rows = match days {
        Some(raw_days) => {
            let window_days = raw_days.clamp(1, 3650);
            let cutoff_ms = (Utc::now() - Duration::days(window_days)).timestamp_millis();
            sqlx::query_as::<_, (Option<String>, String, i64)>(
                "SELECT COALESCE(m.model, c.model) AS model, m.usage, m.created_at
                 FROM messages m
                 LEFT JOIN conversations c ON c.id = m.conversation_id
                 WHERE m.role = 'assistant'
                   AND m.usage IS NOT NULL
                   AND m.created_at >= ?1
                 ORDER BY m.created_at ASC",
            )
            .bind(cutoff_ms)
            .fetch_all(pool)
            .await?
        }
        None => {
            // days == None 查询全量历史用量，不截断 30 天
            sqlx::query_as::<_, (Option<String>, String, i64)>(
                "SELECT COALESCE(m.model, c.model) AS model, m.usage, m.created_at
                 FROM messages m
                 LEFT JOIN conversations c ON c.id = m.conversation_id
                 WHERE m.role = 'assistant'
                   AND m.usage IS NOT NULL
                 ORDER BY m.created_at ASC",
            )
            .fetch_all(pool)
            .await?
        }
    };

    let mut total_input_tokens: i64 = 0;
    let mut total_output_tokens: i64 = 0;
    let mut total_reasoning_tokens: i64 = 0;
    let mut total_cache_read_tokens: i64 = 0;
    let mut total_requests: i64 = 0;

    let mut day_map: BTreeMap<String, UsageByDay> = BTreeMap::new();
    let mut model_map: HashMap<String, UsageByModel> = HashMap::new();

    for (model_opt, usage_raw, created_at) in rows {
        let Ok(usage_json) = serde_json::from_str::<Value>(&usage_raw) else {
            continue;
        };
        let input_tokens = read_u64_any(&usage_json, &["input_tokens", "inputTokens", "prompt_tokens"]);
        let output_tokens = read_u64_any(
            &usage_json,
            &["output_tokens", "outputTokens", "completion_tokens"],
        );
        let reasoning_tokens = read_u64_any(&usage_json, &["reasoning_tokens", "reasoningTokens"]);
        let cache_read_tokens = read_u64_any(
            &usage_json,
            &[
                "cache_read_input_tokens",
                "cacheReadInputTokens",
                "cache_read_tokens",
                "cacheReadTokens",
            ],
        );

        total_input_tokens += input_tokens;
        total_output_tokens += output_tokens;
        total_reasoning_tokens += reasoning_tokens;
        total_cache_read_tokens += cache_read_tokens;
        total_requests += 1;

        let date_key = chrono::DateTime::from_timestamp_millis(created_at)
            .map(|dt| dt.format("%Y-%m-%d").to_string())
            .unwrap_or_else(|| "unknown".to_string());

        let day_entry = day_map.entry(date_key.clone()).or_insert(UsageByDay {
            date: date_key,
            input_tokens: 0,
            output_tokens: 0,
            requests: 0,
        });
        day_entry.input_tokens += input_tokens;
        day_entry.output_tokens += output_tokens;
        day_entry.requests += 1;

        let model_name = model_opt
            .filter(|m| !m.trim().is_empty())
            .unwrap_or_else(|| "unknown".to_string());
        let model_entry = model_map
            .entry(model_name.clone())
            .or_insert(UsageByModel {
                model: model_name,
                input_tokens: 0,
                output_tokens: 0,
                cache_read_tokens: 0,
                requests: 0,
            });
        model_entry.input_tokens += input_tokens;
        model_entry.output_tokens += output_tokens;
        model_entry.cache_read_tokens += cache_read_tokens;
        model_entry.requests += 1;
    }

    let mut by_model: Vec<UsageByModel> = model_map.into_values().collect();
    by_model.sort_by(|a, b| {
        (b.input_tokens + b.output_tokens)
            .cmp(&(a.input_tokens + a.output_tokens))
            .then_with(|| a.model.cmp(&b.model))
    });

    Ok(UsageAnalytics {
        total_input_tokens,
        total_output_tokens,
        total_reasoning_tokens,
        total_cache_read_tokens,
        total_requests,
        by_day: day_map.into_values().collect(),
        by_model,
    })
}

// ---------- Commands ----------

#[tauri::command]
pub async fn list_conversations() -> AppResult<Vec<Conversation>> {
    let pool = db::pool()?;
    let sql = format!("{CONVERSATION_SELECT} ORDER BY pinned DESC, updated_at DESC");
    let rows = sqlx::query_as::<_, Conversation>(&sql)
        .fetch_all(&pool)
        .await?;
    Ok(rows)
}

#[tauri::command]
pub async fn get_conversation(id: String) -> AppResult<Conversation> {
    let pool = db::pool()?;
    let sql = format!("{CONVERSATION_SELECT} WHERE id = ?1");
    let row = sqlx::query_as::<_, Conversation>(&sql)
        .bind(&id)
        .fetch_optional(&pool)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("conversation {id}")))?;
    Ok(row)
}

#[tauri::command]
pub async fn create_conversation(input: NewConversation) -> AppResult<Conversation> {
    let pool = db::pool()?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = Utc::now().timestamp_millis();
    let thinking_enabled = if input.thinking_enabled { 1 } else { 0 };
    let approval_mode = sanitize_approval_mode(input.approval_mode);
    let pinned = input.pinned.unwrap_or(0);

    sqlx::query(
        "INSERT INTO conversations
         (id, title, model, system_prompt, thinking_enabled, thinking_budget,
          workspace_id, agent_profile_id, approval_mode, pinned, tags, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
    )
    .bind(&id)
    .bind(&input.title)
    .bind(&input.model)
    .bind(&input.system_prompt)
    .bind(thinking_enabled)
    .bind(input.thinking_budget)
    .bind(&input.workspace_id)
    .bind(&input.agent_profile_id)
    .bind(&approval_mode)
    .bind(pinned)
    .bind(&input.tags)
    .bind(now)
    .bind(now)
    .execute(&pool)
    .await?;

    Ok(Conversation {
        id,
        title: input.title,
        model: input.model,
        system_prompt: input.system_prompt,
        thinking_enabled,
        thinking_budget: input.thinking_budget,
        workspace_id: input.workspace_id,
        agent_profile_id: input.agent_profile_id,
        approval_mode,
        pinned,
        tags: input.tags,
        created_at: now,
        updated_at: now,
    })
}

#[tauri::command]
pub async fn update_conversation(input: UpdateConversation) -> AppResult<()> {
    let pool = db::pool()?;
    let now = Utc::now().timestamp_millis();

    if let Some(title) = input.title {
        sqlx::query("UPDATE conversations SET title = ?1, updated_at = ?2 WHERE id = ?3")
            .bind(title)
            .bind(now)
            .bind(&input.id)
            .execute(&pool)
            .await?;
    }
    if let Some(model) = input.model {
        sqlx::query("UPDATE conversations SET model = ?1, updated_at = ?2 WHERE id = ?3")
            .bind(model)
            .bind(now)
            .bind(&input.id)
            .execute(&pool)
            .await?;
    }
    if let Some(system_prompt) = input.system_prompt {
        sqlx::query("UPDATE conversations SET system_prompt = ?1, updated_at = ?2 WHERE id = ?3")
            .bind(system_prompt)
            .bind(now)
            .bind(&input.id)
            .execute(&pool)
            .await?;
    }
    if let Some(thinking_enabled) = input.thinking_enabled {
        let v = if thinking_enabled { 1 } else { 0 };
        sqlx::query(
            "UPDATE conversations SET thinking_enabled = ?1, updated_at = ?2 WHERE id = ?3",
        )
        .bind(v)
        .bind(now)
        .bind(&input.id)
        .execute(&pool)
        .await?;
    }
    if let Some(thinking_budget) = input.thinking_budget {
        sqlx::query("UPDATE conversations SET thinking_budget = ?1, updated_at = ?2 WHERE id = ?3")
            .bind(thinking_budget)
            .bind(now)
            .bind(&input.id)
            .execute(&pool)
            .await?;
    }
    if let Some(workspace_id) = input.workspace_id {
        sqlx::query("UPDATE conversations SET workspace_id = ?1, updated_at = ?2 WHERE id = ?3")
            .bind(workspace_id)
            .bind(now)
            .bind(&input.id)
            .execute(&pool)
            .await?;
    }
    if let Some(agent_profile_id) = input.agent_profile_id {
        sqlx::query(
            "UPDATE conversations SET agent_profile_id = ?1, updated_at = ?2 WHERE id = ?3",
        )
        .bind(agent_profile_id)
        .bind(now)
        .bind(&input.id)
        .execute(&pool)
        .await?;
    }
    if let Some(approval_mode) = input.approval_mode {
        let mode = sanitize_approval_mode(Some(approval_mode));
        sqlx::query("UPDATE conversations SET approval_mode = ?1, updated_at = ?2 WHERE id = ?3")
            .bind(mode)
            .bind(now)
            .bind(&input.id)
            .execute(&pool)
            .await?;
    }
    if let Some(pinned) = input.pinned {
        sqlx::query("UPDATE conversations SET pinned = ?1, updated_at = ?2 WHERE id = ?3")
            .bind(if pinned != 0 { 1_i64 } else { 0_i64 })
            .bind(now)
            .bind(&input.id)
            .execute(&pool)
            .await?;
    }
    if let Some(tags) = input.tags {
        sqlx::query("UPDATE conversations SET tags = ?1, updated_at = ?2 WHERE id = ?3")
            .bind(tags)
            .bind(now)
            .bind(&input.id)
            .execute(&pool)
            .await?;
    }

    Ok(())
}

#[tauri::command]
pub async fn delete_conversation(id: String) -> AppResult<()> {
    let pool = db::pool()?;
    let _ = sqlx::query("DELETE FROM messages_fts WHERE conversation_id = ?1")
        .bind(&id)
        .execute(&pool)
        .await;
    sqlx::query("DELETE FROM conversations WHERE id = ?1")
        .bind(&id)
        .execute(&pool)
        .await?;
    Ok(())
}

pub async fn delete_many(pool: &SqlitePool, ids: &[String]) -> AppResult<()> {
    let mut tx = pool.begin().await?;
    for id in ids {
        let _ = sqlx::query("DELETE FROM messages_fts WHERE conversation_id = ?1")
            .bind(id)
            .execute(&mut *tx)
            .await;
        sqlx::query("DELETE FROM conversations WHERE id = ?1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(())
}

#[tauri::command]
pub async fn delete_conversations(ids: Vec<String>) -> AppResult<()> {
    let pool = db::pool()?;
    delete_many(&pool, &ids).await
}

#[tauri::command]
pub async fn list_messages(conversation_id: String) -> AppResult<Vec<Message>> {
    let pool = db::pool()?;
    let sql = format!("{MESSAGE_SELECT} WHERE conversation_id = ?1 ORDER BY created_at ASC");
    let rows = sqlx::query_as::<_, Message>(&sql)
        .bind(&conversation_id)
        .fetch_all(&pool)
        .await?;
    Ok(rows)
}

#[tauri::command]
pub async fn save_message(input: NewMessage) -> AppResult<Message> {
    let pool = db::pool()?;
    save_message_in_pool(&pool, input).await
}

#[tauri::command]
pub async fn delete_message(id: String) -> AppResult<()> {
    let pool = db::pool()?;
    let _ = sqlx::query("DELETE FROM messages_fts WHERE message_id = ?1")
        .bind(&id)
        .execute(&pool)
        .await;
    sqlx::query("DELETE FROM messages WHERE id = ?1")
        .bind(&id)
        .execute(&pool)
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn search_messages(
    query: String,
    limit: Option<i64>,
) -> AppResult<Vec<MessageSearchHit>> {
    let pool = db::pool()?;
    search_messages_in_pool(&pool, &query, limit).await
}

#[tauri::command]
pub async fn get_usage_analytics(days: Option<i64>) -> AppResult<UsageAnalytics> {
    let pool = db::pool()?;
    get_usage_analytics_in_pool(&pool, days).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn fresh_pool() -> (SqlitePool, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("test.db");
        let url = format!("sqlite://{}?mode=rwc", db_path.display());
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect(&url)
            .await
            .unwrap();
        db::apply_migrations(&pool).await.unwrap();
        (pool, dir)
    }

    async fn insert_conversation(pool: &SqlitePool, id: &str) {
        sqlx::query(
            "INSERT INTO conversations
             (id, title, model, system_prompt, thinking_enabled, thinking_budget, created_at, updated_at)
             VALUES (?1, 'title', 'MiniMax-M2.7', NULL, 0, NULL, 1, 1)",
        )
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
    }

    async fn insert_message(pool: &SqlitePool, id: &str, conversation_id: &str) {
        sqlx::query(
            "INSERT INTO messages
             (id, conversation_id, parent_id, role, content, thinking, tool_calls, tool_results, model, usage, created_at)
             VALUES (?1, ?2, NULL, 'user', '[]', NULL, NULL, NULL, NULL, NULL, 1)",
        )
        .bind(id)
        .bind(conversation_id)
        .execute(pool)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn delete_many_removes_conversations_and_cascades_messages() {
        let (pool, _dir) = fresh_pool().await;
        insert_conversation(&pool, "c1").await;
        insert_conversation(&pool, "c2").await;
        insert_conversation(&pool, "c3").await;
        insert_message(&pool, "m1", "c1").await;
        insert_message(&pool, "m2", "c2").await;

        delete_many(&pool, &["c1".to_string(), "c2".to_string()])
            .await
            .unwrap();

        let remaining_conversations: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM conversations")
            .fetch_one(&pool)
            .await
            .unwrap();
        let remaining_messages: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM messages")
            .fetch_one(&pool)
            .await
            .unwrap();

        assert_eq!(remaining_conversations, 1);
        assert_eq!(remaining_messages, 0);
    }

    #[tokio::test]
    async fn search_messages_finds_cjk_and_english_via_fts_and_fallback() {
        let (pool, _dir) = fresh_pool().await;
        insert_conversation(&pool, "c1").await;

        save_message_in_pool(
            &pool,
            NewMessage {
                id: "m1".to_string(),
                conversation_id: "c1".to_string(),
                parent_id: None,
                role: "user".to_string(),
                content: r#"[{"type":"text","text":"请帮我重构 Rust SQLite 全文索引模块"}]"#.to_string(),
                thinking: None,
                tool_calls: None,
                tool_results: None,
                model: None,
                usage: None,
                attachments: None,
            },
        )
        .await
        .unwrap();

        let hits_en = search_messages_in_pool(&pool, "SQLite", Some(10))
            .await
            .unwrap();
        assert_eq!(hits_en.len(), 1);
        assert_eq!(hits_en[0].message_id, "m1");
        assert!(hits_en[0].snippet.contains("SQLite"));

        let hits_zh = search_messages_in_pool(&pool, "全文索引", Some(10))
            .await
            .unwrap();
        assert_eq!(hits_zh.len(), 1);
        assert_eq!(hits_zh[0].message_id, "m1");
    }

    #[tokio::test]
    async fn get_usage_analytics_aggregates_tokens_by_day_and_model() {
        let (pool, _dir) = fresh_pool().await;
        insert_conversation(&pool, "c1").await;

        let now = Utc::now().timestamp_millis();
        let yesterday = (Utc::now() - Duration::days(1)).timestamp_millis();

        sqlx::query(
            "INSERT INTO messages
             (id, conversation_id, parent_id, role, content, model, usage, created_at)
             VALUES
             ('m1', 'c1', NULL, 'assistant', '[]', 'claude-sonnet-4-6', '{\"input_tokens\":1000,\"output_tokens\":500,\"cache_read_input_tokens\":300}', ?1),
             ('m2', 'c1', NULL, 'assistant', '[]', 'deepseek-reasoner', '{\"input_tokens\":2000,\"output_tokens\":800,\"reasoning_tokens\":400}', ?2),
             ('m3', 'c1', NULL, 'assistant', '[]', 'claude-sonnet-4-6', '{\"input_tokens\":500,\"output_tokens\":200}', ?2)",
        )
        .bind(yesterday)
        .bind(now)
        .execute(&pool)
        .await
        .unwrap();

        let analytics = get_usage_analytics_in_pool(&pool, Some(7)).await.unwrap();
        assert_eq!(analytics.total_requests, 3);
        assert_eq!(analytics.total_input_tokens, 3500);
        assert_eq!(analytics.total_output_tokens, 1500);
        assert_eq!(analytics.total_reasoning_tokens, 400);
        assert_eq!(analytics.total_cache_read_tokens, 300);
        assert_eq!(analytics.by_day.len(), 2);
        assert_eq!(analytics.by_model.len(), 2);
        assert_eq!(analytics.by_model[0].model, "deepseek-reasoner");
        assert_eq!(analytics.by_model[1].model, "claude-sonnet-4-6");
        assert_eq!(analytics.by_model[1].cache_read_tokens, 300);
        assert_eq!(analytics.by_model[1].requests, 2);
    }

    #[tokio::test]
    async fn save_message_is_atomic_upsert_and_usage_analytics_none_queries_all_history() {
        let (pool, _dir) = fresh_pool().await;
        insert_conversation(&pool, "c1").await;

        let first = save_message_in_pool(
            &pool,
            NewMessage {
                id: "m_upsert".to_string(),
                conversation_id: "c1".to_string(),
                parent_id: None,
                role: "assistant".to_string(),
                content: r#"[{"type":"text","text":"初始草稿"}]"#.to_string(),
                thinking: None,
                tool_calls: Some(r#"[{"id":"tu_1","name":"read_file"}]"#.to_string()),
                tool_results: None,
                model: Some("claude-sonnet-4-6".to_string()),
                usage: None,
                attachments: None,
            },
        )
        .await
        .unwrap();

        // Update same message ID with tool_results and updated text
        let updated = save_message_in_pool(
            &pool,
            NewMessage {
                id: "m_upsert".to_string(),
                conversation_id: "c1".to_string(),
                parent_id: None,
                role: "assistant".to_string(),
                content: r#"[{"type":"text","text":"工具执行已完成"}]"#.to_string(),
                thinking: None,
                tool_calls: Some(r#"[{"id":"tu_1","name":"read_file"}]"#.to_string()),
                tool_results: Some(r#"[{"tool_use_id":"tu_1","content":"ok"}]"#.to_string()),
                model: Some("claude-sonnet-4-6".to_string()),
                usage: Some(r#"{"input_tokens":100,"output_tokens":50}"#.to_string()),
                attachments: None,
            },
        )
        .await
        .unwrap();

        assert_eq!(updated.created_at, first.created_at);
        let stored: (Option<String>,) =
            sqlx::query_as("SELECT tool_results FROM messages WHERE id = 'm_upsert'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(stored.0.as_deref().unwrap().contains("tu_1"));

        // FTS5 should match updated text without duplicate rows
        let hits = search_messages_in_pool(&pool, "工具执行已完成", Some(10))
            .await
            .unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].message_id, "m_upsert");

        // Insert a 120-day-old usage message to prove days == None does not truncate at 30 days
        let old_ts = (Utc::now() - Duration::days(120)).timestamp_millis();
        sqlx::query(
            "INSERT INTO messages (id, conversation_id, role, content, model, usage, created_at)
             VALUES ('m_old_usage', 'c1', 'assistant', '[]', 'gpt-5', '{\"input_tokens\":900,\"output_tokens\":100}', ?1)",
        )
        .bind(old_ts)
        .execute(&pool)
        .await
        .unwrap();

        let last_30 = get_usage_analytics_in_pool(&pool, Some(30)).await.unwrap();
        assert_eq!(last_30.total_input_tokens, 100);

        let all_time = get_usage_analytics_in_pool(&pool, None).await.unwrap();
        assert_eq!(all_time.total_input_tokens, 1000);
        assert_eq!(all_time.total_output_tokens, 150);
        assert_eq!(all_time.total_requests, 2);
    }
}
