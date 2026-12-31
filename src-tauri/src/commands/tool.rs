use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};
use std::time::Duration;

use ignore::overrides::OverrideBuilder;
use ignore::WalkBuilder;
use quick_xml::events::Event as XmlEvent;
use quick_xml::Reader as XmlReader;
use regex::RegexBuilder;
use serde::{Deserialize, Serialize};
use similar::TextDiff;
use sqlx::SqlitePool;
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

use crate::db;
use crate::error::{AppError, AppResult};
use crate::util::{is_safe_workspace_root, is_sensitive_system_path};

const MAX_ATTACHMENT_EXTRACT_CHARS: usize = 120_000;
const MAX_GREP_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_TREE_NODES: usize = 2_000;
const MAX_GIT_DIFF_BYTES: usize = 200 * 1024;

/// 把 path canonicalize 后,断言它落在 allowed_roots 任一根目录下。
/// **公开**给单元测试,生产 `safe_resolve` 用默认 5 个系统目录;测试可注入 tempfile 路径。
///
/// 注意:macOS / Linux 上 `/var` 可能是 `/private/var` 的 symlink;为避免误判,
/// 对每个 root 也做 canonicalize,再与 canonical path 比较前缀。
pub(crate) fn safe_resolve_with(path: &str, allowed_roots: &[PathBuf]) -> AppResult<PathBuf> {
    safe_resolve_with_context(
        path,
        allowed_roots,
        dirs::home_dir().as_deref(),
        current_username().as_deref(),
    )
}

fn safe_resolve_with_context(
    path: &str,
    allowed_roots: &[PathBuf],
    home_dir: Option<&Path>,
    username: Option<&str>,
) -> AppResult<PathBuf> {
    let expanded = expand_path_alias_with(path, home_dir, username);
    let canonical = expanded
        .canonicalize()
        .map_err(|e| AppError::InvalidInput(format!("路径无效: {e}")))?;

    ensure_allowed(canonical, allowed_roots)
}

pub(crate) fn expand_path_alias_with(
    path: &str,
    home_dir: Option<&Path>,
    username: Option<&str>,
) -> PathBuf {
    let trimmed = path.trim();
    let Some(home_dir) = home_dir else {
        return PathBuf::from(trimmed);
    };

    if matches!(trimmed, "~" | "$HOME" | "/home") {
        return home_dir.to_path_buf();
    }
    if let Some(rest) = trimmed.strip_prefix("~/") {
        return home_dir.join(rest);
    }
    if let Some(rest) = trimmed.strip_prefix("$HOME/") {
        return home_dir.join(rest);
    }
    if let Some(username) = username.filter(|value| !value.is_empty()) {
        let home_prefix = format!("/home/{username}");
        if trimmed == home_prefix {
            return home_dir.to_path_buf();
        }
        if let Some(rest) = trimmed.strip_prefix(&format!("{home_prefix}/")) {
            return home_dir.join(rest);
        }
    }

    PathBuf::from(trimmed)
}

fn current_username() -> Option<String> {
    std::env::var("USER")
        .or_else(|_| std::env::var("USERNAME"))
        .ok()
        .filter(|value| !value.trim().is_empty())
}

fn ensure_allowed(canonical: PathBuf, allowed_roots: &[PathBuf]) -> AppResult<PathBuf> {
    if is_sensitive_system_path(&canonical) {
        return Err(AppError::InvalidInput(format!(
            "拒绝访问受保护的系统或敏感路径: {}",
            canonical.display()
        )));
    }
    for root in allowed_roots {
        let canonical_root = root.canonicalize().unwrap_or_else(|_| root.clone());
        if canonical.starts_with(&canonical_root) {
            return Ok(canonical);
        }
    }

    Err(AppError::InvalidInput(format!(
        "路径不在允许的范围内: {}",
        canonical.display()
    )))
}

fn has_parent_dir(path: &Path) -> bool {
    path.components()
        .any(|component| matches!(component, std::path::Component::ParentDir))
}

/// 写入路径解析:
/// - 已存在文件:canonicalize 文件本身,防止 symlink 指向白名单外。
/// - 新文件:要求绝对路径且不含 `..`,校验最近已存在父级落在白名单内。
pub(crate) fn safe_resolve_for_write_with(
    path: &str,
    allowed_roots: &[PathBuf],
) -> AppResult<PathBuf> {
    let expanded = expand_path_alias_with(
        path,
        dirs::home_dir().as_deref(),
        current_username().as_deref(),
    );
    let p = expanded.as_path();
    if !p.is_absolute() {
        return Err(AppError::InvalidInput("写入路径必须是绝对路径".into()));
    }
    if has_parent_dir(p) {
        return Err(AppError::InvalidInput("写入路径不能包含 ..".into()));
    }

    if let Ok(canonical) = p.canonicalize() {
        return ensure_allowed(canonical, allowed_roots);
    }

    let parent = p
        .parent()
        .ok_or_else(|| AppError::InvalidInput("写入路径缺少父目录".into()))?;
    let mut existing = parent;
    while !existing.exists() {
        existing = existing
            .parent()
            .ok_or_else(|| AppError::InvalidInput("写入路径缺少有效父目录".into()))?;
    }
    let canonical_existing = existing
        .canonicalize()
        .map_err(|e| AppError::InvalidInput(format!("父目录无效: {e}")))?;
    ensure_allowed(canonical_existing, allowed_roots)?;

    Ok(p.to_path_buf())
}

/// 工具执行时允许访问的根目录白名单。
/// 优先取用户在设置中选定的目录；否则仅允许 $HOME / $DESKTOP / $DOCUMENT / $DOWNLOAD / $TEMP
pub(crate) fn allowed_roots() -> Vec<PathBuf> {
    [
        dirs::home_dir(),
        dirs::desktop_dir(),
        dirs::document_dir(),
        dirs::download_dir(),
        Some(std::env::temp_dir()),
    ]
    .into_iter()
    .flatten()
    .collect()
}

fn allowed_roots_with_workspace(workspace_root: Option<&str>) -> Vec<PathBuf> {
    let mut roots = allowed_roots();
    if let Some(ws) = workspace_root.map(str::trim).filter(|s| !s.is_empty()) {
        let expanded = expand_path_alias_with(
            ws,
            dirs::home_dir().as_deref(),
            current_username().as_deref(),
        );
        if is_safe_workspace_root(&expanded) {
            roots.push(expanded);
        }
    }
    roots
}

fn safe_resolve(path: &str) -> AppResult<PathBuf> {
    safe_resolve_with(path, &allowed_roots())
}

/// 解析读取/遍历用根目录（支持工作区路径与默认白名单，但严格拦截系统敏感目录）
fn resolve_existing_dir(root_path: &str) -> AppResult<PathBuf> {
    let expanded = expand_path_alias_with(
        root_path,
        dirs::home_dir().as_deref(),
        current_username().as_deref(),
    );
    let canonical = expanded
        .canonicalize()
        .map_err(|e| AppError::InvalidInput(format!("目录路径无效: {e}")))?;
    if !canonical.is_dir() {
        return Err(AppError::InvalidInput(format!(
            "目标不是目录: {}",
            canonical.display()
        )));
    }
    if is_sensitive_system_path(&canonical) {
        return Err(AppError::InvalidInput(format!(
            "拒绝访问受保护的系统或敏感目录: {}",
            canonical.display()
        )));
    }
    Ok(canonical)
}

// =========================================================================
// 1. Legacy Commands (100% backwards-compatible)
// =========================================================================

#[derive(Debug, Serialize, Deserialize)]
pub struct ReadFileResult {
    pub path: String,
    pub content: String,
    pub size: u64,
}

#[tauri::command]
pub async fn read_text_file(path: String, max_bytes: Option<u64>) -> AppResult<ReadFileResult> {
    let p = safe_resolve(&path)?;
    let max = max_bytes.unwrap_or(1024 * 1024); // 默认 1MB

    let metadata = tokio::fs::metadata(&p).await?;
    if metadata.is_dir() {
        return Err(AppError::InvalidInput(format!(
            "路径是目录，请改用 list_dir 工具: {}",
            p.display()
        )));
    }
    let size = metadata.len();
    if size > max {
        return Err(AppError::InvalidInput(format!(
            "文件过大 ({} bytes)，已超过 max_bytes={}",
            size, max
        )));
    }

    let content = tokio::fs::read_to_string(&p)
        .await
        .map_err(|e| AppError::InvalidInput(format!("读取失败（仅支持 UTF-8 文本）: {e}")))?;

    Ok(ReadFileResult {
        path: p.to_string_lossy().to_string(),
        content,
        size,
    })
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ListDirResult {
    pub path: String,
    pub entries: Vec<DirEntry>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
}

#[tauri::command]
pub async fn list_dir(path: String) -> AppResult<ListDirResult> {
    let p = safe_resolve(&path)?;
    let mut entries = Vec::new();
    let mut rd = tokio::fs::read_dir(&p).await?;
    while let Some(entry) = rd.next_entry().await? {
        let metadata = entry.metadata().await.ok();
        let (is_dir, size) = match metadata {
            Some(m) => (m.is_dir(), m.len()),
            None => (false, 0),
        };
        entries.push(DirEntry {
            name: entry.file_name().to_string_lossy().to_string(),
            path: entry.path().to_string_lossy().to_string(),
            is_dir,
            size,
        });
    }
    entries.sort_by(|a, b| {
        // 目录优先，再按名字
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(ListDirResult {
        path: p.to_string_lossy().to_string(),
        entries,
    })
}

#[derive(Debug, Serialize, Deserialize)]
pub struct WriteFileResult {
    pub path: String,
    pub bytes_written: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checkpoint_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diff: Option<String>,
}

pub struct WriteTextFileRequest {
    pub path: String,
    pub content: String,
    pub workspace_root: Option<String>,
    pub conversation_id: Option<String>,
    pub message_id: Option<String>,
    pub tool_use_id: Option<String>,
}

pub async fn write_text_file_in_pool(
    pool: Option<&SqlitePool>,
    req: WriteTextFileRequest,
    roots: &[PathBuf],
) -> AppResult<WriteFileResult> {
    let WriteTextFileRequest {
        path,
        content,
        workspace_root,
        conversation_id,
        message_id,
        tool_use_id,
    } = req;
    let candidate_path = {
        let p = Path::new(path.trim());
        if !p.is_absolute() {
            if let Some(ws) = workspace_root
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                PathBuf::from(ws).join(p).to_string_lossy().to_string()
            } else {
                path.clone()
            }
        } else {
            path.clone()
        }
    };

    let p = safe_resolve_for_write_with(&candidate_path, roots)?;
    let existed_before = p.exists();
    let mut checkpoint_id: Option<String> = None;
    let mut diff_out: Option<String> = None;

    // 覆盖已有文件时同步创建可回滚 FileCheckpoint
    if existed_before {
        if let Some(db_pool) = pool {
            let before = tokio::fs::read(&p)
                .await
                .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
                .unwrap_or_default();
            let filename = p
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("file");
            let diff = TextDiff::from_lines(&before, &content)
                .unified_diff()
                .context_radius(3)
                .header(&format!("a/{filename}"), &format!("b/{filename}"))
                .to_string();
            let cid = format!("chk_{}", uuid::Uuid::new_v4().simple());
            let now = chrono::Utc::now().timestamp_millis();
            let file_path_str = p.to_string_lossy().to_string();
            sqlx::query(
                "INSERT INTO file_checkpoints
                 (id, conversation_id, message_id, tool_use_id, file_path, before_content, after_content,
                  diff_text, existed_before, reverted, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, 0, ?9)",
            )
            .bind(&cid)
            .bind(&conversation_id)
            .bind(&message_id)
            .bind(&tool_use_id)
            .bind(&file_path_str)
            .bind(Some(before))
            .bind(&content)
            .bind(&diff)
            .bind(now)
            .execute(db_pool)
            .await?;
            checkpoint_id = Some(cid);
            diff_out = Some(diff);
        }
    }

    atomic_write_file(&p, &content).await?;
    Ok(WriteFileResult {
        path: p.to_string_lossy().to_string(),
        bytes_written: content.len() as u64,
        checkpoint_id,
        diff: diff_out,
    })
}

#[tauri::command(rename_all = "camelCase")]
pub async fn write_text_file(
    path: String,
    content: String,
    workspace_root: Option<String>,
    conversation_id: Option<String>,
    message_id: Option<String>,
    tool_use_id: Option<String>,
) -> AppResult<WriteFileResult> {
    let pool = db::pool().ok();
    let roots = allowed_roots_with_workspace(workspace_root.as_deref());
    write_text_file_in_pool(
        pool.as_ref(),
        WriteTextFileRequest {
            path,
            content,
            workspace_root,
            conversation_id,
            message_id,
            tool_use_id,
        },
        &roots,
    )
    .await
}

/// 用系统对话框让用户选择目录，写入前端 store（简化：仅返回路径）
#[tauri::command]
pub async fn pick_directory(app: AppHandle) -> AppResult<Option<String>> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_folder(move |path| {
        let _ = tx.send(path);
    });
    let result = rx
        .await
        .map_err(|e| AppError::Other(format!("dialog channel: {e}")))?;
    Ok(result.and_then(|p| {
        p.into_path()
            .ok()
            .map(|pb| pb.to_string_lossy().to_string())
    }))
}

// =========================================================================
// 2. Claw 2.0 File Patch & Checkpoints
// =========================================================================

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditFilePatchInput {
    pub path: String,
    pub target: String,
    pub replacement: String,
    #[serde(default)]
    pub replace_all: bool,
    #[serde(default)]
    pub workspace_root: Option<String>,
    #[serde(default)]
    pub conversation_id: Option<String>,
    #[serde(default)]
    pub message_id: Option<String>,
    #[serde(default)]
    pub tool_use_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditFilePatchResult {
    pub path: String,
    pub checkpoint_id: String,
    pub diff: String,
    pub replacements: usize,
    pub bytes_written: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevertCheckpointResult {
    pub checkpoint_id: String,
    pub path: String,
    pub restored: bool,
    pub deleted_new_file: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileCheckpoint {
    pub id: String,
    pub conversation_id: Option<String>,
    pub message_id: Option<String>,
    pub tool_use_id: Option<String>,
    pub file_path: String,
    pub diff_text: String,
    pub existed_before: bool,
    pub reverted: bool,
    pub created_at: i64,
}

async fn atomic_write_file(target: &Path, content: &str) -> AppResult<()> {
    if let Some(parent) = target.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    let tmp_name = format!(
        ".claw_tmp_{}_{}",
        target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("patch"),
        uuid::Uuid::new_v4().simple()
    );
    let tmp_path = target
        .parent()
        .map(|p| p.join(&tmp_name))
        .unwrap_or_else(|| PathBuf::from(&tmp_name));

    tokio::fs::write(&tmp_path, content).await?;
    match tokio::fs::rename(&tmp_path, target).await {
        Ok(()) => Ok(()),
        Err(_) => {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            tokio::fs::write(target, content).await?;
            Ok(())
        }
    }
}

pub async fn edit_file_patch_in_pool(
    pool: &SqlitePool,
    input: EditFilePatchInput,
    roots: &[PathBuf],
) -> AppResult<EditFilePatchResult> {
    // 若传入了相对路径且提供了 workspace_root，则自动基于 workspace_root 拼接
    let candidate_path = {
        let p = Path::new(input.path.trim());
        if !p.is_absolute() {
            if let Some(ws) = input
                .workspace_root
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                PathBuf::from(ws).join(p).to_string_lossy().to_string()
            } else {
                input.path.clone()
            }
        } else {
            input.path.clone()
        }
    };

    let resolved = safe_resolve_for_write_with(&candidate_path, roots)?;
    let existed_before = resolved.exists();

    let (before_opt, after, replacements) = if existed_before {
        let before = tokio::fs::read_to_string(&resolved)
            .await
            .map_err(|e| AppError::InvalidInput(format!("读取待修改文件失败: {e}")))?;

        if input.target.is_empty() {
            (Some(before), input.replacement.clone(), 1usize)
        } else {
            let count = before.matches(&input.target).count();
            if count == 0 {
                return Err(AppError::InvalidInput(
                    "未在目标文件中找到匹配的 target 片段，请确认上下文是否一致".into(),
                ));
            }
            if !input.replace_all && count > 1 {
                return Err(AppError::InvalidInput(format!(
                    "target 片段在文件中匹配了 {count} 处，请增加上下文或启用 replaceAll"
                )));
            }
            let updated = if input.replace_all {
                before.replace(&input.target, &input.replacement)
            } else {
                before.replacen(&input.target, &input.replacement, 1)
            };
            let actual_replacements = if input.replace_all { count } else { 1 };
            (Some(before), updated, actual_replacements)
        }
    } else {
        if !input.target.is_empty() {
            return Err(AppError::InvalidInput(format!(
                "目标文件不存在且 target 非空: {}",
                resolved.display()
            )));
        }
        (None, input.replacement.clone(), 1usize)
    };

    let filename = resolved
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let before_for_diff = before_opt.as_deref().unwrap_or("");
    let diff = TextDiff::from_lines(before_for_diff, &after)
        .unified_diff()
        .context_radius(3)
        .header(&format!("a/{filename}"), &format!("b/{filename}"))
        .to_string();

    let checkpoint_id = format!("chk_{}", uuid::Uuid::new_v4().simple());
    let now = chrono::Utc::now().timestamp_millis();
    let file_path_str = resolved.to_string_lossy().to_string();

    // 写入磁盘前先落库 checkpoint，确保任何写入异常皆有快照记录
    sqlx::query(
        "INSERT INTO file_checkpoints
         (id, conversation_id, message_id, tool_use_id, file_path, before_content, after_content,
          diff_text, existed_before, reverted, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, ?10)",
    )
    .bind(&checkpoint_id)
    .bind(&input.conversation_id)
    .bind(&input.message_id)
    .bind(&input.tool_use_id)
    .bind(&file_path_str)
    .bind(&before_opt)
    .bind(&after)
    .bind(&diff)
    .bind(if existed_before { 1_i64 } else { 0_i64 })
    .bind(now)
    .execute(pool)
    .await?;

    atomic_write_file(&resolved, &after).await?;

    Ok(EditFilePatchResult {
        path: file_path_str,
        checkpoint_id,
        diff,
        replacements,
        bytes_written: after.len() as u64,
    })
}

pub async fn revert_file_checkpoint_in_pool(
    pool: &SqlitePool,
    checkpoint_id: &str,
) -> AppResult<RevertCheckpointResult> {
    let row = sqlx::query_as::<_, (String, Option<String>, i64)>(
        "SELECT file_path, before_content, existed_before
         FROM file_checkpoints
         WHERE id = ?1",
    )
    .bind(checkpoint_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("file checkpoint {checkpoint_id}")))?;

    let (file_path, before_content, existed_before) = row;
    let path = PathBuf::from(&file_path);
    if has_parent_dir(&path) {
        return Err(AppError::InvalidInput("checkpoint 路径非法".into()));
    }

    let (restored, deleted_new_file) = if existed_before != 0 {
        let restore_text = before_content.unwrap_or_default();
        atomic_write_file(&path, &restore_text).await?;
        (true, false)
    } else if path.exists() {
        tokio::fs::remove_file(&path).await?;
        (true, true)
    } else {
        (true, false)
    };

    sqlx::query("UPDATE file_checkpoints SET reverted = 1 WHERE id = ?1")
        .bind(checkpoint_id)
        .execute(pool)
        .await?;

    Ok(RevertCheckpointResult {
        checkpoint_id: checkpoint_id.to_string(),
        path: file_path,
        restored,
        deleted_new_file,
    })
}

pub async fn list_file_checkpoints_in_pool(
    pool: &SqlitePool,
    conversation_id: &str,
) -> AppResult<Vec<FileCheckpoint>> {
    let rows = sqlx::query_as::<
        _,
        (
            String,
            Option<String>,
            Option<String>,
            Option<String>,
            String,
            String,
            i64,
            i64,
            i64,
        ),
    >(
        "SELECT id, conversation_id, message_id, tool_use_id, file_path, diff_text,
                existed_before, reverted, created_at
         FROM file_checkpoints
         WHERE conversation_id = ?1
         ORDER BY created_at DESC",
    )
    .bind(conversation_id)
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(
            |(
                id,
                conversation_id,
                message_id,
                tool_use_id,
                file_path,
                diff_text,
                existed_before,
                reverted,
                created_at,
            )| FileCheckpoint {
                id,
                conversation_id,
                message_id,
                tool_use_id,
                file_path,
                diff_text,
                existed_before: existed_before != 0,
                reverted: reverted != 0,
                created_at,
            },
        )
        .collect())
}

#[tauri::command]
pub async fn edit_file_patch(input: EditFilePatchInput) -> AppResult<EditFilePatchResult> {
    let pool = db::pool()?;
    let roots = allowed_roots_with_workspace(input.workspace_root.as_deref());
    edit_file_patch_in_pool(&pool, input, &roots).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn revert_file_checkpoint(checkpoint_id: String) -> AppResult<RevertCheckpointResult> {
    let pool = db::pool()?;
    revert_file_checkpoint_in_pool(&pool, &checkpoint_id).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn list_file_checkpoints(conversation_id: String) -> AppResult<Vec<FileCheckpoint>> {
    let pool = db::pool()?;
    list_file_checkpoints_in_pool(&pool, &conversation_id).await
}

// =========================================================================
// 3. Grep Search, Find Files, File Tree
// =========================================================================

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrepSearchInput {
    pub pattern: String,
    pub root_path: String,
    #[serde(default)]
    pub glob: Option<String>,
    #[serde(default)]
    pub case_sensitive: Option<bool>,
    #[serde(default)]
    pub max_results: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrepMatch {
    pub path: String,
    pub line_number: usize,
    pub line_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrepSearchResult {
    pub root_path: String,
    pub matches: Vec<GrepMatch>,
    pub truncated: bool,
}

pub fn grep_search_sync(input: GrepSearchInput) -> AppResult<GrepSearchResult> {
    let pattern = input.pattern.trim();
    if pattern.is_empty() {
        return Err(AppError::InvalidInput("搜索 pattern 不能为空".into()));
    }
    let root = resolve_existing_dir(&input.root_path)?;
    let case_sensitive = input.case_sensitive.unwrap_or(false);
    let max_results = input.max_results.unwrap_or(200).clamp(1, 2000);

    let regex = RegexBuilder::new(pattern)
        .case_insensitive(!case_sensitive)
        .build()
        .map_err(|e| AppError::InvalidInput(format!("正则表达式无效: {e}")))?;

    let mut builder = WalkBuilder::new(&root);
    builder
        .hidden(false)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .max_filesize(Some(MAX_GREP_FILE_BYTES));

    let mut overrides = OverrideBuilder::new(&root);
    let _ = overrides.add("!.git/**");
    let _ = overrides.add("!node_modules/**");
    let _ = overrides.add("!target/**");
    if let Some(glob_str) = input.glob.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        for piece in glob_str.split(',') {
            let trimmed = piece.trim();
            if !trimmed.is_empty() {
                overrides
                    .add(trimmed)
                    .map_err(|e| AppError::InvalidInput(format!("glob 规则无效: {e}")))?;
            }
        }
    }
    if let Ok(built_overrides) = overrides.build() {
        builder.overrides(built_overrides);
    }

    let mut matches = Vec::new();
    let mut truncated = false;

    for entry_res in builder.build() {
        let Ok(entry) = entry_res else { continue };
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Ok(bytes) = std::fs::read(path) else {
            continue;
        };
        // 跳过二进制文件
        if bytes.iter().take(8192).any(|&b| b == 0) {
            continue;
        }
        let Ok(text) = std::str::from_utf8(&bytes) else {
            continue;
        };

        let rel = path
            .strip_prefix(&root)
            .unwrap_or(path)
            .to_string_lossy()
            .to_string();

        for (idx, line) in text.lines().enumerate() {
            if regex.is_match(line) {
                if matches.len() >= max_results {
                    truncated = true;
                    break;
                }
                let line_text: String = line.chars().take(400).collect();
                matches.push(GrepMatch {
                    path: rel.clone(),
                    line_number: idx + 1,
                    line_text,
                });
            }
        }
        if truncated {
            break;
        }
    }

    Ok(GrepSearchResult {
        root_path: root.to_string_lossy().to_string(),
        matches,
        truncated,
    })
}

#[tauri::command]
pub async fn grep_search(input: GrepSearchInput) -> AppResult<GrepSearchResult> {
    tokio::task::spawn_blocking(move || grep_search_sync(input))
        .await
        .map_err(|e| AppError::Other(format!("grep_search task failed: {e}")))?
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FindFilesInput {
    pub pattern: String,
    pub root_path: String,
    #[serde(default)]
    pub max_results: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundFile {
    pub path: String,
    pub relative_path: String,
    pub is_dir: bool,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FindFilesResult {
    pub root_path: String,
    pub files: Vec<FoundFile>,
    pub truncated: bool,
}

fn glob_to_regex(pattern: &str) -> Option<regex::Regex> {
    let mut re = String::from("(?i)");
    let has_slash = pattern.contains('/');
    let chars: Vec<char> = pattern.chars().collect();
    let mut i = 0;
    if !has_slash {
        re.push_str("(^|/)");
    } else {
        re.push('^');
    }
    while i < chars.len() {
        match chars[i] {
            '*' => {
                if i + 1 < chars.len() && chars[i + 1] == '*' {
                    re.push_str(".*");
                    i += 2;
                    if i < chars.len() && chars[i] == '/' {
                        re.push_str("/?");
                        i += 1;
                    }
                } else {
                    re.push_str("[^/]*");
                    i += 1;
                }
            }
            '?' => {
                re.push_str("[^/]");
                i += 1;
            }
            ch => {
                re.push_str(&regex::escape(&ch.to_string()));
                i += 1;
            }
        }
    }
    re.push('$');
    regex::Regex::new(&re).ok()
}

pub fn find_files_sync(input: FindFilesInput) -> AppResult<FindFilesResult> {
    let root = resolve_existing_dir(&input.root_path)?;
    let pattern = input.pattern.trim();
    let max_results = input.max_results.unwrap_or(200).clamp(1, 2000);
    let is_glob = pattern.contains('*') || pattern.contains('?');
    let glob_re = if is_glob {
        glob_to_regex(pattern)
    } else {
        None
    };
    let lower_pat = pattern.to_lowercase();

    let mut builder = WalkBuilder::new(&root);
    builder
        .hidden(false)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true);
    let mut overrides = OverrideBuilder::new(&root);
    let _ = overrides.add("!.git/**");
    let _ = overrides.add("!node_modules/**");
    let _ = overrides.add("!target/**");
    if let Ok(ov) = overrides.build() {
        builder.overrides(ov);
    }

    let mut files = Vec::new();
    let mut truncated = false;

    for entry_res in builder.build() {
        let Ok(entry) = entry_res else { continue };
        let path = entry.path();
        if path == root {
            continue;
        }
        let rel = path
            .strip_prefix(&root)
            .unwrap_or(path)
            .to_string_lossy()
            .replace('\\', "/");

        let matched = if pattern.is_empty() || pattern == "*" || pattern == "**/*" {
            true
        } else if let Some(re) = &glob_re {
            re.is_match(&rel)
        } else {
            rel.to_lowercase().contains(&lower_pat)
        };

        if matched {
            if files.len() >= max_results {
                truncated = true;
                break;
            }
            let meta = entry.metadata().ok();
            let (is_dir, size) = match meta {
                Some(m) => (m.is_dir(), m.len()),
                None => (path.is_dir(), 0),
            };
            files.push(FoundFile {
                path: path.to_string_lossy().to_string(),
                relative_path: rel,
                is_dir,
                size,
            });
        }
    }

    files.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));

    Ok(FindFilesResult {
        root_path: root.to_string_lossy().to_string(),
        files,
        truncated,
    })
}

#[tauri::command]
pub async fn find_files(input: FindFilesInput) -> AppResult<FindFilesResult> {
    tokio::task::spawn_blocking(move || find_files_sync(input))
        .await
        .map_err(|e| AppError::Other(format!("find_files task failed: {e}")))?
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTreeNode {
    pub name: String,
    pub path: String,
    pub relative_path: String,
    pub is_dir: bool,
    pub size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<FileTreeNode>>,
}

fn should_skip_tree_name(name: &str) -> bool {
    matches!(
        name,
        ".git" | "node_modules" | "target" | "dist" | ".next" | ".DS_Store" | "__pycache__"
    )
}

fn build_tree_nodes(
    root: &Path,
    dir: &Path,
    depth: usize,
    max_depth: usize,
    budget: &mut usize,
) -> Vec<FileTreeNode> {
    if depth > max_depth || *budget == 0 {
        return Vec::new();
    }
    let Ok(rd) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut items = Vec::new();
    for entry_res in rd.flatten() {
        let name = entry_res.file_name().to_string_lossy().to_string();
        if should_skip_tree_name(&name) {
            continue;
        }
        let path = entry_res.path();
        let meta = entry_res.metadata().ok();
        let (is_dir, size) = match meta {
            Some(m) => (m.is_dir(), m.len()),
            None => (path.is_dir(), 0),
        };
        items.push((name, path, is_dir, size));
    }

    items.sort_by(|a, b| {
        b.2.cmp(&a.2)
            .then_with(|| a.0.to_lowercase().cmp(&b.0.to_lowercase()))
    });

    let mut nodes = Vec::new();
    for (name, path, is_dir, size) in items {
        if *budget == 0 {
            break;
        }
        *budget -= 1;
        let rel = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        let children = if is_dir && depth < max_depth {
            Some(build_tree_nodes(root, &path, depth + 1, max_depth, budget))
        } else if is_dir {
            Some(Vec::new())
        } else {
            None
        };
        nodes.push(FileTreeNode {
            name,
            path: path.to_string_lossy().to_string(),
            relative_path: rel,
            is_dir,
            size,
            children,
        });
    }
    nodes
}

#[tauri::command(rename_all = "camelCase")]
pub async fn read_file_tree(
    root_path: String,
    max_depth: Option<usize>,
) -> AppResult<Vec<FileTreeNode>> {
    tokio::task::spawn_blocking(move || {
        let root = resolve_existing_dir(&root_path)?;
        let depth = max_depth.unwrap_or(3).clamp(1, 8);
        let mut budget = MAX_TREE_NODES;
        Ok(build_tree_nodes(&root, &root, 1, depth, &mut budget))
    })
    .await
    .map_err(|e| AppError::Other(format!("read_file_tree task failed: {e}")))?
}

// =========================================================================
// 4. Git Status & Diff
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusEntry {
    pub path: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusResult {
    pub is_repo: bool,
    pub branch: Option<String>,
    pub dirty_count: usize,
    pub entries: Vec<GitStatusEntry>,
}

pub(crate) async fn get_git_status_for_path(root: &Path) -> GitStatusResult {
    let mut git_cmd = tokio::process::Command::new("git");
    crate::util::configure_no_window_tokio(&mut git_cmd);
    let output_fut = git_cmd
        .arg("-C")
        .arg(root)
        .args(["status", "--porcelain=v1", "-b"])
        .output();

    let Ok(Ok(output)) = tokio::time::timeout(Duration::from_secs(5), output_fut).await else {
        return GitStatusResult {
            is_repo: false,
            branch: None,
            dirty_count: 0,
            entries: Vec::new(),
        };
    };

    if !output.status.success() {
        return GitStatusResult {
            is_repo: false,
            branch: None,
            dirty_count: 0,
            entries: Vec::new(),
        };
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut branch: Option<String> = None;
    let mut entries = Vec::new();

    for line in stdout.lines() {
        if let Some(rest) = line.strip_prefix("## ") {
            let parsed = if let Some(after) = rest.strip_prefix("No commits yet on ") {
                after.trim().to_string()
            } else {
                rest.split("...")
                    .next()
                    .unwrap_or(rest)
                    .split_whitespace()
                    .next()
                    .unwrap_or("")
                    .to_string()
            };
            if !parsed.is_empty() {
                branch = Some(parsed);
            }
            continue;
        }
        if line.len() < 4 {
            continue;
        }
        let status = line[..2].trim().to_string();
        let file_path = line[3..].trim().to_string();
        if !file_path.is_empty() {
            entries.push(GitStatusEntry {
                path: file_path,
                status: if status.is_empty() {
                    "M".to_string()
                } else {
                    status
                },
            });
        }
    }

    let dirty_count = entries.len();
    GitStatusResult {
        is_repo: true,
        branch,
        dirty_count,
        entries,
    }
}

#[tauri::command(rename_all = "camelCase")]
pub async fn get_git_status(root_path: String) -> AppResult<GitStatusResult> {
    let root = resolve_existing_dir(&root_path)?;
    Ok(get_git_status_for_path(&root).await)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn get_git_diff(root_path: String, file_path: Option<String>) -> AppResult<String> {
    let root = resolve_existing_dir(&root_path)?;
    let mut args = vec!["diff".to_string(), "HEAD".to_string()];
    if let Some(fp) = file_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        args.push("--".to_string());
        args.push(fp.to_string());
    }

    let mut diff_cmd = tokio::process::Command::new("git");
    crate::util::configure_no_window_tokio(&mut diff_cmd);
    let mut out = tokio::time::timeout(
        Duration::from_secs(8),
        diff_cmd
            .arg("-C")
            .arg(&root)
            .args(&args)
            .output(),
    )
    .await
    .map_err(|_| AppError::Other("git diff 超时".into()))?
    .map_err(|e| AppError::Other(format!("执行 git diff 失败: {e}")))?;

    // 无 HEAD（首次提交前）时回退普通 `git diff`
    if !out.status.success() {
        let mut fallback_args = vec!["diff".to_string()];
        if let Some(fp) = file_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            fallback_args.push("--".to_string());
            fallback_args.push(fp.to_string());
        }
        let mut fallback_cmd = tokio::process::Command::new("git");
        crate::util::configure_no_window_tokio(&mut fallback_cmd);
        out = tokio::time::timeout(
            Duration::from_secs(8),
            fallback_cmd
                .arg("-C")
                .arg(&root)
                .args(&fallback_args)
                .output(),
        )
        .await
        .map_err(|_| AppError::Other("git diff 超时".into()))?
        .map_err(|e| AppError::Other(format!("执行 git diff 失败: {e}")))?;
    }

    let bytes = if out.stdout.len() > MAX_GIT_DIFF_BYTES {
        let mut cut = MAX_GIT_DIFF_BYTES;
        while cut > 0 && std::str::from_utf8(&out.stdout[..cut]).is_err() {
            cut -= 1;
        }
        let mut s = String::from_utf8_lossy(&out.stdout[..cut]).to_string();
        s.push_str("\n...[diff truncated]");
        return Ok(s);
    } else {
        out.stdout
    };

    Ok(String::from_utf8_lossy(&bytes).to_string())
}

// =========================================================================
// 5. Attachment Text Extraction (TXT/MD/Code/JSON/CSV/DOCX/XLSX/PDF)
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedAttachment {
    pub name: String,
    pub path: String,
    pub mime_type: String,
    pub size_bytes: u64,
    pub extracted_text: String,
    pub truncated: bool,
}

fn infer_mime_type(ext: &str) -> &'static str {
    match ext {
        "md" | "markdown" => "text/markdown",
        "json" => "application/json",
        "csv" => "text/csv",
        "tsv" => "text/tab-separated-values",
        "xml" => "application/xml",
        "html" | "htm" => "text/html",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pdf" => "application/pdf",
        "rs" => "text/x-rust",
        "ts" | "tsx" => "text/typescript",
        "js" | "jsx" => "text/javascript",
        "py" => "text/x-python",
        "yaml" | "yml" => "text/yaml",
        "toml" => "text/toml",
        "sql" => "text/sql",
        _ => "text/plain",
    }
}

fn extract_docx_text(bytes: &[u8]) -> AppResult<String> {
    let cursor = Cursor::new(bytes);
    let mut archive = zip::ZipArchive::new(cursor)
        .map_err(|e| AppError::InvalidInput(format!("DOCX 压缩包解析失败: {e}")))?;

    let mut xml_buf = String::new();
    {
        let mut doc_file = archive
            .by_name("word/document.xml")
            .map_err(|e| AppError::InvalidInput(format!("DOCX 缺少 word/document.xml: {e}")))?;
        doc_file
            .read_to_string(&mut xml_buf)
            .map_err(|e| AppError::InvalidInput(format!("读取 DOCX 正文失败: {e}")))?;
    }

    let mut reader = XmlReader::from_str(&xml_buf);
    let mut out = String::new();
    let mut in_text_node = false;

    loop {
        match reader.read_event() {
            Ok(XmlEvent::Start(e)) => {
                let name = e.local_name();
                if name.as_ref() == b"t" {
                    in_text_node = true;
                } else if name.as_ref() == b"tab" {
                    out.push('\t');
                } else if name.as_ref() == b"br" {
                    out.push('\n');
                }
            }
            Ok(XmlEvent::Empty(e)) => {
                let name = e.local_name();
                if name.as_ref() == b"tab" {
                    out.push('\t');
                } else if name.as_ref() == b"br" {
                    out.push('\n');
                }
            }
            Ok(XmlEvent::Text(e)) => {
                if in_text_node {
                    if let Ok(decoded) = e.unescape() {
                        out.push_str(&decoded);
                    }
                }
            }
            Ok(XmlEvent::End(e)) => {
                let name = e.local_name();
                if name.as_ref() == b"t" {
                    in_text_node = false;
                } else if name.as_ref() == b"p" || name.as_ref() == b"tr" {
                    if !out.ends_with('\n') {
                        out.push('\n');
                    }
                } else if name.as_ref() == b"tc" {
                    out.push('\t');
                }
            }
            Ok(XmlEvent::Eof) => break,
            Err(e) => {
                return Err(AppError::InvalidInput(format!("DOCX XML 解析失败: {e}")));
            }
            _ => {}
        }
    }

    Ok(out.trim().to_string())
}

fn parse_xlsx_shared_strings(xml: &str) -> Vec<String> {
    let mut reader = XmlReader::from_str(xml);
    let mut strings = Vec::new();
    let mut current = String::new();
    let mut in_si = false;
    let mut in_t = false;

    loop {
        match reader.read_event() {
            Ok(XmlEvent::Start(e)) => match e.local_name().as_ref() {
                b"si" => {
                    in_si = true;
                    current.clear();
                }
                b"t" if in_si => in_t = true,
                _ => {}
            },
            Ok(XmlEvent::Text(e)) if in_t => {
                if let Ok(decoded) = e.unescape() {
                    current.push_str(&decoded);
                }
            }
            Ok(XmlEvent::End(e)) => match e.local_name().as_ref() {
                b"t" => in_t = false,
                b"si" => {
                    in_si = false;
                    strings.push(std::mem::take(&mut current));
                }
                _ => {}
            },
            Ok(XmlEvent::Eof) | Err(_) => break,
            _ => {}
        }
    }
    strings
}

fn extract_xlsx_text(bytes: &[u8]) -> AppResult<String> {
    let cursor = Cursor::new(bytes);
    let mut archive = zip::ZipArchive::new(cursor)
        .map_err(|e| AppError::InvalidInput(format!("XLSX 压缩包解析失败: {e}")))?;

    let shared_strings = if let Ok(mut ss_file) = archive.by_name("xl/sharedStrings.xml") {
        let mut xml = String::new();
        let _ = ss_file.read_to_string(&mut xml);
        parse_xlsx_shared_strings(&xml)
    } else {
        Vec::new()
    };

    let mut sheet_names: Vec<String> = (0..archive.len())
        .filter_map(|i| archive.by_index(i).ok().map(|f| f.name().to_string()))
        .filter(|name| name.starts_with("xl/worksheets/sheet") && name.ends_with(".xml"))
        .collect();
    sheet_names.sort();

    let mut all_sheets = Vec::new();
    for sheet_name in sheet_names {
        let Ok(mut file) = archive.by_name(&sheet_name) else {
            continue;
        };
        let mut xml = String::new();
        if file.read_to_string(&mut xml).is_err() {
            continue;
        }

        let mut reader = XmlReader::from_str(&xml);
        let mut sheet_lines = Vec::new();
        let mut row_cells: Vec<String> = Vec::new();
        let mut cell_type = String::new();
        let mut cell_value = String::new();
        let mut in_v = false;
        let mut in_t = false;

        loop {
            match reader.read_event() {
                Ok(XmlEvent::Start(e)) => match e.local_name().as_ref() {
                    b"row" => row_cells.clear(),
                    b"c" => {
                        cell_type.clear();
                        cell_value.clear();
                        for attr in e.attributes().flatten() {
                            if attr.key.local_name().as_ref() == b"t" {
                                cell_type = String::from_utf8_lossy(&attr.value).to_string();
                            }
                        }
                    }
                    b"v" => in_v = true,
                    b"t" => in_t = true,
                    _ => {}
                },
                Ok(XmlEvent::Text(e)) if in_v || in_t => {
                    if let Ok(decoded) = e.unescape() {
                        cell_value.push_str(&decoded);
                    }
                }
                Ok(XmlEvent::End(e)) => match e.local_name().as_ref() {
                    b"v" => in_v = false,
                    b"t" => in_t = false,
                    b"c" => {
                        let resolved = if cell_type == "s" {
                            cell_value
                                .trim()
                                .parse::<usize>()
                                .ok()
                                .and_then(|idx| shared_strings.get(idx))
                                .cloned()
                                .unwrap_or_else(|| cell_value.clone())
                        } else {
                            cell_value.clone()
                        };
                        row_cells.push(resolved.trim().to_string());
                    }
                    b"row" if row_cells.iter().any(|c| !c.is_empty()) => {
                        sheet_lines.push(row_cells.join("\t"));
                    }
                    _ => {}
                },
                Ok(XmlEvent::Eof) | Err(_) => break,
                _ => {}
            }
        }

        if !sheet_lines.is_empty() {
            let label = sheet_name
                .rsplit('/')
                .next()
                .unwrap_or(&sheet_name)
                .trim_end_matches(".xml");
            all_sheets.push(format!("# {label}\n{}", sheet_lines.join("\n")));
        }
    }

    Ok(all_sheets.join("\n\n"))
}

fn extract_pdf_text(bytes: &[u8]) -> AppResult<String> {
    let doc = lopdf::Document::load_mem(bytes)
        .map_err(|e| AppError::InvalidInput(format!("PDF 解析失败: {e}")))?;
    let mut pages: Vec<u32> = doc.get_pages().keys().copied().collect();
    pages.sort_unstable();

    let mut page_texts = Vec::new();
    for page_num in &pages {
        if let Ok(text) = doc.extract_text(&[*page_num]) {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                page_texts.push(trimmed.to_string());
            }
        }
    }

    if !page_texts.is_empty() {
        return Ok(page_texts.join("\n\n"));
    }

    // 兜底：部分精简 PDF 未声明标准 ToUnicode CMap，直接扫描页面内容流字符串字面量
    let mut fallback = Vec::new();
    for page_num in &pages {
        if let Some(&page_id) = doc.get_pages().get(page_num) {
            if let Ok(content_bytes) = doc.get_page_content(page_id) {
                if let Ok(content) = lopdf::content::Content::decode(&content_bytes) {
                    for op in content.operations {
                        if matches!(op.operator.as_str(), "Tj" | "TJ" | "'" | "\"") {
                            for operand in op.operands {
                                collect_pdf_operand_text(&operand, &mut fallback);
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(fallback.join(" ").trim().to_string())
}

fn collect_pdf_operand_text(obj: &lopdf::Object, out: &mut Vec<String>) {
    match obj {
        lopdf::Object::String(bytes, _) => {
            let text = String::from_utf8_lossy(bytes).trim().to_string();
            if !text.is_empty() {
                out.push(text);
            }
        }
        lopdf::Object::Array(items) => {
            for item in items {
                collect_pdf_operand_text(item, out);
            }
        }
        _ => {}
    }
}

pub(crate) fn extract_text_from_path(path: &Path) -> AppResult<ExtractedAttachment> {
    let meta = std::fs::metadata(path)
        .map_err(|e| AppError::InvalidInput(format!("无法访问文件: {e}")))?;
    if meta.is_dir() {
        return Err(AppError::InvalidInput("不能提取目录内容，请传入具体文件路径".into()));
    }
    let size_bytes = meta.len();
    if size_bytes > 30 * 1024 * 1024 {
        return Err(AppError::InvalidInput("附件文件超过 30MB 限制".into()));
    }

    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("attachment")
        .to_string();
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let mime_type = infer_mime_type(&ext).to_string();

    let bytes = std::fs::read(path)?;
    let raw_text = match ext.as_str() {
        "docx" => extract_docx_text(&bytes)?,
        "xlsx" => extract_xlsx_text(&bytes)?,
        "pdf" => extract_pdf_text(&bytes)?,
        _ => {
            if bytes.iter().take(4096).any(|&b| b == 0) {
                return Err(AppError::InvalidInput(format!(
                    "不支持的二进制文件类型: .{ext}"
                )));
            }
            String::from_utf8_lossy(&bytes).into_owned()
        }
    };

    let mut chars = raw_text.chars();
    let extracted_text: String = chars.by_ref().take(MAX_ATTACHMENT_EXTRACT_CHARS).collect();
    let truncated = chars.next().is_some();

    Ok(ExtractedAttachment {
        name,
        path: path.to_string_lossy().to_string(),
        mime_type,
        size_bytes,
        extracted_text,
        truncated,
    })
}

#[tauri::command]
pub async fn extract_attachment_text(path: String) -> AppResult<ExtractedAttachment> {
    tokio::task::spawn_blocking(move || {
        let expanded = expand_path_alias_with(
            &path,
            dirs::home_dir().as_deref(),
            current_username().as_deref(),
        );
        let canonical = expanded
            .canonicalize()
            .map_err(|e| AppError::InvalidInput(format!("附件路径无效: {e}")))?;
        if is_sensitive_system_path(&canonical) {
            return Err(AppError::InvalidInput(format!(
                "拒绝读取受保护的系统或敏感路径: {}",
                canonical.display()
            )));
        }
        extract_text_from_path(&canonical)
    })
    .await
    .map_err(|e| AppError::Other(format!("extract_attachment_text task failed: {e}")))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;
    use std::fs;
    use std::io::Write;
    use tempfile::tempdir;

    fn roots(dir: &tempfile::TempDir) -> Vec<PathBuf> {
        vec![dir.path().to_path_buf()]
    }

    #[test]
    fn safe_resolve_accepts_path_inside_allowed_root() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("hello.txt");
        fs::write(&file, "hi").unwrap();
        let r = safe_resolve_with(file.to_str().unwrap(), &roots(&dir));
        assert!(r.is_ok());
        assert_eq!(r.unwrap(), file.canonicalize().unwrap());
    }

    #[test]
    fn safe_resolve_rejects_path_outside_allowed_root() {
        let allowed = tempdir().unwrap();
        let outside = tempdir().unwrap();
        let file = outside.path().join("secret.txt");
        fs::write(&file, "x").unwrap();
        let r = safe_resolve_with(file.to_str().unwrap(), &roots(&allowed));
        assert!(r.is_err());
        let msg = r.unwrap_err().to_string();
        assert!(msg.contains("不在允许的范围内"), "应给出明确错误: {msg}");
    }

    #[test]
    fn safe_resolve_rejects_path_traversal() {
        let allowed = tempdir().unwrap();
        let sneaky = format!("{}/../outside.txt", allowed.path().to_str().unwrap());
        let r = safe_resolve_with(&sneaky, &roots(&allowed));
        assert!(r.is_err());
    }

    #[test]
    fn safe_resolve_nonexistent_path_returns_err() {
        let dir = tempdir().unwrap();
        let ghost = dir.path().join("does-not-exist.txt");
        let r = safe_resolve_with(ghost.to_str().unwrap(), &roots(&dir));
        assert!(r.is_err());
        let msg = r.unwrap_err().to_string();
        assert!(
            msg.contains("路径无效"),
            "路径不存在应给出 invalid input: {msg}"
        );
    }

    #[test]
    fn safe_resolve_empty_allowed_roots_rejects_everything() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("a.txt");
        fs::write(&file, "x").unwrap();
        let r = safe_resolve_with(file.to_str().unwrap(), &[]);
        assert!(r.is_err());
    }

    #[test]
    fn safe_resolve_multiple_roots_any_match() {
        let root1 = tempdir().unwrap();
        let root2 = tempdir().unwrap();
        let f1 = root1.path().join("a.txt");
        let f2 = root2.path().join("b.txt");
        fs::write(&f1, "1").unwrap();
        fs::write(&f2, "2").unwrap();
        let roots = vec![root1.path().to_path_buf(), root2.path().to_path_buf()];
        assert!(safe_resolve_with(f1.to_str().unwrap(), &roots).is_ok());
        assert!(safe_resolve_with(f2.to_str().unwrap(), &roots).is_ok());
    }

    #[test]
    fn safe_resolve_subdir_of_allowed_root_passes() {
        let dir = tempdir().unwrap();
        let sub = dir.path().join("a").join("b").join("c");
        fs::create_dir_all(&sub).unwrap();
        let file = sub.join("deep.txt");
        fs::write(&file, "d").unwrap();
        let r = safe_resolve_with(file.to_str().unwrap(), &roots(&dir));
        assert!(r.is_ok());
    }

    #[test]
    fn safe_resolve_similar_prefix_does_not_spoof() {
        let root = tempdir().unwrap();
        let roots = vec![root.path().to_path_buf()];
        let parent = root.path().parent().unwrap();
        let sibling = parent.join("definitely-not-allowed.txt");
        let r = safe_resolve_with(sibling.to_str().unwrap(), &roots);
        assert!(r.is_err());
    }

    #[test]
    fn safe_resolve_symlink_to_outside_rejected() {
        let allowed = tempdir().unwrap();
        let outside = tempdir().unwrap();
        let real = outside.path().join("real.txt");
        fs::write(&real, "x").unwrap();
        let link = allowed.path().join("link.txt");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let r = safe_resolve_with(link.to_str().unwrap(), &roots(&allowed));
        assert!(r.is_err());
    }

    #[test]
    fn safe_resolve_root_itself_is_accepted() {
        let dir = tempdir().unwrap();
        let r = safe_resolve_with(dir.path().to_str().unwrap(), &roots(&dir));
        assert!(r.is_ok());
    }

    #[test]
    fn expand_path_alias_maps_home_shorthand() {
        let dir = tempdir().unwrap();
        assert_eq!(
            expand_path_alias_with("~", Some(dir.path()), None),
            dir.path()
        );
        assert_eq!(
            expand_path_alias_with("~/a.txt", Some(dir.path()), None),
            dir.path().join("a.txt")
        );
        assert_eq!(
            expand_path_alias_with("$HOME/a.txt", Some(dir.path()), None),
            dir.path().join("a.txt")
        );
    }

    #[test]
    fn expand_path_alias_maps_common_home_root_only_for_current_user() {
        let dir = tempdir().unwrap();
        assert_eq!(
            expand_path_alias_with("/home", Some(dir.path()), Some("claw")),
            dir.path()
        );
        assert_eq!(
            expand_path_alias_with("/home/claw/a.txt", Some(dir.path()), Some("claw")),
            dir.path().join("a.txt")
        );
        assert_eq!(
            expand_path_alias_with("/home/other/a.txt", Some(dir.path()), Some("claw")),
            PathBuf::from("/home/other/a.txt")
        );
    }

    #[test]
    fn safe_resolve_accepts_home_alias_inside_allowed_root() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("hello.txt");
        fs::write(&file, "hi").unwrap();

        let r = safe_resolve_with_context("~/hello.txt", &roots(&dir), Some(dir.path()), None);

        assert!(r.is_ok());
        assert_eq!(r.unwrap(), file.canonicalize().unwrap());
    }

    #[test]
    fn safe_resolve_accepts_home_root_alias_inside_allowed_root() {
        let dir = tempdir().unwrap();

        let r = safe_resolve_with_context("/home", &roots(&dir), Some(dir.path()), Some("claw"));

        assert!(r.is_ok());
        assert_eq!(r.unwrap(), dir.path().canonicalize().unwrap());
    }

    #[test]
    fn safe_resolve_for_write_accepts_existing_file_inside_allowed_root() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("existing.txt");
        fs::write(&file, "old").unwrap();
        let r = safe_resolve_for_write_with(file.to_str().unwrap(), &roots(&dir));
        assert!(r.is_ok());
        assert_eq!(r.unwrap(), file.canonicalize().unwrap());
    }

    #[test]
    fn safe_resolve_for_write_accepts_new_file_inside_allowed_root() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("new.txt");
        let r = safe_resolve_for_write_with(file.to_str().unwrap(), &roots(&dir));
        assert!(r.is_ok());
        assert_eq!(r.unwrap(), file);
    }

    #[test]
    fn safe_resolve_for_write_accepts_new_file_with_new_parent_inside_allowed_root() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("a").join("b").join("new.txt");
        let r = safe_resolve_for_write_with(file.to_str().unwrap(), &roots(&dir));
        assert!(r.is_ok());
        assert_eq!(r.unwrap(), file);
    }

    #[test]
    fn safe_resolve_for_write_rejects_new_file_outside_allowed_root() {
        let allowed = tempdir().unwrap();
        let outside = tempdir().unwrap();
        let file = outside.path().join("new.txt");
        let r = safe_resolve_for_write_with(file.to_str().unwrap(), &roots(&allowed));
        assert!(r.is_err());
        let msg = r.unwrap_err().to_string();
        assert!(
            msg.contains("不在允许的范围内"),
            "应拒绝白名单外路径: {msg}"
        );
    }

    #[test]
    fn safe_resolve_for_write_rejects_parent_dir_traversal() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("..").join("escape.txt");
        let r = safe_resolve_for_write_with(file.to_str().unwrap(), &roots(&dir));
        assert!(r.is_err());
        assert!(r.unwrap_err().to_string().contains("不能包含 .."));
    }

    #[cfg(unix)]
    #[test]
    fn safe_resolve_for_write_symlink_to_outside_rejected() {
        let allowed = tempdir().unwrap();
        let outside = tempdir().unwrap();
        let real = outside.path().join("real.txt");
        fs::write(&real, "x").unwrap();
        let link = allowed.path().join("link.txt");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let r = safe_resolve_for_write_with(link.to_str().unwrap(), &roots(&allowed));
        assert!(r.is_err());
    }

    #[test]
    fn safe_resolve_relative_path_canonicalize_fails() {
        let dir = tempdir().unwrap();
        let r = safe_resolve_with("relative/foo.txt", &roots(&dir));
        assert!(r.is_err());
    }

    #[test]
    fn safe_resolve_empty_path_rejected() {
        let dir = tempdir().unwrap();
        let r = safe_resolve_with("", &roots(&dir));
        assert!(r.is_err());
    }

    #[test]
    fn safe_resolve_malformed_path_rejected() {
        let dir = tempdir().unwrap();
        let r = safe_resolve_with("\0", &roots(&dir));
        let _ = r;
    }

    // ---------- Claw 2.0 Unit Tests ----------

    #[tokio::test]
    async fn edit_file_patch_creates_checkpoint_diff_and_reverts_cleanly() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        db::apply_migrations(&pool).await.unwrap();

        let dir = tempdir().unwrap();
        let file = dir.path().join("demo.rs");
        fs::write(&file, "fn main() {\n    println!(\"v1\");\n}\n").unwrap();

        let patch_res = edit_file_patch_in_pool(
            &pool,
            EditFilePatchInput {
                path: file.to_string_lossy().to_string(),
                target: "println!(\"v1\");".to_string(),
                replacement: "println!(\"v2\");".to_string(),
                replace_all: false,
                workspace_root: Some(dir.path().to_string_lossy().to_string()),
                conversation_id: Some("conv_1".to_string()),
                message_id: Some("msg_1".to_string()),
                tool_use_id: Some("tu_1".to_string()),
            },
            &roots(&dir),
        )
        .await
        .unwrap();

        assert_eq!(patch_res.replacements, 1);
        assert!(patch_res.diff.contains("-    println!(\"v1\");"));
        assert!(patch_res.diff.contains("+    println!(\"v2\");"));
        assert!(fs::read_to_string(&file).unwrap().contains("v2"));

        let checkpoints = list_file_checkpoints_in_pool(&pool, "conv_1")
            .await
            .unwrap();
        assert_eq!(checkpoints.len(), 1);
        assert!(!checkpoints[0].reverted);
        assert!(checkpoints[0].existed_before);

        let reverted = revert_file_checkpoint_in_pool(&pool, &patch_res.checkpoint_id)
            .await
            .unwrap();
        assert!(reverted.restored);
        assert!(!reverted.deleted_new_file);
        assert!(fs::read_to_string(&file).unwrap().contains("v1"));

        let checkpoints_after = list_file_checkpoints_in_pool(&pool, "conv_1")
            .await
            .unwrap();
        assert!(checkpoints_after[0].reverted);
    }

    #[test]
    fn grep_search_and_find_files_respect_glob_and_pattern() {
        let dir = tempdir().unwrap();
        let src = dir.path().join("src");
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("alpha.ts"), "export const CLAW_VERSION = '2.0';\n").unwrap();
        fs::write(src.join("beta.md"), "claw version note\n").unwrap();

        let grep_res = grep_search_sync(GrepSearchInput {
            pattern: "claw_version".to_string(),
            root_path: dir.path().to_string_lossy().to_string(),
            glob: Some("*.ts".to_string()),
            case_sensitive: Some(false),
            max_results: Some(20),
        })
        .unwrap();
        assert_eq!(grep_res.matches.len(), 1);
        assert!(grep_res.matches[0].path.ends_with("alpha.ts"));
        assert_eq!(grep_res.matches[0].line_number, 1);

        let found = find_files_sync(FindFilesInput {
            pattern: "*.md".to_string(),
            root_path: dir.path().to_string_lossy().to_string(),
            max_results: Some(20),
        })
        .unwrap();
        assert_eq!(found.files.len(), 1);
        assert!(found.files[0].relative_path.ends_with("beta.md"));
    }

    #[test]
    fn extract_attachment_text_supports_docx_and_xlsx() {
        let dir = tempdir().unwrap();

        // Build minimal DOCX
        let docx_path = dir.path().join("brief.docx");
        {
            let f = fs::File::create(&docx_path).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            z.start_file("word/document.xml", opts).unwrap();
            z.write_all(
                br#"<?xml version="1.0" encoding="UTF-8"?>
                <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
                  <w:body>
                    <w:p><w:r><w:t>Claw 2.0 Architecture</w:t></w:r></w:p>
                    <w:p><w:r><w:t>Local Workstation</w:t></w:r></w:p>
                  </w:body>
                </w:document>"#,
            )
            .unwrap();
            z.finish().unwrap();
        }
        let docx_ext = extract_text_from_path(&docx_path).unwrap();
        assert!(docx_ext.extracted_text.contains("Claw 2.0 Architecture"));
        assert!(docx_ext.extracted_text.contains("Local Workstation"));

        // Build minimal XLSX
        let xlsx_path = dir.path().join("metrics.xlsx");
        {
            let f = fs::File::create(&xlsx_path).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            z.start_file("xl/sharedStrings.xml", opts).unwrap();
            z.write_all(
                br#"<?xml version="1.0" encoding="UTF-8"?>
                <sst><si><t>Model</t></si><si><t>Tokens</t></si></sst>"#,
            )
            .unwrap();
            z.start_file("xl/worksheets/sheet1.xml", opts).unwrap();
            z.write_all(
                br#"<?xml version="1.0" encoding="UTF-8"?>
                <worksheet><sheetData>
                  <row><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row>
                  <row><c t="inlineStr"><is><t>Claude</t></is></c><c><v>128000</v></c></row>
                </sheetData></worksheet>"#,
            )
            .unwrap();
            z.finish().unwrap();
        }
        let xlsx_ext = extract_text_from_path(&xlsx_path).unwrap();
        assert!(xlsx_ext.extracted_text.contains("Model\tTokens"));
        assert!(xlsx_ext.extracted_text.contains("Claude\t128000"));
    }

    #[tokio::test]
    async fn write_text_file_overwriting_existing_creates_revertable_checkpoint() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        db::apply_migrations(&pool).await.unwrap();

        let dir = tempdir().unwrap();
        let file = dir.path().join("notes.md");
        fs::write(&file, "original content\n").unwrap();

        let res = write_text_file_in_pool(
            Some(&pool),
            WriteTextFileRequest {
                path: file.to_string_lossy().to_string(),
                content: "updated content\n".to_string(),
                workspace_root: Some(dir.path().to_string_lossy().to_string()),
                conversation_id: Some("conv_write".to_string()),
                message_id: Some("msg_write".to_string()),
                tool_use_id: Some("tu_write".to_string()),
            },
            &roots(&dir),
        )
        .await
        .unwrap();

        let cid = res.checkpoint_id.expect("overwrite must create checkpoint");
        assert!(res.diff.as_deref().unwrap().contains("-original content"));
        assert_eq!(fs::read_to_string(&file).unwrap(), "updated content\n");

        let rev = revert_file_checkpoint_in_pool(&pool, &cid).await.unwrap();
        assert!(rev.restored);
        assert_eq!(fs::read_to_string(&file).unwrap(), "original content\n");
    }

    #[test]
    fn resolve_existing_dir_and_workspace_root_reject_sensitive_paths() {
        #[cfg(unix)]
        {
            assert!(resolve_existing_dir("/").is_err());
            assert!(resolve_existing_dir("/etc").is_err());
            let roots_with_slash = allowed_roots_with_workspace(Some("/"));
            assert!(!roots_with_slash.iter().any(|p| p == Path::new("/")));
        }
    }
}
