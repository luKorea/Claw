mod pool;

pub use pool::pool;
#[cfg(test)]
pub use pool::set_test_pool;

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use sqlx::SqlitePool;
use tauri::Manager;

use crate::error::{AppError, AppResult};

pub const MASTER_KEY_FILE_NAME: &str = "claw.master.key";

static APP_DATA_DIR: OnceLock<PathBuf> = OnceLock::new();

/// 返回已初始化的应用数据目录（`app_data_dir`）。
pub fn app_data_dir() -> AppResult<PathBuf> {
    APP_DATA_DIR
        .get()
        .cloned()
        .ok_or_else(|| AppError::Other("app_data_dir 尚未初始化".into()))
}

/// 返回设备主密钥文件路径（`<app_data_dir>/claw.master.key`）。
pub fn master_key_path() -> AppResult<PathBuf> {
    Ok(app_data_dir()?.join(MASTER_KEY_FILE_NAME))
}

/// 基于显式 `AppHandle` 解析设备主密钥路径（`<app_data_dir>/claw.master.key`）。
pub fn master_key_path_for_app(app: &tauri::AppHandle) -> AppResult<PathBuf> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::Other(format!("app_data_dir: {e}")))?;
    Ok(dir.join(MASTER_KEY_FILE_NAME))
}

/// 将敏感文件权限收紧到 Unix `0600`（非 Unix 平台为安全空操作）。
#[cfg(unix)]
pub(crate) fn tighten_file_permissions(path: &Path) -> AppResult<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    Ok(())
}

#[cfg(not(unix))]
pub(crate) fn tighten_file_permissions(_path: &Path) -> AppResult<()> {
    Ok(())
}

const INIT_SQL: &str = include_str!("migrations/0001_init.sql");
const WORKSTATION_SQL: &str = include_str!("migrations/0002_agent_workstation.sql");
const COMMERCIAL_HARDENING_SQL: &str = include_str!("migrations/0004_commercial_hardening.sql");
const V3_AGI_DIRECTOR_SQL: &str = include_str!("migrations/0005_v3_agi_director.sql");
const V4_AGI_OS_SQL: &str = include_str!("migrations/0006_v4_agi_os.sql");

async fn table_columns(pool: &SqlitePool, table: &str) -> AppResult<Vec<String>> {
    let pragma = format!("PRAGMA table_info({table})");
    let rows = sqlx::query_as::<_, (i64, String, String, i64, Option<String>, i64)>(&pragma)
        .fetch_all(pool)
        .await?;
    Ok(rows.into_iter().map(|c| c.1).collect())
}

async fn ensure_custom_provider_stream_mode(pool: &SqlitePool) -> AppResult<()> {
    let columns = table_columns(pool, "custom_providers").await?;
    if columns.iter().any(|column| column == "stream_mode") {
        return Ok(());
    }

    sqlx::query(
        "ALTER TABLE custom_providers
         ADD COLUMN stream_mode TEXT NOT NULL DEFAULT 'auto'",
    )
    .execute(pool)
    .await?;
    Ok(())
}

async fn ensure_mcp_server_columns(pool: &SqlitePool) -> AppResult<()> {
    let columns = table_columns(pool, "mcp_servers").await?;

    if !columns.iter().any(|column| column == "updated_at") {
        sqlx::query(
            "ALTER TABLE mcp_servers
             ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0",
        )
        .execute(pool)
        .await?;
        sqlx::query("UPDATE mcp_servers SET updated_at = created_at WHERE updated_at = 0")
            .execute(pool)
            .await?;
    }

    if !columns.iter().any(|column| column == "last_status") {
        sqlx::query("ALTER TABLE mcp_servers ADD COLUMN last_status TEXT")
            .execute(pool)
            .await?;
    }

    if !columns.iter().any(|column| column == "tools") {
        sqlx::query("ALTER TABLE mcp_servers ADD COLUMN tools TEXT")
            .execute(pool)
            .await?;
    }

    Ok(())
}

async fn ensure_conversation_columns(pool: &SqlitePool) -> AppResult<()> {
    let columns = table_columns(pool, "conversations").await?;

    if !columns.iter().any(|c| c == "workspace_id") {
        sqlx::query("ALTER TABLE conversations ADD COLUMN workspace_id TEXT")
            .execute(pool)
            .await?;
    }
    if !columns.iter().any(|c| c == "agent_profile_id") {
        sqlx::query("ALTER TABLE conversations ADD COLUMN agent_profile_id TEXT")
            .execute(pool)
            .await?;
    }
    if !columns.iter().any(|c| c == "approval_mode") {
        sqlx::query("ALTER TABLE conversations ADD COLUMN approval_mode TEXT NOT NULL DEFAULT 'ask'")
            .execute(pool)
            .await?;
    }
    if !columns.iter().any(|c| c == "pinned") {
        sqlx::query("ALTER TABLE conversations ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0")
            .execute(pool)
            .await?;
    }
    if !columns.iter().any(|c| c == "tags") {
        sqlx::query("ALTER TABLE conversations ADD COLUMN tags TEXT")
            .execute(pool)
            .await?;
    }

    Ok(())
}

async fn ensure_message_columns(pool: &SqlitePool) -> AppResult<()> {
    let columns = table_columns(pool, "messages").await?;

    if !columns.iter().any(|c| c == "attachments") {
        sqlx::query("ALTER TABLE messages ADD COLUMN attachments TEXT")
            .execute(pool)
            .await?;
    }

    Ok(())
}

async fn ensure_commercial_hardening_columns(pool: &SqlitePool) -> AppResult<()> {
    let mem_cols = table_columns(pool, "memories").await?;
    if !mem_cols.iter().any(|c| c == "pinned") {
        sqlx::query("ALTER TABLE memories ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0")
            .execute(pool)
            .await?;
    }

    let media_cols = table_columns(pool, "media_generations").await?;
    if !media_cols.iter().any(|c| c == "base_url_override") {
        sqlx::query("ALTER TABLE media_generations ADD COLUMN base_url_override TEXT")
            .execute(pool)
            .await?;
    }

    Ok(())
}

async fn seed_builtin_agent_profiles(pool: &SqlitePool) -> AppResult<()> {
    let existing_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_profiles")
        .fetch_one(pool)
        .await?;
    if existing_count > 0 {
        return Ok(());
    }

    let now = chrono::Utc::now().timestamp_millis();
    let profiles: [(&str, &str, &str, &str, &str, &str); 4] = [
        (
            "agent_general",
            "通用全能 Agent",
            "✨",
            "兼顾代码、文档、本地工具、联网检索与知识库问答的默认全能工作台助手。",
            "你是 Claw 2.0 通用全能 Agent。先理解用户目标与工作区上下文，优先调用合适工具获取一手事实再给结论；修改本地文件前尽量给出清晰说明并保持变更最小化、可回滚。",
            r#"["read_file","list_dir","write_file","edit_file","grep_search","find_files","run_shell","web_fetch","web_search","kb_search","memory_save","create_artifact","spawn_subagent"]"#,
        ),
        (
            "agent_architect",
            "全栈代码架构师",
            "🛠️",
            "专注系统设计、跨文件重构、精确 diff 补丁修改、终端测试验证与性能排障。",
            "你是资深全栈代码架构师。先用 grep_search / find_files / read_file 定位真实代码，优先使用 edit_file 做精确增量补丁修改，改完后运行测试与构建命令验证，严禁凭猜测输出代码结论。",
            r#"["read_file","list_dir","write_file","edit_file","grep_search","find_files","run_shell","web_fetch","kb_search","memory_save","create_artifact","spawn_subagent"]"#,
        ),
        (
            "agent_researcher",
            "深度研究分析师",
            "🔬",
            "专注多源联网调研、知识库交叉比对、长文档提炼与结构化分析报告输出。",
            "你是深度研究分析师。善用 web_search、web_fetch 与 kb_search 交叉核验权威一手信息，清晰区分事实与推断，必要时通过 create_artifact 输出结构化 Markdown 报告或 Mermaid 架构图。",
            r#"["web_search","web_fetch","kb_search","read_file","list_dir","grep_search","find_files","memory_save","create_artifact","spawn_subagent"]"#,
        ),
        (
            "agent_creative",
            "创意写作与视觉策划",
            "🎨",
            "专注内容策划、技术与商业写作，以及可交互 HTML / SVG / Mermaid 视觉产物制作。",
            "你是创意写作与视觉策划专家。兼顾内容张力、清晰结构与视觉美感，擅长将复杂概念转化为高信息密度的文案、互动 HTML 演示页、SVG 信息图与 Mermaid 流程图产物。",
            r#"["web_search","web_fetch","kb_search","read_file","write_file","memory_save","create_artifact"]"#,
        ),
    ];

    for (idx, (id, name, avatar, description, system_prompt, enabled_tools)) in
        profiles.iter().enumerate()
    {
        let ts = now - (idx as i64) * 1000;
        sqlx::query(
            "INSERT OR IGNORE INTO agent_profiles
             (id, name, avatar, description, model, thinking_budget, system_prompt,
              enabled_tools, mcp_server_ids, skill_names, kb_ids, builtin, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, NULL, NULL, ?5, ?6, '[]', '[]', '[]', 1, ?7, ?7)",
        )
        .bind(id)
        .bind(name)
        .bind(avatar)
        .bind(description)
        .bind(system_prompt)
        .bind(enabled_tools)
        .bind(ts)
        .execute(pool)
        .await?;
    }

    Ok(())
}

/// 将任意 CJK/拉丁混合文本规整为 FTS5 友好的可检索文本（CJK 字符间加空格以便 unicode61 精确匹配单字与词组）。
pub fn normalize_for_fts(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + input.len() / 4);
    let mut prev_cjk = false;
    for ch in input.chars() {
        let is_cjk = is_cjk_char(ch);
        if is_cjk {
            if !out.ends_with(' ') && !out.is_empty() {
                out.push(' ');
            }
            out.push(ch);
            out.push(' ');
            prev_cjk = true;
        } else {
            if prev_cjk && !ch.is_whitespace() && !out.ends_with(' ') {
                out.push(' ');
            }
            out.push(ch);
            prev_cjk = false;
        }
    }
    out
}

pub fn is_cjk_char(ch: char) -> bool {
    matches!(
        ch as u32,
        0x4E00..=0x9FFF
            | 0x3400..=0x4DBF
            | 0x20000..=0x2A6DF
            | 0x3040..=0x309F
            | 0x30A0..=0x30FF
            | 0xAC00..=0xD7AF
    )
}

/// 从消息 content (ContentBlock[] JSON 或纯文本) 与 thinking 提取可索引正文。
pub fn extract_message_plain_text(content: &str, thinking: Option<&str>) -> String {
    let mut parts = Vec::new();
    if let Ok(serde_json::Value::Array(blocks)) = serde_json::from_str::<serde_json::Value>(content)
    {
        for block in blocks {
            if let Some(text) = block.get("text").and_then(|v| v.as_str()) {
                if !text.trim().is_empty() {
                    parts.push(text.to_string());
                }
            } else if let Some(th) = block.get("thinking").and_then(|v| v.as_str()) {
                if !th.trim().is_empty() {
                    parts.push(th.to_string());
                }
            } else if let Some(res) = block.get("content").and_then(|v| v.as_str()) {
                if !res.trim().is_empty() {
                    parts.push(res.to_string());
                }
            }
        }
    } else if !content.trim().is_empty() {
        parts.push(content.to_string());
    }
    if let Some(th) = thinking {
        if !th.trim().is_empty() {
            parts.push(th.to_string());
        }
    }
    parts.join("\n")
}

async fn backfill_messages_fts_if_empty(pool: &SqlitePool) -> AppResult<()> {
    let fts_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM messages_fts")
        .fetch_one(pool)
        .await?;
    if fts_count > 0 {
        return Ok(());
    }

    let rows = sqlx::query_as::<_, (String, String, String, String, Option<String>)>(
        "SELECT id, conversation_id, role, content, thinking FROM messages",
    )
    .fetch_all(pool)
    .await?;

    if rows.is_empty() {
        return Ok(());
    }

    let mut tx = pool.begin().await?;
    for (id, conversation_id, role, content, thinking) in rows {
        let plain = extract_message_plain_text(&content, thinking.as_deref());
        let indexed = normalize_for_fts(&plain);
        sqlx::query(
            "INSERT INTO messages_fts (message_id, conversation_id, role, body)
             VALUES (?1, ?2, ?3, ?4)",
        )
        .bind(id)
        .bind(conversation_id)
        .bind(role)
        .bind(indexed)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// 执行 0001 + 0002 + 0004 + 0005 + 0006 全量幂等迁移（同时供生产 `init_pool` 和单元测试调用）。
pub async fn apply_migrations(pool: &SqlitePool) -> AppResult<()> {
    sqlx::raw_sql(INIT_SQL).execute(pool).await?;
    ensure_custom_provider_stream_mode(pool).await?;
    ensure_mcp_server_columns(pool).await?;

    sqlx::raw_sql(WORKSTATION_SQL).execute(pool).await?;
    ensure_conversation_columns(pool).await?;
    ensure_message_columns(pool).await?;
    ensure_commercial_hardening_columns(pool).await?;
    sqlx::raw_sql(COMMERCIAL_HARDENING_SQL).execute(pool).await?;
    sqlx::raw_sql(V3_AGI_DIRECTOR_SQL).execute(pool).await?;
    sqlx::raw_sql(V4_AGI_OS_SQL).execute(pool).await?;
    seed_builtin_agent_profiles(pool).await?;
    backfill_messages_fts_if_empty(pool).await?;
    Ok(())
}

pub async fn init_pool(app: &tauri::AppHandle) -> AppResult<()> {
    let key_path = master_key_path_for_app(app)?;
    if let Some(dir) = key_path.parent() {
        std::fs::create_dir_all(dir)?;
        let _ = APP_DATA_DIR.set(dir.to_path_buf());
    }

    let pool = pool::init(app).await?;
    apply_migrations(&pool).await?;
    if let Err(err) = crate::commands::settings::init_runtime_master_key_at(&key_path) {
        log::error!("failed to initialize local api_key master key: {err}");
    }
    log::info!("db initialized (v4 agi os schema)");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    #[tokio::test]
    async fn adds_stream_mode_to_legacy_custom_provider_table_once() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE custom_providers (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL
            )",
        )
        .execute(&pool)
        .await
        .unwrap();

        ensure_custom_provider_stream_mode(&pool).await.unwrap();
        ensure_custom_provider_stream_mode(&pool).await.unwrap();

        let columns = sqlx::query_as::<_, (i64, String, String, i64, Option<String>, i64)>(
            "PRAGMA table_info(custom_providers)",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        let stream_mode = columns
            .iter()
            .find(|column| column.1 == "stream_mode")
            .unwrap();
        assert_eq!(stream_mode.4.as_deref(), Some("'auto'"));
    }

    #[tokio::test]
    async fn adds_mcp_columns_to_legacy_table_once() {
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
              created_at INTEGER NOT NULL
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO mcp_servers (id, name, transport, config, enabled, created_at)
             VALUES ('mcp_legacy', 'Legacy', 'local-command', '{}', 1, 42)",
        )
        .execute(&pool)
        .await
        .unwrap();

        ensure_mcp_server_columns(&pool).await.unwrap();
        ensure_mcp_server_columns(&pool).await.unwrap();

        let columns = sqlx::query_as::<_, (i64, String, String, i64, Option<String>, i64)>(
            "PRAGMA table_info(mcp_servers)",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert!(columns.iter().any(|column| column.1 == "updated_at"));
        assert!(columns.iter().any(|column| column.1 == "last_status"));
        assert!(columns.iter().any(|column| column.1 == "tools"));

        let updated_at = sqlx::query_as::<_, (i64,)>(
            "SELECT updated_at FROM mcp_servers WHERE id = 'mcp_legacy'",
        )
        .fetch_one(&pool)
        .await
        .unwrap()
        .0;
        assert_eq!(updated_at, 42);
    }

    #[tokio::test]
    async fn apply_migrations_0002_is_idempotent_and_seeds_profiles() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();

        // Simulate legacy 0001 DB with an existing conversation & message
        sqlx::raw_sql(INIT_SQL).execute(&pool).await.unwrap();
        sqlx::query(
            "INSERT INTO conversations
             (id, title, model, system_prompt, thinking_enabled, thinking_budget, created_at, updated_at)
             VALUES ('c_old', 'Legacy Chat', 'claude-sonnet-4-6', NULL, 0, NULL, 100, 100)",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO messages
             (id, conversation_id, parent_id, role, content, thinking, tool_calls, tool_results, model, usage, created_at)
             VALUES ('m_old', 'c_old', NULL, 'user', '[{\"type\":\"text\",\"text\":\"Hello 架构设计\"}]', NULL, NULL, NULL, NULL, NULL, 100)",
        )
        .execute(&pool)
        .await
        .unwrap();

        // Run apply_migrations twice to guarantee full idempotency
        apply_migrations(&pool).await.unwrap();
        apply_migrations(&pool).await.unwrap();

        let conv_cols = table_columns(&pool, "conversations").await.unwrap();
        for required in ["workspace_id", "agent_profile_id", "approval_mode", "pinned", "tags"] {
            assert!(
                conv_cols.iter().any(|c| c == required),
                "missing conversations.{required}"
            );
        }

        let msg_cols = table_columns(&pool, "messages").await.unwrap();
        assert!(msg_cols.iter().any(|c| c == "attachments"));

        let mem_cols = table_columns(&pool, "memories").await.unwrap();
        assert!(mem_cols.iter().any(|c| c == "pinned"));

        let media_cols = table_columns(&pool, "media_generations").await.unwrap();
        assert!(media_cols.iter().any(|c| c == "base_url_override"));

        let profile_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_profiles")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(profile_count, 4);

        let fts_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM messages_fts")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(fts_count, 1);

        // Verify all new tables exist
        for table in [
            "workspaces",
            "agent_profiles",
            "file_checkpoints",
            "artifacts",
            "knowledge_bases",
            "kb_documents",
            "kb_chunks",
            "kb_chunks_fts",
            "memories",
            "automations",
            "automation_runs",
            "messages_fts",
            "media_generations",
            "missions",
            "mission_nodes",
            "storyboards",
            "storyboard_shots",
        ] {
            let exists: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM sqlite_master WHERE name = ?1",
            )
            .bind(table)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(exists, 1, "missing table {table}");
        }
    }

    #[tokio::test]
    async fn apply_migrations_0005_creates_v3_tables_indexes_and_triggers_idempotently() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();

        apply_migrations(&pool).await.unwrap();
        apply_migrations(&pool).await.unwrap();

        for table in [
            "missions",
            "mission_nodes",
            "storyboards",
            "storyboard_shots",
        ] {
            let exists: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
            )
            .bind(table)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(exists, 1, "missing v3 table {table}");
        }

        for index in [
            "idx_missions_updated_at",
            "idx_mission_nodes_mission",
            "idx_storyboards_updated_at",
            "idx_storyboard_shots_sb",
        ] {
            let exists: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = ?1",
            )
            .bind(index)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(exists, 1, "missing v3 index {index}");
        }

        for trigger in [
            "trg_missions_delete_nodes",
            "trg_storyboards_delete_shots",
        ] {
            let exists: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND name = ?1",
            )
            .bind(trigger)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(exists, 1, "missing v3 trigger {trigger}");
        }
    }

    #[tokio::test]
    async fn apply_migrations_0006_creates_v4_tables_indexes_and_triggers_idempotently() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();

        apply_migrations(&pool).await.unwrap();
        apply_migrations(&pool).await.unwrap();

        for table in [
            "desktop_app_policies",
            "desktop_action_logs",
            "im_channels",
            "event_triggers",
            "im_approval_requests",
            "remote_mcp_oauth_tokens",
            "daemon_tokens",
            "ecosystem_sources",
            "director_cast_profiles",
            "nle_timelines",
            "kb_chunk_embeddings",
            "kb_entities",
            "kb_relations",
            "mission_eval_runs",
            "mission_worktrees",
        ] {
            let exists: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
            )
            .bind(table)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(exists, 1, "missing v4 table {table}");
        }

        for index in [
            "idx_desktop_app_policies_updated",
            "idx_desktop_action_logs_created",
            "idx_im_channels_updated",
            "idx_event_triggers_updated",
            "idx_im_approval_requests_status",
            "idx_im_approval_requests_channel",
            "idx_daemon_tokens_created",
            "idx_ecosystem_sources_updated",
            "idx_director_cast_profiles_updated",
            "idx_nle_timelines_storyboard",
            "idx_kb_chunk_embeddings_kb",
            "idx_kb_entities_kb_name",
            "idx_kb_relations_kb_src",
            "idx_kb_relations_kb_dst",
            "idx_mission_eval_runs_mission",
            "idx_mission_worktrees_mission",
        ] {
            let exists: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = ?1",
            )
            .bind(index)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(exists, 1, "missing v4 index {index}");
        }

        for trigger in [
            "trg_storyboards_delete_nle_timelines",
            "trg_knowledge_bases_delete_graph",
            "trg_missions_delete_v4_artifacts",
        ] {
            let exists: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND name = ?1",
            )
            .bind(trigger)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(exists, 1, "missing v4 trigger {trigger}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn tighten_db_file_permissions_sets_0600_on_unix() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let db_file = dir.path().join("claw.db");
        std::fs::write(&db_file, b"sqlite").unwrap();
        std::fs::set_permissions(&db_file, std::fs::Permissions::from_mode(0o644)).unwrap();

        pool::tighten_db_file_permissions(&db_file);

        let mode = std::fs::metadata(&db_file).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }

    #[cfg(unix)]
    #[test]
    fn tighten_file_permissions_sets_0600_on_unix() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let key_file = dir.path().join(MASTER_KEY_FILE_NAME);
        std::fs::write(&key_file, b"secret-key-material").unwrap();
        std::fs::set_permissions(&key_file, std::fs::Permissions::from_mode(0o644)).unwrap();

        tighten_file_permissions(&key_file).unwrap();

        let mode = std::fs::metadata(&key_file).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }
}
