use std::collections::HashMap;
use std::process::Stdio;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use reqwest::header::{HeaderMap, HeaderName, HeaderValue, ACCEPT, CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::SqlitePool;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use uuid::Uuid;

use crate::db;
use crate::error::{AppError, AppResult};
use crate::util::{enriched_path, Utf8StreamDecoder};

const DEFAULT_TIMEOUT_SECS: u64 = 60;
const CONNECTION_TEST_TIMEOUT_CAP: Duration = Duration::from_secs(15);
const MAX_TOOL_RESULT_CHARS: usize = 20_000;
const MCP_TRANSPORT_LOCAL_COMMAND: &str = "local-command";
const MCP_TRANSPORT_STREAMABLE_HTTP: &str = "streamable-http";
const MCP_TRANSPORT_SSE: &str = "sse";

static MCP_RUNTIME: OnceLock<Mutex<McpRuntimeState>> = OnceLock::new();
static STDIO_POOL: OnceLock<tokio::sync::Mutex<HashMap<String, Arc<tokio::sync::Mutex<PooledStdioClient>>>>> =
    OnceLock::new();

#[derive(Debug, Default)]
struct McpRuntimeState {
    discovered_tools: HashMap<String, Vec<McpTool>>,
}

struct PooledStdioClient {
    config_fingerprint: String,
    child: Child,
    stdin: ChildStdin,
    lines: Lines<BufReader<ChildStdout>>,
    next_id: i64,
    initialize_result: Value,
}

fn runtime_state() -> &'static Mutex<McpRuntimeState> {
    MCP_RUNTIME.get_or_init(|| Mutex::new(McpRuntimeState::default()))
}

fn stdio_pool(
) -> &'static tokio::sync::Mutex<HashMap<String, Arc<tokio::sync::Mutex<PooledStdioClient>>>> {
    STDIO_POOL.get_or_init(|| tokio::sync::Mutex::new(HashMap::new()))
}

async fn evict_pooled_stdio(server_id: &str) {
    let maybe_entry = {
        let mut guard = stdio_pool().lock().await;
        guard.remove(server_id)
    };
    if let Some(arc_client) = maybe_entry {
        let mut client = arc_client.lock().await;
        let _ = client.stdin.shutdown().await;
        let _ = client.child.kill().await;
        let _ = client.child.wait().await;
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum McpTransport {
    LocalCommand,
    StreamableHttp,
    Sse,
}

fn transport_to_db(transport: McpTransport) -> &'static str {
    match transport {
        McpTransport::LocalCommand => MCP_TRANSPORT_LOCAL_COMMAND,
        McpTransport::StreamableHttp => MCP_TRANSPORT_STREAMABLE_HTTP,
        McpTransport::Sse => MCP_TRANSPORT_SSE,
    }
}

fn transport_from_db(raw: &str) -> AppResult<McpTransport> {
    match raw {
        MCP_TRANSPORT_LOCAL_COMMAND => Ok(McpTransport::LocalCommand),
        MCP_TRANSPORT_STREAMABLE_HTTP => Ok(McpTransport::StreamableHttp),
        MCP_TRANSPORT_SSE => Ok(McpTransport::Sse),
        _ => Err(AppError::InvalidInput(format!(
            "MCP 不支持该 transport: {raw}"
        ))),
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerInput {
    #[serde(default)]
    id: Option<String>,
    name: String,
    transport: McpTransport,
    #[serde(default)]
    command: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    working_directory: Option<String>,
    #[serde(default)]
    env: HashMap<String, String>,
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    headers: HashMap<String, String>,
    #[serde(default)]
    timeout_secs: Option<u64>,
    #[serde(default = "default_enabled")]
    enabled: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerUpdateInput {
    id: String,
    name: String,
    transport: McpTransport,
    #[serde(default)]
    command: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    working_directory: Option<String>,
    #[serde(default)]
    env: HashMap<String, String>,
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    headers: HashMap<String, String>,
    #[serde(default)]
    timeout_secs: Option<u64>,
    enabled: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct McpServerConfigBlob {
    #[serde(default)]
    command: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    working_directory: Option<String>,
    #[serde(default)]
    env: HashMap<String, String>,
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    headers: HashMap<String, String>,
    #[serde(default)]
    timeout_secs: Option<u64>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum McpStatusPhase {
    NotTested,
    Ready,
    Failed,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum McpErrorCategory {
    StartupFailed,
    InitializationFailed,
    DiscoveryFailed,
    Timeout,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum McpToolErrorCategory {
    UnknownTool,
    ServerDisabled,
    ServerDeleted,
    InvocationFailed,
    Timeout,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpServerStatus {
    server_id: String,
    phase: McpStatusPhase,
    #[serde(skip_serializing_if = "Option::is_none")]
    server_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    server_version: Option<String>,
    supports_tools: bool,
    tool_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_checked_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_category: Option<McpErrorCategory>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_message: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpTool {
    server_id: String,
    server_name: String,
    original_name: String,
    runtime_name: String,
    description: String,
    input_schema: Value,
    enabled: bool,
    discovered_at: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerConfig {
    id: String,
    name: String,
    transport: McpTransport,
    command: String,
    args: Vec<String>,
    working_directory: Option<String>,
    env_keys: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    #[serde(default)]
    header_keys: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    timeout_secs: Option<u64>,
    enabled: bool,
    status: McpServerStatus,
    tools: Vec<McpTool>,
    created_at: i64,
    updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolCallInput {
    runtime_name: String,
    #[serde(default)]
    arguments: Value,
    tool_use_id: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpToolCallResult {
    tool_use_id: String,
    content: String,
    is_error: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_category: Option<McpToolErrorCategory>,
    #[serde(skip_serializing_if = "Option::is_none")]
    summary: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpResource {
    pub server_id: String,
    pub server_name: String,
    pub uri: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpResourceContent {
    pub uri: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
    pub text: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpPromptArgument {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub required: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpPrompt {
    pub server_id: String,
    pub server_name: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub arguments: Vec<McpPromptArgument>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpCatalogEntry {
    pub id: String,
    pub name: String,
    pub description: String,
    pub category: String,
    pub transport: McpTransport,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub args: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    pub env_hints: Vec<String>,
}

#[derive(Clone, Debug)]
struct StoredMcpServer {
    id: String,
    name: String,
    transport: McpTransport,
    command: String,
    args: Vec<String>,
    working_directory: Option<String>,
    env: HashMap<String, String>,
    url: Option<String>,
    headers: HashMap<String, String>,
    timeout_secs: Option<u64>,
    enabled: bool,
    status: McpServerStatus,
    tools: Vec<McpTool>,
    created_at: i64,
    updated_at: i64,
}

#[derive(Clone, Debug)]
struct McpDiscoveryOutcome {
    server_name: Option<String>,
    server_version: Option<String>,
    supports_tools: bool,
    tools: Vec<McpTool>,
}

fn default_enabled() -> bool {
    true
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn make_mcp_server_id() -> String {
    format!("mcp_{}", Uuid::new_v4().simple())
}

fn is_mcp_server_id(id: &str) -> bool {
    let Some(suffix) = id.strip_prefix("mcp_") else {
        return false;
    };
    !suffix.is_empty()
        && suffix
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn normalize_args(args: Vec<String>) -> Vec<String> {
    args.into_iter()
        .map(|arg| arg.trim().to_string())
        .filter(|arg| !arg.is_empty())
        .collect()
}

fn normalize_optional_str(value: Option<String>) -> Option<String> {
    value
        .map(|item| item.trim().to_string())
        .filter(|item| !item.is_empty())
}

fn normalize_kv_map(map: HashMap<String, String>) -> HashMap<String, String> {
    map.into_iter()
        .filter_map(|(key, value)| {
            let key = key.trim().to_string();
            if key.is_empty() {
                None
            } else {
                Some((key, value))
            }
        })
        .collect()
}

fn status_not_tested(server_id: &str) -> McpServerStatus {
    McpServerStatus {
        server_id: server_id.to_string(),
        phase: McpStatusPhase::NotTested,
        server_name: None,
        server_version: None,
        supports_tools: false,
        tool_count: 0,
        last_checked_at: None,
        error_category: None,
        error_message: None,
    }
}

fn effective_timeout(server: &StoredMcpServer) -> Duration {
    Duration::from_secs(server.timeout_secs.unwrap_or(DEFAULT_TIMEOUT_SECS).clamp(3, 300))
}

fn config_fingerprint(server: &StoredMcpServer) -> String {
    let mut env_pairs: Vec<(&String, &String)> = server.env.iter().collect();
    env_pairs.sort_by_key(|(k, _)| *k);
    format!(
        "{:?}|{}|{:?}|{:?}|{:?}",
        server.transport, server.command, server.args, server.working_directory, env_pairs
    )
}

fn config_from_input(input: McpServerInput) -> StoredMcpServer {
    let id = input.id.unwrap_or_else(make_mcp_server_id);
    let timestamp = now_ms();
    StoredMcpServer {
        status: status_not_tested(&id),
        id,
        name: input.name.trim().to_string(),
        transport: input.transport,
        command: input.command.trim().to_string(),
        args: normalize_args(input.args),
        working_directory: normalize_optional_str(input.working_directory),
        env: normalize_kv_map(input.env),
        url: normalize_optional_str(input.url),
        headers: normalize_kv_map(input.headers),
        timeout_secs: input.timeout_secs.map(|t| t.clamp(3, 300)),
        enabled: input.enabled,
        tools: Vec::new(),
        created_at: timestamp,
        updated_at: timestamp,
    }
}

fn merge_update_secrets(
    incoming: HashMap<String, String>,
    current: &HashMap<String, String>,
) -> HashMap<String, String> {
    normalize_kv_map(incoming)
        .into_iter()
        .map(|(key, value)| {
            if value.trim().is_empty() {
                match current.get(&key) {
                    Some(existing) => (key, existing.clone()),
                    None => (key, value),
                }
            } else {
                (key, value)
            }
        })
        .collect()
}

fn config_from_update_input(
    input: McpServerUpdateInput,
    current: &StoredMcpServer,
) -> StoredMcpServer {
    let timestamp = now_ms();
    StoredMcpServer {
        status: status_not_tested(&input.id),
        id: input.id,
        name: input.name.trim().to_string(),
        transport: input.transport,
        command: input.command.trim().to_string(),
        args: normalize_args(input.args),
        working_directory: normalize_optional_str(input.working_directory),
        env: merge_update_secrets(input.env, &current.env),
        url: normalize_optional_str(input.url),
        headers: merge_update_secrets(input.headers, &current.headers),
        timeout_secs: input.timeout_secs.map(|t| t.clamp(3, 300)).or(current.timeout_secs),
        enabled: input.enabled,
        tools: Vec::new(),
        created_at: current.created_at,
        updated_at: timestamp,
    }
}

fn validate_server(config: &StoredMcpServer) -> AppResult<()> {
    if !is_mcp_server_id(&config.id) {
        return Err(AppError::InvalidInput("MCP Server ID 无效".to_string()));
    }
    if config.name.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "MCP Server 名称不能为空".to_string(),
        ));
    }
    match config.transport {
        McpTransport::LocalCommand => {
            if config.command.trim().is_empty() {
                return Err(AppError::InvalidInput("MCP 启动命令不能为空".to_string()));
            }
        }
        McpTransport::StreamableHttp | McpTransport::Sse => {
            let Some(url) = config.url.as_deref() else {
                return Err(AppError::InvalidInput(
                    "远程 MCP Server 必须提供有效 URL".to_string(),
                ));
            };
            if !url.starts_with("http://") && !url.starts_with("https://") {
                return Err(AppError::InvalidInput(
                    "远程 MCP URL 必须以 http:// 或 https:// 开头".to_string(),
                ));
            }
        }
    }
    Ok(())
}

fn config_blob(config: &StoredMcpServer) -> McpServerConfigBlob {
    McpServerConfigBlob {
        command: config.command.clone(),
        args: config.args.clone(),
        working_directory: config.working_directory.clone(),
        env: config.env.clone(),
        url: config.url.clone(),
        headers: config.headers.clone(),
        timeout_secs: config.timeout_secs,
    }
}

fn response_from_stored(config: StoredMcpServer) -> McpServerConfig {
    let mut env_keys = config.env.keys().cloned().collect::<Vec<_>>();
    env_keys.sort();
    let mut header_keys = config.headers.keys().cloned().collect::<Vec<_>>();
    header_keys.sort();
    McpServerConfig {
        id: config.id,
        name: config.name,
        transport: config.transport,
        command: config.command,
        args: config.args,
        working_directory: config.working_directory,
        env_keys,
        url: config.url,
        header_keys,
        timeout_secs: config.timeout_secs,
        enabled: config.enabled,
        status: config.status,
        tools: config.tools,
        created_at: config.created_at,
        updated_at: config.updated_at,
    }
}

fn mcp_server_from_row(
    row: (
        String,
        String,
        String,
        String,
        i64,
        i64,
        i64,
        Option<String>,
        Option<String>,
    ),
) -> AppResult<StoredMcpServer> {
    let (id, name, transport, config, enabled, created_at, updated_at, status, tools) = row;
    let blob: McpServerConfigBlob = serde_json::from_str(&config)?;
    let status = status
        .map(|value| serde_json::from_str(&value))
        .transpose()?
        .unwrap_or_else(|| status_not_tested(&id));
    let tools = tools
        .map(|value| serde_json::from_str(&value))
        .transpose()?
        .unwrap_or_default();
    Ok(StoredMcpServer {
        id,
        name,
        transport: transport_from_db(&transport)?,
        command: blob.command,
        args: blob.args,
        working_directory: blob.working_directory,
        env: blob.env,
        url: blob.url,
        headers: blob.headers,
        timeout_secs: blob.timeout_secs,
        enabled: enabled != 0,
        status,
        tools,
        created_at,
        updated_at,
    })
}

async fn get_mcp_server_from_pool(
    pool: &SqlitePool,
    id: &str,
) -> AppResult<Option<StoredMcpServer>> {
    if !is_mcp_server_id(id) {
        return Err(AppError::InvalidInput("MCP Server ID 无效".to_string()));
    }
    let row = sqlx::query_as::<
        _,
        (
            String,
            String,
            String,
            String,
            i64,
            i64,
            i64,
            Option<String>,
            Option<String>,
        ),
    >(
        "SELECT id, name, transport, config, enabled, created_at, updated_at, last_status, tools
         FROM mcp_servers
         WHERE id = ?1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?;
    row.map(mcp_server_from_row).transpose()
}

async fn list_stored_mcp_servers_from_pool(pool: &SqlitePool) -> AppResult<Vec<StoredMcpServer>> {
    let rows = sqlx::query_as::<
        _,
        (
            String,
            String,
            String,
            String,
            i64,
            i64,
            i64,
            Option<String>,
            Option<String>,
        ),
    >(
        "SELECT id, name, transport, config, enabled, created_at, updated_at, last_status, tools
         FROM mcp_servers
         ORDER BY created_at ASC",
    )
    .fetch_all(pool)
    .await?;

    rows.into_iter().map(mcp_server_from_row).collect()
}

async fn list_mcp_servers_from_pool(pool: &SqlitePool) -> AppResult<Vec<McpServerConfig>> {
    let servers = list_stored_mcp_servers_from_pool(pool)
        .await?
        .into_iter()
        .map(response_from_stored)
        .collect::<Vec<_>>();
    Ok(servers)
}

async fn list_mcp_tools_from_pool(
    pool: &SqlitePool,
    server_id: Option<&str>,
) -> AppResult<Vec<McpTool>> {
    if let Some(id) = server_id {
        if !is_mcp_server_id(id) {
            return Err(AppError::InvalidInput("MCP Server ID 无效".to_string()));
        }
    }

    let mut tools = list_stored_mcp_servers_from_pool(pool)
        .await?
        .into_iter()
        .filter(|server| server.enabled && server.status.phase == McpStatusPhase::Ready)
        .filter(|server| match server_id {
            Some(id) => server.id == id,
            None => true,
        })
        .flat_map(|server| {
            server
                .tools
                .into_iter()
                .filter(|tool| tool.enabled)
                .map(|mut tool| {
                    tool.enabled = true;
                    tool
                })
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    tools.sort_by(|a, b| {
        a.server_name
            .cmp(&b.server_name)
            .then_with(|| a.original_name.cmp(&b.original_name))
    });
    Ok(tools)
}

async fn upsert_mcp_server(pool: &SqlitePool, config: &StoredMcpServer) -> AppResult<()> {
    validate_server(config)?;
    sqlx::query(
        "INSERT INTO mcp_servers
          (id, name, transport, config, enabled, created_at, updated_at, last_status, tools)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          transport = excluded.transport,
          config = excluded.config,
          enabled = excluded.enabled,
          updated_at = excluded.updated_at,
          last_status = excluded.last_status,
          tools = excluded.tools",
    )
    .bind(&config.id)
    .bind(&config.name)
    .bind(transport_to_db(config.transport))
    .bind(serde_json::to_string(&config_blob(config))?)
    .bind(if config.enabled { 1_i64 } else { 0_i64 })
    .bind(config.created_at)
    .bind(config.updated_at)
    .bind(serde_json::to_string(&config.status)?)
    .bind(serde_json::to_string(&config.tools)?)
    .execute(pool)
    .await?;
    Ok(())
}

async fn update_status_and_tools(
    pool: &SqlitePool,
    server_id: &str,
    status: &McpServerStatus,
    tools: &[McpTool],
) -> AppResult<()> {
    sqlx::query(
        "UPDATE mcp_servers
         SET last_status = ?2, tools = ?3, updated_at = ?4
         WHERE id = ?1",
    )
    .bind(server_id)
    .bind(serde_json::to_string(status)?)
    .bind(serde_json::to_string(tools)?)
    .bind(now_ms())
    .execute(pool)
    .await?;
    Ok(())
}

fn sync_runtime_tools(server_id: &str, status: &McpServerStatus, tools: Vec<McpTool>) {
    if let Ok(mut state) = runtime_state().lock() {
        if status.phase == McpStatusPhase::Ready {
            state.discovered_tools.insert(server_id.to_string(), tools);
        } else {
            state.discovered_tools.remove(server_id);
        }
    }
}

async fn delete_mcp_server_from_pool(pool: &SqlitePool, id: &str) -> AppResult<()> {
    if !is_mcp_server_id(id) {
        return Err(AppError::InvalidInput("MCP Server ID 无效".to_string()));
    }
    let result = sqlx::query("DELETE FROM mcp_servers WHERE id = ?1")
        .bind(id)
        .execute(pool)
        .await?;
    if result.rows_affected() == 0 {
        return Err(AppError::NotFound("MCP Server 不存在".to_string()));
    }
    if let Ok(mut state) = runtime_state().lock() {
        state.discovered_tools.remove(id);
    }
    evict_pooled_stdio(id).await;
    Ok(())
}

async fn set_mcp_server_enabled_in_pool(
    pool: &SqlitePool,
    id: &str,
    enabled: bool,
) -> AppResult<McpServerConfig> {
    let mut server = get_mcp_server_from_pool(pool, id)
        .await?
        .ok_or_else(|| AppError::NotFound("MCP Server 不存在".to_string()))?;
    server.enabled = enabled;
    server.updated_at = now_ms();
    for tool in &mut server.tools {
        tool.enabled = enabled;
    }
    upsert_mcp_server(pool, &server).await?;
    if enabled && server.status.phase == McpStatusPhase::Ready {
        sync_runtime_tools(&server.id, &server.status, server.tools.clone());
    } else {
        if let Ok(mut state) = runtime_state().lock() {
            state.discovered_tools.remove(&server.id);
        }
        evict_pooled_stdio(&server.id).await;
    }
    Ok(response_from_stored(server))
}

async fn refresh_mcp_server_tools_in_pool(
    pool: &SqlitePool,
    id: &str,
) -> AppResult<McpServerStatus> {
    let server = get_mcp_server_from_pool(pool, id)
        .await?
        .ok_or_else(|| AppError::NotFound("MCP Server 不存在".to_string()))?;
    evict_pooled_stdio(&server.id).await;
    let (status, tools) = test_mcp_server_inner(&server).await;
    update_status_and_tools(pool, &server.id, &status, &tools).await?;
    sync_runtime_tools(&server.id, &status, tools);
    Ok(status)
}

fn sanitize_runtime_part(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut previous_underscore = false;
    for ch in raw.chars() {
        let next = if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            ch
        } else {
            '_'
        };
        if next == '_' && previous_underscore {
            continue;
        }
        previous_underscore = next == '_';
        out.push(next);
    }
    let trimmed = out.trim_matches('_');
    if trimmed.is_empty() {
        "tool".to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn make_mcp_runtime_tool_name(server_id: &str, original_name: &str) -> String {
    format!(
        "mcp__{}__{}",
        sanitize_runtime_part(server_id),
        sanitize_runtime_part(original_name)
    )
}

fn tool_from_value(tool: &Value, server: &StoredMcpServer, discovered_at: i64) -> Option<McpTool> {
    let original_name = tool.get("name").and_then(Value::as_str)?.to_string();
    let input_schema = tool
        .get("inputSchema")
        .cloned()
        .or_else(|| tool.get("input_schema").cloned())
        .unwrap_or_else(|| json!({ "type": "object" }));

    Some(McpTool {
        server_id: server.id.clone(),
        server_name: server.name.clone(),
        runtime_name: make_mcp_runtime_tool_name(&server.id, &original_name),
        description: tool
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        input_schema,
        original_name,
        enabled: server.enabled,
        discovered_at,
    })
}

fn is_sensitive_key(key: &str) -> bool {
    let upper = key.to_ascii_uppercase();
    [
        "KEY",
        "TOKEN",
        "SECRET",
        "PASSWORD",
        "PASS",
        "COOKIE",
        "AUTH",
        "CREDENTIAL",
    ]
    .iter()
    .any(|needle| upper.contains(needle))
}

pub fn redact_mcp_diagnostic(message: &str, env: &HashMap<String, String>) -> String {
    let mut redacted = message.to_string();
    for (key, value) in env {
        if value.trim().is_empty() {
            continue;
        }
        if is_sensitive_key(key) || value.len() >= 8 {
            redacted = redacted.replace(value, "[secret]");
        }
    }
    redacted.chars().take(600).collect()
}

fn redact_server_diagnostic(message: &str, server: &StoredMcpServer) -> String {
    let mut combined = server.env.clone();
    for (k, v) in &server.headers {
        combined.insert(k.clone(), v.clone());
    }
    redact_mcp_diagnostic(message, &combined)
}

fn failed_status(
    server: &StoredMcpServer,
    category: McpErrorCategory,
    message: impl Into<String>,
) -> McpServerStatus {
    McpServerStatus {
        server_id: server.id.clone(),
        phase: McpStatusPhase::Failed,
        server_name: None,
        server_version: None,
        supports_tools: false,
        tool_count: 0,
        last_checked_at: Some(now_ms()),
        error_category: Some(category),
        error_message: Some(redact_server_diagnostic(&message.into(), server)),
    }
}

fn ready_status(server: &StoredMcpServer, outcome: &McpDiscoveryOutcome) -> McpServerStatus {
    McpServerStatus {
        server_id: server.id.clone(),
        phase: McpStatusPhase::Ready,
        server_name: outcome.server_name.clone(),
        server_version: outcome.server_version.clone(),
        supports_tools: outcome.supports_tools,
        tool_count: outcome.tools.len(),
        last_checked_at: Some(now_ms()),
        error_category: None,
        error_message: None,
    }
}

// =========================================================================
// Transports: Persistent Stdio Pool, Streamable HTTP, and Legacy SSE
// =========================================================================

async fn write_json_rpc(stdin: &mut ChildStdin, message: &Value) -> Result<(), String> {
    let mut line = serde_json::to_vec(message).map_err(|err| err.to_string())?;
    line.push(b'\n');
    stdin
        .write_all(&line)
        .await
        .map_err(|err| format!("MCP stdio write failed. {err}"))
}

async fn read_json_rpc_response(
    lines: &mut Lines<BufReader<ChildStdout>>,
    expected_id: i64,
) -> Result<Value, String> {
    while let Some(line) = lines
        .next_line()
        .await
        .map_err(|err| format!("MCP stdio read failed. {err}"))?
    {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let message: Value = serde_json::from_str(trimmed)
            .map_err(|err| format!("MCP returned invalid JSON-RPC. {err}"))?;
        if message.get("id").and_then(Value::as_i64) != Some(expected_id) {
            continue;
        }
        if let Some(error) = message.get("error") {
            return Err(format!("MCP JSON-RPC error: {error}"));
        }
        return Ok(message.get("result").cloned().unwrap_or(Value::Null));
    }
    Err("MCP server closed stdout before responding.".to_string())
}

fn protocol_supports_tools(initialize_result: &Value) -> bool {
    initialize_result
        .pointer("/capabilities/tools")
        .map(|value| !value.is_null())
        .unwrap_or(false)
}

fn server_info(initialize_result: &Value) -> (Option<String>, Option<String>) {
    let info = initialize_result
        .get("serverInfo")
        .or_else(|| initialize_result.get("server_info"));
    let name = info
        .and_then(|value| value.get("name"))
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    let version = info
        .and_then(|value| value.get("version"))
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    (name, version)
}

fn initialize_request_payload(id: i64) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": {
                "name": "claw-client",
                "version": env!("CARGO_PKG_VERSION")
            }
        }
    })
}

fn resolve_stdio_working_directory(configured: Option<&str>) -> Option<std::path::PathBuf> {
    configured
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(std::path::PathBuf::from)
        .or_else(dirs::home_dir)
}

async fn open_pooled_stdio_client(server: &StoredMcpServer) -> Result<PooledStdioClient, String> {
    let mut command = Command::new(&server.command);
    crate::util::configure_no_window_tokio(&mut command);
    command.args(&server.args);
    if let Some(working_directory) =
        resolve_stdio_working_directory(server.working_directory.as_deref())
    {
        if working_directory.is_dir() {
            command.current_dir(working_directory);
        }
    }
    // 为打包后的 .app 注入 Homebrew/nvm/volta/cargo 等完整 PATH（用户显式配置的 server.env 可覆盖）
    command.env("PATH", enriched_path());
    for (key, value) in &server.env {
        command.env(key, value);
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|err| {
            format!("Command could not be started. Check the executable path and arguments. {err}")
        })?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "MCP child stdin is unavailable.".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "MCP child stdout is unavailable.".to_string())?;
    let mut lines = BufReader::new(stdout).lines();

    write_json_rpc(&mut stdin, &initialize_request_payload(1)).await?;
    let initialize_result = read_json_rpc_response(&mut lines, 1).await.map_err(|err| {
        format!(
            "MCP initialization failed. Check whether the command starts an MCP stdio server. {err}"
        )
    })?;

    write_json_rpc(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized",
            "params": {}
        }),
    )
    .await?;

    Ok(PooledStdioClient {
        config_fingerprint: config_fingerprint(server),
        child,
        stdin,
        lines,
        next_id: 2,
        initialize_result,
    })
}

async fn get_or_open_pooled_stdio(
    server: &StoredMcpServer,
) -> Result<Arc<tokio::sync::Mutex<PooledStdioClient>>, String> {
    let fp = config_fingerprint(server);
    let existing = {
        let guard = stdio_pool().lock().await;
        guard.get(&server.id).cloned()
    };

    if let Some(arc_client) = existing {
        let mut client = arc_client.lock().await;
        let still_alive = matches!(client.child.try_wait(), Ok(None));
        if still_alive && client.config_fingerprint == fp {
            drop(client);
            return Ok(arc_client);
        }
        drop(client);
        evict_pooled_stdio(&server.id).await;
    }

    let fresh = open_pooled_stdio_client(server).await?;
    let arc = Arc::new(tokio::sync::Mutex::new(fresh));
    {
        let mut guard = stdio_pool().lock().await;
        guard.insert(server.id.clone(), arc.clone());
    }
    Ok(arc)
}

async fn stdio_rpc_request(
    server: &StoredMcpServer,
    method: &str,
    params: Value,
) -> Result<(Value, Value), String> {
    for attempt in 0..2 {
        let arc_client = get_or_open_pooled_stdio(server).await?;
        let mut client = arc_client.lock().await;
        let req_id = client.next_id;
        client.next_id += 1;

        let send_res = write_json_rpc(
            &mut client.stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "method": method,
                "params": params
            }),
        )
        .await;

        let read_res = match send_res {
            Ok(()) => read_json_rpc_response(&mut client.lines, req_id).await,
            Err(e) => Err(e),
        };

        match read_res {
            Ok(result) => return Ok((client.initialize_result.clone(), result)),
            Err(e) if attempt == 0 => {
                drop(client);
                evict_pooled_stdio(&server.id).await;
                let _ = e;
                continue;
            }
            Err(e) => {
                drop(client);
                evict_pooled_stdio(&server.id).await;
                return Err(e);
            }
        }
    }
    Err("MCP stdio RPC failed after retry.".to_string())
}

fn build_remote_headers(server: &StoredMcpServer, session_id: Option<&str>) -> HeaderMap {
    let mut map = HeaderMap::new();
    map.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    map.insert(
        ACCEPT,
        HeaderValue::from_static("application/json, text/event-stream"),
    );
    if let Some(sid) = session_id {
        if let Ok(val) = HeaderValue::from_str(sid) {
            map.insert(HeaderName::from_static("mcp-session-id"), val);
        }
    }
    for (k, v) in &server.headers {
        if let (Ok(name), Ok(val)) = (
            HeaderName::from_bytes(k.as_bytes()),
            HeaderValue::from_str(v),
        ) {
            map.insert(name, val);
        }
    }
    map
}

fn extract_json_rpc_from_http_body(body: &str, expected_id: i64) -> Result<Value, String> {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return Ok(Value::Null);
    }

    // 1. 直接 JSON-RPC 响应
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        let parsed: Value = serde_json::from_str(trimmed)
            .map_err(|e| format!("MCP HTTP returned invalid JSON: {e}"))?;
        if let Some(arr) = parsed.as_array() {
            for item in arr {
                if item.get("id").and_then(Value::as_i64) == Some(expected_id) {
                    if let Some(err) = item.get("error") {
                        return Err(format!("MCP JSON-RPC error: {err}"));
                    }
                    return Ok(item.get("result").cloned().unwrap_or(Value::Null));
                }
            }
        } else {
            if let Some(err) = parsed.get("error") {
                return Err(format!("MCP JSON-RPC error: {err}"));
            }
            return Ok(parsed.get("result").cloned().unwrap_or(Value::Null));
        }
    }

    // 2. text/event-stream SSE 块解析
    for line in body.lines() {
        let Some(data) = line.strip_prefix("data:").map(str::trim) else {
            continue;
        };
        if data.is_empty() || data == "[DONE]" {
            continue;
        }
        if let Ok(msg) = serde_json::from_str::<Value>(data) {
            if msg.get("id").and_then(Value::as_i64) == Some(expected_id) {
                if let Some(err) = msg.get("error") {
                    return Err(format!("MCP JSON-RPC error: {err}"));
                }
                return Ok(msg.get("result").cloned().unwrap_or(Value::Null));
            }
        }
    }

    Err("MCP HTTP response contained no matching JSON-RPC payload.".to_string())
}

async fn streamable_http_post(
    client: &reqwest::Client,
    server: &StoredMcpServer,
    url: &str,
    session_id: Option<&str>,
    payload: &Value,
    expected_id: Option<i64>,
) -> Result<(Option<String>, Value), String> {
    let resp = client
        .post(url)
        .headers(build_remote_headers(server, session_id))
        .json(payload)
        .send()
        .await
        .map_err(|e| format!("MCP Streamable HTTP request failed: {e}"))?;

    let status = resp.status();
    let new_sid = resp
        .headers()
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
        .map(ToOwned::to_owned);

    let body = resp
        .text()
        .await
        .map_err(|e| format!("MCP Streamable HTTP body read failed: {e}"))?;

    if !status.is_success() {
        return Err(format!(
            "MCP Streamable HTTP error {status}: {}",
            body.chars().take(400).collect::<String>()
        ));
    }

    let Some(id) = expected_id else {
        return Ok((new_sid, Value::Null));
    };

    let result = extract_json_rpc_from_http_body(&body, id)?;
    Ok((new_sid, result))
}

async fn streamable_http_rpc_request(
    server: &StoredMcpServer,
    method: &str,
    params: Value,
) -> Result<(Value, Value), String> {
    let url = server
        .url
        .as_deref()
        .ok_or_else(|| "Missing Streamable HTTP URL.".to_string())?;
    let client = crate::util::apply_configured_proxy(reqwest::Client::builder())
        .timeout(effective_timeout(server))
        .build()
        .map_err(|e| format!("Failed to construct HTTP client: {e}"))?;

    let (session_id, init_result) = streamable_http_post(
        &client,
        server,
        url,
        None,
        &initialize_request_payload(1),
        Some(1),
    )
    .await?;

    let _ = streamable_http_post(
        &client,
        server,
        url,
        session_id.as_deref(),
        &json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized",
            "params": {}
        }),
        None,
    )
    .await;

    let (_, result) = streamable_http_post(
        &client,
        server,
        url,
        session_id.as_deref(),
        &json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": method,
            "params": params
        }),
        Some(2),
    )
    .await?;

    Ok((init_result, result))
}

fn resolve_sse_endpoint(base_url: &str, endpoint_data: &str) -> String {
    let trimmed = endpoint_data.trim();
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        return trimmed.to_string();
    }
    // 解析 base_url 的 origin（scheme://host[:port]）
    if let Some(scheme_end) = base_url.find("://") {
        let after_scheme = &base_url[scheme_end + 3..];
        let origin_len = after_scheme
            .find('/')
            .map(|idx| scheme_end + 3 + idx)
            .unwrap_or(base_url.len());
        let origin = &base_url[..origin_len];
        if trimmed.starts_with('/') {
            return format!("{origin}{trimmed}");
        }
        let base_dir = base_url
            .rsplit_once('/')
            .map(|(prefix, _)| prefix)
            .unwrap_or(origin);
        return format!("{base_dir}/{trimmed}");
    }
    trimmed.to_string()
}

fn parse_sse_block(block: &str) -> (Option<String>, String) {
    let mut event_name = None;
    let mut data_lines = Vec::new();
    for line in block.lines() {
        if let Some(ev) = line.strip_prefix("event:") {
            event_name = Some(ev.trim().to_string());
        } else if let Some(d) = line.strip_prefix("data:") {
            data_lines.push(d.trim_start().to_string());
        }
    }
    (event_name, data_lines.join("\n"))
}

fn next_sse_separator(buffer: &str) -> Option<(usize, usize)> {
    match (buffer.find("\n\n"), buffer.find("\r\n\r\n")) {
        (Some(lf), Some(crlf)) if lf < crlf => Some((lf, 2)),
        (Some(_), Some(crlf)) => Some((crlf, 4)),
        (Some(lf), None) => Some((lf, 2)),
        (None, Some(crlf)) => Some((crlf, 4)),
        (None, None) => None,
    }
}

async fn wait_sse_event(
    resp: &mut reqwest::Response,
    buffer: &mut String,
    decoder: &mut Utf8StreamDecoder,
) -> Result<(Option<String>, String), String> {
    loop {
        if let Some((pos, sep_len)) = next_sse_separator(buffer) {
            let block = buffer[..pos].to_string();
            *buffer = buffer[pos + sep_len..].to_string();
            let parsed = parse_sse_block(&block);
            if !parsed.1.is_empty() || parsed.0.is_some() {
                return Ok(parsed);
            }
        }
        match resp
            .chunk()
            .await
            .map_err(|e| format!("MCP SSE stream read failed: {e}"))?
        {
            Some(chunk) => buffer.push_str(&decoder.push(&chunk)),
            None => {
                buffer.push_str(&decoder.finish());
                if !buffer.trim().is_empty() {
                    let tail = std::mem::take(buffer);
                    let parsed = parse_sse_block(&tail);
                    if !parsed.1.is_empty() || parsed.0.is_some() {
                        return Ok(parsed);
                    }
                }
                return Err("MCP SSE stream closed before response arrived.".to_string());
            }
        }
    }
}

async fn wait_sse_rpc_response(
    resp: &mut reqwest::Response,
    buffer: &mut String,
    decoder: &mut Utf8StreamDecoder,
    expected_id: i64,
) -> Result<Value, String> {
    loop {
        let (_, data) = wait_sse_event(resp, buffer, decoder).await?;
        let trimmed = data.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if msg.get("id").and_then(Value::as_i64) != Some(expected_id) {
            continue;
        }
        if let Some(err) = msg.get("error") {
            return Err(format!("MCP JSON-RPC error: {err}"));
        }
        return Ok(msg.get("result").cloned().unwrap_or(Value::Null));
    }
}

async fn sse_rpc_request(
    server: &StoredMcpServer,
    method: &str,
    params: Value,
) -> Result<(Value, Value), String> {
    let sse_url = server
        .url
        .as_deref()
        .ok_or_else(|| "Missing SSE URL.".to_string())?;
    let client = crate::util::apply_configured_proxy(reqwest::Client::builder())
        .timeout(effective_timeout(server))
        .build()
        .map_err(|e| format!("Failed to construct HTTP client: {e}"))?;

    let mut headers = build_remote_headers(server, None);
    headers.insert(ACCEPT, HeaderValue::from_static("text/event-stream"));
    let mut sse_resp = client
        .get(sse_url)
        .headers(headers)
        .send()
        .await
        .map_err(|e| format!("MCP SSE connect failed: {e}"))?;
    if !sse_resp.status().is_success() {
        return Err(format!("MCP SSE endpoint returned {}", sse_resp.status()));
    }

    let mut buffer = String::new();
    let mut decoder = Utf8StreamDecoder::new();
    let post_url = loop {
        let (ev, data) = wait_sse_event(&mut sse_resp, &mut buffer, &mut decoder).await?;
        if ev.as_deref() == Some("endpoint") && !data.trim().is_empty() {
            break resolve_sse_endpoint(sse_url, &data);
        }
    };

    let post_headers = build_remote_headers(server, None);
    let init_resp = client
        .post(&post_url)
        .headers(post_headers.clone())
        .json(&initialize_request_payload(1))
        .send()
        .await
        .map_err(|e| format!("MCP SSE initialize POST failed: {e}"))?;
    if !init_resp.status().is_success() {
        return Err(format!("MCP SSE initialize returned {}", init_resp.status()));
    }
    let init_result = wait_sse_rpc_response(&mut sse_resp, &mut buffer, &mut decoder, 1).await?;

    let _ = client
        .post(&post_url)
        .headers(post_headers.clone())
        .json(&json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized",
            "params": {}
        }))
        .send()
        .await;

    let call_resp = client
        .post(&post_url)
        .headers(post_headers)
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": method,
            "params": params
        }))
        .send()
        .await
        .map_err(|e| format!("MCP SSE RPC POST failed: {e}"))?;
    if !call_resp.status().is_success() {
        return Err(format!("MCP SSE RPC returned {}", call_resp.status()));
    }

    let result = wait_sse_rpc_response(&mut sse_resp, &mut buffer, &mut decoder, 2).await?;
    Ok((init_result, result))
}

async fn execute_mcp_rpc(
    server: &StoredMcpServer,
    method: &str,
    params: Value,
) -> Result<(Value, Value), String> {
    match server.transport {
        McpTransport::LocalCommand => stdio_rpc_request(server, method, params).await,
        McpTransport::StreamableHttp => streamable_http_rpc_request(server, method, params).await,
        McpTransport::Sse => sse_rpc_request(server, method, params).await,
    }
}

async fn discover_server_tools(server: &StoredMcpServer) -> Result<McpDiscoveryOutcome, String> {
    let (initialize_result, list_result) = match server.transport {
        McpTransport::LocalCommand => {
            let arc_client = get_or_open_pooled_stdio(server).await?;
            let mut client = arc_client.lock().await;
            let init = client.initialize_result.clone();
            if protocol_supports_tools(&init) {
                let req_id = client.next_id;
                client.next_id += 1;
                write_json_rpc(
                    &mut client.stdin,
                    &json!({
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "method": "tools/list",
                        "params": {}
                    }),
                )
                .await?;
                let res = read_json_rpc_response(&mut client.lines, req_id)
                    .await
                    .map_err(|err| format!("MCP tool discovery failed. {err}"))?;
                (init, Some(res))
            } else {
                (init, None)
            }
        }
        McpTransport::StreamableHttp | McpTransport::Sse => {
            let (init, list_res) = execute_mcp_rpc(server, "tools/list", json!({})).await?;
            (init, Some(list_res))
        }
    };

    let supports_tools = protocol_supports_tools(&initialize_result)
        || list_result
            .as_ref()
            .and_then(|v| v.get("tools"))
            .is_some();
    let discovered_at = now_ms();
    let tools = list_result
        .as_ref()
        .and_then(|v| v.get("tools"))
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|tool| tool_from_value(tool, server, discovered_at))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let (server_name, server_version) = server_info(&initialize_result);
    Ok(McpDiscoveryOutcome {
        server_name,
        server_version,
        supports_tools,
        tools,
    })
}

async fn call_server_tool(
    server: &StoredMcpServer,
    original_name: &str,
    arguments: &Value,
) -> Result<Value, String> {
    let (initialize_result, result) = execute_mcp_rpc(
        server,
        "tools/call",
        json!({
            "name": original_name,
            "arguments": arguments
        }),
    )
    .await
    .map_err(|err| format!("MCP tool invocation failed. {err}"))?;

    if !protocol_supports_tools(&initialize_result) && result.is_null() {
        return Err("MCP server does not report tools capability.".to_string());
    }
    Ok(result)
}

fn bounded_tool_result(content: String) -> String {
    let mut chars = content.chars();
    let bounded = chars
        .by_ref()
        .take(MAX_TOOL_RESULT_CHARS)
        .collect::<String>();
    if chars.next().is_some() {
        format!("{bounded}\n\n...(truncated)")
    } else {
        bounded
    }
}

fn normalize_mcp_tool_content(result: &Value) -> (String, &'static str) {
    let mut text_parts = Vec::new();
    if let Some(items) = result.get("content").and_then(Value::as_array) {
        for item in items {
            match item.get("type").and_then(Value::as_str) {
                Some("text") => {
                    if let Some(text) = item.get("text").and_then(Value::as_str) {
                        text_parts.push(text.to_string());
                    }
                }
                Some(kind) => text_parts.push(format!("[Unsupported MCP content type: {kind}]")),
                None => text_parts
                    .push(serde_json::to_string_pretty(item).unwrap_or_else(|_| item.to_string())),
            }
        }
    }
    if !text_parts.is_empty() {
        return (text_parts.join("\n"), "Returned text content");
    }

    let structured = result
        .get("structuredContent")
        .or_else(|| result.get("structured_content"));
    if let Some(value) = structured {
        return (
            serde_json::to_string_pretty(value).unwrap_or_else(|_| value.to_string()),
            "Returned structured content",
        );
    }

    (
        serde_json::to_string_pretty(result).unwrap_or_else(|_| result.to_string()),
        "Returned MCP result",
    )
}

fn normalize_mcp_tool_call_result(input: &McpToolCallInput, result: &Value) -> McpToolCallResult {
    let is_error = result
        .get("isError")
        .or_else(|| result.get("is_error"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let (content, summary) = normalize_mcp_tool_content(result);
    McpToolCallResult {
        tool_use_id: input.tool_use_id.clone(),
        content: bounded_tool_result(content),
        is_error,
        error_category: if is_error {
            Some(McpToolErrorCategory::InvocationFailed)
        } else {
            None
        },
        summary: Some(if is_error {
            "MCP tool returned error".to_string()
        } else {
            summary.to_string()
        }),
    }
}

fn mcp_tool_call_error(
    tool_use_id: &str,
    category: McpToolErrorCategory,
    summary: impl Into<String>,
    content: impl Into<String>,
) -> McpToolCallResult {
    McpToolCallResult {
        tool_use_id: tool_use_id.to_string(),
        content: bounded_tool_result(content.into()),
        is_error: true,
        error_category: Some(category),
        summary: Some(summary.into()),
    }
}

fn server_id_from_runtime_tool_name(runtime_name: &str) -> Option<&str> {
    runtime_name
        .strip_prefix("mcp__")
        .and_then(|rest| rest.split_once("__"))
        .map(|(server_id, _)| server_id)
}

fn resolve_tool_call_target(
    input: &McpToolCallInput,
    servers: Vec<StoredMcpServer>,
) -> Result<(StoredMcpServer, McpTool), McpToolCallResult> {
    for server in &servers {
        let maybe_tool = server
            .tools
            .iter()
            .find(|tool| tool.runtime_name == input.runtime_name)
            .cloned();
        let Some(tool) = maybe_tool else {
            continue;
        };
        if !server.enabled {
            return Err(mcp_tool_call_error(
                &input.tool_use_id,
                McpToolErrorCategory::ServerDisabled,
                "Server disabled",
                "MCP tool failed: server disabled",
            ));
        }
        if server.status.phase != McpStatusPhase::Ready {
            return Err(mcp_tool_call_error(
                &input.tool_use_id,
                McpToolErrorCategory::InvocationFailed,
                "Server not ready",
                "MCP tool failed: server has not completed tool discovery",
            ));
        }
        if !tool.enabled {
            return Err(mcp_tool_call_error(
                &input.tool_use_id,
                McpToolErrorCategory::ServerDisabled,
                "Tool disabled",
                "MCP tool failed: tool is not enabled",
            ));
        }
        return Ok((server.clone(), tool));
    }

    if let Some(server_id) = server_id_from_runtime_tool_name(&input.runtime_name) {
        if !servers.iter().any(|server| server.id == server_id) {
            return Err(mcp_tool_call_error(
                &input.tool_use_id,
                McpToolErrorCategory::ServerDeleted,
                "Server deleted",
                "MCP tool failed: server deleted",
            ));
        }
    }

    Err(mcp_tool_call_error(
        &input.tool_use_id,
        McpToolErrorCategory::UnknownTool,
        "Unknown MCP tool",
        format!(
            "MCP tool failed: unknown runtime tool {}",
            input.runtime_name
        ),
    ))
}

async fn test_mcp_server_inner(server: &StoredMcpServer) -> (McpServerStatus, Vec<McpTool>) {
    let timeout = effective_timeout(server).min(CONNECTION_TEST_TIMEOUT_CAP);
    let result = tokio::time::timeout(timeout, discover_server_tools(server)).await;
    match result {
        Ok(Ok(outcome)) => {
            let status = ready_status(server, &outcome);
            (status, outcome.tools)
        }
        Ok(Err(message)) => {
            let category = if message.contains("started") || message.contains("connect") {
                McpErrorCategory::StartupFailed
            } else if message.contains("discovery") {
                McpErrorCategory::DiscoveryFailed
            } else {
                McpErrorCategory::InitializationFailed
            };
            (failed_status(server, category, message), Vec::new())
        }
        Err(_) => (
            failed_status(
                server,
                McpErrorCategory::Timeout,
                "MCP connection test timed out. Check whether the server starts and responds.",
            ),
            Vec::new(),
        ),
    }
}

// =========================================================================
// Tauri Commands
// =========================================================================

#[tauri::command]
pub async fn list_mcp_servers() -> AppResult<Vec<McpServerConfig>> {
    let pool = db::pool()?;
    list_mcp_servers_from_pool(&pool).await
}

#[tauri::command]
pub async fn create_mcp_server(input: McpServerInput) -> AppResult<McpServerConfig> {
    let pool = db::pool()?;
    let config = config_from_input(input);
    upsert_mcp_server(&pool, &config).await?;
    Ok(response_from_stored(config))
}

#[tauri::command]
pub async fn update_mcp_server(input: McpServerUpdateInput) -> AppResult<McpServerConfig> {
    let pool = db::pool()?;
    let current = get_mcp_server_from_pool(&pool, &input.id)
        .await?
        .ok_or_else(|| AppError::NotFound("MCP Server 不存在".to_string()))?;
    let config = config_from_update_input(input, &current);
    evict_pooled_stdio(&config.id).await;
    upsert_mcp_server(&pool, &config).await?;
    Ok(response_from_stored(config))
}

#[tauri::command]
pub async fn test_mcp_server(id: String) -> AppResult<McpServerStatus> {
    let pool = db::pool()?;
    refresh_mcp_server_tools_in_pool(&pool, &id).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn list_mcp_tools(server_id: Option<String>) -> AppResult<Vec<McpTool>> {
    let pool = db::pool()?;
    list_mcp_tools_from_pool(&pool, server_id.as_deref()).await
}

#[tauri::command]
pub async fn call_mcp_tool(input: McpToolCallInput) -> AppResult<McpToolCallResult> {
    let pool = db::pool()?;
    let servers = list_stored_mcp_servers_from_pool(&pool).await?;
    let (server, tool) = match resolve_tool_call_target(&input, servers) {
        Ok(target) => target,
        Err(result) => return Ok(result),
    };

    let call = tokio::time::timeout(
        effective_timeout(&server),
        call_server_tool(&server, &tool.original_name, &input.arguments),
    )
    .await;

    match call {
        Ok(Ok(result)) => Ok(normalize_mcp_tool_call_result(&input, &result)),
        Ok(Err(message)) => Ok(mcp_tool_call_error(
            &input.tool_use_id,
            McpToolErrorCategory::InvocationFailed,
            "MCP tool invocation failed",
            redact_server_diagnostic(&message, &server),
        )),
        Err(_) => Ok(mcp_tool_call_error(
            &input.tool_use_id,
            McpToolErrorCategory::Timeout,
            "MCP tool timed out",
            "MCP tool failed: invocation timed out",
        )),
    }
}

#[tauri::command]
pub async fn delete_mcp_server(id: String) -> AppResult<()> {
    let pool = db::pool()?;
    delete_mcp_server_from_pool(&pool, &id).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn set_mcp_server_enabled(id: String, enabled: bool) -> AppResult<McpServerConfig> {
    let pool = db::pool()?;
    set_mcp_server_enabled_in_pool(&pool, &id, enabled).await
}

#[tauri::command]
pub async fn refresh_mcp_server_tools(id: String) -> AppResult<McpServerStatus> {
    let pool = db::pool()?;
    refresh_mcp_server_tools_in_pool(&pool, &id).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn list_mcp_resources(server_id: String) -> AppResult<Vec<McpResource>> {
    let pool = db::pool()?;
    let server = get_mcp_server_from_pool(&pool, &server_id)
        .await?
        .ok_or_else(|| AppError::NotFound("MCP Server 不存在".to_string()))?;

    let (_, res) = tokio::time::timeout(
        effective_timeout(&server),
        execute_mcp_rpc(&server, "resources/list", json!({})),
    )
    .await
    .map_err(|_| AppError::Other("MCP resources/list timed out".into()))?
    .map_err(|e| AppError::Other(redact_server_diagnostic(&e, &server)))?;

    let resources = res
        .get("resources")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let uri = item.get("uri").and_then(Value::as_str)?.to_string();
                    let name = item
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or(&uri)
                        .to_string();
                    Some(McpResource {
                        server_id: server.id.clone(),
                        server_name: server.name.clone(),
                        uri,
                        name,
                        description: item
                            .get("description")
                            .and_then(Value::as_str)
                            .map(ToOwned::to_owned),
                        mime_type: item
                            .get("mimeType")
                            .or_else(|| item.get("mime_type"))
                            .and_then(Value::as_str)
                            .map(ToOwned::to_owned),
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    Ok(resources)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn read_mcp_resource(server_id: String, uri: String) -> AppResult<McpResourceContent> {
    let pool = db::pool()?;
    let server = get_mcp_server_from_pool(&pool, &server_id)
        .await?
        .ok_or_else(|| AppError::NotFound("MCP Server 不存在".to_string()))?;

    let (_, res) = tokio::time::timeout(
        effective_timeout(&server),
        execute_mcp_rpc(&server, "resources/read", json!({ "uri": uri })),
    )
    .await
    .map_err(|_| AppError::Other("MCP resources/read timed out".into()))?
    .map_err(|e| AppError::Other(redact_server_diagnostic(&e, &server)))?;

    let mut mime_type: Option<String> = None;
    let mut parts = Vec::new();
    if let Some(contents) = res.get("contents").and_then(Value::as_array) {
        for item in contents {
            if mime_type.is_none() {
                mime_type = item
                    .get("mimeType")
                    .or_else(|| item.get("mime_type"))
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned);
            }
            if let Some(t) = item.get("text").and_then(Value::as_str) {
                parts.push(t.to_string());
            } else if let Some(b) = item.get("blob").and_then(Value::as_str) {
                parts.push(format!("[binary base64 resource, {} bytes]", b.len()));
            }
        }
    }

    Ok(McpResourceContent {
        uri,
        mime_type,
        text: bounded_tool_result(parts.join("\n")),
    })
}

#[tauri::command(rename_all = "camelCase")]
pub async fn list_mcp_prompts(server_id: String) -> AppResult<Vec<McpPrompt>> {
    let pool = db::pool()?;
    let server = get_mcp_server_from_pool(&pool, &server_id)
        .await?
        .ok_or_else(|| AppError::NotFound("MCP Server 不存在".to_string()))?;

    let (_, res) = tokio::time::timeout(
        effective_timeout(&server),
        execute_mcp_rpc(&server, "prompts/list", json!({})),
    )
    .await
    .map_err(|_| AppError::Other("MCP prompts/list timed out".into()))?
    .map_err(|e| AppError::Other(redact_server_diagnostic(&e, &server)))?;

    let prompts = res
        .get("prompts")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let name = item.get("name").and_then(Value::as_str)?.to_string();
                    let arguments = item
                        .get("arguments")
                        .and_then(Value::as_array)
                        .map(|args| {
                            args.iter()
                                .filter_map(|arg| {
                                    Some(McpPromptArgument {
                                        name: arg.get("name").and_then(Value::as_str)?.to_string(),
                                        description: arg
                                            .get("description")
                                            .and_then(Value::as_str)
                                            .map(ToOwned::to_owned),
                                        required: arg
                                            .get("required")
                                            .and_then(Value::as_bool)
                                            .unwrap_or(false),
                                    })
                                })
                                .collect::<Vec<_>>()
                        })
                        .unwrap_or_default();
                    Some(McpPrompt {
                        server_id: server.id.clone(),
                        server_name: server.name.clone(),
                        name,
                        description: item
                            .get("description")
                            .and_then(Value::as_str)
                            .map(ToOwned::to_owned),
                        arguments,
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    Ok(prompts)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn get_mcp_prompt(
    server_id: String,
    name: String,
    arguments: Option<HashMap<String, String>>,
) -> AppResult<String> {
    let pool = db::pool()?;
    let server = get_mcp_server_from_pool(&pool, &server_id)
        .await?
        .ok_or_else(|| AppError::NotFound("MCP Server 不存在".to_string()))?;

    let (_, res) = tokio::time::timeout(
        effective_timeout(&server),
        execute_mcp_rpc(
            &server,
            "prompts/get",
            json!({
                "name": name,
                "arguments": arguments.unwrap_or_default()
            }),
        ),
    )
    .await
    .map_err(|_| AppError::Other("MCP prompts/get timed out".into()))?
    .map_err(|e| AppError::Other(redact_server_diagnostic(&e, &server)))?;

    let mut sections = Vec::new();
    if let Some(messages) = res.get("messages").and_then(Value::as_array) {
        for msg in messages {
            let role = msg.get("role").and_then(Value::as_str).unwrap_or("user");
            if let Some(content) = msg.get("content") {
                if let Some(text) = content.get("text").and_then(Value::as_str) {
                    sections.push(format!("[{role}]\n{text}"));
                } else if let Some(s) = content.as_str() {
                    sections.push(format!("[{role}]\n{s}"));
                }
            }
        }
    }

    if sections.is_empty() {
        Ok(serde_json::to_string_pretty(&res).unwrap_or_default())
    } else {
        Ok(sections.join("\n\n"))
    }
}

pub fn builtin_mcp_catalog() -> Vec<McpCatalogEntry> {
    vec![
        McpCatalogEntry {
            id: "catalog_filesystem".to_string(),
            name: "Filesystem".to_string(),
            description: "官方本地文件系统 MCP，提供受控目录读写、目录树与元数据查询。".to_string(),
            category: "local".to_string(),
            transport: McpTransport::LocalCommand,
            command: Some("npx".to_string()),
            args: Some(vec![
                "-y".to_string(),
                "@modelcontextprotocol/server-filesystem".to_string(),
                ".".to_string(),
            ]),
            url: None,
            env_hints: vec![],
        },
        McpCatalogEntry {
            id: "catalog_github".to_string(),
            name: "GitHub".to_string(),
            description: "操作 GitHub 仓库、Issue、PR、代码检索与 Commit 历史。".to_string(),
            category: "dev".to_string(),
            transport: McpTransport::LocalCommand,
            command: Some("npx".to_string()),
            args: Some(vec![
                "-y".to_string(),
                "@modelcontextprotocol/server-github".to_string(),
            ]),
            url: None,
            env_hints: vec!["GITHUB_PERSONAL_ACCESS_TOKEN".to_string()],
        },
        McpCatalogEntry {
            id: "catalog_playwright".to_string(),
            name: "Playwright Browser".to_string(),
            description: "自动化浏览器控制、页面抓取、表单交互与可视化截图验证。".to_string(),
            category: "browser".to_string(),
            transport: McpTransport::LocalCommand,
            command: Some("npx".to_string()),
            args: Some(vec![
                "-y".to_string(),
                "@playwright/mcp@latest".to_string(),
            ]),
            url: None,
            env_hints: vec![],
        },
        McpCatalogEntry {
            id: "catalog_context7".to_string(),
            name: "Context7 Docs".to_string(),
            description: "远程 Streamable HTTP 实时查询最新开源框架与 SDK 官方文档。".to_string(),
            category: "docs".to_string(),
            transport: McpTransport::StreamableHttp,
            command: None,
            args: None,
            url: Some("https://mcp.context7.com/mcp".to_string()),
            env_hints: vec!["CONTEXT7_API_KEY".to_string()],
        },
        McpCatalogEntry {
            id: "catalog_fetch".to_string(),
            name: "Fetch Web".to_string(),
            description: "官方 Fetch MCP Server，抓取网页并自动转换为 Markdown。".to_string(),
            category: "web".to_string(),
            transport: McpTransport::LocalCommand,
            command: Some("uvx".to_string()),
            args: Some(vec!["mcp-server-fetch".to_string()]),
            url: None,
            env_hints: vec![],
        },
        McpCatalogEntry {
            id: "catalog_postgres".to_string(),
            name: "PostgreSQL".to_string(),
            description: "只读检查 PostgreSQL Schema 并执行数据分析 SQL 查询。".to_string(),
            category: "database".to_string(),
            transport: McpTransport::LocalCommand,
            command: Some("npx".to_string()),
            args: Some(vec![
                "-y".to_string(),
                "@modelcontextprotocol/server-postgres".to_string(),
                "postgresql://localhost/mydb".to_string(),
            ]),
            url: None,
            env_hints: vec![],
        },
        McpCatalogEntry {
            id: "catalog_sqlite".to_string(),
            name: "SQLite".to_string(),
            description: "本地 SQLite 数据库查询、表结构分析与洞察记录。".to_string(),
            category: "database".to_string(),
            transport: McpTransport::LocalCommand,
            command: Some("uvx".to_string()),
            args: Some(vec![
                "mcp-server-sqlite".to_string(),
                "--db-path".to_string(),
                "./data.db".to_string(),
            ]),
            url: None,
            env_hints: vec![],
        },
        McpCatalogEntry {
            id: "catalog_memory".to_string(),
            name: "Knowledge Graph Memory".to_string(),
            description: "基于实体关系图谱的持久化记忆 MCP Server。".to_string(),
            category: "knowledge".to_string(),
            transport: McpTransport::LocalCommand,
            command: Some("npx".to_string()),
            args: Some(vec![
                "-y".to_string(),
                "@modelcontextprotocol/server-memory".to_string(),
            ]),
            url: None,
            env_hints: vec![],
        },
    ]
}

#[tauri::command]
pub async fn get_mcp_catalog() -> AppResult<Vec<McpCatalogEntry>> {
    Ok(builtin_mcp_catalog())
}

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
        sqlx::query(
            "CREATE TABLE mcp_servers (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              transport TEXT NOT NULL,
              config TEXT NOT NULL,
              enabled INTEGER NOT NULL DEFAULT 1,
              created_at INTEGER NOT NULL,
              updated_at INTEGER NOT NULL,
              last_status TEXT,
              tools TEXT
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool
    }

    fn valid_input() -> McpServerInput {
        McpServerInput {
            id: Some("mcp_test".to_string()),
            name: "Filesystem".to_string(),
            transport: McpTransport::LocalCommand,
            command: "node".to_string(),
            args: vec!["server.js".to_string()],
            working_directory: Some(" /tmp ".to_string()),
            env: HashMap::from([("API_TOKEN".to_string(), "super-secret-token".to_string())]),
            url: None,
            headers: HashMap::new(),
            timeout_secs: None,
            enabled: true,
        }
    }

    #[tokio::test]
    async fn create_list_update_mcp_server_round_trip() {
        let pool = test_pool().await;
        let config = config_from_input(valid_input());

        upsert_mcp_server(&pool, &config).await.unwrap();
        let listed = list_mcp_servers_from_pool(&pool).await.unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, "mcp_test");
        assert_eq!(listed[0].name, "Filesystem");
        assert_eq!(listed[0].args, vec!["server.js"]);
        assert_eq!(listed[0].working_directory.as_deref(), Some("/tmp"));
        assert_eq!(listed[0].env_keys, vec!["API_TOKEN"]);
        assert_eq!(listed[0].status.phase, McpStatusPhase::NotTested);

        let updated = config_from_update_input(
            McpServerUpdateInput {
                id: "mcp_test".to_string(),
                name: "Updated".to_string(),
                transport: McpTransport::LocalCommand,
                command: "npx".to_string(),
                args: vec![" -y ".to_string(), "server".to_string()],
                working_directory: None,
                env: HashMap::new(),
                url: None,
                headers: HashMap::new(),
                timeout_secs: Some(45),
                enabled: false,
            },
            &config,
        );
        upsert_mcp_server(&pool, &updated).await.unwrap();

        let saved = get_mcp_server_from_pool(&pool, "mcp_test")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(saved.name, "Updated");
        assert_eq!(saved.command, "npx");
        assert_eq!(saved.args, vec!["-y", "server"]);
        assert_eq!(saved.timeout_secs, Some(45));
        assert!(!saved.enabled);
        assert_eq!(saved.status.phase, McpStatusPhase::NotTested);
    }

    #[test]
    fn update_env_preserves_overwrites_and_removes_keys() {
        let current = config_from_input(McpServerInput {
            env: HashMap::from([
                ("API_TOKEN".to_string(), "old-secret".to_string()),
                ("DEBUG".to_string(), "true".to_string()),
            ]),
            ..valid_input()
        });

        let updated = config_from_update_input(
            McpServerUpdateInput {
                id: current.id.clone(),
                name: current.name.clone(),
                transport: current.transport,
                command: current.command.clone(),
                args: current.args.clone(),
                working_directory: current.working_directory.clone(),
                env: HashMap::from([
                    ("API_TOKEN".to_string(), "".to_string()),
                    ("NEW_TOKEN".to_string(), "new-secret".to_string()),
                ]),
                url: None,
                headers: HashMap::new(),
                timeout_secs: None,
                enabled: current.enabled,
            },
            &current,
        );

        assert_eq!(
            updated.env.get("API_TOKEN").map(String::as_str),
            Some("old-secret")
        );
        assert_eq!(
            updated.env.get("NEW_TOKEN").map(String::as_str),
            Some("new-secret")
        );
        assert!(!updated.env.contains_key("DEBUG"));
    }

    #[test]
    fn validate_rejects_remote_transport_and_empty_fields() {
        let mut config = config_from_input(valid_input());
        config.name.clear();
        assert!(validate_server(&config).is_err());

        let mut config = config_from_input(valid_input());
        config.command.clear();
        assert!(validate_server(&config).is_err());

        // Remote transport without valid URL is rejected; with https URL is accepted
        let mut remote = config_from_input(McpServerInput {
            id: Some("mcp_remote".to_string()),
            name: "Context7".to_string(),
            transport: McpTransport::StreamableHttp,
            command: String::new(),
            args: vec![],
            working_directory: None,
            env: HashMap::new(),
            url: None,
            headers: HashMap::from([("Authorization".to_string(), "Bearer tok".to_string())]),
            timeout_secs: Some(30),
            enabled: true,
        });
        assert!(validate_server(&remote).is_err());
        remote.url = Some("https://mcp.context7.com/mcp".to_string());
        assert!(validate_server(&remote).is_ok());
    }

    #[test]
    fn redacts_sensitive_env_values_from_diagnostics() {
        let env = HashMap::from([
            ("API_TOKEN".to_string(), "secret-123456789".to_string()),
            ("NORMAL".to_string(), "visible".to_string()),
        ]);
        let redacted =
            redact_mcp_diagnostic("failed with secret-123456789 and visible details", &env);
        assert!(!redacted.contains("secret-123456789"));
        assert!(redacted.contains("[secret]"));
        assert!(redacted.contains("visible details"));
    }

    #[test]
    fn creates_collision_safe_runtime_tool_name() {
        assert_eq!(
            make_mcp_runtime_tool_name("mcp_abc", "read file"),
            "mcp__mcp_abc__read_file"
        );
    }

    #[tokio::test]
    async fn connection_test_maps_invalid_command_to_failed_status() {
        let mut server = config_from_input(valid_input());
        server.command = "definitely-not-a-real-mcp-command-12345".to_string();

        let (status, tools) = test_mcp_server_inner(&server).await;

        assert_eq!(status.phase, McpStatusPhase::Failed);
        assert_eq!(status.error_category, Some(McpErrorCategory::StartupFailed));
        assert_eq!(status.tool_count, 0);
        assert!(tools.is_empty());
    }

    fn sample_tool(server: &StoredMcpServer, original_name: &str) -> McpTool {
        McpTool {
            server_id: server.id.clone(),
            server_name: server.name.clone(),
            original_name: original_name.to_string(),
            runtime_name: make_mcp_runtime_tool_name(&server.id, original_name),
            description: "Sample tool".to_string(),
            input_schema: json!({ "type": "object" }),
            enabled: server.enabled,
            discovered_at: 1,
        }
    }

    fn mark_ready(server: &mut StoredMcpServer) {
        server.status = McpServerStatus {
            server_id: server.id.clone(),
            phase: McpStatusPhase::Ready,
            server_name: Some(server.name.clone()),
            server_version: Some("1.0.0".to_string()),
            supports_tools: true,
            tool_count: server.tools.len(),
            last_checked_at: Some(1),
            error_category: None,
            error_message: None,
        };
    }

    #[tokio::test]
    async fn list_mcp_tools_filters_disabled_and_not_ready_servers() {
        let pool = test_pool().await;

        let mut enabled = config_from_input(valid_input());
        enabled.id = "mcp_enabled".to_string();
        enabled.tools = vec![sample_tool(&enabled, "read_file")];
        mark_ready(&mut enabled);
        upsert_mcp_server(&pool, &enabled).await.unwrap();

        let mut disabled = config_from_input(valid_input());
        disabled.id = "mcp_disabled".to_string();
        disabled.enabled = false;
        disabled.tools = vec![sample_tool(&disabled, "secret_tool")];
        mark_ready(&mut disabled);
        upsert_mcp_server(&pool, &disabled).await.unwrap();

        let mut not_ready = config_from_input(valid_input());
        not_ready.id = "mcp_not_ready".to_string();
        not_ready.tools = vec![sample_tool(&not_ready, "stale_tool")];
        upsert_mcp_server(&pool, &not_ready).await.unwrap();

        let tools = list_mcp_tools_from_pool(&pool, None).await.unwrap();
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].runtime_name, "mcp__mcp_enabled__read_file");

        let disabled_tools = list_mcp_tools_from_pool(&pool, Some("mcp_disabled"))
            .await
            .unwrap();
        assert!(disabled_tools.is_empty());
    }

    #[test]
    fn normalizes_mcp_tool_call_success_and_error_results() {
        let input = McpToolCallInput {
            runtime_name: "mcp__mcp_enabled__ping".to_string(),
            arguments: json!({ "name": "claw" }),
            tool_use_id: "toolu_1".to_string(),
        };

        let success = normalize_mcp_tool_call_result(
            &input,
            &json!({
                "content": [{ "type": "text", "text": "pong" }],
                "isError": false
            }),
        );
        assert_eq!(success.tool_use_id, "toolu_1");
        assert_eq!(success.content, "pong");
        assert!(!success.is_error);

        let structured = normalize_mcp_tool_call_result(
            &input,
            &json!({
                "structuredContent": { "ok": true, "count": 2 }
            }),
        );
        assert!(structured.content.contains("\"ok\": true"));
        assert!(!structured.is_error);

        let error = normalize_mcp_tool_call_result(
            &input,
            &json!({
                "content": [{ "type": "text", "text": "tool failed" }],
                "isError": true
            }),
        );
        assert!(error.is_error);
        assert_eq!(error.summary.as_deref(), Some("MCP tool returned error"));
    }

    #[tokio::test]
    async fn delete_mcp_server_removes_config_and_runtime_tools() {
        let pool = test_pool().await;
        let mut server = config_from_input(valid_input());
        server.id = "mcp_delete".to_string();
        server.tools = vec![sample_tool(&server, "read_file")];
        mark_ready(&mut server);
        upsert_mcp_server(&pool, &server).await.unwrap();
        runtime_state()
            .lock()
            .unwrap()
            .discovered_tools
            .insert(server.id.clone(), server.tools.clone());

        delete_mcp_server_from_pool(&pool, &server.id)
            .await
            .unwrap();

        assert!(get_mcp_server_from_pool(&pool, &server.id)
            .await
            .unwrap()
            .is_none());
        assert!(!runtime_state()
            .lock()
            .unwrap()
            .discovered_tools
            .contains_key(&server.id));
    }

    #[tokio::test]
    async fn set_mcp_server_enabled_preserves_config_and_filters_tools() {
        let pool = test_pool().await;
        let mut server = config_from_input(valid_input());
        server.id = "mcp_toggle".to_string();
        server.tools = vec![sample_tool(&server, "read_file")];
        mark_ready(&mut server);
        upsert_mcp_server(&pool, &server).await.unwrap();

        let disabled = set_mcp_server_enabled_in_pool(&pool, &server.id, false)
            .await
            .unwrap();
        assert!(!disabled.enabled);
        assert_eq!(disabled.env_keys, vec!["API_TOKEN"]);
        assert!(disabled.tools.iter().all(|tool| !tool.enabled));
        assert!(list_mcp_tools_from_pool(&pool, None)
            .await
            .unwrap()
            .is_empty());

        let enabled = set_mcp_server_enabled_in_pool(&pool, &server.id, true)
            .await
            .unwrap();
        assert!(enabled.enabled);
        assert!(enabled.tools.iter().all(|tool| tool.enabled));
        assert_eq!(
            list_mcp_tools_from_pool(&pool, None).await.unwrap().len(),
            1
        );
    }

    #[test]
    fn tool_call_timeout_result_has_structured_category() {
        let result = mcp_tool_call_error(
            "toolu_timeout",
            McpToolErrorCategory::Timeout,
            "MCP tool timed out",
            "MCP tool failed: invocation timed out",
        );

        assert!(result.is_error);
        assert_eq!(result.error_category, Some(McpToolErrorCategory::Timeout));
        assert_eq!(result.summary.as_deref(), Some("MCP tool timed out"));
    }

    #[test]
    fn tool_call_diagnostic_redacts_env_secret_values() {
        let env = HashMap::from([("API_TOKEN".to_string(), "very-secret-token".to_string())]);
        let content =
            redact_mcp_diagnostic("stderr: very-secret-token failed while invoking tool", &env);
        let result = mcp_tool_call_error(
            "toolu_secret",
            McpToolErrorCategory::InvocationFailed,
            "MCP tool invocation failed",
            content,
        );

        assert!(!result.content.contains("very-secret-token"));
        assert!(result.content.contains("[secret]"));
        assert_eq!(
            result.error_category,
            Some(McpToolErrorCategory::InvocationFailed)
        );
    }

    #[test]
    fn catalog_contains_eight_curated_entries() {
        let entries = builtin_mcp_catalog();
        assert_eq!(entries.len(), 8);
        assert!(entries
            .iter()
            .any(|e| e.transport == McpTransport::StreamableHttp));
        assert!(entries
            .iter()
            .any(|e| e.transport == McpTransport::LocalCommand));
    }
}
