use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{OnceLock, RwLock};
use std::time::Duration;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{FromRow, SqlitePool};
use tokio::process::Command;
use uuid::Uuid;

use crate::db;
use crate::error::{AppError, AppResult};
use crate::util::{
    configure_no_window_tokio, encode_base64, enriched_path, redact_secrets_in_text,
};

const CMD_TIMEOUT_SECS: u64 = 10;
const MAX_ACTION_LOG_LIMIT: i64 = 500;
const DEFAULT_ACTION_LOG_LIMIT: i64 = 100;
const MAX_TYPE_TEXT_LEN: usize = 4096;

/// 全局原子急停开关（⌘⇧⎋ / Ctrl+Shift+Esc 或 UI 按钮触发后立即阻断一切桌面自动化操作）。
static EMERGENCY_STOP: AtomicBool = AtomicBool::new(false);
static EMERGENCY_STOP_UPDATED_AT: AtomicI64 = AtomicI64::new(0);
static EMERGENCY_STOP_REASON: OnceLock<RwLock<Option<String>>> = OnceLock::new();

fn emergency_reason_lock() -> &'static RwLock<Option<String>> {
    EMERGENCY_STOP_REASON.get_or_init(|| RwLock::new(None))
}

fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

/// 硬编码禁止自动操作的密码管理器、钥匙串与系统安全/权限弹窗规则（不可被用户策略覆盖）。
const BLOCKED_SECURITY_APP_PATTERNS: &[(&str, &str)] = &[
    ("com.apple.keychainaccess", "macOS Keychain Access"),
    ("keychain access", "macOS Keychain Access"),
    ("钥匙串访问", "macOS Keychain Access"),
    ("com.apple.passwords", "Apple Passwords"),
    ("apple passwords", "Apple Passwords"),
    ("com.1password", "1Password"),
    ("1password", "1Password"),
    ("agilebits", "1Password"),
    ("com.bitwarden", "Bitwarden"),
    ("bitwarden", "Bitwarden"),
    ("keepassxc", "KeePassXC"),
    ("keepass", "KeePass"),
    ("lastpass", "LastPass"),
    ("dashlane", "Dashlane"),
    ("enpass", "Enpass"),
    ("nordpass", "NordPass"),
    ("protonpass", "Proton Pass"),
    ("roboform", "RoboForm"),
    ("com.apple.securityagent", "macOS SecurityAgent"),
    ("securityagent", "macOS SecurityAgent"),
    ("coreautha", "macOS LocalAuthentication"),
    ("localauthentication", "macOS LocalAuthentication"),
    ("system settings security", "System Settings Security"),
    ("privacy & security", "System Settings Security"),
    ("安全性与隐私", "System Settings Security"),
    ("隐私与安全性", "System Settings Security"),
    ("credentialuibroker", "Windows Credential UI"),
    ("consent.exe", "Windows UAC Prompt"),
    ("windows security", "Windows Security"),
    ("sechealthui", "Windows Security"),
    ("lsass", "Windows Security Authority"),
    ("polkit", "Linux Polkit Prompt"),
    ("gcr-prompter", "GNOME Keyring Prompt"),
    ("gnome-keyring", "GNOME Keyring"),
    ("seahorse", "GNOME Passwords & Keys"),
    ("kwallet", "KDE Wallet"),
];

pub fn normalize_app_id(raw: &str) -> String {
    raw.trim().to_ascii_lowercase()
}

/// 检查目标应用是否命中硬编码安全黑名单（密码管理器、钥匙串、系统安全/授权弹窗）。
pub fn is_blocked_security_app(app_id: &str, app_name: &str) -> Option<&'static str> {
    let id_lower = normalize_app_id(app_id);
    let name_lower = app_name.trim().to_ascii_lowercase();
    for (pattern, label) in BLOCKED_SECURITY_APP_PATTERNS {
        if (!id_lower.is_empty() && id_lower.contains(pattern))
            || (!name_lower.is_empty() && name_lower.contains(pattern))
        {
            return Some(label);
        }
    }
    None
}

pub fn validate_policy_value(raw: &str) -> AppResult<String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "allow" => Ok("allow".to_string()),
        "ask" => Ok("ask".to_string()),
        "deny" => Ok("deny".to_string()),
        other => Err(AppError::InvalidInput(format!(
            "无效的应用策略 '{other}'（仅支持 allow | ask | deny）"
        ))),
    }
}

pub fn validate_action_kind(raw: &str) -> AppResult<String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "click" => Ok("click".to_string()),
        "double_click" => Ok("double_click".to_string()),
        "type" => Ok("type".to_string()),
        "hotkey" => Ok("hotkey".to_string()),
        "scroll" => Ok("scroll".to_string()),
        "focus_app" => Ok("focus_app".to_string()),
        other => Err(AppError::InvalidInput(format!(
            "不支持的桌面操作类型 '{other}'（支持 click | double_click | type | hotkey | scroll | focus_app）"
        ))),
    }
}

// =========================================================================
// Public DTOs (all camelCase for frontend TypeScript alignment)
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KillSwitchState {
    pub active: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopWindowInfo {
    pub window_id: String,
    pub app_id: String,
    pub app_name: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub focused: bool,
    pub policy: String,
    pub is_security_blocked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScreenRegion {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CaptureScreenInput {
    #[serde(default)]
    pub display_index: Option<u32>,
    #[serde(default)]
    pub max_width: Option<u32>,
    #[serde(default)]
    pub region: Option<ScreenRegion>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScreenCaptureResult {
    pub data_url: String,
    pub mime_type: String,
    pub width: u32,
    pub height: u32,
    pub captured_at: i64,
    pub engine: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UiTreeInput {
    #[serde(default)]
    pub app_name: Option<String>,
    #[serde(default)]
    pub max_depth: Option<u32>,
    #[serde(default)]
    pub max_nodes: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UiTreeNode {
    pub id: String,
    pub role: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub enabled: bool,
    pub focused: bool,
    #[serde(default)]
    pub children: Vec<UiTreeNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUiTreeResult {
    pub engine: String,
    pub app_name: String,
    pub app_id: String,
    pub nodes: Vec<UiTreeNode>,
    pub fallback_to_vision: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
    pub captured_at: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopActionRequest {
    pub action: String,
    #[serde(default)]
    pub app_id: Option<String>,
    #[serde(default)]
    pub app_name: Option<String>,
    #[serde(default)]
    pub x: Option<i32>,
    #[serde(default)]
    pub y: Option<i32>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub keys: Option<Vec<String>>,
    #[serde(default)]
    pub delta_y: Option<i32>,
    #[serde(default)]
    pub approved: Option<bool>,
    #[serde(default)]
    pub dry_run: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopActionResult {
    pub ok: bool,
    pub blocked: bool,
    pub requires_approval: bool,
    pub policy_decision: String,
    pub action: String,
    pub app_id: String,
    pub app_name: String,
    pub engine: String,
    pub message: String,
    pub log_id: String,
    pub executed_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopAppPolicy {
    pub app_id: String,
    pub app_name: String,
    pub policy: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    pub updated_at: i64,
    pub is_security_blocked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SetDesktopAppPolicyInput {
    pub app_id: String,
    pub app_name: String,
    pub policy: String,
    #[serde(default)]
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopActionLog {
    pub id: String,
    pub action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<Value>,
    pub policy_decision: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, FromRow)]
struct DesktopAppPolicyRow {
    app_id: String,
    app_name: String,
    policy: String,
    notes: Option<String>,
    updated_at: i64,
}

impl From<DesktopAppPolicyRow> for DesktopAppPolicy {
    fn from(row: DesktopAppPolicyRow) -> Self {
        let is_security_blocked = is_blocked_security_app(&row.app_id, &row.app_name).is_some();
        let effective_policy = if is_security_blocked {
            "deny".to_string()
        } else {
            row.policy
        };
        Self {
            app_id: row.app_id,
            app_name: row.app_name,
            policy: effective_policy,
            notes: row.notes,
            updated_at: row.updated_at,
            is_security_blocked,
        }
    }
}

#[derive(Debug, Clone, FromRow)]
struct DesktopActionLogRow {
    id: String,
    action: String,
    app_id: Option<String>,
    app_name: Option<String>,
    target_json: Option<String>,
    policy_decision: String,
    ok: i64,
    message: Option<String>,
    created_at: i64,
}

impl From<DesktopActionLogRow> for DesktopActionLog {
    fn from(row: DesktopActionLogRow) -> Self {
        let target = row
            .target_json
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .filter(|v| !v.is_null());
        Self {
            id: row.id,
            action: row.action,
            app_id: row.app_id,
            app_name: row.app_name,
            target,
            policy_decision: row.policy_decision,
            ok: row.ok != 0,
            message: row.message,
            created_at: row.created_at,
        }
    }
}

// =========================================================================
// Kill-Switch & Policy Evaluation Helpers
// =========================================================================

pub fn is_emergency_stopped() -> bool {
    EMERGENCY_STOP.load(Ordering::SeqCst)
}

pub fn get_kill_switch_state() -> KillSwitchState {
    let active = EMERGENCY_STOP.load(Ordering::SeqCst);
    let updated_at = EMERGENCY_STOP_UPDATED_AT.load(Ordering::SeqCst);
    let reason = emergency_reason_lock()
        .read()
        .ok()
        .and_then(|guard| guard.clone());
    KillSwitchState {
        active,
        reason,
        updated_at,
    }
}

pub fn set_emergency_stop_state(active: bool, reason: Option<String>) -> KillSwitchState {
    let normalized_reason = if active {
        reason
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| Some("用户触发紧急急停开关".to_string()))
    } else {
        reason
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    let ts = now_ms();
    EMERGENCY_STOP.store(active, Ordering::SeqCst);
    EMERGENCY_STOP_UPDATED_AT.store(ts, Ordering::SeqCst);
    if let Ok(mut guard) = emergency_reason_lock().write() {
        *guard = normalized_reason.clone();
    }
    KillSwitchState {
        active,
        reason: normalized_reason,
        updated_at: ts,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PolicyEvaluation {
    Allowed,
    RequiresApproval,
    BlockedKillSwitch,
    BlockedSecurityApp(&'static str),
    BlockedPolicyDeny,
}

impl PolicyEvaluation {
    pub fn decision_code(&self) -> &'static str {
        match self {
            Self::Allowed => "allowed",
            Self::RequiresApproval => "requires_approval",
            Self::BlockedKillSwitch => "blocked_kill_switch",
            Self::BlockedSecurityApp(_) => "blocked_security_app",
            Self::BlockedPolicyDeny => "blocked_policy_deny",
        }
    }
}

/// 纯函数策略判定：按 急停 -> 硬编码安全应用黑名单 -> 分应用策略 -> 二次审批 严格顺序裁决。
pub fn evaluate_action_policy(
    emergency_stopped: bool,
    app_id: &str,
    app_name: &str,
    stored_policy: Option<&str>,
    approved: bool,
) -> PolicyEvaluation {
    if emergency_stopped {
        return PolicyEvaluation::BlockedKillSwitch;
    }
    if let Some(matched) = is_blocked_security_app(app_id, app_name) {
        return PolicyEvaluation::BlockedSecurityApp(matched);
    }
    match stored_policy.unwrap_or("ask") {
        "deny" => PolicyEvaluation::BlockedPolicyDeny,
        "allow" => PolicyEvaluation::Allowed,
        _ => {
            if approved {
                PolicyEvaluation::Allowed
            } else {
                PolicyEvaluation::RequiresApproval
            }
        }
    }
}

fn current_platform_engine() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "macos-ax-osascript"
    }
    #[cfg(target_os = "windows")]
    {
        "windows-uia-powershell"
    }
    #[cfg(target_os = "linux")]
    {
        "linux-xdotool"
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        "unsupported"
    }
}

/// 从 PNG 文件头（IHDR chunk）无依赖解析图像宽高。
pub fn parse_png_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    const PNG_SIG: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
    if bytes.len() < 24 || &bytes[..8] != PNG_SIG || &bytes[12..16] != b"IHDR" {
        return None;
    }
    let width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    Some((width, height))
}

fn sanitize_target_payload(request: &DesktopActionRequest) -> Value {
    let redacted_text = request.text.as_deref().map(|raw| {
        let (clean, _) = redact_secrets_in_text(raw);
        let preview: String = clean.chars().take(120).collect();
        if clean.chars().count() > 120 {
            format!("{preview}…")
        } else {
            preview
        }
    });
    json!({
        "x": request.x,
        "y": request.y,
        "text": redacted_text,
        "keys": request.keys,
        "deltaY": request.delta_y,
        "dryRun": request.dry_run.unwrap_or(false),
    })
}

// =========================================================================
// SQLite Persistence Functions (*_in_pool for full unit testability)
// =========================================================================

pub async fn list_app_policies_in_pool(pool: &SqlitePool) -> AppResult<Vec<DesktopAppPolicy>> {
    let rows = sqlx::query_as::<_, DesktopAppPolicyRow>(
        "SELECT app_id, app_name, policy, notes, updated_at
         FROM desktop_app_policies
         ORDER BY updated_at DESC, app_id ASC",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(DesktopAppPolicy::from).collect())
}

pub async fn set_app_policy_in_pool(
    pool: &SqlitePool,
    input: SetDesktopAppPolicyInput,
) -> AppResult<DesktopAppPolicy> {
    let app_id = normalize_app_id(&input.app_id);
    if app_id.is_empty() {
        return Err(AppError::InvalidInput("appId 不能为空".into()));
    }
    let app_name = {
        let trimmed = input.app_name.trim();
        if trimmed.is_empty() {
            app_id.clone()
        } else {
            trimmed.to_string()
        }
    };
    let policy = validate_policy_value(&input.policy)?;
    let blocked_match = is_blocked_security_app(&app_id, &app_name);
    if let Some(label) = blocked_match.filter(|_| policy != "deny") {
        return Err(AppError::InvalidInput(format!(
            "安全护栏：禁止对受保护应用（{label}）放行自动化策略，仅允许设为 deny"
        )));
    }

    let notes = input
        .notes
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let updated_at = now_ms();

    sqlx::query(
        "INSERT INTO desktop_app_policies (app_id, app_name, policy, notes, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(app_id) DO UPDATE SET
           app_name = excluded.app_name,
           policy = excluded.policy,
           notes = excluded.notes,
           updated_at = excluded.updated_at",
    )
    .bind(&app_id)
    .bind(&app_name)
    .bind(&policy)
    .bind(&notes)
    .bind(updated_at)
    .execute(pool)
    .await?;

    Ok(DesktopAppPolicy {
        app_id,
        app_name,
        policy,
        notes,
        updated_at,
        is_security_blocked: blocked_match.is_some(),
    })
}

async fn lookup_app_policy_in_pool(
    pool: &SqlitePool,
    app_id: &str,
    app_name: &str,
) -> AppResult<Option<String>> {
    let norm_id = normalize_app_id(app_id);
    if !norm_id.is_empty() {
        if let Some((policy,)) = sqlx::query_as::<_, (String,)>(
            "SELECT policy FROM desktop_app_policies WHERE app_id = ?1",
        )
        .bind(&norm_id)
        .fetch_optional(pool)
        .await?
        {
            return Ok(Some(policy));
        }
    }

    let norm_name = normalize_app_id(app_name);
    if !norm_name.is_empty() {
        if let Some((policy,)) = sqlx::query_as::<_, (String,)>(
            "SELECT policy FROM desktop_app_policies WHERE lower(app_name) = ?1 OR app_id = ?1 LIMIT 1",
        )
        .bind(&norm_name)
        .fetch_optional(pool)
        .await?
        {
            return Ok(Some(policy));
        }
    }

    Ok(None)
}

#[allow(clippy::too_many_arguments)]
pub async fn record_action_log_in_pool(
    pool: &SqlitePool,
    action: &str,
    app_id: Option<&str>,
    app_name: Option<&str>,
    target: Option<&Value>,
    policy_decision: &str,
    ok: bool,
    message: Option<&str>,
) -> AppResult<String> {
    let id = format!("dlog_{}", Uuid::new_v4().simple());
    let target_json = match target {
        Some(v) if !v.is_null() => Some(serde_json::to_string(v)?),
        _ => None,
    };
    let clean_message = message.map(|m| redact_secrets_in_text(m).0);
    let created_at = now_ms();

    sqlx::query(
        "INSERT INTO desktop_action_logs
         (id, action, app_id, app_name, target_json, policy_decision, ok, message, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
    )
    .bind(&id)
    .bind(action)
    .bind(app_id.filter(|s| !s.trim().is_empty()))
    .bind(app_name.filter(|s| !s.trim().is_empty()))
    .bind(&target_json)
    .bind(policy_decision)
    .bind(if ok { 1_i64 } else { 0_i64 })
    .bind(&clean_message)
    .bind(created_at)
    .execute(pool)
    .await?;

    Ok(id)
}

pub async fn list_action_logs_in_pool(
    pool: &SqlitePool,
    limit: Option<i64>,
) -> AppResult<Vec<DesktopActionLog>> {
    let clamped = limit
        .unwrap_or(DEFAULT_ACTION_LOG_LIMIT)
        .clamp(1, MAX_ACTION_LOG_LIMIT);
    let rows = sqlx::query_as::<_, DesktopActionLogRow>(
        "SELECT id, action, app_id, app_name, target_json, policy_decision, ok, message, created_at
         FROM desktop_action_logs
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?1",
    )
    .bind(clamped)
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(DesktopActionLog::from).collect())
}

// =========================================================================
// Cross-Platform Native OS Subprocess Helpers (always CREATE_NO_WINDOW)
// =========================================================================

async fn run_cmd_with_timeout(program: &str, args: &[String], timeout_secs: u64) -> AppResult<(bool, String, String)> {
    let mut cmd = Command::new(program);
    configure_no_window_tokio(&mut cmd);
    cmd.env("PATH", enriched_path());
    cmd.args(args);

    let output = tokio::time::timeout(Duration::from_secs(timeout_secs), cmd.output())
        .await
        .map_err(|_| AppError::Other(format!("桌面控制命令超时 ({program}, {timeout_secs}s)")))?
        .map_err(|e| AppError::Other(format!("无法启动桌面控制命令 {program}: {e}")))?;

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    Ok((output.status.success(), stdout, stderr))
}

#[derive(Debug, Deserialize)]
struct RawWindowRecord {
    #[serde(default)]
    window_id: String,
    #[serde(default)]
    app_id: String,
    #[serde(default)]
    app_name: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    pid: Option<u32>,
    #[serde(default)]
    x: i32,
    #[serde(default)]
    y: i32,
    #[serde(default)]
    width: i32,
    #[serde(default)]
    height: i32,
    #[serde(default)]
    focused: bool,
}

async fn enumerate_os_windows() -> AppResult<Vec<RawWindowRecord>> {
    #[cfg(target_os = "macos")]
    {
        let script = r#"
const se = Application("System Events");
const procs = se.processes.whose({ backgroundOnly: false })();
const out = [];
for (let i = 0; i < procs.length; i++) {
  try {
    const p = procs[i];
    const appName = String(p.name() || "");
    let appId = "";
    try { appId = String(p.bundleIdentifier() || ""); } catch (_) {}
    if (!appId) appId = appName.toLowerCase();
    let pid = null;
    try { pid = Number(p.unixId()); } catch (_) {}
    let focused = false;
    try { focused = Boolean(p.frontmost()); } catch (_) {}
    let wins = [];
    try { wins = p.windows(); } catch (_) {}
    if (wins.length === 0) {
      out.push({ window_id: appId + ":0", app_id: appId, app_name: appName, title: appName, pid, x: 0, y: 0, width: 0, height: 0, focused });
      continue;
    }
    for (let j = 0; j < wins.length && j < 4; j++) {
      const w = wins[j];
      let title = appName;
      let pos = [0, 0];
      let sz = [0, 0];
      try { title = String(w.name() || appName); } catch (_) {}
      try { pos = w.position(); } catch (_) {}
      try { sz = w.size(); } catch (_) {}
      out.push({
        window_id: appId + ":" + j,
        app_id: appId,
        app_name: appName,
        title,
        pid,
        x: Number(pos[0] || 0),
        y: Number(pos[1] || 0),
        width: Number(sz[0] || 0),
        height: Number(sz[1] || 0),
        focused: focused && j === 0
      });
    }
  } catch (_) {}
}
JSON.stringify(out);
"#;
        let args = vec![
            "-l".to_string(),
            "JavaScript".to_string(),
            "-e".to_string(),
            script.to_string(),
        ];
        match run_cmd_with_timeout("osascript", &args, CMD_TIMEOUT_SECS).await {
            Ok((true, stdout, _)) if !stdout.is_empty() => {
                Ok(serde_json::from_str::<Vec<RawWindowRecord>>(&stdout).unwrap_or_default())
            }
            _ => Ok(Vec::new()),
        }
    }

    #[cfg(target_os = "windows")]
    {
        let ps = r#"
$procs = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | Select-Object -First 40
$out = @()
foreach ($p in $procs) {
  $out += [PSCustomObject]@{
    window_id = "$($p.ProcessName):$($p.Id)"
    app_id = $p.ProcessName.ToLower()
    app_name = $p.ProcessName
    title = $p.MainWindowTitle
    pid = [int]$p.Id
    x = 0; y = 0; width = 0; height = 0; focused = $false
  }
}
$out | ConvertTo-Json -Compress
"#;
        let args = vec![
            "-NoProfile".to_string(),
            "-NonInteractive".to_string(),
            "-Command".to_string(),
            ps.to_string(),
        ];
        match run_cmd_with_timeout("powershell", &args, CMD_TIMEOUT_SECS).await {
            Ok((true, stdout, _)) if !stdout.is_empty() => {
                if stdout.starts_with('[') {
                    Ok(serde_json::from_str::<Vec<RawWindowRecord>>(&stdout).unwrap_or_default())
                } else if let Ok(single) = serde_json::from_str::<RawWindowRecord>(&stdout) {
                    Ok(vec![single])
                } else {
                    Ok(Vec::new())
                }
            }
            _ => Ok(Vec::new()),
        }
    }

    #[cfg(target_os = "linux")]
    {
        let args = vec!["-lGp".to_string()];
        match run_cmd_with_timeout("wmctrl", &args, CMD_TIMEOUT_SECS).await {
            Ok((true, stdout, _)) => {
                let mut out = Vec::new();
                for line in stdout.lines() {
                    let parts: Vec<&str> = line.split_whitespace().collect();
                    if parts.len() < 8 {
                        continue;
                    }
                    let wid = parts[0].to_string();
                    let pid = parts[2].parse::<u32>().ok();
                    let x = parts[3].parse::<i32>().unwrap_or(0);
                    let y = parts[4].parse::<i32>().unwrap_or(0);
                    let width = parts[5].parse::<i32>().unwrap_or(0);
                    let height = parts[6].parse::<i32>().unwrap_or(0);
                    let title = parts[8..].join(" ");
                    let app_name = title.clone();
                    out.push(RawWindowRecord {
                        window_id: wid,
                        app_id: normalize_app_id(&app_name),
                        app_name,
                        title,
                        pid,
                        x,
                        y,
                        width,
                        height,
                        focused: false,
                    });
                }
                Ok(out)
            }
            _ => Ok(Vec::new()),
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        Ok(Vec::new())
    }
}

async fn capture_screen_native(input: &CaptureScreenInput) -> AppResult<ScreenCaptureResult> {
    let tmp_path: PathBuf =
        std::env::temp_dir().join(format!("claw_screen_{}.png", Uuid::new_v4().simple()));
    let tmp_str = tmp_path.to_string_lossy().to_string();

    #[cfg(target_os = "macos")]
    let engine = {
        let mut args = vec!["-x".to_string(), "-t".to_string(), "png".to_string()];
        if let Some(display) = input.display_index {
            args.push("-D".to_string());
            args.push((display + 1).to_string());
        }
        if let Some(region) = &input.region {
            if region.width > 0 && region.height > 0 {
                args.push("-R".to_string());
                args.push(format!(
                    "{},{},{},{}",
                    region.x, region.y, region.width, region.height
                ));
            }
        }
        args.push(tmp_str.clone());
        let (ok, _, stderr) = run_cmd_with_timeout("screencapture", &args, CMD_TIMEOUT_SECS).await?;
        if !ok {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return Err(AppError::Other(format!(
                "macOS screencapture 失败（请检查系统设置 -> 隐私与安全性 -> 录屏权限）: {stderr}"
            )));
        }
        if let Some(max_w) = input.max_width.filter(|w| *w >= 64) {
            let resize_args = vec![
                "--resampleWidth".to_string(),
                max_w.to_string(),
                tmp_str.clone(),
            ];
            let _ = run_cmd_with_timeout("sips", &resize_args, CMD_TIMEOUT_SECS).await;
        }
        "macos-screencapture".to_string()
    };

    #[cfg(target_os = "windows")]
    let engine = {
        let escaped = tmp_str.replace('\'', "''");
        let ps = format!(
            r#"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
$bmp.Save('{escaped}', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
"#
        );
        let args = vec![
            "-NoProfile".to_string(),
            "-NonInteractive".to_string(),
            "-Command".to_string(),
            ps,
        ];
        let (ok, _, stderr) = run_cmd_with_timeout("powershell", &args, CMD_TIMEOUT_SECS).await?;
        if !ok {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return Err(AppError::Other(format!("Windows 截屏失败: {stderr}")));
        }
        "windows-gdi-powershell".to_string()
    };

    #[cfg(target_os = "linux")]
    let engine = {
        let _ = input;
        let args = vec!["-o".to_string(), tmp_str.clone()];
        let (ok, _, stderr) = run_cmd_with_timeout("scrot", &args, CMD_TIMEOUT_SECS).await?;
        if !ok {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return Err(AppError::Other(format!(
                "Linux scrot 截屏失败（请安装 scrot）: {stderr}"
            )));
        }
        "linux-scrot".to_string()
    };

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    let engine = {
        let _ = (input, tmp_str);
        return Err(AppError::Other("当前平台暂不支持原生截屏".into()));
    };

    let bytes = tokio::fs::read(&tmp_path).await.map_err(|e| {
        AppError::Other(format!("读取截屏临时文件失败: {e}"))
    })?;
    let _ = tokio::fs::remove_file(&tmp_path).await;

    let (width, height) = parse_png_dimensions(&bytes).unwrap_or((0, 0));
    let data_url = format!("data:image/png;base64,{}", encode_base64(&bytes));

    Ok(ScreenCaptureResult {
        data_url,
        mime_type: "image/png".to_string(),
        width,
        height,
        captured_at: now_ms(),
        engine,
    })
}

async fn inspect_ui_tree_native(input: &UiTreeInput) -> AppResult<DesktopUiTreeResult> {
    let max_depth = input.max_depth.unwrap_or(3).clamp(1, 6);
    let max_nodes = input.max_nodes.unwrap_or(80).clamp(1, 200);
    let target_app = input
        .app_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("");

    #[cfg(target_os = "macos")]
    {
        let script = r#"
function run(argv) {
  const targetApp = argv[0] || "";
  const maxDepth = Number(argv[1] || 3);
  const maxNodes = Number(argv[2] || 80);
  const se = Application("System Events");
  let proc = null;
  if (targetApp) {
    const matches = se.processes.whose({ name: targetApp })();
    if (matches.length > 0) proc = matches[0];
  } else {
    const front = se.processes.whose({ frontmost: true })();
    if (front.length > 0) proc = front[0];
  }
  if (!proc) {
    return JSON.stringify({ appName: targetApp || "unknown", appId: targetApp.toLowerCase(), nodes: [], warning: "未找到目标前台窗口" });
  }
  const appName = String(proc.name() || "");
  let appId = appName.toLowerCase();
  try { appId = String(proc.bundleIdentifier() || appId); } catch (_) {}
  let count = 0;
  function walk(el, depth, prefix) {
    if (depth > maxDepth || count >= maxNodes) return null;
    count++;
    let role = "AXUnknown";
    let title = "";
    let value = null;
    let pos = [0, 0];
    let sz = [0, 0];
    let enabled = true;
    let focused = false;
    try { role = String(el.role() || role); } catch (_) {}
    try { title = String(el.title() || el.description() || el.name() || ""); } catch (_) {}
    try { const v = el.value(); if (v !== null && v !== undefined && typeof v !== "object") value = String(v).slice(0, 120); } catch (_) {}
    try { pos = el.position(); } catch (_) {}
    try { sz = el.size(); } catch (_) {}
    try { enabled = Boolean(el.enabled()); } catch (_) {}
    try { focused = Boolean(el.focused()); } catch (_) {}
    const children = [];
    if (depth < maxDepth && count < maxNodes) {
      let rawKids = [];
      try { rawKids = el.uiElements(); } catch (_) {}
      for (let i = 0; i < rawKids.length && count < maxNodes; i++) {
        const kid = walk(rawKids[i], depth + 1, prefix + "_" + i);
        if (kid) children.push(kid);
      }
    }
    return {
      id: prefix,
      role,
      title,
      value,
      x: Number(pos[0] || 0),
      y: Number(pos[1] || 0),
      width: Number(sz[0] || 0),
      height: Number(sz[1] || 0),
      enabled,
      focused,
      children
    };
  }
  const nodes = [];
  let wins = [];
  try { wins = proc.windows(); } catch (_) {}
  for (let i = 0; i < wins.length && i < 2 && count < maxNodes; i++) {
    const node = walk(wins[i], 1, "w" + i);
    if (node) nodes.push(node);
  }
  return JSON.stringify({ appName, appId, nodes, warning: nodes.length === 0 ? "无障碍树为空（可能需要辅助功能权限或应用自绘界面，将降级视觉点击）" : null });
}
"#;
        let args = vec![
            "-l".to_string(),
            "JavaScript".to_string(),
            "-e".to_string(),
            script.to_string(),
            "--".to_string(),
            target_app.to_string(),
            max_depth.to_string(),
            max_nodes.to_string(),
        ];
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct RawTree {
            #[serde(default)]
            app_name: String,
            #[serde(default)]
            app_id: String,
            #[serde(default)]
            nodes: Vec<UiTreeNode>,
            #[serde(default)]
            warning: Option<String>,
        }
        match run_cmd_with_timeout("osascript", &args, CMD_TIMEOUT_SECS).await {
            Ok((true, stdout, _)) if !stdout.is_empty() => {
                if let Ok(parsed) = serde_json::from_str::<RawTree>(&stdout) {
                    if let Some(label) = is_blocked_security_app(&parsed.app_id, &parsed.app_name) {
                        return Err(AppError::InvalidInput(format!(
                            "安全护栏：禁止读取受保护应用（{label}）的无障碍 UI 树"
                        )));
                    }
                    let fallback = parsed.nodes.is_empty();
                    return Ok(DesktopUiTreeResult {
                        engine: "macos-ax".to_string(),
                        app_name: parsed.app_name,
                        app_id: normalize_app_id(&parsed.app_id),
                        nodes: parsed.nodes,
                        fallback_to_vision: fallback,
                        warning: parsed.warning,
                        captured_at: now_ms(),
                    });
                }
            }
            Ok((false, _, stderr)) => {
                return Ok(DesktopUiTreeResult {
                    engine: "macos-ax".to_string(),
                    app_name: target_app.to_string(),
                    app_id: normalize_app_id(target_app),
                    nodes: Vec::new(),
                    fallback_to_vision: true,
                    warning: Some(format!(
                        "macOS 无障碍读取失败（自动降级视觉截屏定位）: {stderr}"
                    )),
                    captured_at: now_ms(),
                });
            }
            Err(err) => {
                return Ok(DesktopUiTreeResult {
                    engine: "macos-ax".to_string(),
                    app_name: target_app.to_string(),
                    app_id: normalize_app_id(target_app),
                    nodes: Vec::new(),
                    fallback_to_vision: true,
                    warning: Some(format!("无障碍读取异常（自动降级视觉）: {err}")),
                    captured_at: now_ms(),
                });
            }
            _ => {}
        }
        Ok(DesktopUiTreeResult {
            engine: "macos-ax".to_string(),
            app_name: target_app.to_string(),
            app_id: normalize_app_id(target_app),
            nodes: Vec::new(),
            fallback_to_vision: true,
            warning: Some("未解析到无障碍节点，已建议自动降级视觉坐标模式".to_string()),
            captured_at: now_ms(),
        })
    }

    #[cfg(target_os = "windows")]
    {
        let ps = format!(
            r#"
Add-Type -AssemblyName UIAutomationClient
$root = [System.Windows.Automation.AutomationElement]::FocusedElement
if (-not $root) {{ Write-Output '{{"appName":"","appId":"","nodes":[],"warning":"No focused element"}}'; exit 0 }}
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$node = [PSCustomObject]@{{
  id = "focused"
  role = $root.Current.ControlType.ProgrammaticName
  title = $root.Current.Name
  value = $null
  x = [int]$root.Current.BoundingRectangle.X
  y = [int]$root.Current.BoundingRectangle.Y
  width = [int]$root.Current.BoundingRectangle.Width
  height = [int]$root.Current.BoundingRectangle.Height
  enabled = [bool]$root.Current.IsEnabled
  focused = [bool]$root.Current.HasKeyboardFocus
  children = @()
}}
[PSCustomObject]@{{
  appName = "{}"
  appId = "{}"
  nodes = @($node)
  warning = $null
}} | ConvertTo-Json -Depth {max_depth} -Compress
"#,
            target_app.replace('"', ""),
            normalize_app_id(target_app).replace('"', ""),
        );
        let args = vec![
            "-NoProfile".to_string(),
            "-NonInteractive".to_string(),
            "-Command".to_string(),
            ps,
        ];
        let _ = max_nodes;
        match run_cmd_with_timeout("powershell", &args, CMD_TIMEOUT_SECS).await {
            Ok((true, stdout, _)) if !stdout.is_empty() => {
                if let Ok(val) = serde_json::from_str::<Value>(&stdout) {
                    let nodes: Vec<UiTreeNode> = val
                        .get("nodes")
                        .and_then(|n| serde_json::from_value(n.clone()).ok())
                        .unwrap_or_default();
                    let fallback = nodes.is_empty();
                    return Ok(DesktopUiTreeResult {
                        engine: "windows-uia".to_string(),
                        app_name: target_app.to_string(),
                        app_id: normalize_app_id(target_app),
                        nodes,
                        fallback_to_vision: fallback,
                        warning: val.get("warning").and_then(|w| w.as_str()).map(String::from),
                        captured_at: now_ms(),
                    });
                }
            }
            _ => {}
        }
        Ok(DesktopUiTreeResult {
            engine: "windows-uia".to_string(),
            app_name: target_app.to_string(),
            app_id: normalize_app_id(target_app),
            nodes: Vec::new(),
            fallback_to_vision: true,
            warning: Some("Windows UIA 树不可用，自动降级视觉截屏定位".to_string()),
            captured_at: now_ms(),
        })
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (max_depth, max_nodes);
        Ok(DesktopUiTreeResult {
            engine: current_platform_engine().to_string(),
            app_name: target_app.to_string(),
            app_id: normalize_app_id(target_app),
            nodes: Vec::new(),
            fallback_to_vision: true,
            warning: Some("当前平台 AT-SPI 节点不可用，已自动降级截屏视觉定位".to_string()),
            captured_at: now_ms(),
        })
    }
}

async fn execute_native_action(action: &str, request: &DesktopActionRequest) -> AppResult<String> {
    #[cfg(target_os = "macos")]
    {
        match action {
            "focus_app" => {
                let target = request
                    .app_name
                    .as_deref()
                    .or(request.app_id.as_deref())
                    .unwrap_or("")
                    .trim();
                let script = r#"
function run(argv) {
  const app = Application(argv[0]);
  app.activate();
  return "activated:" + argv[0];
}
"#;
                let args = vec![
                    "-l".to_string(),
                    "JavaScript".to_string(),
                    "-e".to_string(),
                    script.to_string(),
                    "--".to_string(),
                    target.to_string(),
                ];
                let (ok, stdout, stderr) =
                    run_cmd_with_timeout("osascript", &args, CMD_TIMEOUT_SECS).await?;
                if !ok {
                    return Err(AppError::Other(format!("聚焦应用失败: {stderr}")));
                }
                Ok(stdout)
            }
            "type" => {
                let text = request.text.as_deref().unwrap_or("");
                let script = r#"
function run(argv) {
  const se = Application("System Events");
  se.keystroke(argv[0]);
  return "typed";
}
"#;
                let args = vec![
                    "-l".to_string(),
                    "JavaScript".to_string(),
                    "-e".to_string(),
                    script.to_string(),
                    "--".to_string(),
                    text.to_string(),
                ];
                let (ok, _, stderr) =
                    run_cmd_with_timeout("osascript", &args, CMD_TIMEOUT_SECS).await?;
                if !ok {
                    return Err(AppError::Other(format!("文本输入失败: {stderr}")));
                }
                Ok(format!("已输入 {} 个字符", text.chars().count()))
            }
            "hotkey" => {
                let keys = request.keys.clone().unwrap_or_default();
                let keys_json = serde_json::to_string(&keys)?;
                let script = r#"
function run(argv) {
  const keys = JSON.parse(argv[0]).map(k => String(k).toLowerCase());
  const modMap = {
    cmd: "command down", command: "command down", meta: "command down",
    ctrl: "control down", control: "control down",
    alt: "option down", option: "option down",
    shift: "shift down"
  };
  const modifiers = [];
  let mainKey = "";
  for (const k of keys) {
    if (modMap[k]) modifiers.push(modMap[k]);
    else mainKey = k;
  }
  const se = Application("System Events");
  const codeMap = { enter: 36, return: 36, tab: 48, space: 49, escape: 53, esc: 53, backspace: 51, delete: 117, up: 126, down: 125, left: 123, right: 124 };
  if (codeMap[mainKey] !== undefined) {
    se.keyCode(codeMap[mainKey], modifiers.length ? { using: modifiers } : {});
  } else if (mainKey) {
    se.keystroke(mainKey, modifiers.length ? { using: modifiers } : {});
  }
  return "hotkey_sent";
}
"#;
                let args = vec![
                    "-l".to_string(),
                    "JavaScript".to_string(),
                    "-e".to_string(),
                    script.to_string(),
                    "--".to_string(),
                    keys_json,
                ];
                let (ok, _, stderr) =
                    run_cmd_with_timeout("osascript", &args, CMD_TIMEOUT_SECS).await?;
                if !ok {
                    return Err(AppError::Other(format!("快捷键发送失败: {stderr}")));
                }
                Ok(format!("已发送快捷键 {}", keys.join("+")))
            }
            "click" | "double_click" => {
                let x = request.x.unwrap_or(0);
                let y = request.y.unwrap_or(0);
                let clicks = if action == "double_click" { 2 } else { 1 };
                let script = r#"
ObjC.import("CoreGraphics");
function run(argv) {
  const x = Number(argv[0]);
  const y = Number(argv[1]);
  const clicks = Number(argv[2]);
  const pt = $.CGPointMake(x, y);
  for (let i = 1; i <= clicks; i++) {
    const down = $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseDown, pt, $.kCGMouseButtonLeft);
    $.CGEventSetIntegerValueField(down, $.kCGMouseEventClickState, i);
    const up = $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseUp, pt, $.kCGMouseButtonLeft);
    $.CGEventSetIntegerValueField(up, $.kCGMouseEventClickState, i);
    $.CGEventPost($.kCGHIDEventTap, down);
    $.CGEventPost($.kCGHIDEventTap, up);
  }
  return "clicked";
}
"#;
                let args = vec![
                    "-l".to_string(),
                    "JavaScript".to_string(),
                    "-e".to_string(),
                    script.to_string(),
                    "--".to_string(),
                    x.to_string(),
                    y.to_string(),
                    clicks.to_string(),
                ];
                let (ok, _, stderr) =
                    run_cmd_with_timeout("osascript", &args, CMD_TIMEOUT_SECS).await?;
                if !ok {
                    return Err(AppError::Other(format!("鼠标点击失败: {stderr}")));
                }
                Ok(format!("已在 ({x}, {y}) 执行 {action}"))
            }
            "scroll" => {
                let delta_y = request.delta_y.unwrap_or(-3);
                let script = r#"
ObjC.import("CoreGraphics");
function run(argv) {
  const dy = Number(argv[0]);
  const ev = $.CGEventCreateScrollWheelEvent(null, $.kCGScrollEventUnitLine, 1, dy);
  $.CGEventPost($.kCGHIDEventTap, ev);
  return "scrolled";
}
"#;
                let args = vec![
                    "-l".to_string(),
                    "JavaScript".to_string(),
                    "-e".to_string(),
                    script.to_string(),
                    "--".to_string(),
                    delta_y.to_string(),
                ];
                let (ok, _, stderr) =
                    run_cmd_with_timeout("osascript", &args, CMD_TIMEOUT_SECS).await?;
                if !ok {
                    return Err(AppError::Other(format!("滚轮滚动失败: {stderr}")));
                }
                Ok(format!("已垂直滚动 {delta_y} 行"))
            }
            _ => Err(AppError::InvalidInput(format!("未知桌面操作: {action}"))),
        }
    }

    #[cfg(target_os = "windows")]
    {
        let ps = match action {
            "click" | "double_click" => {
                let x = request.x.unwrap_or(0);
                let y = request.y.unwrap_or(0);
                let repeat = if action == "double_click" { 2 } else { 1 };
                format!(
                    r#"
Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y); [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, int dwExtraInfo);' -Name U32 -Namespace Claw
[Claw.U32]::SetCursorPos({x}, {y}) | Out-Null
for ($i = 0; $i -lt {repeat}; $i++) {{
  [Claw.U32]::mouse_event(0x0002, 0, 0, 0, 0)
  [Claw.U32]::mouse_event(0x0004, 0, 0, 0, 0)
}}
"#
                )
            }
            "type" => {
                let text = request.text.as_deref().unwrap_or("").replace('\'', "''");
                format!(
                    "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('{text}')"
                )
            }
            "hotkey" => {
                let keys = request.keys.clone().unwrap_or_default().join("+");
                let escaped = keys.replace('\'', "''");
                format!(
                    "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('{escaped}')"
                )
            }
            "scroll" => {
                let delta = request.delta_y.unwrap_or(-3) * 120;
                format!(
                    r#"
Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, int dwExtraInfo);' -Name U32S -Namespace Claw
[Claw.U32S]::mouse_event(0x0800, 0, 0, [uint32]({delta}), 0)
"#
                )
            }
            "focus_app" => {
                let target = request
                    .app_name
                    .as_deref()
                    .or(request.app_id.as_deref())
                    .unwrap_or("")
                    .replace('\'', "''");
                format!(
                    "$wshell = New-Object -ComObject WScript.Shell; $wshell.AppActivate('{target}') | Out-Null"
                )
            }
            _ => return Err(AppError::InvalidInput(format!("未知桌面操作: {action}"))),
        };
        let args = vec![
            "-NoProfile".to_string(),
            "-NonInteractive".to_string(),
            "-Command".to_string(),
            ps,
        ];
        let (ok, _, stderr) = run_cmd_with_timeout("powershell", &args, CMD_TIMEOUT_SECS).await?;
        if !ok {
            return Err(AppError::Other(format!("Windows 桌面操作失败: {stderr}")));
        }
        Ok(format!("Windows 已执行 {action}"))
    }

    #[cfg(target_os = "linux")]
    {
        let args: Vec<String> = match action {
            "click" => vec![
                "mousemove".into(),
                request.x.unwrap_or(0).to_string(),
                request.y.unwrap_or(0).to_string(),
                "click".into(),
                "1".into(),
            ],
            "double_click" => vec![
                "mousemove".into(),
                request.x.unwrap_or(0).to_string(),
                request.y.unwrap_or(0).to_string(),
                "click".into(),
                "--repeat".into(),
                "2".into(),
                "1".into(),
            ],
            "type" => vec![
                "type".into(),
                "--delay".into(),
                "12".into(),
                request.text.clone().unwrap_or_default(),
            ],
            "hotkey" => vec![
                "key".into(),
                request.keys.clone().unwrap_or_default().join("+"),
            ],
            "scroll" => {
                let btn = if request.delta_y.unwrap_or(-3) >= 0 {
                    "4"
                } else {
                    "5"
                };
                vec!["click".into(), btn.into()]
            }
            "focus_app" => vec![
                "search".into(),
                "--name".into(),
                request
                    .app_name
                    .clone()
                    .or_else(|| request.app_id.clone())
                    .unwrap_or_default(),
                "windowactivate".into(),
            ],
            _ => return Err(AppError::InvalidInput(format!("未知桌面操作: {action}"))),
        };
        let (ok, _, stderr) = run_cmd_with_timeout("xdotool", &args, CMD_TIMEOUT_SECS).await?;
        if !ok {
            return Err(AppError::Other(format!("Linux xdotool 操作失败: {stderr}")));
        }
        Ok(format!("Linux 已执行 {action}"))
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (action, request);
        Err(AppError::Other("当前平台暂不支持桌面操控".into()))
    }
}

// =========================================================================
// Core Command Execution (*_in_pool)
// =========================================================================

pub async fn perform_desktop_action_in_pool(
    pool: &SqlitePool,
    request: DesktopActionRequest,
) -> AppResult<DesktopActionResult> {
    let action = validate_action_kind(&request.action)?;

    // Validate required parameters per action
    match action.as_str() {
        "click" | "double_click" => {
            if request.x.is_none() || request.y.is_none() {
                return Err(AppError::InvalidInput(
                    "click/double_click 操作必须提供 x 和 y 坐标".into(),
                ));
            }
        }
        "type" => {
            let text = request.text.as_deref().unwrap_or("");
            if text.is_empty() {
                return Err(AppError::InvalidInput("type 操作的文本不能为空".into()));
            }
            if text.chars().count() > MAX_TYPE_TEXT_LEN {
                return Err(AppError::InvalidInput(format!(
                    "type 操作文本超过最大长度限制 ({MAX_TYPE_TEXT_LEN})"
                )));
            }
        }
        "hotkey" => {
            let keys = request.keys.as_deref().unwrap_or(&[]);
            if keys.is_empty() || keys.len() > 6 {
                return Err(AppError::InvalidInput(
                    "hotkey 操作必须提供 1..=6 个按键".into(),
                ));
            }
        }
        "focus_app" => {
            let has_target = request
                .app_name
                .as_deref()
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false)
                || request
                    .app_id
                    .as_deref()
                    .map(|s| !s.trim().is_empty())
                    .unwrap_or(false);
            if !has_target {
                return Err(AppError::InvalidInput(
                    "focus_app 操作必须提供 appName 或 appId".into(),
                ));
            }
        }
        _ => {}
    }

    let app_name = request
        .app_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            request
                .app_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
        .unwrap_or("active-window")
        .to_string();
    let app_id = request
        .app_id
        .as_deref()
        .map(normalize_app_id)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| normalize_app_id(&app_name));

    let stored_policy = lookup_app_policy_in_pool(pool, &app_id, &app_name).await?;
    let evaluation = evaluate_action_policy(
        is_emergency_stopped(),
        &app_id,
        &app_name,
        stored_policy.as_deref(),
        request.approved.unwrap_or(false),
    );
    let target_payload = sanitize_target_payload(&request);
    let engine = current_platform_engine().to_string();
    let executed_at = now_ms();

    match evaluation {
        PolicyEvaluation::BlockedKillSwitch => {
            let msg = "全局紧急急停开关已激活，已立即拦截本次桌面操作".to_string();
            let log_id = record_action_log_in_pool(
                pool,
                &action,
                Some(&app_id),
                Some(&app_name),
                Some(&target_payload),
                evaluation.decision_code(),
                false,
                Some(&msg),
            )
            .await?;
            return Ok(DesktopActionResult {
                ok: false,
                blocked: true,
                requires_approval: false,
                policy_decision: evaluation.decision_code().to_string(),
                action,
                app_id,
                app_name,
                engine,
                message: msg,
                log_id,
                executed_at,
            });
        }
        PolicyEvaluation::BlockedSecurityApp(label) => {
            let msg = format!(
                "安全护栏已硬阻断：禁止自动操控密码管理器或系统安全弹窗（{label}）"
            );
            let log_id = record_action_log_in_pool(
                pool,
                &action,
                Some(&app_id),
                Some(&app_name),
                Some(&target_payload),
                evaluation.decision_code(),
                false,
                Some(&msg),
            )
            .await?;
            return Ok(DesktopActionResult {
                ok: false,
                blocked: true,
                requires_approval: false,
                policy_decision: evaluation.decision_code().to_string(),
                action,
                app_id,
                app_name,
                engine,
                message: msg,
                log_id,
                executed_at,
            });
        }
        PolicyEvaluation::BlockedPolicyDeny => {
            let msg = format!("应用 {app_name} ({app_id}) 当前策略为 deny，已拦截操作");
            let log_id = record_action_log_in_pool(
                pool,
                &action,
                Some(&app_id),
                Some(&app_name),
                Some(&target_payload),
                evaluation.decision_code(),
                false,
                Some(&msg),
            )
            .await?;
            return Ok(DesktopActionResult {
                ok: false,
                blocked: true,
                requires_approval: false,
                policy_decision: evaluation.decision_code().to_string(),
                action,
                app_id,
                app_name,
                engine,
                message: msg,
                log_id,
                executed_at,
            });
        }
        PolicyEvaluation::RequiresApproval => {
            let msg = format!(
                "应用 {app_name} ({app_id}) 当前策略为 ask，需要用户二次审批后方可执行 {action}"
            );
            let log_id = record_action_log_in_pool(
                pool,
                &action,
                Some(&app_id),
                Some(&app_name),
                Some(&target_payload),
                evaluation.decision_code(),
                false,
                Some(&msg),
            )
            .await?;
            return Ok(DesktopActionResult {
                ok: false,
                blocked: true,
                requires_approval: true,
                policy_decision: evaluation.decision_code().to_string(),
                action,
                app_id,
                app_name,
                engine,
                message: msg,
                log_id,
                executed_at,
            });
        }
        PolicyEvaluation::Allowed => {}
    }

    let exec_result = if request.dry_run.unwrap_or(false) {
        Ok(format!("dry-run 校验通过：{action} -> {app_name}"))
    } else {
        execute_native_action(&action, &request).await
    };

    match exec_result {
        Ok(msg) => {
            let log_id = record_action_log_in_pool(
                pool,
                &action,
                Some(&app_id),
                Some(&app_name),
                Some(&target_payload),
                "allowed",
                true,
                Some(&msg),
            )
            .await?;
            Ok(DesktopActionResult {
                ok: true,
                blocked: false,
                requires_approval: false,
                policy_decision: "allowed".to_string(),
                action,
                app_id,
                app_name,
                engine,
                message: msg,
                log_id,
                executed_at,
            })
        }
        Err(err) => {
            let msg = err.to_string();
            let log_id = record_action_log_in_pool(
                pool,
                &action,
                Some(&app_id),
                Some(&app_name),
                Some(&target_payload),
                "failed",
                false,
                Some(&msg),
            )
            .await?;
            Ok(DesktopActionResult {
                ok: false,
                blocked: false,
                requires_approval: false,
                policy_decision: "failed".to_string(),
                action,
                app_id,
                app_name,
                engine,
                message: msg,
                log_id,
                executed_at,
            })
        }
    }
}

pub async fn emergency_stop_in_pool(
    pool: &SqlitePool,
    active: Option<bool>,
    reason: Option<String>,
) -> AppResult<KillSwitchState> {
    let engaged = active.unwrap_or(true);
    let state = set_emergency_stop_state(engaged, reason);
    let decision = if engaged {
        "kill_switch_engaged"
    } else {
        "kill_switch_released"
    };
    let msg = if engaged {
        format!(
            "全局紧急急停已激活: {}",
            state.reason.as_deref().unwrap_or("manual")
        )
    } else {
        "全局紧急急停已解除".to_string()
    };
    let _ = record_action_log_in_pool(
        pool,
        "emergency_stop",
        Some("system"),
        Some("Claw Kill-Switch"),
        Some(&json!({ "active": engaged })),
        decision,
        true,
        Some(&msg),
    )
    .await?;
    Ok(state)
}

// =========================================================================
// 9 Tauri Commands
// =========================================================================

#[tauri::command(rename_all = "camelCase")]
pub async fn desktop_list_windows() -> AppResult<Vec<DesktopWindowInfo>> {
    let pool = db::pool()?;
    let policies = list_app_policies_in_pool(&pool).await.unwrap_or_default();
    let policy_map: HashMap<String, String> = policies
        .into_iter()
        .map(|p| (p.app_id, p.policy))
        .collect();

    let raw_windows = enumerate_os_windows().await?;
    let mut windows = Vec::with_capacity(raw_windows.len());
    for raw in raw_windows {
        let app_id = if raw.app_id.trim().is_empty() {
            normalize_app_id(&raw.app_name)
        } else {
            normalize_app_id(&raw.app_id)
        };
        let is_security_blocked = is_blocked_security_app(&app_id, &raw.app_name).is_some();
        let policy = if is_security_blocked {
            "deny".to_string()
        } else {
            policy_map
                .get(&app_id)
                .cloned()
                .unwrap_or_else(|| "ask".to_string())
        };
        windows.push(DesktopWindowInfo {
            window_id: raw.window_id,
            app_id,
            app_name: raw.app_name,
            title: raw.title,
            pid: raw.pid,
            x: raw.x,
            y: raw.y,
            width: raw.width,
            height: raw.height,
            focused: raw.focused,
            policy,
            is_security_blocked,
        });
    }
    Ok(windows)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn desktop_capture_screen(
    input: Option<CaptureScreenInput>,
) -> AppResult<ScreenCaptureResult> {
    let pool = db::pool()?;
    if is_emergency_stopped() {
        let msg = "全局紧急急停开关已激活，已拦截桌面截屏";
        let _ = record_action_log_in_pool(
            &pool,
            "capture_screen",
            Some("system"),
            Some("Screen"),
            None,
            "blocked_kill_switch",
            false,
            Some(msg),
        )
        .await;
        return Err(AppError::InvalidInput(msg.into()));
    }

    let opts = input.unwrap_or_default();
    let result = capture_screen_native(&opts).await?;
    let _ = record_action_log_in_pool(
        &pool,
        "capture_screen",
        Some("system"),
        Some("Screen"),
        Some(&json!({ "width": result.width, "height": result.height, "engine": result.engine })),
        "allowed",
        true,
        Some("截屏完成"),
    )
    .await;
    Ok(result)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn desktop_ui_tree(input: Option<UiTreeInput>) -> AppResult<DesktopUiTreeResult> {
    let pool = db::pool()?;
    let opts = input.unwrap_or_default();

    if is_emergency_stopped() {
        let msg = "全局紧急急停开关已激活，已拦截无障碍 UI 树读取";
        let _ = record_action_log_in_pool(
            &pool,
            "ui_tree",
            opts.app_name.as_deref(),
            opts.app_name.as_deref(),
            None,
            "blocked_kill_switch",
            false,
            Some(msg),
        )
        .await;
        return Err(AppError::InvalidInput(msg.into()));
    }

    if let Some(label) = opts
        .app_name
        .as_deref()
        .and_then(|name| is_blocked_security_app(name, name))
    {
        let app_name = opts.app_name.as_deref();
        let msg = format!("安全护栏：禁止读取受保护应用（{label}）的无障碍 UI 树");
        let _ = record_action_log_in_pool(
            &pool,
            "ui_tree",
            app_name,
            app_name,
            None,
            "blocked_security_app",
            false,
            Some(&msg),
        )
        .await;
        return Err(AppError::InvalidInput(msg));
    }

    let tree = inspect_ui_tree_native(&opts).await?;
    let _ = record_action_log_in_pool(
        &pool,
        "ui_tree",
        Some(&tree.app_id),
        Some(&tree.app_name),
        Some(&json!({ "nodes": tree.nodes.len(), "fallbackToVision": tree.fallback_to_vision })),
        "allowed",
        true,
        tree.warning.as_deref().or(Some("已读取无障碍 UI 树")),
    )
    .await;
    Ok(tree)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn desktop_perform_action(
    request: DesktopActionRequest,
) -> AppResult<DesktopActionResult> {
    let pool = db::pool()?;
    perform_desktop_action_in_pool(&pool, request).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn desktop_emergency_stop(
    active: Option<bool>,
    reason: Option<String>,
) -> AppResult<KillSwitchState> {
    let pool = db::pool()?;
    emergency_stop_in_pool(&pool, active, reason).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn desktop_get_kill_switch_state() -> AppResult<KillSwitchState> {
    Ok(get_kill_switch_state())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn desktop_list_app_policies() -> AppResult<Vec<DesktopAppPolicy>> {
    let pool = db::pool()?;
    list_app_policies_in_pool(&pool).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn desktop_set_app_policy(
    input: SetDesktopAppPolicyInput,
) -> AppResult<DesktopAppPolicy> {
    let pool = db::pool()?;
    set_app_policy_in_pool(&pool, input).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn desktop_list_action_logs(limit: Option<i64>) -> AppResult<Vec<DesktopActionLog>> {
    let pool = db::pool()?;
    list_action_logs_in_pool(&pool, limit).await
}

// =========================================================================
// Unit Tests
// =========================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    /// 串行化依赖全局 `EMERGENCY_STOP` 原子状态的测试，防止并行执行互相干扰。
    static KILL_SWITCH_TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    async fn setup_test_pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        db::apply_migrations(&pool).await.unwrap();
        pool
    }

    #[test]
    fn blocked_security_apps_detects_password_managers_and_system_security() {
        for (app_id, app_name) in [
            ("com.apple.keychainaccess", "Keychain Access"),
            ("com.1password.1password", "1Password"),
            ("com.bitwarden.desktop", "Bitwarden"),
            ("org.keepassxc.keepassxc", "KeePassXC"),
            ("com.apple.securityagent", "SecurityAgent"),
            ("systemsettings", "System Settings Security"),
            ("sechealthui", "Windows Security"),
            ("polkit-gnome", "Polkit"),
            ("app", "钥匙串访问"),
        ] {
            assert!(
                is_blocked_security_app(app_id, app_name).is_some(),
                "expected security block for ({app_id}, {app_name})"
            );
        }

        assert!(is_blocked_security_app("com.apple.safari", "Safari").is_none());
        assert!(is_blocked_security_app("com.microsoft.vscode", "Visual Studio Code").is_none());
    }

    #[test]
    fn evaluate_action_policy_enforces_strict_precedence() {
        // Kill switch beats everything (even allow + approved)
        assert_eq!(
            evaluate_action_policy(true, "com.apple.safari", "Safari", Some("allow"), true),
            PolicyEvaluation::BlockedKillSwitch
        );

        // Hardcoded security app beats stored 'allow' + approved
        assert!(matches!(
            evaluate_action_policy(false, "com.1password.app", "1Password", Some("allow"), true),
            PolicyEvaluation::BlockedSecurityApp(_)
        ));

        // Deny policy beats approved=true
        assert_eq!(
            evaluate_action_policy(false, "com.apple.safari", "Safari", Some("deny"), true),
            PolicyEvaluation::BlockedPolicyDeny
        );

        // Default / ask policy requires explicit approval
        assert_eq!(
            evaluate_action_policy(false, "com.apple.safari", "Safari", None, false),
            PolicyEvaluation::RequiresApproval
        );
        assert_eq!(
            evaluate_action_policy(false, "com.apple.safari", "Safari", Some("ask"), true),
            PolicyEvaluation::Allowed
        );
        assert_eq!(
            evaluate_action_policy(false, "com.apple.safari", "Safari", Some("allow"), false),
            PolicyEvaluation::Allowed
        );
    }

    #[test]
    fn parse_png_dimensions_reads_valid_ihdr() {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"\x89PNG\r\n\x1a\n");
        bytes.extend_from_slice(&13u32.to_be_bytes());
        bytes.extend_from_slice(b"IHDR");
        bytes.extend_from_slice(&1920u32.to_be_bytes());
        bytes.extend_from_slice(&1080u32.to_be_bytes());
        assert_eq!(parse_png_dimensions(&bytes), Some((1920, 1080)));
        assert_eq!(parse_png_dimensions(b"not a png"), None);
    }

    #[tokio::test]
    async fn app_policy_crud_blocks_allowing_security_apps_and_persists_normal_apps() {
        let pool = setup_test_pool().await;

        // Reject setting 1Password / Keychain Access to allow or ask
        let err = set_app_policy_in_pool(
            &pool,
            SetDesktopAppPolicyInput {
                app_id: "com.1password.1password".into(),
                app_name: "1Password".into(),
                policy: "allow".into(),
                notes: None,
            },
        )
        .await
        .unwrap_err();
        assert!(err.to_string().contains("安全护栏"));

        // Explicitly setting deny for a security app succeeds and marks is_security_blocked=true
        let kc = set_app_policy_in_pool(
            &pool,
            SetDesktopAppPolicyInput {
                app_id: "com.apple.keychainaccess".into(),
                app_name: "Keychain Access".into(),
                policy: "deny".into(),
                notes: Some("hard blocked".into()),
            },
        )
        .await
        .unwrap();
        assert!(kc.is_security_blocked);
        assert_eq!(kc.policy, "deny");

        // Upsert normal app policy allow -> deny
        let safari = set_app_policy_in_pool(
            &pool,
            SetDesktopAppPolicyInput {
                app_id: "com.apple.Safari".into(),
                app_name: "Safari".into(),
                policy: "allow".into(),
                notes: Some("trusted browser".into()),
            },
        )
        .await
        .unwrap();
        assert_eq!(safari.app_id, "com.apple.safari");
        assert_eq!(safari.policy, "allow");
        assert!(!safari.is_security_blocked);

        let all = list_app_policies_in_pool(&pool).await.unwrap();
        assert_eq!(all.len(), 2);
    }

    #[tokio::test]
    async fn kill_switch_and_policy_pipeline_persist_audit_logs_and_redact_secrets() {
        let _guard = KILL_SWITCH_TEST_LOCK.lock().await;
        set_emergency_stop_state(false, None);

        let pool = setup_test_pool().await;

        // 1. Default policy is 'ask' -> requires_approval without approved=true
        let ask_res = perform_desktop_action_in_pool(
            &pool,
            DesktopActionRequest {
                action: "click".into(),
                app_id: Some("com.apple.notes".into()),
                app_name: Some("Notes".into()),
                x: Some(120),
                y: Some(240),
                dry_run: Some(true),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert!(!ask_res.ok);
        assert!(ask_res.blocked);
        assert!(ask_res.requires_approval);
        assert_eq!(ask_res.policy_decision, "requires_approval");

        // 2. With approved=true -> allowed & dry-run succeeds, redacting secrets in log target
        let approved_res = perform_desktop_action_in_pool(
            &pool,
            DesktopActionRequest {
                action: "type".into(),
                app_id: Some("com.apple.notes".into()),
                app_name: Some("Notes".into()),
                text: Some("token=sk-supersecret1234567890".into()),
                approved: Some(true),
                dry_run: Some(true),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert!(approved_res.ok);
        assert!(!approved_res.blocked);
        assert_eq!(approved_res.policy_decision, "allowed");

        // 3. Even if a rogue DB row tries to mark Bitwarden as 'allow', hardcoded guard blocks it
        sqlx::query(
            "INSERT INTO desktop_app_policies (app_id, app_name, policy, notes, updated_at)
             VALUES ('com.bitwarden.desktop', 'Bitwarden', 'allow', NULL, 1)",
        )
        .execute(&pool)
        .await
        .unwrap();
        let sec_res = perform_desktop_action_in_pool(
            &pool,
            DesktopActionRequest {
                action: "click".into(),
                app_id: Some("com.bitwarden.desktop".into()),
                app_name: Some("Bitwarden".into()),
                x: Some(10),
                y: Some(10),
                approved: Some(true),
                dry_run: Some(true),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert!(!sec_res.ok);
        assert!(sec_res.blocked);
        assert_eq!(sec_res.policy_decision, "blocked_security_app");

        // 4. Engage emergency kill-switch -> blocks allowed app immediately
        set_app_policy_in_pool(
            &pool,
            SetDesktopAppPolicyInput {
                app_id: "com.apple.notes".into(),
                app_name: "Notes".into(),
                policy: "allow".into(),
                notes: None,
            },
        )
        .await
        .unwrap();

        let ks = emergency_stop_in_pool(&pool, Some(true), Some("panic button".into()))
            .await
            .unwrap();
        assert!(ks.active);
        assert!(is_emergency_stopped());

        let ks_res = perform_desktop_action_in_pool(
            &pool,
            DesktopActionRequest {
                action: "click".into(),
                app_id: Some("com.apple.notes".into()),
                app_name: Some("Notes".into()),
                x: Some(50),
                y: Some(50),
                approved: Some(true),
                dry_run: Some(true),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert!(!ks_res.ok);
        assert!(ks_res.blocked);
        assert_eq!(ks_res.policy_decision, "blocked_kill_switch");

        // Disarm kill-switch so global state is clean
        let disarmed = emergency_stop_in_pool(&pool, Some(false), None).await.unwrap();
        assert!(!disarmed.active);

        // Verify all audit logs persisted and secret was redacted
        let logs = list_action_logs_in_pool(&pool, Some(20)).await.unwrap();
        assert!(logs.len() >= 5);
        let type_log = logs.iter().find(|l| l.action == "type").unwrap();
        let target_str = type_log.target.as_ref().unwrap().to_string();
        assert!(!target_str.contains("sk-supersecret1234567890"));
        assert!(target_str.contains("REDACTED"));
    }
}
