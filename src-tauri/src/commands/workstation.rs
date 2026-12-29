use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::time::{Duration, UNIX_EPOCH};

use chrono::{DateTime, Local, Utc};
use cron::Schedule;
use ignore::WalkBuilder;
use serde::{Deserialize, Deserializer, Serialize};
use sqlx::{QueryBuilder, Sqlite, SqlitePool};
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

use crate::commands::conversation::build_fts5_query;
use crate::commands::tool::{extract_text_from_path, get_git_status_for_path, GitStatusResult};
use crate::db::{self, is_cjk_char, normalize_for_fts};
use crate::error::{AppError, AppResult};
use crate::util::is_sensitive_system_path;

const EMBEDDING_DIMS: usize = 128;
const KB_CHUNK_CHARS: usize = 900;
const KB_CHUNK_OVERLAP: usize = 150;
const MAX_RULE_FILE_BYTES: usize = 64 * 1024;
const MAX_SKILL_FILE_BYTES: usize = 512 * 1024;

fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

fn default_avatar() -> String {
    "🤖".to_string()
}

fn default_true() -> bool {
    true
}

fn default_global_scope() -> String {
    "global".to_string()
}

fn default_fact_category() -> String {
    "fact".to_string()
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

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

fn parse_string_vec(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw).unwrap_or_default()
}

// =========================================================================
// 1. Workspaces
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: String,
    pub name: String,
    pub root_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_model: Option<String>,
    pub approval_mode: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInput {
    pub name: String,
    pub root_path: String,
    #[serde(default)]
    pub default_model: Option<String>,
    #[serde(default)]
    pub approval_mode: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceUpdateInput {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub root_path: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub default_model: Option<Option<String>>,
    #[serde(default)]
    pub approval_mode: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRuleFile {
    pub name: String,
    pub path: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceContext {
    pub workspace: Workspace,
    pub rules_files: Vec<WorkspaceRuleFile>,
    pub git_status: GitStatusResult,
}

fn workspace_from_row(
    row: (String, String, String, Option<String>, String, i64, i64),
) -> Workspace {
    Workspace {
        id: row.0,
        name: row.1,
        root_path: row.2,
        default_model: row.3,
        approval_mode: row.4,
        created_at: row.5,
        updated_at: row.6,
    }
}

pub async fn list_workspaces_in_pool(pool: &SqlitePool) -> AppResult<Vec<Workspace>> {
    let rows = sqlx::query_as::<_, (String, String, String, Option<String>, String, i64, i64)>(
        "SELECT id, name, root_path, default_model, approval_mode, created_at, updated_at
         FROM workspaces
         ORDER BY updated_at DESC",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(workspace_from_row).collect())
}

pub async fn get_workspace_in_pool(pool: &SqlitePool, id: &str) -> AppResult<Workspace> {
    let row = sqlx::query_as::<_, (String, String, String, Option<String>, String, i64, i64)>(
        "SELECT id, name, root_path, default_model, approval_mode, created_at, updated_at
         FROM workspaces WHERE id = ?1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("workspace {id}")))?;
    Ok(workspace_from_row(row))
}

pub async fn create_workspace_in_pool(
    pool: &SqlitePool,
    input: WorkspaceInput,
) -> AppResult<Workspace> {
    let name = input.name.trim().to_string();
    let root_path = input.root_path.trim().to_string();
    if name.is_empty() {
        return Err(AppError::InvalidInput("工作区名称不能为空".into()));
    }
    if root_path.is_empty() {
        return Err(AppError::InvalidInput("工作区路径不能为空".into()));
    }

    let id = format!("ws_{}", Uuid::new_v4().simple());
    let now = now_ms();
    let approval_mode = sanitize_approval_mode(input.approval_mode);
    let default_model = input
        .default_model
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    sqlx::query(
        "INSERT INTO workspaces (id, name, root_path, default_model, approval_mode, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    )
    .bind(&id)
    .bind(&name)
    .bind(&root_path)
    .bind(&default_model)
    .bind(&approval_mode)
    .bind(now)
    .bind(now)
    .execute(pool)
    .await?;

    Ok(Workspace {
        id,
        name,
        root_path,
        default_model,
        approval_mode,
        created_at: now,
        updated_at: now,
    })
}

#[tauri::command]
pub async fn list_workspaces() -> AppResult<Vec<Workspace>> {
    let pool = db::pool()?;
    list_workspaces_in_pool(&pool).await
}

#[tauri::command]
pub async fn create_workspace(input: WorkspaceInput) -> AppResult<Workspace> {
    let pool = db::pool()?;
    create_workspace_in_pool(&pool, input).await
}

#[tauri::command]
pub async fn update_workspace(input: WorkspaceUpdateInput) -> AppResult<Workspace> {
    let pool = db::pool()?;
    let mut ws = get_workspace_in_pool(&pool, &input.id).await?;
    let now = now_ms();

    if let Some(name) = input.name {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(AppError::InvalidInput("工作区名称不能为空".into()));
        }
        ws.name = trimmed.to_string();
    }
    if let Some(root_path) = input.root_path {
        let trimmed = root_path.trim();
        if trimmed.is_empty() {
            return Err(AppError::InvalidInput("工作区路径不能为空".into()));
        }
        ws.root_path = trimmed.to_string();
    }
    if let Some(default_model) = input.default_model {
        ws.default_model = default_model
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
    }
    if let Some(approval_mode) = input.approval_mode {
        ws.approval_mode = sanitize_approval_mode(Some(approval_mode));
    }
    ws.updated_at = now;

    sqlx::query(
        "UPDATE workspaces
         SET name = ?2, root_path = ?3, default_model = ?4, approval_mode = ?5, updated_at = ?6
         WHERE id = ?1",
    )
    .bind(&ws.id)
    .bind(&ws.name)
    .bind(&ws.root_path)
    .bind(&ws.default_model)
    .bind(&ws.approval_mode)
    .bind(ws.updated_at)
    .execute(&pool)
    .await?;

    Ok(ws)
}

#[tauri::command]
pub async fn delete_workspace(id: String) -> AppResult<()> {
    let pool = db::pool()?;
    sqlx::query("DELETE FROM workspaces WHERE id = ?1")
        .bind(&id)
        .execute(&pool)
        .await?;
    Ok(())
}

pub async fn load_workspace_context_in_pool(
    pool: &SqlitePool,
    id: &str,
) -> AppResult<WorkspaceContext> {
    let workspace = get_workspace_in_pool(pool, id).await?;
    let root = PathBuf::from(&workspace.root_path);

    let candidates = [
        ("AGENTS.md", root.join("AGENTS.md")),
        ("CLAUDE.md", root.join("CLAUDE.md")),
        (".claw/rules.md", root.join(".claw").join("rules.md")),
        (".cursorrules", root.join(".cursorrules")),
    ];

    let mut rules_files = Vec::new();
    for (name, path) in candidates {
        if path.is_file() {
            if let Ok(bytes) = tokio::fs::read(&path).await {
                let slice = if bytes.len() > MAX_RULE_FILE_BYTES {
                    &bytes[..MAX_RULE_FILE_BYTES]
                } else {
                    &bytes[..]
                };
                rules_files.push(WorkspaceRuleFile {
                    name: name.to_string(),
                    path: path.to_string_lossy().to_string(),
                    content: String::from_utf8_lossy(slice).into_owned(),
                });
            }
        }
    }

    let git_status = if root.is_dir() {
        get_git_status_for_path(&root).await
    } else {
        GitStatusResult {
            is_repo: false,
            branch: None,
            dirty_count: 0,
            entries: Vec::new(),
        }
    };

    Ok(WorkspaceContext {
        workspace,
        rules_files,
        git_status,
    })
}

#[tauri::command]
pub async fn load_workspace_context(id: String) -> AppResult<WorkspaceContext> {
    let pool = db::pool()?;
    load_workspace_context_in_pool(&pool, &id).await
}

// =========================================================================
// 2. Agent Profiles
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProfile {
    pub id: String,
    pub name: String,
    pub avatar: String,
    pub description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking_budget: Option<i64>,
    pub system_prompt: String,
    pub enabled_tools: Vec<String>,
    pub mcp_server_ids: Vec<String>,
    pub skill_names: Vec<String>,
    pub kb_ids: Vec<String>,
    pub builtin: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProfileInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default = "default_avatar")]
    pub avatar: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub thinking_budget: Option<i64>,
    #[serde(default)]
    pub system_prompt: String,
    #[serde(default)]
    pub enabled_tools: Vec<String>,
    #[serde(default)]
    pub mcp_server_ids: Vec<String>,
    #[serde(default)]
    pub skill_names: Vec<String>,
    #[serde(default)]
    pub kb_ids: Vec<String>,
}

type AgentProfileRow = (
    String,
    String,
    String,
    String,
    Option<String>,
    Option<i64>,
    String,
    String,
    String,
    String,
    String,
    i64,
    i64,
    i64,
);

fn agent_profile_from_row(row: AgentProfileRow) -> AgentProfile {
    AgentProfile {
        id: row.0,
        name: row.1,
        avatar: row.2,
        description: row.3,
        model: row.4,
        thinking_budget: row.5,
        system_prompt: row.6,
        enabled_tools: parse_string_vec(&row.7),
        mcp_server_ids: parse_string_vec(&row.8),
        skill_names: parse_string_vec(&row.9),
        kb_ids: parse_string_vec(&row.10),
        builtin: row.11 != 0,
        created_at: row.12,
        updated_at: row.13,
    }
}

#[tauri::command]
pub async fn list_agent_profiles() -> AppResult<Vec<AgentProfile>> {
    let pool = db::pool()?;
    let rows = sqlx::query_as::<_, AgentProfileRow>(
        "SELECT id, name, avatar, description, model, thinking_budget, system_prompt,
                enabled_tools, mcp_server_ids, skill_names, kb_ids, builtin, created_at, updated_at
         FROM agent_profiles
         ORDER BY builtin DESC, updated_at DESC",
    )
    .fetch_all(&pool)
    .await?;
    Ok(rows.into_iter().map(agent_profile_from_row).collect())
}

#[tauri::command]
pub async fn upsert_agent_profile(input: AgentProfileInput) -> AppResult<AgentProfile> {
    let pool = db::pool()?;
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::InvalidInput("Agent 名称不能为空".into()));
    }

    let id = input
        .id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("agent_{}", Uuid::new_v4().simple()));
    let now = now_ms();

    let existing = sqlx::query_as::<_, (i64, i64)>(
        "SELECT builtin, created_at FROM agent_profiles WHERE id = ?1",
    )
    .bind(&id)
    .fetch_optional(&pool)
    .await?;

    let (builtin, created_at) = match existing {
        Some((b, c)) => (b, c),
        None => (0, now),
    };

    let avatar = if input.avatar.trim().is_empty() {
        default_avatar()
    } else {
        input.avatar.trim().to_string()
    };
    let model = input
        .model
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    sqlx::query(
        "INSERT INTO agent_profiles
         (id, name, avatar, description, model, thinking_budget, system_prompt,
          enabled_tools, mcp_server_ids, skill_names, kb_ids, builtin, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
         ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          avatar = excluded.avatar,
          description = excluded.description,
          model = excluded.model,
          thinking_budget = excluded.thinking_budget,
          system_prompt = excluded.system_prompt,
          enabled_tools = excluded.enabled_tools,
          mcp_server_ids = excluded.mcp_server_ids,
          skill_names = excluded.skill_names,
          kb_ids = excluded.kb_ids,
          updated_at = excluded.updated_at",
    )
    .bind(&id)
    .bind(&name)
    .bind(&avatar)
    .bind(&input.description)
    .bind(&model)
    .bind(input.thinking_budget)
    .bind(&input.system_prompt)
    .bind(serde_json::to_string(&input.enabled_tools)?)
    .bind(serde_json::to_string(&input.mcp_server_ids)?)
    .bind(serde_json::to_string(&input.skill_names)?)
    .bind(serde_json::to_string(&input.kb_ids)?)
    .bind(builtin)
    .bind(created_at)
    .bind(now)
    .execute(&pool)
    .await?;

    Ok(AgentProfile {
        id,
        name,
        avatar,
        description: input.description,
        model,
        thinking_budget: input.thinking_budget,
        system_prompt: input.system_prompt,
        enabled_tools: input.enabled_tools,
        mcp_server_ids: input.mcp_server_ids,
        skill_names: input.skill_names,
        kb_ids: input.kb_ids,
        builtin: builtin != 0,
        created_at,
        updated_at: now,
    })
}

#[tauri::command]
pub async fn delete_agent_profile(id: String) -> AppResult<()> {
    let pool = db::pool()?;
    let row = sqlx::query_as::<_, (i64,)>("SELECT builtin FROM agent_profiles WHERE id = ?1")
        .bind(&id)
        .fetch_optional(&pool)
        .await?;
    if let Some((1,)) = row {
        return Err(AppError::InvalidInput("内置 Agent 角色不可删除".into()));
    }
    sqlx::query("DELETE FROM agent_profiles WHERE id = ?1")
        .bind(&id)
        .execute(&pool)
        .await?;
    Ok(())
}

// =========================================================================
// 3. Native SKILL.md Skills
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillSummary {
    pub id: String,
    pub name: String,
    pub description: String,
    pub source: String,
    pub path: String,
    pub updated_at: i64,
}

fn parse_skill_frontmatter(content: &str, fallback_name: &str) -> (String, String) {
    let trimmed = content.trim_start();
    let mut name: Option<String> = None;
    let mut description: Option<String> = None;
    let mut body = trimmed;

    if let Some(after_open) = trimmed
        .strip_prefix("---\n")
        .or_else(|| trimmed.strip_prefix("---\r\n"))
    {
        if let Some(close_idx) = after_open.find("\n---") {
            let fm = &after_open[..close_idx];
            body = &after_open[close_idx + 4..];

            let lines: Vec<&str> = fm.lines().collect();
            let mut i = 0;
            while i < lines.len() {
                let line = lines[i];
                if let Some((k, v)) = line.split_once(':') {
                    let key = k.trim().to_lowercase();
                    let raw_val = v.trim();
                    let val = if raw_val == "|" || raw_val == ">" || raw_val == "|-" || raw_val == ">-" {
                        let mut acc = Vec::new();
                        i += 1;
                        while i < lines.len()
                            && (lines[i].starts_with(' ') || lines[i].starts_with('\t') || lines[i].trim().is_empty())
                        {
                            if !lines[i].trim().is_empty() {
                                acc.push(lines[i].trim());
                            }
                            i += 1;
                        }
                        acc.join(" ")
                    } else {
                        i += 1;
                        raw_val
                            .trim_matches('"')
                            .trim_matches('\'')
                            .trim()
                            .to_string()
                    };

                    if key == "name" && !val.is_empty() {
                        name = Some(val);
                    } else if key == "description" && !val.is_empty() {
                        description = Some(val);
                    }
                    continue;
                }
                i += 1;
            }
        }
    }

    let resolved_name = name.unwrap_or_else(|| fallback_name.to_string());
    let resolved_desc = description.unwrap_or_else(|| {
        body.lines()
            .map(str::trim)
            .find(|l| !l.is_empty() && !l.starts_with('#'))
            .unwrap_or("")
            .chars()
            .take(240)
            .collect()
    });

    (resolved_name, resolved_desc)
}

fn file_mtime_ms(path: &Path) -> i64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or_else(now_ms)
}

pub(crate) fn scan_skills_in_roots(roots: &[(&str, PathBuf)]) -> Vec<SkillSummary> {
    let mut skills = Vec::new();
    let mut seen_paths = HashSet::new();

    for (source, base_dir) in roots {
        if !base_dir.is_dir() {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(base_dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let dir_path = entry.path();
            if !dir_path.is_dir() {
                continue;
            }
            let skill_file = dir_path.join("SKILL.md");
            if !skill_file.is_file() {
                continue;
            }
            let canonical = skill_file.canonicalize().unwrap_or(skill_file);
            let path_str = canonical.to_string_lossy().to_string();
            if !seen_paths.insert(path_str.clone()) {
                continue;
            }
            let Ok(content) = std::fs::read_to_string(&canonical) else {
                continue;
            };
            let dir_name = dir_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("skill");
            let (name, description) = parse_skill_frontmatter(&content, dir_name);
            let id = format!("{source}:{dir_name}");
            skills.push(SkillSummary {
                id,
                name,
                description,
                source: (*source).to_string(),
                path: path_str,
                updated_at: file_mtime_ms(&canonical),
            });
        }
    }

    skills.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    skills
}

fn slugify_skill_name(name: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in name.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if (ch == '-' || ch == '_' || ch.is_whitespace()) && !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
    }
    let trimmed = slug.trim_matches('-').to_string();
    if trimmed.is_empty() {
        format!("skill-{}", &Uuid::new_v4().simple().to_string()[..8])
    } else {
        trimmed
    }
}

fn strip_leading_frontmatter(body: &str) -> &str {
    let trimmed = body.trim_start();
    let after_open = trimmed
        .strip_prefix("---\n")
        .or_else(|| trimmed.strip_prefix("---\r\n"));
    if let Some(rest) = after_open {
        for needle in ["\n---\n", "\n---\r\n", "\r\n---\n", "\r\n---\r\n"] {
            if let Some(idx) = rest.find(needle) {
                return rest[idx + needle.len()..].trim();
            }
        }
        if let Some(idx) = rest.find("\n---") {
            let after = &rest[idx + 4..];
            if after.trim().is_empty() {
                return "";
            }
        }
    }
    body.trim()
}

pub(crate) fn save_skill_to_root(
    base_dir: &Path,
    source: &str,
    name: &str,
    description: &str,
    body: &str,
) -> AppResult<SkillSummary> {
    let name_trimmed = name.trim();
    if name_trimmed.is_empty() {
        return Err(AppError::InvalidInput("Skill 名称不能为空".into()));
    }
    let slug = slugify_skill_name(name_trimmed);
    let skill_dir = base_dir.join(&slug);
    std::fs::create_dir_all(&skill_dir)?;
    let skill_file = skill_dir.join("SKILL.md");

    let safe_name = name_trimmed.replace('\n', " ");
    let safe_desc = description.trim().replace('\n', " ");
    let clean_body = strip_leading_frontmatter(body);
    let md = format!(
        "---\nname: {}\ndescription: {}\n---\n\n{}\n",
        safe_name, safe_desc, clean_body
    );
    std::fs::write(&skill_file, md)?;
    let canonical = skill_file.canonicalize().unwrap_or(skill_file);

    Ok(SkillSummary {
        id: format!("{source}:{slug}"),
        name: safe_name,
        description: safe_desc,
        source: source.to_string(),
        path: canonical.to_string_lossy().to_string(),
        updated_at: file_mtime_ms(&canonical),
    })
}

fn is_allowed_skill_delete_path(canonical: &Path, home_dir: Option<&Path>) -> bool {
    if is_sensitive_system_path(canonical) {
        return false;
    }
    let Some(file_name) = canonical.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    if !file_name.eq_ignore_ascii_case("SKILL.md") {
        return false;
    }
    // Skill path layout: <skills_root>/<skill_slug>/SKILL.md
    let Some(skill_dir) = canonical.parent() else {
        return false;
    };
    let Some(skills_root) = skill_dir.parent() else {
        return false;
    };

    if let Some(home) = home_dir {
        let canon_home = home.canonicalize().unwrap_or_else(|_| home.to_path_buf());
        for rel in [
            canon_home.join(".agents").join("skills"),
            canon_home.join(".claw").join("skills"),
            canon_home.join(".claude").join("skills"),
        ] {
            let canon_rel = rel.canonicalize().unwrap_or(rel);
            if skills_root == canon_rel {
                return true;
            }
        }
    }

    // Also allow workspace-local `<workspace>/.claw/skills/<slug>/SKILL.md`
    let skills_root_name = skills_root.file_name().and_then(|n| n.to_str());
    let dot_claw_name = skills_root
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str());
    skills_root_name == Some("skills") && dot_claw_name == Some(".claw")
}

pub(crate) fn delete_local_skill_with_home(path: &str, home_dir: Option<&Path>) -> AppResult<()> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("Skill 路径不能为空".into()));
    }
    let canonical = PathBuf::from(trimmed)
        .canonicalize()
        .map_err(|e| AppError::InvalidInput(format!("Skill 文件路径无效: {e}")))?;
    if !canonical.is_file() {
        return Err(AppError::InvalidInput("目标不是文件".into()));
    }
    if !is_allowed_skill_delete_path(&canonical, home_dir) {
        return Err(AppError::InvalidInput(format!(
            "安全限制：仅允许删除受管 Skills 目录下的 SKILL.md ({})",
            canonical.display()
        )));
    }
    std::fs::remove_file(&canonical)?;
    if let Some(parent) = canonical.parent() {
        if let Ok(mut rd) = std::fs::read_dir(parent) {
            if rd.next().is_none() {
                let _ = std::fs::remove_dir(parent);
            }
        }
    }
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn list_local_skills(workspace_root: Option<String>) -> AppResult<Vec<SkillSummary>> {
    tokio::task::spawn_blocking(move || {
        let mut roots: Vec<(&str, PathBuf)> = Vec::new();
        if let Some(ws) = workspace_root.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            roots.push(("workspace", PathBuf::from(ws).join(".claw").join("skills")));
        }
        if let Some(home) = dirs::home_dir() {
            roots.push(("global", home.join(".agents").join("skills")));
            roots.push(("claude", home.join(".claude").join("skills")));
        }
        Ok(scan_skills_in_roots(&roots))
    })
    .await
    .map_err(|e| AppError::Other(format!("list_local_skills failed: {e}")))?
}

#[tauri::command]
pub async fn read_skill_content(path: String) -> AppResult<String> {
    let p = PathBuf::from(path.trim())
        .canonicalize()
        .map_err(|e| AppError::InvalidInput(format!("Skill 文件路径无效: {e}")))?;
    if is_sensitive_system_path(&p) {
        return Err(AppError::InvalidInput("拒绝读取受保护的系统或敏感路径".into()));
    }
    let file_name = p
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("");
    if !file_name.eq_ignore_ascii_case("SKILL.md") && !file_name.ends_with(".md") {
        return Err(AppError::InvalidInput("仅允许读取 Markdown Skill 文件".into()));
    }
    let meta = tokio::fs::metadata(&p).await?;
    if meta.len() as usize > MAX_SKILL_FILE_BYTES {
        return Err(AppError::InvalidInput("Skill 文件过大".into()));
    }
    let content = tokio::fs::read_to_string(&p).await?;
    Ok(content)
}

#[tauri::command]
pub async fn delete_local_skill(path: String) -> AppResult<()> {
    tokio::task::spawn_blocking(move || delete_local_skill_with_home(&path, dirs::home_dir().as_deref()))
        .await
        .map_err(|e| AppError::Other(format!("delete_local_skill failed: {e}")))?
}

#[tauri::command(rename_all = "camelCase")]
pub async fn save_local_skill(
    name: String,
    description: String,
    body: String,
    workspace_root: Option<String>,
) -> AppResult<SkillSummary> {
    tokio::task::spawn_blocking(move || {
        let (source, base_dir) = if let Some(ws) = workspace_root
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            ("workspace", PathBuf::from(ws).join(".claw").join("skills"))
        } else {
            let home = dirs::home_dir()
                .ok_or_else(|| AppError::Other("无法获取用户主目录".into()))?;
            ("global", home.join(".agents").join("skills"))
        };
        save_skill_to_root(&base_dir, source, &name, &description, &body)
    })
    .await
    .map_err(|e| AppError::Other(format!("save_local_skill failed: {e}")))?
}

// =========================================================================
// 4. Artifacts
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactItem {
    pub id: String,
    pub conversation_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    pub title: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    pub content: String,
    pub version: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactInput {
    #[serde(default)]
    pub id: Option<String>,
    pub conversation_id: String,
    #[serde(default)]
    pub message_id: Option<String>,
    pub title: String,
    pub kind: String,
    #[serde(default)]
    pub language: Option<String>,
    pub content: String,
    #[serde(default)]
    pub version: Option<i64>,
}

#[tauri::command(rename_all = "camelCase")]
pub async fn list_artifacts(conversation_id: String) -> AppResult<Vec<ArtifactItem>> {
    let pool = db::pool()?;
    let rows = sqlx::query_as::<
        _,
        (
            String,
            String,
            Option<String>,
            String,
            String,
            Option<String>,
            String,
            i64,
            i64,
        ),
    >(
        "SELECT id, conversation_id, message_id, title, kind, language, content, version, created_at
         FROM artifacts
         WHERE conversation_id = ?1
         ORDER BY created_at DESC",
    )
    .bind(&conversation_id)
    .fetch_all(&pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| ArtifactItem {
            id: r.0,
            conversation_id: r.1,
            message_id: r.2,
            title: r.3,
            kind: r.4,
            language: r.5,
            content: r.6,
            version: r.7,
            created_at: r.8,
        })
        .collect())
}

#[tauri::command]
pub async fn save_artifact(input: ArtifactInput) -> AppResult<ArtifactItem> {
    let pool = db::pool()?;
    let id = input
        .id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("art_{}", Uuid::new_v4().simple()));
    let title = input.title.trim().to_string();
    if title.is_empty() {
        return Err(AppError::InvalidInput("Artifact 标题不能为空".into()));
    }
    let kind = match input.kind.trim() {
        "html" | "react" | "svg" | "mermaid" | "markdown" | "code" | "csv" => {
            input.kind.trim().to_string()
        }
        _ => "code".to_string(),
    };
    let version = match input.version {
        Some(v) if v > 0 => v,
        _ => {
            let max_v: i64 = sqlx::query_scalar(
                "SELECT COALESCE(MAX(version), 0)
                 FROM artifacts
                 WHERE conversation_id = ?1 AND title = ?2",
            )
            .bind(&input.conversation_id)
            .bind(&title)
            .fetch_one(&pool)
            .await?;
            max_v + 1
        }
    };
    let now = now_ms();

    sqlx::query(
        "INSERT INTO artifacts
         (id, conversation_id, message_id, title, kind, language, content, version, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          kind = excluded.kind,
          language = excluded.language,
          content = excluded.content,
          version = excluded.version",
    )
    .bind(&id)
    .bind(&input.conversation_id)
    .bind(&input.message_id)
    .bind(&title)
    .bind(&kind)
    .bind(&input.language)
    .bind(&input.content)
    .bind(version)
    .bind(now)
    .execute(&pool)
    .await?;

    Ok(ArtifactItem {
        id,
        conversation_id: input.conversation_id,
        message_id: input.message_id,
        title,
        kind,
        language: input.language,
        content: input.content,
        version,
        created_at: now,
    })
}

#[tauri::command]
pub async fn delete_artifact(id: String) -> AppResult<()> {
    let pool = db::pool()?;
    sqlx::query("DELETE FROM artifacts WHERE id = ?1")
        .bind(&id)
        .execute(&pool)
        .await?;
    Ok(())
}

// =========================================================================
// 5. Knowledge Base (SQLite FTS5 + Hybrid Vector RAG)
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeBase {
    pub id: String,
    pub name: String,
    pub description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub embedding_model: Option<String>,
    pub document_count: i64,
    pub chunk_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KbDocument {
    pub id: String,
    pub kb_id: String,
    pub title: String,
    pub source_path: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub chunk_count: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KbSearchHit {
    pub chunk_id: String,
    pub kb_id: String,
    pub document_id: String,
    pub document_title: String,
    pub source_path: String,
    pub chunk_index: i64,
    pub content: String,
    pub score: f64,
}

/// 纯 Rust 确定性 128 维 L2 归一化语义特征向量（同时提取英文词元与 CJK 单字/二元组，用于本地混合余弦打分）。
pub(crate) fn compute_local_embedding(text: &str) -> Vec<f32> {
    let mut vec = vec![0.0_f32; EMBEDDING_DIMS];
    let lower = text.to_lowercase();

    let mut add_feature = |feat: &str, weight: f32| {
        let mut h: u64 = 14695981039346656037;
        for b in feat.as_bytes() {
            h ^= *b as u64;
            h = h.wrapping_mul(1099511628211);
        }
        let idx = (h as usize) % EMBEDDING_DIMS;
        let sign = if ((h >> 8) & 1) == 0 { 1.0_f32 } else { -1.0_f32 };
        vec[idx] += sign * weight;
    };

    // ASCII 词元
    let mut ascii_word = String::new();
    let mut cjk_chars: Vec<char> = Vec::new();
    for ch in lower.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            ascii_word.push(ch);
        } else {
            if ascii_word.len() >= 2 {
                add_feature(&ascii_word, 1.0);
            }
            ascii_word.clear();
            if is_cjk_char(ch) {
                cjk_chars.push(ch);
                let mut buf = [0u8; 4];
                add_feature(ch.encode_utf8(&mut buf), 0.7);
            } else {
                // CJK 连续段二元组
                for win in cjk_chars.windows(2) {
                    let bigram: String = win.iter().collect();
                    add_feature(&bigram, 1.3);
                }
                cjk_chars.clear();
            }
        }
    }
    if ascii_word.len() >= 2 {
        add_feature(&ascii_word, 1.0);
    }
    for win in cjk_chars.windows(2) {
        let bigram: String = win.iter().collect();
        add_feature(&bigram, 1.3);
    }

    let norm = vec.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 1e-6 {
        for x in &mut vec {
            *x /= norm;
        }
    }
    vec
}

fn cosine_similarity(a: &[f32], b: &[f32]) -> f64 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    let dot: f32 = a.iter().zip(b.iter()).map(|(x, y)| x * y).sum();
    (dot as f64).clamp(-1.0, 1.0)
}

pub(crate) fn chunk_text(text: &str, chunk_chars: usize, overlap_chars: usize) -> Vec<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= chunk_chars {
        return vec![trimmed.to_string()];
    }

    let mut chunks = Vec::new();
    let mut start = 0usize;
    while start < chars.len() {
        let hard_end = (start + chunk_chars).min(chars.len());
        let mut end = hard_end;
        // 尽量在段落或句尾截断
        if hard_end < chars.len() {
            let search_floor = start + chunk_chars / 2;
            for i in (search_floor..hard_end).rev() {
                if matches!(chars[i], '\n' | '。' | '！' | '？' | '.' | '!' | '?') {
                    end = i + 1;
                    break;
                }
            }
        }
        let piece: String = chars[start..end].iter().collect();
        let piece_trimmed = piece.trim();
        if !piece_trimmed.is_empty() {
            chunks.push(piece_trimmed.to_string());
        }
        if end >= chars.len() {
            break;
        }
        let next_start = end.saturating_sub(overlap_chars);
        start = if next_start <= start { end } else { next_start };
    }
    chunks
}

pub async fn create_knowledge_base_in_pool(
    pool: &SqlitePool,
    name: String,
    description: String,
    embedding_model: Option<String>,
) -> AppResult<KnowledgeBase> {
    let trimmed = name.trim().to_string();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("知识库名称不能为空".into()));
    }
    let id = format!("kb_{}", Uuid::new_v4().simple());
    let now = now_ms();
    let model = embedding_model
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    sqlx::query(
        "INSERT INTO knowledge_bases (id, name, description, embedding_model, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )
    .bind(&id)
    .bind(&trimmed)
    .bind(&description)
    .bind(&model)
    .bind(now)
    .bind(now)
    .execute(pool)
    .await?;

    Ok(KnowledgeBase {
        id,
        name: trimmed,
        description,
        embedding_model: model,
        document_count: 0,
        chunk_count: 0,
        created_at: now,
        updated_at: now,
    })
}

fn expand_ingest_files(paths: &[String]) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let mut seen = HashSet::new();
    for raw in paths {
        let p = PathBuf::from(raw.trim());
        if p.is_file() {
            let canon = p.canonicalize().unwrap_or(p);
            if !is_sensitive_system_path(&canon) && seen.insert(canon.clone()) {
                files.push(canon);
            }
        } else if p.is_dir() {
            let canon_dir = p.canonicalize().unwrap_or_else(|_| p.clone());
            if is_sensitive_system_path(&canon_dir) {
                continue;
            }
            let mut wb = WalkBuilder::new(&canon_dir);
            wb.git_ignore(true).max_filesize(Some(10 * 1024 * 1024));
            for entry in wb.build().flatten() {
                if files.len() >= 200 {
                    break;
                }
                let ep = entry.path();
                if ep.is_file() {
                    let ext = ep
                        .extension()
                        .and_then(|e| e.to_str())
                        .unwrap_or("")
                        .to_lowercase();
                    if matches!(
                        ext.as_str(),
                        "md" | "txt"
                            | "json"
                            | "csv"
                            | "tsv"
                            | "docx"
                            | "xlsx"
                            | "pdf"
                            | "rs"
                            | "ts"
                            | "tsx"
                            | "js"
                            | "py"
                            | "go"
                            | "yaml"
                            | "yml"
                            | "toml"
                            | "sql"
                            | "html"
                    ) {
                        let canon = ep.canonicalize().unwrap_or_else(|_| ep.to_path_buf());
                        if !is_sensitive_system_path(&canon) && seen.insert(canon.clone()) {
                            files.push(canon);
                        }
                    }
                }
            }
        }
    }
    files
}

pub async fn ingest_kb_paths_in_pool(
    pool: &SqlitePool,
    kb_id: &str,
    paths: Vec<String>,
) -> AppResult<Vec<KbDocument>> {
    let kb_exists: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM knowledge_bases WHERE id = ?1")
        .bind(kb_id)
        .fetch_one(pool)
        .await?;
    if kb_exists == 0 {
        return Err(AppError::NotFound(format!("knowledge base {kb_id}")));
    }

    let files = tokio::task::spawn_blocking(move || expand_ingest_files(&paths))
        .await
        .map_err(|e| AppError::Other(format!("expand_ingest_files failed: {e}")))?;

    let mut ingested = Vec::new();
    for file_path in files {
        let path_clone = file_path.clone();
        let extracted = match tokio::task::spawn_blocking(move || extract_text_from_path(&path_clone))
            .await
        {
            Ok(Ok(att)) => att,
            _ => continue,
        };

        let chunks = chunk_text(&extracted.extracted_text, KB_CHUNK_CHARS, KB_CHUNK_OVERLAP);
        let doc_id = format!("doc_{}", Uuid::new_v4().simple());
        let now = now_ms();

        let mut tx = pool.begin().await?;
        sqlx::query(
            "INSERT INTO kb_documents
             (id, kb_id, title, source_path, mime_type, size_bytes, chunk_count, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        )
        .bind(&doc_id)
        .bind(kb_id)
        .bind(&extracted.name)
        .bind(&extracted.path)
        .bind(&extracted.mime_type)
        .bind(extracted.size_bytes as i64)
        .bind(chunks.len() as i64)
        .bind(now)
        .execute(&mut *tx)
        .await?;

        for (idx, chunk) in chunks.iter().enumerate() {
            let chunk_id = format!("chk_{}", Uuid::new_v4().simple());
            let emb = compute_local_embedding(chunk);
            let emb_json = serde_json::to_string(&emb)?;
            let token_count = (chunk.chars().count() / 3).max(1) as i64;
            let fts_body = normalize_for_fts(chunk);

            sqlx::query(
                "INSERT INTO kb_chunks
                 (id, kb_id, document_id, chunk_index, content, token_count, embedding, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            )
            .bind(&chunk_id)
            .bind(kb_id)
            .bind(&doc_id)
            .bind(idx as i64)
            .bind(chunk)
            .bind(token_count)
            .bind(&emb_json)
            .bind(now)
            .execute(&mut *tx)
            .await?;

            sqlx::query(
                "INSERT INTO kb_chunks_fts (chunk_id, kb_id, document_id, content)
                 VALUES (?1, ?2, ?3, ?4)",
            )
            .bind(&chunk_id)
            .bind(kb_id)
            .bind(&doc_id)
            .bind(&fts_body)
            .execute(&mut *tx)
            .await?;
        }

        sqlx::query("UPDATE knowledge_bases SET updated_at = ?1 WHERE id = ?2")
            .bind(now)
            .bind(kb_id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;

        ingested.push(KbDocument {
            id: doc_id,
            kb_id: kb_id.to_string(),
            title: extracted.name,
            source_path: extracted.path,
            mime_type: extracted.mime_type,
            size_bytes: extracted.size_bytes as i64,
            chunk_count: chunks.len() as i64,
            created_at: now,
        });
    }

    Ok(ingested)
}

pub async fn search_knowledge_base_in_pool(
    pool: &SqlitePool,
    kb_ids: &[String],
    query: &str,
    top_k: Option<usize>,
) -> AppResult<Vec<KbSearchHit>> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let k = top_k.unwrap_or(6).clamp(1, 50);
    let kb_list: Vec<String> = kb_ids
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let filter_active = !kb_list.is_empty();

    // 1. FTS5 BM25 检索分数（SQL 层先按 kb_id IN (...) 过滤再 LIMIT，防止跨库截断）
    let mut bm25_scores: HashMap<String, f64> = HashMap::new();
    if let Some(fts_query) = build_fts5_query(trimmed) {
        let mut fts_qb: QueryBuilder<'_, Sqlite> = QueryBuilder::new(
            "SELECT chunk_id, kb_id, bm25(kb_chunks_fts) AS rank FROM kb_chunks_fts WHERE kb_chunks_fts MATCH ",
        );
        fts_qb.push_bind(&fts_query);
        if filter_active {
            fts_qb.push(" AND kb_id IN (");
            let mut sep = fts_qb.separated(", ");
            for id in &kb_list {
                sep.push_bind(id);
            }
            sep.push_unseparated(")");
        }
        fts_qb.push(" ORDER BY rank LIMIT 100");

        if let Ok(rows) = fts_qb
            .build_query_as::<(String, String, f64)>()
            .fetch_all(pool)
            .await
        {
            for (pos, (chunk_id, _kb_id, rank)) in rows.into_iter().enumerate() {
                let mag = (-rank).max(0.0);
                let norm_score =
                    (0.65 / (1.0 + pos as f64 * 0.25)) + 0.35 * (mag / (1.0 + mag));
                bm25_scores.insert(chunk_id, norm_score);
            }
        }

        // 若严格 AND 命中较少，补充 OR 查询提升多词自然语言问句的召回率
        if bm25_scores.len() < k && fts_query.contains(" AND ") {
            let or_query = fts_query.replace(" AND ", " OR ");
            let mut or_qb: QueryBuilder<'_, Sqlite> = QueryBuilder::new(
                "SELECT chunk_id, kb_id, bm25(kb_chunks_fts) AS rank FROM kb_chunks_fts WHERE kb_chunks_fts MATCH ",
            );
            or_qb.push_bind(&or_query);
            if filter_active {
                or_qb.push(" AND kb_id IN (");
                let mut sep = or_qb.separated(", ");
                for id in &kb_list {
                    sep.push_bind(id);
                }
                sep.push_unseparated(")");
            }
            or_qb.push(" ORDER BY rank LIMIT 100");

            if let Ok(rows) = or_qb
                .build_query_as::<(String, String, f64)>()
                .fetch_all(pool)
                .await
            {
                for (pos, (chunk_id, _kb_id, rank)) in rows.into_iter().enumerate() {
                    let mag = (-rank).max(0.0);
                    let norm_score =
                        0.7 * ((0.55 / (1.0 + pos as f64 * 0.25)) + 0.45 * (mag / (1.0 + mag)));
                    bm25_scores
                        .entry(chunk_id)
                        .and_modify(|s| {
                            if norm_score > *s {
                                *s = norm_score;
                            }
                        })
                        .or_insert(norm_score);
                }
            }
        }
    }

    // 2. 加载候选分块执行混合余弦向量 + BM25 + 精确子串打分（SQL 层先 WHERE c.kb_id IN (...) 再 LIMIT）
    let mut chunk_qb: QueryBuilder<'_, Sqlite> = QueryBuilder::new(
        "SELECT c.id, c.kb_id, c.document_id, d.title, d.source_path, c.chunk_index, c.content, c.embedding
         FROM kb_chunks c
         INNER JOIN kb_documents d ON d.id = c.document_id",
    );
    if filter_active {
        chunk_qb.push(" WHERE c.kb_id IN (");
        let mut sep = chunk_qb.separated(", ");
        for id in &kb_list {
            sep.push_bind(id);
        }
        sep.push_unseparated(")");
    }
    chunk_qb.push(" ORDER BY c.created_at DESC LIMIT 2000");

    let rows = chunk_qb
        .build_query_as::<(String, String, String, String, String, i64, String, Option<String>)>()
        .fetch_all(pool)
        .await?;

    let query_emb = compute_local_embedding(trimmed);
    let lower_query = trimmed.to_lowercase();
    let mut scored: Vec<KbSearchHit> = Vec::new();

    for (chunk_id, kb_id, document_id, document_title, source_path, chunk_index, content, emb_raw) in
        rows
    {
        let bm25 = bm25_scores.get(&chunk_id).copied().unwrap_or(0.0);
        let vec_sim = emb_raw
            .as_deref()
            .and_then(|raw| serde_json::from_str::<Vec<f32>>(raw).ok())
            .map(|emb| cosine_similarity(&query_emb, &emb).max(0.0))
            .unwrap_or(0.0);
        let exact_bonus = if content.to_lowercase().contains(&lower_query) {
            0.25
        } else {
            0.0
        };

        let score = 0.55 * bm25 + 0.45 * vec_sim + exact_bonus;
        if score > 0.05 {
            scored.push(KbSearchHit {
                chunk_id,
                kb_id,
                document_id,
                document_title,
                source_path,
                chunk_index,
                content,
                score: (score * 10000.0).round() / 10000.0,
            });
        }
    }

    scored.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    scored.truncate(k);
    Ok(scored)
}

#[tauri::command]
pub async fn list_knowledge_bases() -> AppResult<Vec<KnowledgeBase>> {
    let pool = db::pool()?;
    let rows = sqlx::query_as::<_, (String, String, String, Option<String>, i64, i64, i64, i64)>(
        "SELECT kb.id, kb.name, kb.description, kb.embedding_model,
                (SELECT COUNT(*) FROM kb_documents d WHERE d.kb_id = kb.id) AS doc_count,
                (SELECT COUNT(*) FROM kb_chunks c WHERE c.kb_id = kb.id) AS chunk_count,
                kb.created_at, kb.updated_at
         FROM knowledge_bases kb
         ORDER BY kb.updated_at DESC",
    )
    .fetch_all(&pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| KnowledgeBase {
            id: r.0,
            name: r.1,
            description: r.2,
            embedding_model: r.3,
            document_count: r.4,
            chunk_count: r.5,
            created_at: r.6,
            updated_at: r.7,
        })
        .collect())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn create_knowledge_base(
    name: String,
    description: String,
    embedding_model: Option<String>,
) -> AppResult<KnowledgeBase> {
    let pool = db::pool()?;
    create_knowledge_base_in_pool(&pool, name, description, embedding_model).await
}

#[tauri::command]
pub async fn delete_knowledge_base(id: String) -> AppResult<()> {
    let pool = db::pool()?;
    let _ = sqlx::query("DELETE FROM kb_chunks_fts WHERE kb_id = ?1")
        .bind(&id)
        .execute(&pool)
        .await;
    sqlx::query("DELETE FROM knowledge_bases WHERE id = ?1")
        .bind(&id)
        .execute(&pool)
        .await?;
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn list_kb_documents(kb_id: String) -> AppResult<Vec<KbDocument>> {
    let pool = db::pool()?;
    let rows = sqlx::query_as::<_, (String, String, String, String, String, i64, i64, i64)>(
        "SELECT id, kb_id, title, source_path, mime_type, size_bytes, chunk_count, created_at
         FROM kb_documents
         WHERE kb_id = ?1
         ORDER BY created_at DESC",
    )
    .bind(&kb_id)
    .fetch_all(&pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| KbDocument {
            id: r.0,
            kb_id: r.1,
            title: r.2,
            source_path: r.3,
            mime_type: r.4,
            size_bytes: r.5,
            chunk_count: r.6,
            created_at: r.7,
        })
        .collect())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn ingest_kb_paths(kb_id: String, paths: Vec<String>) -> AppResult<Vec<KbDocument>> {
    let pool = db::pool()?;
    ingest_kb_paths_in_pool(&pool, &kb_id, paths).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn delete_kb_document(document_id: String) -> AppResult<()> {
    let pool = db::pool()?;
    let _ = sqlx::query("DELETE FROM kb_chunks_fts WHERE document_id = ?1")
        .bind(&document_id)
        .execute(&pool)
        .await;
    sqlx::query("DELETE FROM kb_documents WHERE id = ?1")
        .bind(&document_id)
        .execute(&pool)
        .await?;
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn search_knowledge_base(
    kb_ids: Vec<String>,
    query: String,
    top_k: Option<usize>,
) -> AppResult<Vec<KbSearchHit>> {
    let pool = db::pool()?;
    search_knowledge_base_in_pool(&pool, &kb_ids, &query, top_k).await
}

// =========================================================================
// 6. Long-Term Memory
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryEntry {
    pub id: String,
    pub scope: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    pub category: String,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_conversation_id: Option<String>,
    pub enabled: bool,
    pub pinned: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryInput {
    #[serde(default = "default_global_scope")]
    pub scope: String,
    #[serde(default)]
    pub workspace_id: Option<String>,
    #[serde(default = "default_fact_category")]
    pub category: String,
    pub content: String,
    #[serde(default)]
    pub source_conversation_id: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub pinned: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryUpdateInput {
    pub id: String,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub workspace_id: Option<Option<String>>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub pinned: Option<bool>,
}

type MemoryRow = (
    String,
    String,
    Option<String>,
    String,
    String,
    Option<String>,
    i64,
    i64,
    i64,
    i64,
);

fn memory_from_row(row: MemoryRow) -> MemoryEntry {
    MemoryEntry {
        id: row.0,
        scope: row.1,
        workspace_id: row.2,
        category: row.3,
        content: row.4,
        source_conversation_id: row.5,
        enabled: row.6 != 0,
        pinned: row.7 != 0,
        created_at: row.8,
        updated_at: row.9,
    }
}

fn sanitize_memory_scope(raw: &str) -> String {
    match raw.trim() {
        "workspace" => "workspace".to_string(),
        _ => "global".to_string(),
    }
}

fn sanitize_memory_category(raw: &str) -> String {
    match raw.trim() {
        "preference" | "fact" | "decision" | "workflow" => raw.trim().to_string(),
        _ => "fact".to_string(),
    }
}

pub async fn list_memories_in_pool(
    pool: &SqlitePool,
    workspace_id: Option<String>,
) -> AppResult<Vec<MemoryEntry>> {
    let rows = if let Some(ws_id) = workspace_id.filter(|s| !s.trim().is_empty()) {
        sqlx::query_as::<_, MemoryRow>(
            "SELECT id, scope, workspace_id, category, content, source_conversation_id, enabled, pinned, created_at, updated_at
             FROM memories
             WHERE scope = 'global' OR workspace_id = ?1
             ORDER BY pinned DESC, updated_at DESC",
        )
        .bind(ws_id)
        .fetch_all(pool)
        .await?
    } else {
        sqlx::query_as::<_, MemoryRow>(
            "SELECT id, scope, workspace_id, category, content, source_conversation_id, enabled, pinned, created_at, updated_at
             FROM memories
             ORDER BY pinned DESC, updated_at DESC",
        )
        .fetch_all(pool)
        .await?
    };

    Ok(rows.into_iter().map(memory_from_row).collect())
}

pub async fn save_memory_in_pool(pool: &SqlitePool, input: MemoryInput) -> AppResult<MemoryEntry> {
    let content = input.content.trim().to_string();
    if content.is_empty() {
        return Err(AppError::InvalidInput("记忆内容不能为空".into()));
    }
    let id = format!("mem_{}", Uuid::new_v4().simple());
    let scope = sanitize_memory_scope(&input.scope);
    let category = sanitize_memory_category(&input.category);
    let now = now_ms();

    sqlx::query(
        "INSERT INTO memories
         (id, scope, workspace_id, category, content, source_conversation_id, enabled, pinned, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
    )
    .bind(&id)
    .bind(&scope)
    .bind(&input.workspace_id)
    .bind(&category)
    .bind(&content)
    .bind(&input.source_conversation_id)
    .bind(if input.enabled { 1_i64 } else { 0_i64 })
    .bind(if input.pinned { 1_i64 } else { 0_i64 })
    .bind(now)
    .bind(now)
    .execute(pool)
    .await?;

    Ok(MemoryEntry {
        id,
        scope,
        workspace_id: input.workspace_id,
        category,
        content,
        source_conversation_id: input.source_conversation_id,
        enabled: input.enabled,
        pinned: input.pinned,
        created_at: now,
        updated_at: now,
    })
}

pub async fn toggle_memory_pin_in_pool(
    pool: &SqlitePool,
    id: &str,
    pinned: bool,
) -> AppResult<MemoryEntry> {
    let row = sqlx::query_as::<_, MemoryRow>(
        "SELECT id, scope, workspace_id, category, content, source_conversation_id, enabled, pinned, created_at, updated_at
         FROM memories WHERE id = ?1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("memory {id}")))?;

    let mut mem = memory_from_row(row);
    mem.pinned = pinned;
    mem.updated_at = now_ms();

    sqlx::query("UPDATE memories SET pinned = ?2, updated_at = ?3 WHERE id = ?1")
        .bind(&mem.id)
        .bind(if mem.pinned { 1_i64 } else { 0_i64 })
        .bind(mem.updated_at)
        .execute(pool)
        .await?;

    Ok(mem)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn list_memories(workspace_id: Option<String>) -> AppResult<Vec<MemoryEntry>> {
    let pool = db::pool()?;
    list_memories_in_pool(&pool, workspace_id).await
}

#[tauri::command]
pub async fn save_memory(input: MemoryInput) -> AppResult<MemoryEntry> {
    let pool = db::pool()?;
    save_memory_in_pool(&pool, input).await
}

#[tauri::command]
pub async fn update_memory(input: MemoryUpdateInput) -> AppResult<MemoryEntry> {
    let pool = db::pool()?;
    let row = sqlx::query_as::<_, MemoryRow>(
        "SELECT id, scope, workspace_id, category, content, source_conversation_id, enabled, pinned, created_at, updated_at
         FROM memories WHERE id = ?1",
    )
    .bind(&input.id)
    .fetch_optional(&pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("memory {}", input.id)))?;

    let mut mem = memory_from_row(row);
    if let Some(scope) = input.scope {
        mem.scope = sanitize_memory_scope(&scope);
    }
    if let Some(ws) = input.workspace_id {
        mem.workspace_id = ws;
    }
    if let Some(category) = input.category {
        mem.category = sanitize_memory_category(&category);
    }
    if let Some(content) = input.content {
        let trimmed = content.trim();
        if trimmed.is_empty() {
            return Err(AppError::InvalidInput("记忆内容不能为空".into()));
        }
        mem.content = trimmed.to_string();
    }
    if let Some(enabled) = input.enabled {
        mem.enabled = enabled;
    }
    if let Some(pinned) = input.pinned {
        mem.pinned = pinned;
    }
    mem.updated_at = now_ms();

    sqlx::query(
        "UPDATE memories
         SET scope = ?2, workspace_id = ?3, category = ?4, content = ?5, enabled = ?6, pinned = ?7, updated_at = ?8
         WHERE id = ?1",
    )
    .bind(&mem.id)
    .bind(&mem.scope)
    .bind(&mem.workspace_id)
    .bind(&mem.category)
    .bind(&mem.content)
    .bind(if mem.enabled { 1_i64 } else { 0_i64 })
    .bind(if mem.pinned { 1_i64 } else { 0_i64 })
    .bind(mem.updated_at)
    .execute(&pool)
    .await?;

    Ok(mem)
}

#[tauri::command]
pub async fn toggle_memory_pin(id: String, pinned: bool) -> AppResult<MemoryEntry> {
    let pool = db::pool()?;
    toggle_memory_pin_in_pool(&pool, &id, pinned).await
}

#[tauri::command]
pub async fn delete_memory(id: String) -> AppResult<()> {
    let pool = db::pool()?;
    sqlx::query("DELETE FROM memories WHERE id = ?1")
        .bind(&id)
        .execute(&pool)
        .await?;
    Ok(())
}

// =========================================================================
// 7. Scheduled Automations & Background Cron Ticker
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationTask {
    pub id: String,
    pub name: String,
    pub cron_expr: String,
    pub prompt: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_profile_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_run_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_run_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_status: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub cron_expr: String,
    pub prompt: String,
    #[serde(default)]
    pub workspace_id: Option<String>,
    #[serde(default)]
    pub agent_profile_id: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationRun {
    pub id: String,
    pub automation_id: String,
    pub status: String,
    pub started_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conversation_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationRunInput {
    #[serde(default)]
    pub id: Option<String>,
    pub automation_id: String,
    pub status: String,
    #[serde(default)]
    pub started_at: Option<i64>,
    #[serde(default)]
    pub finished_at: Option<i64>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub conversation_id: Option<String>,
    #[serde(default)]
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationDueEvent {
    pub automation_id: String,
    pub name: String,
    pub prompt: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_profile_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

type AutomationRow = (
    String,
    String,
    String,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    i64,
    Option<i64>,
    Option<i64>,
    Option<String>,
    i64,
    i64,
);

fn automation_from_row(row: AutomationRow) -> AutomationTask {
    AutomationTask {
        id: row.0,
        name: row.1,
        cron_expr: row.2,
        prompt: row.3,
        workspace_id: row.4,
        agent_profile_id: row.5,
        model: row.6,
        enabled: row.7 != 0,
        last_run_at: row.8,
        next_run_at: row.9,
        last_status: row.10,
        created_at: row.11,
        updated_at: row.12,
    }
}

/// 解析 5 字段标准 Cron（如 `"0 9 * * 1-5"`）或 6/7 字段 Cron，按本机时区（`chrono::Local`）计算下一次触发时间戳（ms）。
pub(crate) fn compute_next_run_ms(cron_expr: &str, after_ms: i64) -> AppResult<i64> {
    let trimmed = cron_expr.trim();
    let fields: Vec<&str> = trimmed.split_whitespace().collect();
    let normalized = match fields.len() {
        5 => format!("0 {trimmed}"),
        6 | 7 => trimmed.to_string(),
        _ => {
            return Err(AppError::InvalidInput(format!(
                "Cron 表达式必须为 5 段或 6/7 段格式: {trimmed}"
            )))
        }
    };

    let schedule = Schedule::from_str(&normalized)
        .map_err(|e| AppError::InvalidInput(format!("无效的 Cron 表达式 ({trimmed}): {e}")))?;
    let base_local = DateTime::<Utc>::from_timestamp_millis(after_ms)
        .map(|dt| dt.with_timezone(&Local))
        .unwrap_or_else(Local::now);
    let next = schedule
        .after(&base_local)
        .next()
        .ok_or_else(|| AppError::InvalidInput("Cron 表达式无后续触发时间".into()))?;
    Ok(next.timestamp_millis())
}

#[tauri::command]
pub async fn list_automations() -> AppResult<Vec<AutomationTask>> {
    let pool = db::pool()?;
    let rows = sqlx::query_as::<_, AutomationRow>(
        "SELECT id, name, cron_expr, prompt, workspace_id, agent_profile_id, model,
                enabled, last_run_at, next_run_at, last_status, created_at, updated_at
         FROM automations
         ORDER BY updated_at DESC",
    )
    .fetch_all(&pool)
    .await?;
    Ok(rows.into_iter().map(automation_from_row).collect())
}

#[tauri::command]
pub async fn upsert_automation(input: AutomationInput) -> AppResult<AutomationTask> {
    let pool = db::pool()?;
    let name = input.name.trim().to_string();
    let cron_expr = input.cron_expr.trim().to_string();
    let prompt = input.prompt.trim().to_string();
    if name.is_empty() || prompt.is_empty() {
        return Err(AppError::InvalidInput("自动化任务名称和提示词不能为空".into()));
    }

    let now = now_ms();
    let next_run_at = if input.enabled {
        Some(compute_next_run_ms(&cron_expr, now)?)
    } else {
        // 即使禁用也校验 cron 语法正确性
        let _ = compute_next_run_ms(&cron_expr, now)?;
        None
    };

    let id = input
        .id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("auto_{}", Uuid::new_v4().simple()));

    let existing = sqlx::query_as::<_, (Option<i64>, Option<String>, i64)>(
        "SELECT last_run_at, last_status, created_at FROM automations WHERE id = ?1",
    )
    .bind(&id)
    .fetch_optional(&pool)
    .await?;

    let (last_run_at, last_status, created_at) = existing.unwrap_or((None, None, now));

    sqlx::query(
        "INSERT INTO automations
         (id, name, cron_expr, prompt, workspace_id, agent_profile_id, model,
          enabled, last_run_at, next_run_at, last_status, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
         ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          cron_expr = excluded.cron_expr,
          prompt = excluded.prompt,
          workspace_id = excluded.workspace_id,
          agent_profile_id = excluded.agent_profile_id,
          model = excluded.model,
          enabled = excluded.enabled,
          next_run_at = excluded.next_run_at,
          updated_at = excluded.updated_at",
    )
    .bind(&id)
    .bind(&name)
    .bind(&cron_expr)
    .bind(&prompt)
    .bind(&input.workspace_id)
    .bind(&input.agent_profile_id)
    .bind(&input.model)
    .bind(if input.enabled { 1_i64 } else { 0_i64 })
    .bind(last_run_at)
    .bind(next_run_at)
    .bind(&last_status)
    .bind(created_at)
    .bind(now)
    .execute(&pool)
    .await?;

    Ok(AutomationTask {
        id,
        name,
        cron_expr,
        prompt,
        workspace_id: input.workspace_id,
        agent_profile_id: input.agent_profile_id,
        model: input.model,
        enabled: input.enabled,
        last_run_at,
        next_run_at,
        last_status,
        created_at,
        updated_at: now,
    })
}

#[tauri::command]
pub async fn delete_automation(id: String) -> AppResult<()> {
    let pool = db::pool()?;
    sqlx::query("DELETE FROM automations WHERE id = ?1")
        .bind(&id)
        .execute(&pool)
        .await?;
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn list_automation_runs(
    automation_id: Option<String>,
    limit: Option<i64>,
) -> AppResult<Vec<AutomationRun>> {
    let pool = db::pool()?;
    let limit = limit.unwrap_or(50).clamp(1, 200);
    let rows = if let Some(aid) = automation_id.filter(|s| !s.trim().is_empty()) {
        sqlx::query_as::<
            _,
            (
                String,
                String,
                String,
                i64,
                Option<i64>,
                Option<String>,
                Option<String>,
                Option<String>,
            ),
        >(
            "SELECT id, automation_id, status, started_at, finished_at, summary, conversation_id, error_message
             FROM automation_runs
             WHERE automation_id = ?1
             ORDER BY started_at DESC
             LIMIT ?2",
        )
        .bind(aid)
        .bind(limit)
        .fetch_all(&pool)
        .await?
    } else {
        sqlx::query_as::<
            _,
            (
                String,
                String,
                String,
                i64,
                Option<i64>,
                Option<String>,
                Option<String>,
                Option<String>,
            ),
        >(
            "SELECT id, automation_id, status, started_at, finished_at, summary, conversation_id, error_message
             FROM automation_runs
             ORDER BY started_at DESC
             LIMIT ?1",
        )
        .bind(limit)
        .fetch_all(&pool)
        .await?
    };

    Ok(rows
        .into_iter()
        .map(|r| AutomationRun {
            id: r.0,
            automation_id: r.1,
            status: r.2,
            started_at: r.3,
            finished_at: r.4,
            summary: r.5,
            conversation_id: r.6,
            error_message: r.7,
        })
        .collect())
}

#[tauri::command]
pub async fn record_automation_run(input: AutomationRunInput) -> AppResult<AutomationRun> {
    let pool = db::pool()?;
    let id = input
        .id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("run_{}", Uuid::new_v4().simple()));
    let status = match input.status.trim() {
        "running" | "success" | "failed" => input.status.trim().to_string(),
        _ => "success".to_string(),
    };
    let started_at = input.started_at.unwrap_or_else(now_ms);

    sqlx::query(
        "INSERT INTO automation_runs
         (id, automation_id, status, started_at, finished_at, summary, conversation_id, error_message)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(id) DO UPDATE SET
          status = excluded.status,
          finished_at = excluded.finished_at,
          summary = excluded.summary,
          conversation_id = excluded.conversation_id,
          error_message = excluded.error_message",
    )
    .bind(&id)
    .bind(&input.automation_id)
    .bind(&status)
    .bind(started_at)
    .bind(input.finished_at)
    .bind(&input.summary)
    .bind(&input.conversation_id)
    .bind(&input.error_message)
    .execute(&pool)
    .await?;

    let _ = sqlx::query(
        "UPDATE automations
         SET last_run_at = ?2, last_status = ?3, updated_at = ?4
         WHERE id = ?1",
    )
    .bind(&input.automation_id)
    .bind(started_at)
    .bind(&status)
    .bind(now_ms())
    .execute(&pool)
    .await;

    Ok(AutomationRun {
        id,
        automation_id: input.automation_id,
        status,
        started_at,
        finished_at: input.finished_at,
        summary: input.summary,
        conversation_id: input.conversation_id,
        error_message: input.error_message,
    })
}

/// 后台定时轮询到期 Cron 任务并通过 `"automation-due"` 事件推送给前端执行。
pub fn spawn_automation_ticker(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(15));
        loop {
            interval.tick().await;
            let Ok(pool) = db::pool() else { continue };
            let now = now_ms();
            let Ok(due_rows) = sqlx::query_as::<_, AutomationRow>(
                "SELECT id, name, cron_expr, prompt, workspace_id, agent_profile_id, model,
                        enabled, last_run_at, next_run_at, last_status, created_at, updated_at
                 FROM automations
                 WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?1",
            )
            .bind(now)
            .fetch_all(&pool)
            .await
            else {
                continue;
            };

            for row in due_rows {
                let task = automation_from_row(row);
                let next_run = compute_next_run_ms(&task.cron_expr, now).ok();
                let _ = sqlx::query(
                    "UPDATE automations
                     SET last_run_at = ?2, next_run_at = ?3, last_status = 'running', updated_at = ?2
                     WHERE id = ?1",
                )
                .bind(&task.id)
                .bind(now)
                .bind(next_run)
                .execute(&pool)
                .await;

                let payload = AutomationDueEvent {
                    automation_id: task.id,
                    name: task.name,
                    prompt: task.prompt,
                    workspace_id: task.workspace_id,
                    agent_profile_id: task.agent_profile_id,
                    model: task.model,
                };
                if let Err(e) = app.emit("automation-due", &payload) {
                    log::warn!("failed to emit automation-due event: {e}");
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;
    use std::fs;
    use tempfile::tempdir;

    async fn fresh_pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        db::apply_migrations(&pool).await.unwrap();
        pool
    }

    #[tokio::test]
    async fn kb_chunking_ingestion_and_hybrid_fts_cosine_search() {
        let pool = fresh_pool().await;
        let dir = tempdir().unwrap();

        let doc_a = dir.path().join("architecture.md");
        fs::write(
            &doc_a,
            "# Claw 2.0 架构手册\n\nClaw 2.0 采用 Tauri 2 + SQLite WAL + FTS5 混合检索引擎，支持本地知识库 RAG、文件补丁回滚检查点以及 MCP 2025 Streamable HTTP 协议。",
        )
        .unwrap();

        let doc_b = dir.path().join("cooking.md");
        fs::write(&doc_b, "# 晚餐菜谱\n\n番茄炒蛋需要准备两个鸡蛋和两个番茄。").unwrap();

        let kb = create_knowledge_base_in_pool(
            &pool,
            "工程知识库".to_string(),
            "技术架构资料".to_string(),
            None,
        )
        .await
        .unwrap();

        let docs = ingest_kb_paths_in_pool(
            &pool,
            &kb.id,
            vec![
                doc_a.to_string_lossy().to_string(),
                doc_b.to_string_lossy().to_string(),
            ],
        )
        .await
        .unwrap();
        assert_eq!(docs.len(), 2);
        assert!(docs.iter().all(|d| d.chunk_count >= 1));

        let hits = search_knowledge_base_in_pool(
            &pool,
            std::slice::from_ref(&kb.id),
            "Streamable HTTP 知识库",
            Some(3),
        )
        .await
        .unwrap();
        assert!(!hits.is_empty());
        assert_eq!(hits[0].document_title, "architecture.md");
        assert!(hits[0].score > 0.2);

        // Verify SQL-level kb_id filtering isolates knowledge bases cleanly
        let kb_other = create_knowledge_base_in_pool(
            &pool,
            "其他知识库".to_string(),
            "无关内容".to_string(),
            None,
        )
        .await
        .unwrap();
        let other_hits = search_knowledge_base_in_pool(
            &pool,
            std::slice::from_ref(&kb_other.id),
            "Streamable HTTP",
            Some(5),
        )
        .await
        .unwrap();
        assert!(other_hits.is_empty());
    }

    #[test]
    fn skill_scanner_parses_frontmatter_and_saves_local_skill() {
        let dir = tempdir().unwrap();
        let skills_root = dir.path().join("skills");

        let saved = save_skill_to_root(
            &skills_root,
            "workspace",
            "Release Checklist",
            "Verify build, tests and changelog before tagging a release.",
            "# Steps\n1. Run tests\n2. Check diff",
        )
        .unwrap();

        assert_eq!(saved.name, "Release Checklist");
        assert_eq!(saved.source, "workspace");
        assert!(Path::new(&saved.path).is_file());

        let scanned = scan_skills_in_roots(&[("workspace", skills_root)]);
        assert_eq!(scanned.len(), 1);
        assert_eq!(scanned[0].name, "Release Checklist");
        assert!(scanned[0].description.contains("changelog"));
    }

    #[test]
    fn cron_parser_handles_5_field_and_6_field_expressions() {
        let now = Utc::now().timestamp_millis();
        let next5 = compute_next_run_ms("*/5 * * * *", now).unwrap();
        assert!(next5 > now);

        let next6 = compute_next_run_ms("0 0 9 * * 1-5", now).unwrap();
        assert!(next6 > now);

        assert!(compute_next_run_ms("not a cron", now).is_err());
    }

    #[tokio::test]
    async fn workspace_context_loads_rules_files() {
        let pool = fresh_pool().await;
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("AGENTS.md"), "# Workspace Rules\nUse strict TS.").unwrap();
        fs::create_dir_all(dir.path().join(".claw")).unwrap();
        fs::write(dir.path().join(".claw/rules.md"), "Always run cargo test.").unwrap();
        fs::write(dir.path().join(".cursorrules"), "Follow project style.").unwrap();

        let ws = create_workspace_in_pool(
            &pool,
            WorkspaceInput {
                name: "Claw Repo".to_string(),
                root_path: dir.path().to_string_lossy().to_string(),
                default_model: Some("claude-sonnet-4-6".to_string()),
                approval_mode: Some("workspace-auto".to_string()),
            },
        )
        .await
        .unwrap();

        let ctx = load_workspace_context_in_pool(&pool, &ws.id)
            .await
            .unwrap();
        assert_eq!(ctx.workspace.name, "Claw Repo");
        assert_eq!(ctx.rules_files.len(), 3);
        assert_eq!(ctx.rules_files[0].name, "AGENTS.md");
        assert_eq!(ctx.rules_files[1].name, ".claw/rules.md");
        assert_eq!(ctx.rules_files[2].name, ".cursorrules");
        assert!(!ctx.git_status.is_repo);
        assert!(ctx.git_status.branch.is_none());
    }

    #[test]
    fn save_skill_deduplicates_frontmatter_and_delete_local_skill_removes_empty_dir() {
        let dir = tempdir().unwrap();
        let skills_root = dir.path().join(".claw").join("skills");

        let saved = save_skill_to_root(
            &skills_root,
            "workspace",
            "Code Review",
            "Strict review rules",
            "---\nname: Duplicate\ndescription: Old\n---\n\n# Real Body\nCheck everything.",
        )
        .unwrap();

        let content = fs::read_to_string(&saved.path).unwrap();
        assert_eq!(content.matches("\n---\n").count(), 1);
        assert!(content.starts_with("---\nname: Code Review\n"));
        assert!(content.contains("# Real Body"));
        assert!(!content.contains("Duplicate"));

        // Reject arbitrary non-skill path
        let outside = dir.path().join("outside.md");
        fs::write(&outside, "x").unwrap();
        assert!(delete_local_skill_with_home(outside.to_str().unwrap(), Some(dir.path())).is_err());

        // Delete managed workspace skill cleanly and prune empty dir
        let skill_dir = Path::new(&saved.path).parent().unwrap().to_path_buf();
        delete_local_skill_with_home(&saved.path, Some(dir.path())).unwrap();
        assert!(!Path::new(&saved.path).exists());
        assert!(!skill_dir.exists());
    }

    #[tokio::test]
    async fn memory_pin_persists_and_sorts_pinned_first() {
        let pool = fresh_pool().await;
        let m1 = save_memory_in_pool(
            &pool,
            MemoryInput {
                scope: "global".to_string(),
                workspace_id: None,
                category: "fact".to_string(),
                content: "First memory".to_string(),
                source_conversation_id: None,
                enabled: true,
                pinned: false,
            },
        )
        .await
        .unwrap();
        let m2 = save_memory_in_pool(
            &pool,
            MemoryInput {
                scope: "global".to_string(),
                workspace_id: None,
                category: "fact".to_string(),
                content: "Second memory".to_string(),
                source_conversation_id: None,
                enabled: true,
                pinned: false,
            },
        )
        .await
        .unwrap();
        assert!(!m1.pinned);
        assert!(!m2.pinned);

        let toggled = toggle_memory_pin_in_pool(&pool, &m1.id, true)
            .await
            .unwrap();
        assert!(toggled.pinned);

        let listed = list_memories_in_pool(&pool, None).await.unwrap();
        assert_eq!(listed[0].id, m1.id);
        assert!(listed[0].pinned);
    }

    #[test]
    fn cron_parser_evaluates_in_local_timezone() {
        use chrono::Timelike;
        let now_local = Local::now();
        let next_ms = compute_next_run_ms("0 9 * * *", now_local.timestamp_millis()).unwrap();
        let next_local = DateTime::<Utc>::from_timestamp_millis(next_ms)
            .unwrap()
            .with_timezone(&Local);
        assert_eq!(next_local.hour(), 9);
        assert_eq!(next_local.minute(), 0);
    }
}
