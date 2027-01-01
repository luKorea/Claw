use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Mutex, OnceLock};

use chrono::Utc;
#[allow(deprecated)]
use ring::constant_time::verify_slices_are_equal;
use ring::digest::{self, SHA256};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{FromRow, SqlitePool};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio::task::JoinHandle;
use uuid::Uuid;

use crate::db;
use crate::error::{AppError, AppResult};
use crate::util::encode_base64;

pub const DEFAULT_DAEMON_PORT: u16 = 18789;
const LOOPBACK_HOST: &str = "127.0.0.1";
const MAX_HTTP_HEADER_BYTES: usize = 16 * 1024;
const MAX_HTTP_BODY_BYTES: usize = 256 * 1024;
const VALID_SCOPES: &[&str] = &["read", "chat", "mission", "admin"];

static DAEMON_STATE: OnceLock<Mutex<Option<DaemonRuntime>>> = OnceLock::new();

struct DaemonRuntime {
    port: u16,
    started_at: i64,
    shutdown_tx: watch::Sender<bool>,
    task: JoinHandle<()>,
}

fn daemon_state() -> &'static Mutex<Option<DaemonRuntime>> {
    DAEMON_STATE.get_or_init(|| Mutex::new(None))
}

fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn hex_decode_32(hex: &str) -> Option<[u8; 32]> {
    let trimmed = hex.trim();
    if trimmed.len() != 64 {
        return None;
    }
    let mut out = [0u8; 32];
    for (idx, slot) in out.iter_mut().enumerate() {
        let byte = u8::from_str_radix(&trimmed[idx * 2..idx * 2 + 2], 16).ok()?;
        *slot = byte;
    }
    Some(out)
}

pub fn hash_daemon_token(raw_token: &str) -> String {
    let digest = digest::digest(&SHA256, raw_token.as_bytes());
    hex_encode(digest.as_ref())
}

fn generate_raw_daemon_token() -> AppResult<String> {
    let rng = SystemRandom::new();
    let mut bytes = [0u8; 32];
    rng.fill(&mut bytes)
        .map_err(|_| AppError::Other("生成 Daemon Bearer Token 随机数失败".into()))?;
    let encoded = encode_base64(&bytes)
        .replace('+', "-")
        .replace('/', "_")
        .trim_end_matches('=')
        .to_string();
    Ok(format!("claw_dt_{encoded}"))
}

fn token_prefix(raw_token: &str) -> String {
    let prefix: String = raw_token.chars().take(14).collect();
    format!("{prefix}…")
}

// =========================================================================
// Domain DTOs (camelCase)
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DaemonStatus {
    pub running: bool,
    pub bind_addr: String,
    pub port: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<i64>,
    pub uptime_secs: u64,
    pub active_token_count: usize,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DaemonStartInput {
    #[serde(default)]
    pub port: Option<u16>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonCreateTokenInput {
    pub name: String,
    #[serde(default)]
    pub scopes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DaemonTokenInfo {
    pub id: String,
    pub name: String,
    pub token_prefix: String,
    pub scopes: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_used_at: Option<i64>,
    pub revoked: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DaemonCreateTokenResult {
    pub token: String,
    pub info: DaemonTokenInfo,
}

#[derive(Debug, Clone, FromRow)]
struct DaemonTokenRow {
    id: String,
    name: String,
    token_prefix: String,
    token_hash: String,
    scopes_json: String,
    last_used_at: Option<i64>,
    revoked: i64,
    created_at: i64,
}

fn token_info_from_row(row: &DaemonTokenRow) -> DaemonTokenInfo {
    let scopes: Vec<String> = serde_json::from_str(&row.scopes_json).unwrap_or_default();
    DaemonTokenInfo {
        id: row.id.clone(),
        name: row.name.clone(),
        token_prefix: row.token_prefix.clone(),
        scopes,
        last_used_at: row.last_used_at,
        revoked: row.revoked != 0,
        created_at: row.created_at,
    }
}

fn normalize_scopes(scopes: Vec<String>) -> AppResult<Vec<String>> {
    let mut out = Vec::new();
    for raw in scopes {
        let s = raw.trim().to_ascii_lowercase();
        if s.is_empty() {
            continue;
        }
        if !VALID_SCOPES.contains(&s.as_str()) {
            return Err(AppError::InvalidInput(format!(
                "无效的 Daemon Token 作用域: {s}（可选: read, chat, mission, admin）"
            )));
        }
        if !out.contains(&s) {
            out.push(s);
        }
    }
    if out.is_empty() {
        out.push("read".to_string());
    }
    Ok(out)
}

// =========================================================================
// Token CRUD & Constant-Time Scoped Verification
// =========================================================================

pub(crate) async fn create_daemon_token_in_pool(
    pool: &SqlitePool,
    input: DaemonCreateTokenInput,
) -> AppResult<DaemonCreateTokenResult> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::InvalidInput("Token 名称不能为空".into()));
    }
    let scopes = normalize_scopes(input.scopes)?;
    let raw_token = generate_raw_daemon_token()?;
    let prefix = token_prefix(&raw_token);
    let token_hash = hash_daemon_token(&raw_token);
    let scopes_json = serde_json::to_string(&scopes)?;
    let id = format!("dtk_{}", Uuid::new_v4().simple());
    let created_at = now_ms();

    sqlx::query(
        "INSERT INTO daemon_tokens
          (id, name, token_prefix, token_hash, scopes_json, last_used_at, revoked, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, NULL, 0, ?6)",
    )
    .bind(&id)
    .bind(&name)
    .bind(&prefix)
    .bind(&token_hash)
    .bind(&scopes_json)
    .bind(created_at)
    .execute(pool)
    .await?;

    Ok(DaemonCreateTokenResult {
        token: raw_token,
        info: DaemonTokenInfo {
            id,
            name,
            token_prefix: prefix,
            scopes,
            last_used_at: None,
            revoked: false,
            created_at,
        },
    })
}

pub(crate) async fn list_daemon_tokens_in_pool(
    pool: &SqlitePool,
) -> AppResult<Vec<DaemonTokenInfo>> {
    let rows = sqlx::query_as::<_, DaemonTokenRow>(
        "SELECT id, name, token_prefix, token_hash, scopes_json, last_used_at, revoked, created_at
         FROM daemon_tokens
         ORDER BY created_at DESC",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.iter().map(token_info_from_row).collect())
}

pub(crate) async fn revoke_daemon_token_in_pool(pool: &SqlitePool, id: &str) -> AppResult<()> {
    let res = sqlx::query("UPDATE daemon_tokens SET revoked = 1 WHERE id = ?1")
        .bind(id.trim())
        .execute(pool)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound(format!("Daemon Token 不存在: {id}")));
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum AuthDecision {
    Authorized(DaemonTokenInfo),
    Unauthorized,
    Forbidden(String),
}

/// 恒定时间 Bearer Token 哈希校验（`ring::constant_time::verify_slices_are_equal`）+ 作用域检查。
async fn authenticate_bearer(
    pool: &SqlitePool,
    bearer_token: Option<&str>,
    accepted_scopes: &[&str],
) -> AuthDecision {
    let Some(raw) = bearer_token.map(str::trim).filter(|s| !s.is_empty()) else {
        return AuthDecision::Unauthorized;
    };
    let candidate_digest = digest::digest(&SHA256, raw.as_bytes());
    let candidate_bytes = candidate_digest.as_ref();

    let rows = match sqlx::query_as::<_, DaemonTokenRow>(
        "SELECT id, name, token_prefix, token_hash, scopes_json, last_used_at, revoked, created_at
         FROM daemon_tokens
         WHERE revoked = 0",
    )
    .fetch_all(pool)
    .await
    {
        Ok(r) => r,
        Err(_) => return AuthDecision::Unauthorized,
    };

    // 遍历所有活跃 Token 做恒定时间字节比对，不因首字节不匹配提前短路
    let mut matched: Option<DaemonTokenRow> = None;
    for row in rows {
        if let Some(stored_bytes) = hex_decode_32(&row.token_hash) {
            #[allow(deprecated)]
            let is_eq = verify_slices_are_equal(candidate_bytes, &stored_bytes).is_ok();
            if is_eq {
                matched = Some(row);
            }
        }
    }

    let Some(row) = matched else {
        return AuthDecision::Unauthorized;
    };

    let info = token_info_from_row(&row);
    let has_scope = info.scopes.iter().any(|s| {
        s == "admin" || accepted_scopes.iter().any(|req| req == s)
    });

    if !has_scope {
        return AuthDecision::Forbidden(format!(
            "Token '{}' 缺少所需作用域: {}",
            info.name,
            accepted_scopes.join(" / ")
        ));
    }

    let _ = sqlx::query("UPDATE daemon_tokens SET last_used_at = ?2 WHERE id = ?1")
        .bind(&info.id)
        .bind(now_ms())
        .execute(pool)
        .await;

    AuthDecision::Authorized(info)
}

// =========================================================================
// Pure-Tokio Loopback HTTP/1.1 Local Daemon Server
// =========================================================================

struct ParsedHttpRequest {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

async fn read_http_request(stream: &mut TcpStream) -> Result<ParsedHttpRequest, (u16, &'static str)> {
    let mut buf = Vec::with_capacity(2048);
    let mut temp = [0u8; 2048];
    let header_end;

    loop {
        let n = stream
            .read(&mut temp)
            .await
            .map_err(|_| (400, "Failed to read HTTP request"))?;
        if n == 0 {
            return Err((400, "Empty HTTP request"));
        }
        buf.extend_from_slice(&temp[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            header_end = pos + 4;
            break;
        }
        if buf.len() > MAX_HTTP_HEADER_BYTES {
            return Err((431, "Request headers too large"));
        }
    }

    let header_str = std::str::from_utf8(&buf[..header_end - 4])
        .map_err(|_| (400, "Invalid UTF-8 in HTTP headers"))?;
    let mut lines = header_str.lines();
    let request_line = lines.next().ok_or((400, "Missing request line"))?;
    let mut parts = request_line.split_whitespace();
    let method = parts
        .next()
        .ok_or((400, "Missing HTTP method"))?
        .to_ascii_uppercase();
    let raw_target = parts.next().ok_or((400, "Missing request path"))?;
    let path = raw_target
        .split('?')
        .next()
        .unwrap_or(raw_target)
        .to_string();

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    let content_length = headers
        .get("content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0);
    if content_length > MAX_HTTP_BODY_BYTES {
        return Err((413, "Request payload too large"));
    }

    let mut body = buf[header_end..].to_vec();
    while body.len() < content_length {
        let remaining = content_length - body.len();
        let to_read = remaining.min(temp.len());
        let n = stream
            .read(&mut temp[..to_read])
            .await
            .map_err(|_| (400, "Failed to read HTTP body"))?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&temp[..n]);
    }
    body.truncate(content_length);

    Ok(ParsedHttpRequest {
        method,
        path,
        headers,
        body,
    })
}

fn extract_bearer_header(headers: &HashMap<String, String>) -> Option<&str> {
    let auth = headers.get("authorization")?;
    let trimmed = auth.trim();
    if trimmed.len() >= 7 && trimmed[..7].eq_ignore_ascii_case("bearer ") {
        Some(trimmed[7..].trim())
    } else {
        None
    }
}

fn status_reason(code: u16) -> &'static str {
    match code {
        200 => "OK",
        201 => "Created",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Payload Too Large",
        431 => "Request Header Fields Too Large",
        _ => "Internal Server Error",
    }
}

async fn write_json_response(stream: &mut TcpStream, status: u16, body: &Value) {
    let serialized = serde_json::to_string(body).unwrap_or_else(|_| "{}".to_string());
    let head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
        status,
        status_reason(status),
        serialized.len()
    );
    let _ = stream.write_all(head.as_bytes()).await;
    let _ = stream.write_all(serialized.as_bytes()).await;
    let _ = stream.shutdown().await;
}

async fn handle_http_connection(
    mut stream: TcpStream,
    pool: SqlitePool,
    port: u16,
    started_at: i64,
) {
    let req = match read_http_request(&mut stream).await {
        Ok(r) => r,
        Err((code, msg)) => {
            write_json_response(
                &mut stream,
                code,
                &json!({ "error": { "code": "bad_request", "message": msg } }),
            )
            .await;
            return;
        }
    };

    let uptime_secs = ((now_ms() - started_at).max(0) / 1000) as u64;
    let bind_addr = format!("{LOOPBACK_HOST}:{port}");
    let bearer = extract_bearer_header(&req.headers);

    let (status, payload) = match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/v1/health") => (
            200,
            json!({
                "ok": true,
                "service": "claw-local-daemon",
                "version": env!("CARGO_PKG_VERSION"),
                "bind": bind_addr,
                "uptimeSecs": uptime_secs
            }),
        ),
        ("GET", "/v1/status") => match authenticate_bearer(&pool, bearer, &["read"]).await {
            AuthDecision::Unauthorized => (
                401,
                json!({ "error": { "code": "unauthorized", "message": "Missing or invalid Bearer token" } }),
            ),
            AuthDecision::Forbidden(msg) => (
                403,
                json!({ "error": { "code": "insufficient_scope", "message": msg } }),
            ),
            AuthDecision::Authorized(token_info) => {
                let active_tokens: i64 = sqlx::query_scalar(
                    "SELECT COUNT(*) FROM daemon_tokens WHERE revoked = 0",
                )
                .fetch_one(&pool)
                .await
                .unwrap_or(0);
                let missions_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM missions")
                    .fetch_one(&pool)
                    .await
                    .unwrap_or(0);
                (
                    200,
                    json!({
                        "running": true,
                        "bind": bind_addr,
                        "port": port,
                        "version": env!("CARGO_PKG_VERSION"),
                        "uptimeSecs": uptime_secs,
                        "activeTokens": active_tokens,
                        "missionsCount": missions_count,
                        "authenticatedAs": token_info.name,
                        "scopes": token_info.scopes
                    }),
                )
            }
        },
        ("GET", "/v1/missions") => {
            match authenticate_bearer(&pool, bearer, &["read", "mission"]).await {
                AuthDecision::Unauthorized => (
                    401,
                    json!({ "error": { "code": "unauthorized", "message": "Missing or invalid Bearer token" } }),
                ),
                AuthDecision::Forbidden(msg) => (
                    403,
                    json!({ "error": { "code": "insufficient_scope", "message": msg } }),
                ),
                AuthDecision::Authorized(_) => {
                    let rows = sqlx::query_as::<_, (String, String, String, String, String, i64, i64, i64)>(
                        "SELECT id, title, goal, status, approval_mode, steps_used, created_at, updated_at
                         FROM missions
                         ORDER BY updated_at DESC
                         LIMIT 50",
                    )
                    .fetch_all(&pool)
                    .await
                    .unwrap_or_default();

                    let missions: Vec<Value> = rows
                        .into_iter()
                        .map(|(id, title, goal, status, approval_mode, steps_used, created_at, updated_at)| {
                            json!({
                                "id": id,
                                "title": title,
                                "goal": goal,
                                "status": status,
                                "approvalMode": approval_mode,
                                "stepsUsed": steps_used,
                                "createdAt": created_at,
                                "updatedAt": updated_at
                            })
                        })
                        .collect();
                    (200, json!({ "missions": missions }))
                }
            }
        }
        ("POST", "/v1/missions") => match authenticate_bearer(&pool, bearer, &["mission"]).await {
            AuthDecision::Unauthorized => (
                401,
                json!({ "error": { "code": "unauthorized", "message": "Missing or invalid Bearer token" } }),
            ),
            AuthDecision::Forbidden(msg) => (
                403,
                json!({ "error": { "code": "insufficient_scope", "message": msg } }),
            ),
            AuthDecision::Authorized(_) => match serde_json::from_slice::<Value>(&req.body) {
                Ok(body) => {
                    let goal = body
                        .get("goal")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if goal.is_empty() {
                        (
                            400,
                            json!({ "error": { "code": "invalid_input", "message": "Field 'goal' is required" } }),
                        )
                    } else {
                        let title = body
                            .get("title")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(ToOwned::to_owned)
                            .unwrap_or_else(|| goal.chars().take(48).collect());
                        let approval_mode = match body
                            .get("approvalMode")
                            .and_then(Value::as_str)
                            .unwrap_or("guard_risky")
                        {
                            "plan_first" => "plan_first",
                            "full_auto" => "full_auto",
                            _ => "guard_risky",
                        };
                        let max_steps = body
                            .get("maxSteps")
                            .and_then(Value::as_i64)
                            .unwrap_or(40)
                            .clamp(1, 500);
                        let max_cost_usd = body
                            .get("maxCostUsd")
                            .and_then(Value::as_f64)
                            .filter(|v| v.is_finite() && *v >= 0.0)
                            .unwrap_or(3.0);
                        let id = format!("msn_{}", Uuid::new_v4().simple());
                        let ts = now_ms();

                        match sqlx::query(
                            "INSERT INTO missions
                              (id, title, goal, status, approval_mode, max_steps, max_cost_usd, steps_used, cost_usd, created_at, updated_at)
                             VALUES (?1, ?2, ?3, 'planning', ?4, ?5, ?6, 0, 0.0, ?7, ?7)",
                        )
                        .bind(&id)
                        .bind(&title)
                        .bind(goal)
                        .bind(approval_mode)
                        .bind(max_steps)
                        .bind(max_cost_usd)
                        .bind(ts)
                        .execute(&pool)
                        .await
                        {
                            Ok(_) => (
                                201,
                                json!({
                                    "id": id,
                                    "title": title,
                                    "goal": goal,
                                    "status": "planning",
                                    "approvalMode": approval_mode,
                                    "maxSteps": max_steps,
                                    "maxCostUsd": max_cost_usd,
                                    "createdAt": ts,
                                    "updatedAt": ts
                                }),
                            ),
                            Err(e) => (
                                500,
                                json!({ "error": { "code": "db_error", "message": e.to_string() } }),
                            ),
                        }
                    }
                }
                Err(e) => (
                    400,
                    json!({ "error": { "code": "invalid_json", "message": e.to_string() } }),
                ),
            },
        },
        ("GET", "/v1/models") => match authenticate_bearer(&pool, bearer, &["read", "chat"]).await {
            AuthDecision::Unauthorized => (
                401,
                json!({ "error": { "code": "unauthorized", "message": "Missing or invalid Bearer token" } }),
            ),
            AuthDecision::Forbidden(msg) => (
                403,
                json!({ "error": { "code": "insufficient_scope", "message": msg } }),
            ),
            AuthDecision::Authorized(_) => {
                let mut models = vec![
                    json!({ "id": "claude-sonnet-4-6", "object": "model", "owned_by": "anthropic" }),
                    json!({ "id": "gpt-4.1", "object": "model", "owned_by": "openai" }),
                    json!({ "id": "deepseek-chat", "object": "model", "owned_by": "deepseek" }),
                    json!({ "id": "MiniMax-M2.5", "object": "model", "owned_by": "minimaxi" }),
                ];
                if let Ok(custom_rows) = sqlx::query_as::<_, (String, String)>(
                    "SELECT id, default_model FROM custom_providers WHERE enabled = 1",
                )
                .fetch_all(&pool)
                .await
                {
                    for (provider_id, model_name) in custom_rows {
                        if !model_name.trim().is_empty() {
                            models.push(json!({
                                "id": model_name,
                                "object": "model",
                                "owned_by": format!("custom:{provider_id}")
                            }));
                        }
                    }
                }
                (200, json!({ "object": "list", "data": models }))
            }
        },
        ("POST", "/v1/chat/completions") => {
            match authenticate_bearer(&pool, bearer, &["chat"]).await {
                AuthDecision::Unauthorized => (
                    401,
                    json!({ "error": { "code": "unauthorized", "message": "Missing or invalid Bearer token" } }),
                ),
                AuthDecision::Forbidden(msg) => (
                    403,
                    json!({ "error": { "code": "insufficient_scope", "message": msg } }),
                ),
                AuthDecision::Authorized(_) => match serde_json::from_slice::<Value>(&req.body) {
                    Ok(body) => {
                        let messages = body.get("messages").and_then(Value::as_array);
                        if messages.is_none() || messages.is_some_and(|m| m.is_empty()) {
                            (
                                400,
                                json!({ "error": { "code": "invalid_input", "message": "Field 'messages' must be a non-empty array" } }),
                            )
                        } else {
                            let model = body
                                .get("model")
                                .and_then(Value::as_str)
                                .unwrap_or("claw-local-router");
                            let last_prompt = messages
                                .and_then(|m| m.last())
                                .and_then(|m| m.get("content"))
                                .and_then(Value::as_str)
                                .unwrap_or("");
                            let completion_id = format!("chatcmpl_{}", Uuid::new_v4().simple());
                            (
                                200,
                                json!({
                                    "id": completion_id,
                                    "object": "chat.completion",
                                    "created": Utc::now().timestamp(),
                                    "model": model,
                                    "choices": [{
                                        "index": 0,
                                        "message": {
                                            "role": "assistant",
                                            "content": format!("Claw Local Daemon received prompt ({} chars) for model '{model}'. Use POST /v1/missions for autonomous multi-step execution.", last_prompt.chars().count())
                                        },
                                        "finish_reason": "stop"
                                    }]
                                }),
                            )
                        }
                    }
                    Err(e) => (
                        400,
                        json!({ "error": { "code": "invalid_json", "message": e.to_string() } }),
                    ),
                },
            }
        }
        _ => (
            404,
            json!({ "error": { "code": "not_found", "message": format!("Unknown endpoint {} {}", req.method, req.path) } }),
        ),
    };

    write_json_response(&mut stream, status, &payload).await;
}

async fn start_daemon_on_pool(pool: SqlitePool, port: u16) -> AppResult<DaemonStatus> {
    if port != 0 && port < 1024 {
        return Err(AppError::InvalidInput(
            "Daemon 端口必须在 1024..=65535 之间".into(),
        ));
    }

    // 停止旧实例
    stop_daemon_runtime();

    // 严格绑定 127.0.0.1 回环地址
    let bind_sock = SocketAddr::from(([127, 0, 0, 1], port));
    let listener = TcpListener::bind(bind_sock)
        .await
        .map_err(|e| AppError::Other(format!("绑定 127.0.0.1:{port} 失败: {e}")))?;
    let actual_port = listener
        .local_addr()
        .map_err(|e| AppError::Other(format!("读取 Daemon 监听地址失败: {e}")))?
        .port();

    let started_at = now_ms();
    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
    let pool_for_task = pool.clone();

    let task = tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                }
                accept_res = listener.accept() => {
                    match accept_res {
                        Ok((stream, _peer)) => {
                            let conn_pool = pool_for_task.clone();
                            tokio::spawn(async move {
                                handle_http_connection(stream, conn_pool, actual_port, started_at).await;
                            });
                        }
                        Err(err) => {
                            log::warn!("local daemon accept error: {err}");
                        }
                    }
                }
            }
        }
    });

    if let Ok(mut guard) = daemon_state().lock() {
        *guard = Some(DaemonRuntime {
            port: actual_port,
            started_at,
            shutdown_tx,
            task,
        });
    }

    get_daemon_status_in_pool(&pool).await
}

fn stop_daemon_runtime() {
    let prev = daemon_state().lock().ok().and_then(|mut g| g.take());
    if let Some(rt) = prev {
        let _ = rt.shutdown_tx.send(true);
        rt.task.abort();
    }
}

/// 在应用退出 (`tauri::RunEvent::Exit`) 时安全关闭本地 Daemon 服务器。
pub fn cleanup_local_daemon() {
    stop_daemon_runtime();
}

async fn get_daemon_status_in_pool(pool: &SqlitePool) -> AppResult<DaemonStatus> {
    let active_tokens: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM daemon_tokens WHERE revoked = 0")
            .fetch_one(pool)
            .await
            .unwrap_or(0);

    let snapshot = daemon_state()
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|rt| (rt.port, rt.started_at)));

    match snapshot {
        Some((port, started_at)) => Ok(DaemonStatus {
            running: true,
            bind_addr: format!("{LOOPBACK_HOST}:{port}"),
            port,
            started_at: Some(started_at),
            uptime_secs: ((now_ms() - started_at).max(0) / 1000) as u64,
            active_token_count: active_tokens.max(0) as usize,
        }),
        None => Ok(DaemonStatus {
            running: false,
            bind_addr: format!("{LOOPBACK_HOST}:{DEFAULT_DAEMON_PORT}"),
            port: DEFAULT_DAEMON_PORT,
            started_at: None,
            uptime_secs: 0,
            active_token_count: active_tokens.max(0) as usize,
        }),
    }
}

// =========================================================================
// 6 Tauri Commands
// =========================================================================

#[tauri::command]
pub async fn daemon_get_status() -> AppResult<DaemonStatus> {
    let pool = db::pool()?;
    get_daemon_status_in_pool(&pool).await
}

#[tauri::command]
pub async fn daemon_start(input: Option<DaemonStartInput>) -> AppResult<DaemonStatus> {
    let pool = db::pool()?;
    let port = input.and_then(|i| i.port).unwrap_or(DEFAULT_DAEMON_PORT);
    start_daemon_on_pool(pool, port).await
}

#[tauri::command]
pub async fn daemon_stop() -> AppResult<DaemonStatus> {
    stop_daemon_runtime();
    let pool = db::pool()?;
    get_daemon_status_in_pool(&pool).await
}

#[tauri::command]
pub async fn daemon_create_token(
    input: DaemonCreateTokenInput,
) -> AppResult<DaemonCreateTokenResult> {
    let pool = db::pool()?;
    create_daemon_token_in_pool(&pool, input).await
}

#[tauri::command]
pub async fn daemon_list_tokens() -> AppResult<Vec<DaemonTokenInfo>> {
    let pool = db::pool()?;
    list_daemon_tokens_in_pool(&pool).await
}

#[tauri::command]
pub async fn daemon_revoke_token(id: String) -> AppResult<()> {
    let pool = db::pool()?;
    revoke_daemon_token_in_pool(&pool, &id).await
}

// =========================================================================
// Unit & Live Loopback HTTP Integration Tests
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

    #[test]
    fn token_hashing_and_scope_validation() {
        let h1 = hash_daemon_token("claw_dt_abc");
        let h2 = hash_daemon_token("claw_dt_abc");
        let h3 = hash_daemon_token("claw_dt_xyz");
        assert_eq!(h1.len(), 64);
        assert_eq!(h1, h2);
        assert_ne!(h1, h3);

        assert_eq!(normalize_scopes(vec![]).unwrap(), vec!["read"]);
        assert_eq!(
            normalize_scopes(vec!["read".into(), "mission".into(), "read".into()]).unwrap(),
            vec!["read", "mission"]
        );
        assert!(normalize_scopes(vec!["superuser".into()]).is_err());
    }

    #[tokio::test]
    async fn live_loopback_daemon_auth_scopes_missions_and_revocation() {
        let pool = test_pool().await;

        // Create a read-only token and a mission token
        let read_tok = create_daemon_token_in_pool(
            &pool,
            DaemonCreateTokenInput {
                name: "CLI Reader".into(),
                scopes: vec!["read".into()],
            },
        )
        .await
        .unwrap();
        assert!(read_tok.token.starts_with("claw_dt_"));

        // Verify plaintext token is NOT stored in SQLite
        let stored_hash: String =
            sqlx::query_scalar("SELECT token_hash FROM daemon_tokens WHERE id = ?1")
                .bind(&read_tok.info.id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_ne!(stored_hash, read_tok.token);
        assert_eq!(stored_hash, hash_daemon_token(&read_tok.token));

        let mission_tok = create_daemon_token_in_pool(
            &pool,
            DaemonCreateTokenInput {
                name: "CI Mission Runner".into(),
                scopes: vec!["mission".into(), "chat".into()],
            },
        )
        .await
        .unwrap();

        // Start daemon on ephemeral loopback port 127.0.0.1:0
        let status = start_daemon_on_pool(pool.clone(), 0).await.unwrap();
        assert!(status.running);
        assert!(status.bind_addr.starts_with("127.0.0.1:"));
        assert_eq!(status.active_token_count, 2);

        let base = format!("http://127.0.0.1:{}", status.port);
        let client = reqwest::Client::builder().no_proxy().build().unwrap();

        // 1. GET /v1/health is public
        let health = client.get(format!("{base}/v1/health")).send().await.unwrap();
        assert_eq!(health.status(), 200);
        let health_json: Value = health.json().await.unwrap();
        assert_eq!(health_json.get("ok").and_then(Value::as_bool), Some(true));

        // 2. GET /v1/status rejects missing or wrong token (401)
        let unauth = client.get(format!("{base}/v1/status")).send().await.unwrap();
        assert_eq!(unauth.status(), 401);
        let wrong = client
            .get(format!("{base}/v1/status"))
            .bearer_auth("claw_dt_wrong_secret")
            .send()
            .await
            .unwrap();
        assert_eq!(wrong.status(), 401);

        // 3. GET /v1/status succeeds with read token
        let ok_status = client
            .get(format!("{base}/v1/status"))
            .bearer_auth(&read_tok.token)
            .send()
            .await
            .unwrap();
        assert_eq!(ok_status.status(), 200);
        let status_json: Value = ok_status.json().await.unwrap();
        assert_eq!(
            status_json.get("authenticatedAs").and_then(Value::as_str),
            Some("CLI Reader")
        );

        // 4. POST /v1/missions returns 403 for read-only token
        let forbidden = client
            .post(format!("{base}/v1/missions"))
            .bearer_auth(&read_tok.token)
            .json(&json!({ "goal": "Audit repo" }))
            .send()
            .await
            .unwrap();
        assert_eq!(forbidden.status(), 403);

        // 5. POST /v1/missions returns 201 for mission token and persists to SQLite
        let created = client
            .post(format!("{base}/v1/missions"))
            .bearer_auth(&mission_tok.token)
            .json(&json!({
                "title": "Nightly Security Audit",
                "goal": "Scan all Rust crates and TypeScript routes"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(created.status(), 201);
        let created_json: Value = created.json().await.unwrap();
        let mission_id = created_json.get("id").and_then(Value::as_str).unwrap();

        // 6. GET /v1/missions lists the created mission
        let missions_resp = client
            .get(format!("{base}/v1/missions"))
            .bearer_auth(&read_tok.token)
            .send()
            .await
            .unwrap();
        assert_eq!(missions_resp.status(), 200);
        let missions_json: Value = missions_resp.json().await.unwrap();
        let list = missions_json.get("missions").and_then(Value::as_array).unwrap();
        assert!(list.iter().any(|m| m.get("id").and_then(Value::as_str) == Some(mission_id)));

        // 7. GET /v1/models returns OpenAI-compatible model list
        let models_resp = client
            .get(format!("{base}/v1/models"))
            .bearer_auth(&read_tok.token)
            .send()
            .await
            .unwrap();
        assert_eq!(models_resp.status(), 200);
        let models_json: Value = models_resp.json().await.unwrap();
        assert_eq!(models_json.get("object").and_then(Value::as_str), Some("list"));

        // 8. Revoking token immediately blocks further requests
        revoke_daemon_token_in_pool(&pool, &read_tok.info.id)
            .await
            .unwrap();
        let revoked_resp = client
            .get(format!("{base}/v1/status"))
            .bearer_auth(&read_tok.token)
            .send()
            .await
            .unwrap();
        assert_eq!(revoked_resp.status(), 401);

        // 9. Graceful shutdown via cleanup_local_daemon()
        cleanup_local_daemon();
        let stopped = get_daemon_status_in_pool(&pool).await.unwrap();
        assert!(!stopped.running);
    }
}
