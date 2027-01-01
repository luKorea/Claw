use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};
use tokio::process::Command;
use uuid::Uuid;

use crate::db;
use crate::error::{AppError, AppResult};
use crate::util::{
    configure_no_window_tokio, enriched_path, is_safe_workspace_root, is_sensitive_system_path,
};

pub const WORKTREE_SANDBOX_DIR: &str = ".claw-worktrees";
const GIT_TIMEOUT_SECS: u64 = 30;
const MAX_DIFF_BYTES: usize = 256 * 1024;
const MAX_BRANCH_NAME_LEN: usize = 120;

fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

// =========================================================================
// Public DTOs (camelCase aligned with frontend TypeScript)
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MissionWorktree {
    pub id: String,
    pub mission_id: String,
    pub node_id: String,
    pub repo_root: String,
    pub branch_name: String,
    pub worktree_path: String,
    pub base_branch: String,
    pub status: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeCreateInput {
    pub mission_id: String,
    pub node_id: String,
    pub repo_root: String,
    #[serde(default)]
    pub branch_name: Option<String>,
    #[serde(default)]
    pub base_ref: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeChangedFile {
    pub path: String,
    pub status: String,
    pub additions: i64,
    pub deletions: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeDiffResult {
    pub worktree_id: String,
    pub branch_name: String,
    pub base_branch: String,
    pub changed_files: Vec<WorktreeChangedFile>,
    pub unified_diff: String,
    pub has_uncommitted_changes: bool,
    pub commit_count: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeMergeInput {
    pub worktree_id: String,
    #[serde(default)]
    pub commit_message: Option<String>,
    #[serde(default)]
    pub cleanup_after_merge: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeMergeResult {
    pub worktree_id: String,
    pub merged: bool,
    pub has_conflicts: bool,
    pub conflict_files: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub merged_commit: Option<String>,
    pub message: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeCleanupResult {
    pub worktree_id: String,
    pub removed_worktree: bool,
    pub deleted_branch: bool,
    pub message: String,
}

#[derive(Debug, Clone, FromRow)]
struct MissionWorktreeRow {
    id: String,
    mission_id: String,
    node_id: String,
    repo_root: String,
    branch_name: String,
    worktree_path: String,
    base_branch: String,
    status: String,
    created_at: i64,
    updated_at: i64,
}

impl From<MissionWorktreeRow> for MissionWorktree {
    fn from(row: MissionWorktreeRow) -> Self {
        Self {
            id: row.id,
            mission_id: row.mission_id,
            node_id: row.node_id,
            repo_root: row.repo_root,
            branch_name: row.branch_name,
            worktree_path: row.worktree_path,
            base_branch: row.base_branch,
            status: row.status,
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }
}

// =========================================================================
// Strict Security Validation & Git Execution Helpers
// =========================================================================

pub fn sanitize_slug(raw: &str, max_len: usize) -> String {
    let mut out = String::new();
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch.to_ascii_lowercase());
            if out.len() >= max_len {
                break;
            }
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
            if out.len() >= max_len {
                break;
            }
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "wt".to_string()
    } else {
        trimmed
    }
}

pub fn validate_git_ref_name(raw: &str, field: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_BRANCH_NAME_LEN {
        return Err(AppError::InvalidInput(format!(
            "{field} 长度必须在 1..={MAX_BRANCH_NAME_LEN} 之间"
        )));
    }
    if trimmed.starts_with('-')
        || trimmed.starts_with('.')
        || trimmed.starts_with('/')
        || trimmed.ends_with('.')
        || trimmed.ends_with('/')
        || trimmed.ends_with(".lock")
        || trimmed.contains("..")
        || trimmed.contains("//")
        || trimmed.contains("@{")
    {
        return Err(AppError::InvalidInput(format!(
            "{field} 包含非法的 Git 引用格式: {trimmed}"
        )));
    }
    for ch in trimmed.chars() {
        if ch.is_control()
            || ch.is_whitespace()
            || matches!(ch, '~' | '^' | ':' | '?' | '*' | '[' | '\\' | '"' | '\'' | ';' | '&' | '|' | '$')
        {
            return Err(AppError::InvalidInput(format!(
                "{field} 包含非法字符: '{ch}'"
            )));
        }
    }
    Ok(trimmed.to_string())
}

/// 严格校验目标工作树路径必须完全位于 `<repo_root>/.claw-worktrees/` 沙箱目录之下，防路径穿越与符号链接逃逸。
pub fn ensure_within_worktree_sandbox(repo_root: &Path, candidate: &Path) -> AppResult<PathBuf> {
    let canonical_repo = repo_root
        .canonicalize()
        .map_err(|e| AppError::InvalidInput(format!("仓库根目录无效: {e}")))?;
    if is_sensitive_system_path(&canonical_repo) || !is_safe_workspace_root(&canonical_repo) {
        return Err(AppError::InvalidInput(format!(
            "安全护栏：拒绝在受保护或过宽目录中操作 Git Worktree: {}",
            canonical_repo.display()
        )));
    }

    if candidate
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err(AppError::InvalidInput(
            "安全护栏：Worktree 路径不允许包含 .. 穿越段".into(),
        ));
    }

    let sandbox_dir = canonical_repo.join(WORKTREE_SANDBOX_DIR);
    let canonical_sandbox = if sandbox_dir.exists() {
        sandbox_dir
            .canonicalize()
            .map_err(|e| AppError::InvalidInput(format!("无法解析沙箱目录: {e}")))?
    } else {
        sandbox_dir.clone()
    };

    let resolved = if candidate.exists() {
        candidate
            .canonicalize()
            .map_err(|e| AppError::InvalidInput(format!("无法解析 Worktree 路径: {e}")))?
    } else if candidate.is_absolute() {
        // Check if parent exists and canonicalize parent + leaf to handle macOS /var -> /private/var
        if let (Some(parent), Some(leaf)) = (candidate.parent(), candidate.file_name()) {
            if parent.exists() {
                parent
                    .canonicalize()
                    .map_err(|e| AppError::InvalidInput(format!("无法解析父目录: {e}")))?
                    .join(leaf)
            } else {
                candidate.to_path_buf()
            }
        } else {
            candidate.to_path_buf()
        }
    } else {
        canonical_sandbox.join(candidate)
    };

    if resolved == canonical_sandbox || !resolved.starts_with(&canonical_sandbox) {
        return Err(AppError::InvalidInput(format!(
            "安全护栏：Worktree 路径必须严格位于 {} 沙箱目录内（当前: {}）",
            canonical_sandbox.display(),
            resolved.display()
        )));
    }

    Ok(resolved)
}

#[derive(Debug)]
struct GitOutput {
    success: bool,
    stdout: String,
    stderr: String,
}

async fn run_git(cwd: &Path, args: &[&str]) -> AppResult<GitOutput> {
    let mut cmd = Command::new("git");
    configure_no_window_tokio(&mut cmd);
    cmd.env("PATH", enriched_path());
    cmd.current_dir(cwd);
    cmd.args(args);

    let output = tokio::time::timeout(Duration::from_secs(GIT_TIMEOUT_SECS), cmd.output())
        .await
        .map_err(|_| AppError::Other(format!("git 命令超时 ({GIT_TIMEOUT_SECS}s): {:?}", args)))?
        .map_err(|e| AppError::Other(format!("执行 git 失败: {e}")))?;

    Ok(GitOutput {
        success: output.status.success(),
        stdout: String::from_utf8_lossy(&output.stdout).to_string(),
        stderr: String::from_utf8_lossy(&output.stderr).to_string(),
    })
}

async fn resolve_git_repo_root(raw_repo_root: &str) -> AppResult<PathBuf> {
    let trimmed = raw_repo_root.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(AppError::InvalidInput("repoRoot 不能为空".into()));
    }
    let path = PathBuf::from(trimmed);
    let canonical = path
        .canonicalize()
        .map_err(|e| AppError::InvalidInput(format!("仓库目录不存在或不可访问: {e}")))?;
    if !canonical.is_dir() {
        return Err(AppError::InvalidInput("repoRoot 必须是目录".into()));
    }
    if is_sensitive_system_path(&canonical) || !is_safe_workspace_root(&canonical) {
        return Err(AppError::InvalidInput(format!(
            "安全护栏：不允许在系统敏感或根目录创建 Worktree: {}",
            canonical.display()
        )));
    }

    let out = run_git(&canonical, &["rev-parse", "--show-toplevel"]).await?;
    if !out.success {
        return Err(AppError::InvalidInput(format!(
            "目标目录不是有效的 Git 仓库: {}",
            out.stderr.trim()
        )));
    }
    let toplevel = PathBuf::from(out.stdout.trim())
        .canonicalize()
        .map_err(|e| AppError::InvalidInput(format!("解析 Git 根目录失败: {e}")))?;
    if is_sensitive_system_path(&toplevel) || !is_safe_workspace_root(&toplevel) {
        return Err(AppError::InvalidInput(
            "安全护栏：Git 根目录命中敏感路径".into(),
        ));
    }
    Ok(toplevel)
}

async fn detect_current_branch(repo_root: &Path) -> AppResult<String> {
    let out = run_git(repo_root, &["symbolic-ref", "--short", "HEAD"]).await?;
    if out.success && !out.stdout.trim().is_empty() {
        return Ok(out.stdout.trim().to_string());
    }
    let rev = run_git(repo_root, &["rev-parse", "--short", "HEAD"]).await?;
    if rev.success && !rev.stdout.trim().is_empty() {
        return Ok(rev.stdout.trim().to_string());
    }
    Err(AppError::InvalidInput(
        "目标 Git 仓库尚无任何提交（请先至少创建一个初始 commit）".into(),
    ))
}

fn truncate_diff(mut diff: String) -> String {
    if diff.len() <= MAX_DIFF_BYTES {
        return diff;
    }
    let mut end = MAX_DIFF_BYTES;
    while end > 0 && !diff.is_char_boundary(end) {
        end -= 1;
    }
    diff.truncate(end);
    diff.push_str("\n\n... [diff truncated at 256 KiB] ...\n");
    diff
}

async fn get_worktree_row_in_pool(pool: &SqlitePool, worktree_id: &str) -> AppResult<MissionWorktree> {
    let row = sqlx::query_as::<_, MissionWorktreeRow>(
        "SELECT id, mission_id, node_id, repo_root, branch_name, worktree_path, base_branch, status, created_at, updated_at
         FROM mission_worktrees
         WHERE id = ?1",
    )
    .bind(worktree_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("mission_worktree {worktree_id}")))?;
    Ok(MissionWorktree::from(row))
}

// =========================================================================
// Core Worktree Engine (*_in_pool for real git init tempdir testing)
// =========================================================================

async fn ensure_worktree_sandbox_excluded(repo_root: &Path) {
    let Ok(out) = run_git(repo_root, &["rev-parse", "--git-path", "info/exclude"]).await else {
        return;
    };
    if !out.success {
        return;
    }
    let rel = out.stdout.trim();
    if rel.is_empty() {
        return;
    }
    let exclude_path = if Path::new(rel).is_absolute() {
        PathBuf::from(rel)
    } else {
        repo_root.join(rel)
    };
    if let Some(parent) = exclude_path.parent() {
        let _ = tokio::fs::create_dir_all(parent).await;
    }
    let existing = tokio::fs::read_to_string(&exclude_path)
        .await
        .unwrap_or_default();
    let entry = format!("{WORKTREE_SANDBOX_DIR}/");
    if existing
        .lines()
        .any(|line| line.trim() == entry || line.trim() == WORKTREE_SANDBOX_DIR)
    {
        return;
    }
    let mut updated = existing;
    if !updated.is_empty() && !updated.ends_with('\n') {
        updated.push('\n');
    }
    updated.push_str(&entry);
    updated.push('\n');
    let _ = tokio::fs::write(&exclude_path, updated).await;
}

pub async fn worktree_create_in_pool(
    pool: &SqlitePool,
    input: WorktreeCreateInput,
) -> AppResult<MissionWorktree> {
    let mission_id = input.mission_id.trim().to_string();
    let node_id = input.node_id.trim().to_string();
    if mission_id.is_empty() || node_id.is_empty() {
        return Err(AppError::InvalidInput(
            "missionId 和 nodeId 不能为空".into(),
        ));
    }

    let repo_root = resolve_git_repo_root(&input.repo_root).await?;
    let base_branch = match input
        .base_ref
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => validate_git_ref_name(raw, "baseRef")?,
        None => detect_current_branch(&repo_root).await?,
    };

    let short_uuid: String = Uuid::new_v4().simple().to_string().chars().take(6).collect();
    let branch_name = match input
        .branch_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(custom) => validate_git_ref_name(custom, "branchName")?,
        None => {
            let m_slug = sanitize_slug(&mission_id, 16);
            let n_slug = sanitize_slug(&node_id, 16);
            format!("claw/wt-{m_slug}-{n_slug}-{short_uuid}")
        }
    };

    let sandbox_dir = repo_root.join(WORKTREE_SANDBOX_DIR);
    tokio::fs::create_dir_all(&sandbox_dir).await?;
    ensure_worktree_sandbox_excluded(&repo_root).await;

    let dir_name = format!(
        "{}-{}-{}",
        sanitize_slug(&mission_id, 14),
        sanitize_slug(&node_id, 14),
        short_uuid
    );
    let candidate_path = sandbox_dir.join(&dir_name);
    let worktree_path = ensure_within_worktree_sandbox(&repo_root, &candidate_path)?;
    let worktree_path_str = worktree_path.to_string_lossy().to_string();

    let add_out = run_git(
        &repo_root,
        &[
            "worktree",
            "add",
            "-b",
            &branch_name,
            &worktree_path_str,
            &base_branch,
        ],
    )
    .await?;
    if !add_out.success {
        return Err(AppError::Other(format!(
            "创建 Git Worktree 失败: {}",
            add_out.stderr.trim()
        )));
    }

    let canonical_wt = ensure_within_worktree_sandbox(&repo_root, &worktree_path)?;
    let id = format!("wt_{}", Uuid::new_v4().simple());
    let now = now_ms();
    let repo_root_str = repo_root.to_string_lossy().to_string();
    let wt_str = canonical_wt.to_string_lossy().to_string();

    sqlx::query(
        "INSERT INTO mission_worktrees
         (id, mission_id, node_id, repo_root, branch_name, worktree_path, base_branch, status, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'active', ?8, ?8)",
    )
    .bind(&id)
    .bind(&mission_id)
    .bind(&node_id)
    .bind(&repo_root_str)
    .bind(&branch_name)
    .bind(&wt_str)
    .bind(&base_branch)
    .bind(now)
    .execute(pool)
    .await?;

    Ok(MissionWorktree {
        id,
        mission_id,
        node_id,
        repo_root: repo_root_str,
        branch_name,
        worktree_path: wt_str,
        base_branch,
        status: "active".to_string(),
        created_at: now,
        updated_at: now,
    })
}

pub async fn worktree_list_in_pool(
    pool: &SqlitePool,
    mission_id: Option<String>,
) -> AppResult<Vec<MissionWorktree>> {
    let trimmed = mission_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let rows = match trimmed {
        Some(mid) => {
            sqlx::query_as::<_, MissionWorktreeRow>(
                "SELECT id, mission_id, node_id, repo_root, branch_name, worktree_path, base_branch, status, created_at, updated_at
                 FROM mission_worktrees
                 WHERE mission_id = ?1
                 ORDER BY created_at DESC",
            )
            .bind(mid)
            .fetch_all(pool)
            .await?
        }
        None => {
            sqlx::query_as::<_, MissionWorktreeRow>(
                "SELECT id, mission_id, node_id, repo_root, branch_name, worktree_path, base_branch, status, created_at, updated_at
                 FROM mission_worktrees
                 ORDER BY created_at DESC",
            )
            .fetch_all(pool)
            .await?
        }
    };
    Ok(rows.into_iter().map(MissionWorktree::from).collect())
}

pub async fn worktree_diff_in_pool(
    pool: &SqlitePool,
    worktree_id: &str,
) -> AppResult<WorktreeDiffResult> {
    let wt = get_worktree_row_in_pool(pool, worktree_id).await?;
    let repo_root = PathBuf::from(&wt.repo_root);
    let wt_path = ensure_within_worktree_sandbox(&repo_root, Path::new(&wt.worktree_path))?;
    if !wt_path.is_dir() {
        return Err(AppError::NotFound(format!(
            "Worktree 目录不存在（可能已被清理）: {}",
            wt_path.display()
        )));
    }

    let status_out = run_git(&wt_path, &["status", "--porcelain"]).await?;
    let has_uncommitted_changes = !status_out.stdout.trim().is_empty();

    let count_range = format!("{}..HEAD", wt.base_branch);
    let count_out = run_git(&wt_path, &["rev-list", "--count", &count_range]).await?;
    let commit_count = count_out.stdout.trim().parse::<i64>().unwrap_or(0);

    // Numstat + name-status against base_branch (captures both committed & modified tracked files)
    let mut file_map: BTreeMap<String, WorktreeChangedFile> = BTreeMap::new();

    let name_status = run_git(&wt_path, &["diff", "--name-status", &wt.base_branch]).await?;
    if name_status.success {
        for line in name_status.stdout.lines() {
            let parts: Vec<&str> = line.split('\t').collect();
            if parts.len() >= 2 {
                let status = parts[0].trim().to_string();
                let path = parts.last().copied().unwrap_or("").trim().to_string();
                if !path.is_empty() {
                    file_map.insert(
                        path.clone(),
                        WorktreeChangedFile {
                            path,
                            status,
                            additions: 0,
                            deletions: 0,
                        },
                    );
                }
            }
        }
    }

    let numstat = run_git(&wt_path, &["diff", "--numstat", &wt.base_branch]).await?;
    if numstat.success {
        for line in numstat.stdout.lines() {
            let parts: Vec<&str> = line.split('\t').collect();
            if parts.len() >= 3 {
                let adds = parts[0].trim().parse::<i64>().unwrap_or(0);
                let dels = parts[1].trim().parse::<i64>().unwrap_or(0);
                let path = parts[2].trim().to_string();
                let entry = file_map.entry(path.clone()).or_insert(WorktreeChangedFile {
                    path,
                    status: "M".to_string(),
                    additions: 0,
                    deletions: 0,
                });
                entry.additions = adds;
                entry.deletions = dels;
            }
        }
    }

    let mut unified_diff = String::new();
    let diff_out = run_git(&wt_path, &["diff", &wt.base_branch]).await?;
    if diff_out.success && !diff_out.stdout.is_empty() {
        unified_diff.push_str(&diff_out.stdout);
    }

    // Include untracked files so edits in the worktree are immediately reviewable before commit
    let untracked = run_git(
        &wt_path,
        &["ls-files", "--others", "--exclude-standard"],
    )
    .await?;
    if untracked.success {
        for rel in untracked.stdout.lines().map(str::trim).filter(|s| !s.is_empty()) {
            let full = wt_path.join(rel);
            let content = tokio::fs::read_to_string(&full).await.unwrap_or_default();
            let line_count = content.lines().count() as i64;
            file_map.insert(
                rel.to_string(),
                WorktreeChangedFile {
                    path: rel.to_string(),
                    status: "A".to_string(),
                    additions: line_count,
                    deletions: 0,
                },
            );
            if unified_diff.len() < MAX_DIFF_BYTES {
                unified_diff.push_str(&format!(
                    "\ndiff --git a/{rel} b/{rel}\nnew file mode 100644\n--- /dev/null\n+++ b/{rel}\n@@ -0,0 +1,{} @@\n",
                    line_count.max(1)
                ));
                for line in content.lines().take(200) {
                    unified_diff.push('+');
                    unified_diff.push_str(line);
                    unified_diff.push('\n');
                }
            }
        }
    }

    Ok(WorktreeDiffResult {
        worktree_id: wt.id,
        branch_name: wt.branch_name,
        base_branch: wt.base_branch,
        changed_files: file_map.into_values().collect(),
        unified_diff: truncate_diff(unified_diff),
        has_uncommitted_changes,
        commit_count,
    })
}

pub async fn worktree_merge_in_pool(
    pool: &SqlitePool,
    input: WorktreeMergeInput,
) -> AppResult<WorktreeMergeResult> {
    let wt = get_worktree_row_in_pool(pool, &input.worktree_id).await?;
    let repo_root = PathBuf::from(&wt.repo_root);
    let wt_path = ensure_within_worktree_sandbox(&repo_root, Path::new(&wt.worktree_path))?;
    if !wt_path.is_dir() {
        return Err(AppError::NotFound(format!(
            "Worktree 目录不存在: {}",
            wt_path.display()
        )));
    }

    // 1. If worktree has uncommitted changes, stage & commit them on the worktree branch first
    let status_out = run_git(&wt_path, &["status", "--porcelain"]).await?;
    if !status_out.stdout.trim().is_empty() {
        let add_out = run_git(&wt_path, &["add", "-A"]).await?;
        if !add_out.success {
            return Err(AppError::Other(format!(
                "暂存 Worktree 变更失败: {}",
                add_out.stderr.trim()
            )));
        }
        let msg = input
            .commit_message
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .unwrap_or_else(|| format!("chore(worktree): apply node {} changes", wt.node_id));
        let commit_out = run_git(
            &wt_path,
            &[
                "-c",
                "user.name=Claw Swarm",
                "-c",
                "user.email=claw-swarm@local",
                "commit",
                "-m",
                &msg,
            ],
        )
        .await?;
        if !commit_out.success {
            return Err(AppError::Other(format!(
                "提交 Worktree 变更失败: {}",
                commit_out.stderr.trim()
            )));
        }
    }

    // 2. Ensure main repo working tree has no conflicting merge in progress and merge worktree branch
    let merge_msg = input
        .commit_message
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| format!("merge(worktree): merge {} into {}", wt.branch_name, wt.base_branch));

    let merge_out = run_git(
        &repo_root,
        &[
            "-c",
            "user.name=Claw Swarm",
            "-c",
            "user.email=claw-swarm@local",
            "merge",
            "--no-ff",
            &wt.branch_name,
            "-m",
            &merge_msg,
        ],
    )
    .await?;

    if !merge_out.success {
        let conflict_out =
            run_git(&repo_root, &["diff", "--name-only", "--diff-filter=U"]).await?;
        let conflict_files: Vec<String> = conflict_out
            .stdout
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .collect();
        let has_conflicts = !conflict_files.is_empty()
            || merge_out.stdout.contains("CONFLICT")
            || merge_out.stderr.contains("CONFLICT");

        // Abort conflicted merge so user's main repo is never left dirty/broken
        if has_conflicts {
            let _ = run_git(&repo_root, &["merge", "--abort"]).await;
        }

        let new_status = if has_conflicts { "conflict" } else { "failed" };
        sqlx::query("UPDATE mission_worktrees SET status = ?2, updated_at = ?3 WHERE id = ?1")
            .bind(&wt.id)
            .bind(new_status)
            .bind(now_ms())
            .execute(pool)
            .await?;

        let msg = if has_conflicts {
            format!(
                "检测到合并冲突（{} 个文件），已自动中止合并以保护主工作区",
                conflict_files.len()
            )
        } else {
            format!(
                "合入分支 {} 失败: {}",
                wt.branch_name,
                merge_out.stderr.trim()
            )
        };

        return Ok(WorktreeMergeResult {
            worktree_id: wt.id,
            merged: false,
            has_conflicts,
            conflict_files,
            merged_commit: None,
            message: msg,
            status: new_status.to_string(),
        });
    }

    let head_out = run_git(&repo_root, &["rev-parse", "HEAD"]).await?;
    let merged_commit = if head_out.success {
        Some(head_out.stdout.trim().to_string())
    } else {
        None
    };

    sqlx::query("UPDATE mission_worktrees SET status = 'merged', updated_at = ?2 WHERE id = ?1")
        .bind(&wt.id)
        .bind(now_ms())
        .execute(pool)
        .await?;

    let mut final_status = "merged".to_string();
    if input.cleanup_after_merge.unwrap_or(false) {
        let _ = worktree_cleanup_in_pool(pool, &wt.id, Some(true)).await?;
        final_status = "cleaned".to_string();
    }

    Ok(WorktreeMergeResult {
        worktree_id: wt.id,
        merged: true,
        has_conflicts: false,
        conflict_files: Vec::new(),
        merged_commit,
        message: format!("已成功合入分支 {}", wt.branch_name),
        status: final_status,
    })
}

pub async fn worktree_cleanup_in_pool(
    pool: &SqlitePool,
    worktree_id: &str,
    delete_branch: Option<bool>,
) -> AppResult<WorktreeCleanupResult> {
    let wt = get_worktree_row_in_pool(pool, worktree_id).await?;
    let repo_root = PathBuf::from(&wt.repo_root);
    let wt_path = ensure_within_worktree_sandbox(&repo_root, Path::new(&wt.worktree_path))?;
    let wt_str = wt_path.to_string_lossy().to_string();

    let mut removed_worktree = false;
    if wt_path.exists() {
        let rm_out = run_git(&repo_root, &["worktree", "remove", "--force", &wt_str]).await?;
        if rm_out.success {
            removed_worktree = true;
        } else {
            // Re-verify sandbox containment before fallback directory removal
            let verified = ensure_within_worktree_sandbox(&repo_root, &wt_path)?;
            tokio::fs::remove_dir_all(&verified).await?;
            removed_worktree = true;
        }
    }
    let _ = run_git(&repo_root, &["worktree", "prune"]).await;

    let mut deleted_branch = false;
    if delete_branch.unwrap_or(true) {
        let branch_out = run_git(&repo_root, &["branch", "-D", &wt.branch_name]).await?;
        deleted_branch = branch_out.success;
    }

    sqlx::query("UPDATE mission_worktrees SET status = 'cleaned', updated_at = ?2 WHERE id = ?1")
        .bind(&wt.id)
        .bind(now_ms())
        .execute(pool)
        .await?;

    Ok(WorktreeCleanupResult {
        worktree_id: wt.id,
        removed_worktree,
        deleted_branch,
        message: format!("已清理 Worktree ({})", wt.branch_name),
    })
}

// =========================================================================
// 5 Tauri Commands
// =========================================================================

#[tauri::command(rename_all = "camelCase")]
pub async fn worktree_create(input: WorktreeCreateInput) -> AppResult<MissionWorktree> {
    let pool = db::pool()?;
    worktree_create_in_pool(&pool, input).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn worktree_list(mission_id: Option<String>) -> AppResult<Vec<MissionWorktree>> {
    let pool = db::pool()?;
    worktree_list_in_pool(&pool, mission_id).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn worktree_diff(worktree_id: String) -> AppResult<WorktreeDiffResult> {
    let pool = db::pool()?;
    worktree_diff_in_pool(&pool, &worktree_id).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn worktree_merge(input: WorktreeMergeInput) -> AppResult<WorktreeMergeResult> {
    let pool = db::pool()?;
    worktree_merge_in_pool(&pool, input).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn worktree_cleanup(
    worktree_id: String,
    delete_branch: Option<bool>,
) -> AppResult<WorktreeCleanupResult> {
    let pool = db::pool()?;
    worktree_cleanup_in_pool(&pool, &worktree_id, delete_branch).await
}

// =========================================================================
// Real `git init` Tempdir Unit Tests
// =========================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;
    use tempfile::tempdir;

    async fn setup_test_pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        db::apply_migrations(&pool).await.unwrap();
        pool
    }

    async fn init_temp_git_repo() -> (tempfile::TempDir, PathBuf) {
        let dir = tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();

        let init = run_git(&root, &["init"]).await.unwrap();
        assert!(init.success, "git init failed: {}", init.stderr);

        tokio::fs::write(root.join("README.md"), "hello claw\nline2\n")
            .await
            .unwrap();
        let add = run_git(&root, &["add", "."]).await.unwrap();
        assert!(add.success);

        let commit = run_git(
            &root,
            &[
                "-c",
                "user.name=Test User",
                "-c",
                "user.email=test@example.com",
                "commit",
                "-m",
                "initial commit",
            ],
        )
        .await
        .unwrap();
        assert!(commit.success, "initial commit failed: {}", commit.stderr);

        (dir, root)
    }

    #[test]
    fn validates_git_ref_names_and_rejects_injection_or_traversal() {
        assert!(validate_git_ref_name("claw/wt-node-1", "branchName").is_ok());
        assert!(validate_git_ref_name("--evil-flag", "branchName").is_err());
        assert!(validate_git_ref_name("a..b", "branchName").is_err());
        assert!(validate_git_ref_name("bad branch", "branchName").is_err());
        assert!(validate_git_ref_name("foo;rm -rf", "branchName").is_err());
    }

    #[test]
    fn sandbox_guard_blocks_paths_outside_claw_worktrees() {
        let dir = tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        std::fs::create_dir_all(root.join(WORKTREE_SANDBOX_DIR)).unwrap();

        assert!(ensure_within_worktree_sandbox(&root, &root.join(WORKTREE_SANDBOX_DIR).join("wt1")).is_ok());
        assert!(ensure_within_worktree_sandbox(&root, &root.join(WORKTREE_SANDBOX_DIR)).is_err());
        assert!(ensure_within_worktree_sandbox(&root, &root.join("other-dir")).is_err());
        assert!(ensure_within_worktree_sandbox(&root, &root.join(WORKTREE_SANDBOX_DIR).join("../escape")).is_err());
    }

    #[tokio::test]
    async fn full_worktree_lifecycle_create_edit_diff_merge_cleanup() {
        let pool = setup_test_pool().await;
        let (_dir, repo_root) = init_temp_git_repo().await;

        // 1. Create isolated worktree strictly inside <repo_root>/.claw-worktrees/
        let wt = worktree_create_in_pool(
            &pool,
            WorktreeCreateInput {
                mission_id: "mission_alpha".into(),
                node_id: "node_coder_1".into(),
                repo_root: repo_root.to_string_lossy().to_string(),
                branch_name: None,
                base_ref: None,
            },
        )
        .await
        .unwrap();

        assert_eq!(wt.status, "active");
        let wt_path = PathBuf::from(&wt.worktree_path);
        assert!(wt_path.is_dir());
        assert!(wt_path.starts_with(repo_root.join(WORKTREE_SANDBOX_DIR)));

        // List returns our worktree
        let listed = worktree_list_in_pool(&pool, Some("mission_alpha".into()))
            .await
            .unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, wt.id);

        // 2. Edit tracked file and create a new untracked file inside the worktree
        tokio::fs::write(wt_path.join("README.md"), "hello claw v4\nline2\nline3\n")
            .await
            .unwrap();
        tokio::fs::write(wt_path.join("feature.txt"), "brand new feature\n")
            .await
            .unwrap();

        // Main repo must remain completely untouched before merge
        let main_readme_before = tokio::fs::read_to_string(repo_root.join("README.md"))
            .await
            .unwrap();
        assert_eq!(main_readme_before, "hello claw\nline2\n");
        assert!(!repo_root.join("feature.txt").exists());

        // 3. Diff inspects both modified tracked file & new untracked file
        let diff = worktree_diff_in_pool(&pool, &wt.id).await.unwrap();
        assert!(diff.has_uncommitted_changes);
        assert!(diff.changed_files.iter().any(|f| f.path == "README.md"));
        assert!(diff.changed_files.iter().any(|f| f.path == "feature.txt"));
        assert!(diff.unified_diff.contains("hello claw v4"));
        assert!(diff.unified_diff.contains("brand new feature"));

        // 4. Merge auto-commits worktree edits and merges cleanly into main repo
        let merged = worktree_merge_in_pool(
            &pool,
            WorktreeMergeInput {
                worktree_id: wt.id.clone(),
                commit_message: Some("feat(swarm): update readme and add feature".into()),
                cleanup_after_merge: Some(false),
            },
        )
        .await
        .unwrap();
        assert!(merged.merged);
        assert!(!merged.has_conflicts);
        assert!(merged.merged_commit.is_some());
        assert_eq!(merged.status, "merged");

        let main_readme_after = tokio::fs::read_to_string(repo_root.join("README.md"))
            .await
            .unwrap();
        assert!(main_readme_after.contains("hello claw v4"));
        assert!(repo_root.join("feature.txt").exists());

        // 5. Cleanup removes worktree directory & deletes branch
        let cleaned = worktree_cleanup_in_pool(&pool, &wt.id, Some(true))
            .await
            .unwrap();
        assert!(cleaned.removed_worktree);
        assert!(cleaned.deleted_branch);
        assert!(!wt_path.exists());

        let after_list = worktree_list_in_pool(&pool, Some("mission_alpha".into()))
            .await
            .unwrap();
        assert_eq!(after_list[0].status, "cleaned");
    }

    #[tokio::test]
    async fn worktree_merge_detects_conflict_and_aborts_cleanly() {
        let pool = setup_test_pool().await;
        let (_dir, repo_root) = init_temp_git_repo().await;

        let wt = worktree_create_in_pool(
            &pool,
            WorktreeCreateInput {
                mission_id: "mission_conflict".into(),
                node_id: "node_conflict".into(),
                repo_root: repo_root.to_string_lossy().to_string(),
                branch_name: Some("claw/conflict-test".into()),
                base_ref: None,
            },
        )
        .await
        .unwrap();

        // Mutate the same line on main repo and commit
        tokio::fs::write(repo_root.join("README.md"), "main repo edit\nline2\n")
            .await
            .unwrap();
        assert!(run_git(&repo_root, &["add", "README.md"]).await.unwrap().success);
        assert!(
            run_git(
                &repo_root,
                &[
                    "-c",
                    "user.name=Main",
                    "-c",
                    "user.email=main@local",
                    "commit",
                    "-m",
                    "main edit",
                ],
            )
            .await
            .unwrap()
            .success
        );

        // Mutate the same line in the worktree
        let wt_path = PathBuf::from(&wt.worktree_path);
        tokio::fs::write(wt_path.join("README.md"), "worktree edit\nline2\n")
            .await
            .unwrap();

        let res = worktree_merge_in_pool(
            &pool,
            WorktreeMergeInput {
                worktree_id: wt.id.clone(),
                commit_message: None,
                cleanup_after_merge: None,
            },
        )
        .await
        .unwrap();

        assert!(!res.merged);
        assert!(res.has_conflicts);
        assert_eq!(res.status, "conflict");
        assert!(res.conflict_files.iter().any(|f| f == "README.md"));

        // Verify main repo was aborted cleanly and still has "main repo edit"
        let main_content = tokio::fs::read_to_string(repo_root.join("README.md"))
            .await
            .unwrap();
        assert_eq!(main_content, "main repo edit\nline2\n");

        // Cleanup still succeeds after conflict
        let cleaned = worktree_cleanup_in_pool(&pool, &wt.id, Some(true))
            .await
            .unwrap();
        assert!(cleaned.removed_worktree);
    }
}
