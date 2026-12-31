use std::collections::HashSet;

use chrono::Utc;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use sqlx::{FromRow, SqlitePool};
use uuid::Uuid;

use crate::db;
use crate::error::{AppError, AppResult};

const DEFAULT_MAX_STEPS: i64 = 40;
const MAX_ALLOWED_STEPS: i64 = 1000;
const DEFAULT_MAX_COST_USD: f64 = 3.0;
const DEFAULT_TARGET_DURATION_SECS: i64 = 25;
const DEFAULT_SHOT_DURATION_SECS: i64 = 5;

fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

fn trim_non_empty(raw: Option<String>) -> Option<String> {
    raw.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn parse_string_vec(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw).unwrap_or_default()
}

fn parse_value_vec(raw: &str) -> Vec<Value> {
    serde_json::from_str::<Vec<Value>>(raw).unwrap_or_default()
}

fn parse_optional_value(raw: Option<String>) -> Option<Value> {
    raw.and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .filter(|v| !v.is_null())
}

fn serialize_optional_value(val: &Option<Value>) -> AppResult<Option<String>> {
    match val {
        Some(v) if !v.is_null() => Ok(Some(serde_json::to_string(v)?)),
        _ => Ok(None),
    }
}

fn validate_mission_status(raw: &str) -> AppResult<String> {
    match raw.trim() {
        "planning"
        | "awaiting_plan"
        | "running"
        | "paused"
        | "awaiting_approval"
        | "completed"
        | "failed"
        | "cancelled" => Ok(raw.trim().to_string()),
        other => Err(AppError::InvalidInput(format!("无效的任务状态: {other}"))),
    }
}

fn validate_mission_approval_mode(raw: &str) -> AppResult<String> {
    match raw.trim() {
        "plan_first" | "guard_risky" | "full_auto" => Ok(raw.trim().to_string()),
        other => Err(AppError::InvalidInput(format!("无效的审批模式: {other}"))),
    }
}

fn validate_node_role(raw: &str) -> AppResult<String> {
    match raw.trim() {
        "architect" | "researcher" | "coder" | "reviewer" | "director" => {
            Ok(raw.trim().to_string())
        }
        other => Err(AppError::InvalidInput(format!("无效的节点角色: {other}"))),
    }
}

fn validate_node_status(raw: &str) -> AppResult<String> {
    match raw.trim() {
        "pending" | "running" | "completed" | "failed" | "skipped" | "awaiting_approval" => {
            Ok(raw.trim().to_string())
        }
        other => Err(AppError::InvalidInput(format!("无效的节点状态: {other}"))),
    }
}

fn validate_storyboard_transition(raw: &str) -> AppResult<String> {
    match raw.trim() {
        "cut" | "fade" => Ok(raw.trim().to_string()),
        other => Err(AppError::InvalidInput(format!("无效的转场类型: {other}"))),
    }
}

fn validate_storyboard_status(raw: &str) -> AppResult<String> {
    match raw.trim() {
        "draft" | "rendering" | "stitching" | "completed" | "failed" => Ok(raw.trim().to_string()),
        other => Err(AppError::InvalidInput(format!("无效的分镜状态: {other}"))),
    }
}

fn validate_shot_status(raw: &str) -> AppResult<String> {
    match raw.trim() {
        "pending" | "generating" | "succeeded" | "failed" => Ok(raw.trim().to_string()),
        other => Err(AppError::InvalidInput(format!("无效的镜头状态: {other}"))),
    }
}

fn validate_max_steps(steps: i64) -> AppResult<i64> {
    if !(1..=MAX_ALLOWED_STEPS).contains(&steps) {
        return Err(AppError::InvalidInput(format!(
            "最大步数必须在 1..={MAX_ALLOWED_STEPS} 之间"
        )));
    }
    Ok(steps)
}

fn validate_non_negative_cost(value: f64, field: &str) -> AppResult<f64> {
    if !value.is_finite() || value < 0.0 {
        return Err(AppError::InvalidInput(format!(
            "{field} 必须为非负有限数值"
        )));
    }
    Ok(value)
}

fn derive_fallback_title(goal: &str) -> String {
    let first_line = goal.lines().next().unwrap_or(goal).trim();
    let mut title: String = first_line.chars().take(48).collect();
    if first_line.chars().count() > 48 {
        title.push_str("...");
    }
    title
}

// =========================================================================
// 1. Missions & Mission Nodes
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Mission {
    pub id: String,
    pub title: String,
    pub goal: String,
    pub status: String,
    pub approval_mode: String,
    pub max_steps: i64,
    pub max_cost_usd: f64,
    pub steps_used: i64,
    pub cost_usd: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reflection: Option<Value>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MissionNode {
    pub id: String,
    pub mission_id: String,
    pub seq: i64,
    pub title: String,
    pub description: String,
    pub role: String,
    pub deps: Vec<String>,
    pub status: String,
    pub attempts: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_markdown: Option<String>,
    pub artifacts: Vec<Value>,
    pub tool_logs: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MissionDetail {
    pub mission: Mission,
    pub nodes: Vec<MissionNode>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateMissionInput {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub title: String,
    pub goal: String,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub approval_mode: Option<String>,
    #[serde(default)]
    pub max_steps: Option<i64>,
    #[serde(default)]
    pub max_cost_usd: Option<f64>,
    #[serde(default)]
    pub workspace_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMissionInput {
    pub id: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub goal: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub approval_mode: Option<String>,
    #[serde(default)]
    pub max_steps: Option<i64>,
    #[serde(default)]
    pub max_cost_usd: Option<f64>,
    #[serde(default)]
    pub steps_used: Option<i64>,
    #[serde(default)]
    pub cost_usd: Option<f64>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub workspace_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub summary: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub reflection: Option<Option<Value>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MissionNodeInput {
    #[serde(default)]
    pub id: Option<String>,
    pub seq: i64,
    pub title: String,
    #[serde(default)]
    pub description: String,
    pub role: String,
    #[serde(default)]
    pub deps: Vec<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub attempts: Option<i64>,
    #[serde(default)]
    pub input: Option<Value>,
    #[serde(default)]
    pub output_markdown: Option<String>,
    #[serde(default)]
    pub artifacts: Vec<Value>,
    #[serde(default)]
    pub tool_logs: Vec<Value>,
    #[serde(default)]
    pub started_at: Option<i64>,
    #[serde(default)]
    pub finished_at: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMissionNodeInput {
    pub id: String,
    #[serde(default)]
    pub seq: Option<i64>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub deps: Option<Vec<String>>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub attempts: Option<i64>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub input: Option<Option<Value>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub output_markdown: Option<Option<String>>,
    #[serde(default)]
    pub artifacts: Option<Vec<Value>>,
    #[serde(default)]
    pub tool_logs: Option<Vec<Value>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub started_at: Option<Option<i64>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub finished_at: Option<Option<i64>>,
}

#[derive(Debug, Clone, FromRow)]
struct MissionRow {
    id: String,
    title: String,
    goal: String,
    status: String,
    approval_mode: String,
    max_steps: i64,
    max_cost_usd: f64,
    steps_used: i64,
    cost_usd: f64,
    workspace_id: Option<String>,
    summary: Option<String>,
    reflection_json: Option<String>,
    created_at: i64,
    updated_at: i64,
}

impl From<MissionRow> for Mission {
    fn from(row: MissionRow) -> Self {
        Self {
            id: row.id,
            title: row.title,
            goal: row.goal,
            status: row.status,
            approval_mode: row.approval_mode,
            max_steps: row.max_steps,
            max_cost_usd: row.max_cost_usd,
            steps_used: row.steps_used,
            cost_usd: row.cost_usd,
            workspace_id: row.workspace_id,
            summary: row.summary,
            reflection: parse_optional_value(row.reflection_json),
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }
}

#[derive(Debug, Clone, FromRow)]
struct MissionNodeRow {
    id: String,
    mission_id: String,
    seq: i64,
    title: String,
    description: String,
    role: String,
    deps_json: String,
    status: String,
    attempts: i64,
    input_json: Option<String>,
    output_markdown: Option<String>,
    artifacts_json: String,
    tool_logs_json: String,
    started_at: Option<i64>,
    finished_at: Option<i64>,
}

impl From<MissionNodeRow> for MissionNode {
    fn from(row: MissionNodeRow) -> Self {
        Self {
            id: row.id,
            mission_id: row.mission_id,
            seq: row.seq,
            title: row.title,
            description: row.description,
            role: row.role,
            deps: parse_string_vec(&row.deps_json),
            status: row.status,
            attempts: row.attempts,
            input: parse_optional_value(row.input_json),
            output_markdown: row.output_markdown,
            artifacts: parse_value_vec(&row.artifacts_json),
            tool_logs: parse_value_vec(&row.tool_logs_json),
            started_at: row.started_at,
            finished_at: row.finished_at,
        }
    }
}

pub async fn list_missions_in_pool(
    pool: &SqlitePool,
    workspace_id: Option<String>,
) -> AppResult<Vec<Mission>> {
    let rows = match trim_non_empty(workspace_id) {
        Some(ws_id) => {
            sqlx::query_as::<_, MissionRow>(
                "SELECT id, title, goal, status, approval_mode, max_steps, max_cost_usd,
                        steps_used, cost_usd, workspace_id, summary, reflection_json,
                        created_at, updated_at
                 FROM missions
                 WHERE workspace_id = ?1
                 ORDER BY updated_at DESC",
            )
            .bind(ws_id)
            .fetch_all(pool)
            .await?
        }
        None => {
            sqlx::query_as::<_, MissionRow>(
                "SELECT id, title, goal, status, approval_mode, max_steps, max_cost_usd,
                        steps_used, cost_usd, workspace_id, summary, reflection_json,
                        created_at, updated_at
                 FROM missions
                 ORDER BY updated_at DESC",
            )
            .fetch_all(pool)
            .await?
        }
    };
    Ok(rows.into_iter().map(Mission::from).collect())
}

async fn get_mission_in_pool(pool: &SqlitePool, id: &str) -> AppResult<Mission> {
    let row = sqlx::query_as::<_, MissionRow>(
        "SELECT id, title, goal, status, approval_mode, max_steps, max_cost_usd,
                steps_used, cost_usd, workspace_id, summary, reflection_json,
                created_at, updated_at
         FROM missions
         WHERE id = ?1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("mission {id}")))?;
    Ok(Mission::from(row))
}

async fn list_mission_nodes_in_pool(
    pool: &SqlitePool,
    mission_id: &str,
) -> AppResult<Vec<MissionNode>> {
    let rows = sqlx::query_as::<_, MissionNodeRow>(
        "SELECT id, mission_id, seq, title, description, role, deps_json, status,
                attempts, input_json, output_markdown, artifacts_json, tool_logs_json,
                started_at, finished_at
         FROM mission_nodes
         WHERE mission_id = ?1
         ORDER BY seq ASC, id ASC",
    )
    .bind(mission_id)
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(MissionNode::from).collect())
}

pub async fn get_mission_detail_in_pool(pool: &SqlitePool, id: &str) -> AppResult<MissionDetail> {
    let mission = get_mission_in_pool(pool, id).await?;
    let nodes = list_mission_nodes_in_pool(pool, &mission.id).await?;
    Ok(MissionDetail { mission, nodes })
}

pub async fn create_mission_in_pool(
    pool: &SqlitePool,
    input: CreateMissionInput,
) -> AppResult<Mission> {
    let goal = input.goal.trim().to_string();
    if goal.is_empty() {
        return Err(AppError::InvalidInput("任务目标不能为空".into()));
    }

    let title = {
        let trimmed = input.title.trim();
        if trimmed.is_empty() {
            derive_fallback_title(&goal)
        } else {
            trimmed.to_string()
        }
    };

    let id = trim_non_empty(input.id)
        .unwrap_or_else(|| format!("mission_{}", Uuid::new_v4().simple()));
    let status = match trim_non_empty(input.status) {
        Some(raw) => validate_mission_status(&raw)?,
        None => "planning".to_string(),
    };
    let approval_mode = match trim_non_empty(input.approval_mode) {
        Some(raw) => validate_mission_approval_mode(&raw)?,
        None => "guard_risky".to_string(),
    };
    let max_steps = validate_max_steps(input.max_steps.unwrap_or(DEFAULT_MAX_STEPS))?;
    let max_cost_usd = validate_non_negative_cost(
        input.max_cost_usd.unwrap_or(DEFAULT_MAX_COST_USD),
        "maxCostUsd",
    )?;
    let workspace_id = trim_non_empty(input.workspace_id);
    let now = now_ms();

    sqlx::query(
        "INSERT INTO missions
         (id, title, goal, status, approval_mode, max_steps, max_cost_usd,
          steps_used, cost_usd, workspace_id, summary, reflection_json, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, 0.0, ?8, NULL, NULL, ?9, ?9)",
    )
    .bind(&id)
    .bind(&title)
    .bind(&goal)
    .bind(&status)
    .bind(&approval_mode)
    .bind(max_steps)
    .bind(max_cost_usd)
    .bind(&workspace_id)
    .bind(now)
    .execute(pool)
    .await?;

    Ok(Mission {
        id,
        title,
        goal,
        status,
        approval_mode,
        max_steps,
        max_cost_usd,
        steps_used: 0,
        cost_usd: 0.0,
        workspace_id,
        summary: None,
        reflection: None,
        created_at: now,
        updated_at: now,
    })
}

pub async fn update_mission_in_pool(
    pool: &SqlitePool,
    input: UpdateMissionInput,
) -> AppResult<Mission> {
    let mut mission = get_mission_in_pool(pool, &input.id).await?;

    if let Some(title) = input.title {
        let trimmed = title.trim();
        if trimmed.is_empty() {
            return Err(AppError::InvalidInput("任务标题不能为空".into()));
        }
        mission.title = trimmed.to_string();
    }
    if let Some(goal) = input.goal {
        let trimmed = goal.trim();
        if trimmed.is_empty() {
            return Err(AppError::InvalidInput("任务目标不能为空".into()));
        }
        mission.goal = trimmed.to_string();
    }
    if let Some(status) = input.status {
        mission.status = validate_mission_status(&status)?;
    }
    if let Some(approval_mode) = input.approval_mode {
        mission.approval_mode = validate_mission_approval_mode(&approval_mode)?;
    }
    if let Some(max_steps) = input.max_steps {
        mission.max_steps = validate_max_steps(max_steps)?;
    }
    if let Some(max_cost_usd) = input.max_cost_usd {
        mission.max_cost_usd = validate_non_negative_cost(max_cost_usd, "maxCostUsd")?;
    }
    if let Some(steps_used) = input.steps_used {
        if steps_used < 0 {
            return Err(AppError::InvalidInput("stepsUsed 不能为负数".into()));
        }
        mission.steps_used = steps_used;
    }
    if let Some(cost_usd) = input.cost_usd {
        mission.cost_usd = validate_non_negative_cost(cost_usd, "costUsd")?;
    }
    if let Some(workspace_id) = input.workspace_id {
        mission.workspace_id = trim_non_empty(workspace_id);
    }
    if let Some(summary) = input.summary {
        mission.summary = trim_non_empty(summary);
    }
    if let Some(reflection) = input.reflection {
        mission.reflection = reflection.filter(|v| !v.is_null());
    }

    mission.updated_at = now_ms();
    let reflection_json = serialize_optional_value(&mission.reflection)?;

    sqlx::query(
        "UPDATE missions
         SET title = ?2, goal = ?3, status = ?4, approval_mode = ?5,
             max_steps = ?6, max_cost_usd = ?7, steps_used = ?8, cost_usd = ?9,
             workspace_id = ?10, summary = ?11, reflection_json = ?12, updated_at = ?13
         WHERE id = ?1",
    )
    .bind(&mission.id)
    .bind(&mission.title)
    .bind(&mission.goal)
    .bind(&mission.status)
    .bind(&mission.approval_mode)
    .bind(mission.max_steps)
    .bind(mission.max_cost_usd)
    .bind(mission.steps_used)
    .bind(mission.cost_usd)
    .bind(&mission.workspace_id)
    .bind(&mission.summary)
    .bind(&reflection_json)
    .bind(mission.updated_at)
    .execute(pool)
    .await?;

    Ok(mission)
}

pub async fn delete_mission_in_pool(pool: &SqlitePool, id: &str) -> AppResult<()> {
    sqlx::query("DELETE FROM missions WHERE id = ?1")
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

struct PreparedMissionNode {
    id: String,
    seq: i64,
    title: String,
    description: String,
    role: String,
    deps_json: String,
    status: String,
    attempts: i64,
    input_json: Option<String>,
    output_markdown: Option<String>,
    artifacts_json: String,
    tool_logs_json: String,
    started_at: Option<i64>,
    finished_at: Option<i64>,
}

pub async fn upsert_mission_nodes_in_pool(
    pool: &SqlitePool,
    mission_id: &str,
    nodes: Vec<MissionNodeInput>,
    replace_existing: bool,
) -> AppResult<Vec<MissionNode>> {
    // Ensure parent mission exists
    let _ = get_mission_in_pool(pool, mission_id).await?;

    let mut prepared = Vec::with_capacity(nodes.len());
    let mut incoming_ids = HashSet::with_capacity(nodes.len());

    for item in nodes {
        let title = item.title.trim().to_string();
        if title.is_empty() {
            return Err(AppError::InvalidInput("任务节点标题不能为空".into()));
        }
        let role = validate_node_role(&item.role)?;
        let status = match trim_non_empty(item.status) {
            Some(raw) => validate_node_status(&raw)?,
            None => "pending".to_string(),
        };
        let attempts = item.attempts.unwrap_or(0);
        if attempts < 0 {
            return Err(AppError::InvalidInput("节点重试次数不能为负数".into()));
        }

        let id = trim_non_empty(item.id)
            .unwrap_or_else(|| format!("node_{}", Uuid::new_v4().simple()));
        let deps_json = serde_json::to_string(&item.deps)?;
        let input_json = serialize_optional_value(&item.input)?;
        let artifacts_json = serde_json::to_string(&item.artifacts)?;
        let tool_logs_json = serde_json::to_string(&item.tool_logs)?;

        incoming_ids.insert(id.clone());
        prepared.push(PreparedMissionNode {
            id,
            seq: item.seq,
            title,
            description: item.description,
            role,
            deps_json,
            status,
            attempts,
            input_json,
            output_markdown: item.output_markdown,
            artifacts_json,
            tool_logs_json,
            started_at: item.started_at,
            finished_at: item.finished_at,
        });
    }

    let mut tx = pool.begin().await?;

    if replace_existing {
        let existing_ids: Vec<(String,)> =
            sqlx::query_as("SELECT id FROM mission_nodes WHERE mission_id = ?1")
                .bind(mission_id)
                .fetch_all(&mut *tx)
                .await?;
        for (existing_id,) in existing_ids {
            if !incoming_ids.contains(&existing_id) {
                sqlx::query("DELETE FROM mission_nodes WHERE mission_id = ?1 AND id = ?2")
                    .bind(mission_id)
                    .bind(&existing_id)
                    .execute(&mut *tx)
                    .await?;
            }
        }
    }

    for node in prepared {
        if let Some((owner_mission_id,)) =
            sqlx::query_as::<_, (String,)>("SELECT mission_id FROM mission_nodes WHERE id = ?1")
                .bind(&node.id)
                .fetch_optional(&mut *tx)
                .await?
        {
            if owner_mission_id != mission_id {
                return Err(AppError::InvalidInput(format!(
                    "节点 {} 已归属其他任务，禁止跨任务覆盖",
                    node.id
                )));
            }
        }

        sqlx::query(
            "INSERT INTO mission_nodes
             (id, mission_id, seq, title, description, role, deps_json, status,
              attempts, input_json, output_markdown, artifacts_json, tool_logs_json,
              started_at, finished_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
             ON CONFLICT(id) DO UPDATE SET
              seq = excluded.seq,
              title = excluded.title,
              description = excluded.description,
              role = excluded.role,
              deps_json = excluded.deps_json,
              status = excluded.status,
              attempts = excluded.attempts,
              input_json = excluded.input_json,
              output_markdown = excluded.output_markdown,
              artifacts_json = excluded.artifacts_json,
              tool_logs_json = excluded.tool_logs_json,
              started_at = excluded.started_at,
              finished_at = excluded.finished_at",
        )
        .bind(&node.id)
        .bind(mission_id)
        .bind(node.seq)
        .bind(&node.title)
        .bind(&node.description)
        .bind(&node.role)
        .bind(&node.deps_json)
        .bind(&node.status)
        .bind(node.attempts)
        .bind(&node.input_json)
        .bind(&node.output_markdown)
        .bind(&node.artifacts_json)
        .bind(&node.tool_logs_json)
        .bind(node.started_at)
        .bind(node.finished_at)
        .execute(&mut *tx)
        .await?;
    }

    sqlx::query("UPDATE missions SET updated_at = ?2 WHERE id = ?1")
        .bind(mission_id)
        .bind(now_ms())
        .execute(&mut *tx)
        .await?;

    tx.commit().await?;

    list_mission_nodes_in_pool(pool, mission_id).await
}

pub async fn update_mission_node_in_pool(
    pool: &SqlitePool,
    input: UpdateMissionNodeInput,
) -> AppResult<MissionNode> {
    let row = sqlx::query_as::<_, MissionNodeRow>(
        "SELECT id, mission_id, seq, title, description, role, deps_json, status,
                attempts, input_json, output_markdown, artifacts_json, tool_logs_json,
                started_at, finished_at
         FROM mission_nodes
         WHERE id = ?1",
    )
    .bind(&input.id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("mission_node {}", input.id)))?;

    let mut node = MissionNode::from(row);

    if let Some(seq) = input.seq {
        node.seq = seq;
    }
    if let Some(title) = input.title {
        let trimmed = title.trim();
        if trimmed.is_empty() {
            return Err(AppError::InvalidInput("任务节点标题不能为空".into()));
        }
        node.title = trimmed.to_string();
    }
    if let Some(description) = input.description {
        node.description = description;
    }
    if let Some(role) = input.role {
        node.role = validate_node_role(&role)?;
    }
    if let Some(deps) = input.deps {
        node.deps = deps;
    }
    if let Some(status) = input.status {
        node.status = validate_node_status(&status)?;
    }
    if let Some(attempts) = input.attempts {
        if attempts < 0 {
            return Err(AppError::InvalidInput("节点重试次数不能为负数".into()));
        }
        node.attempts = attempts;
    }
    if let Some(node_input) = input.input {
        node.input = node_input.filter(|v| !v.is_null());
    }
    if let Some(output_markdown) = input.output_markdown {
        node.output_markdown = output_markdown;
    }
    if let Some(artifacts) = input.artifacts {
        node.artifacts = artifacts;
    }
    if let Some(tool_logs) = input.tool_logs {
        node.tool_logs = tool_logs;
    }
    if let Some(started_at) = input.started_at {
        node.started_at = started_at;
    }
    if let Some(finished_at) = input.finished_at {
        node.finished_at = finished_at;
    }

    let deps_json = serde_json::to_string(&node.deps)?;
    let input_json = serialize_optional_value(&node.input)?;
    let artifacts_json = serde_json::to_string(&node.artifacts)?;
    let tool_logs_json = serde_json::to_string(&node.tool_logs)?;

    let mut tx = pool.begin().await?;
    sqlx::query(
        "UPDATE mission_nodes
         SET seq = ?2, title = ?3, description = ?4, role = ?5, deps_json = ?6,
             status = ?7, attempts = ?8, input_json = ?9, output_markdown = ?10,
             artifacts_json = ?11, tool_logs_json = ?12, started_at = ?13, finished_at = ?14
         WHERE id = ?1",
    )
    .bind(&node.id)
    .bind(node.seq)
    .bind(&node.title)
    .bind(&node.description)
    .bind(&node.role)
    .bind(&deps_json)
    .bind(&node.status)
    .bind(node.attempts)
    .bind(&input_json)
    .bind(&node.output_markdown)
    .bind(&artifacts_json)
    .bind(&tool_logs_json)
    .bind(node.started_at)
    .bind(node.finished_at)
    .execute(&mut *tx)
    .await?;

    sqlx::query("UPDATE missions SET updated_at = ?2 WHERE id = ?1")
        .bind(&node.mission_id)
        .bind(now_ms())
        .execute(&mut *tx)
        .await?;

    tx.commit().await?;
    Ok(node)
}

#[tauri::command]
pub async fn list_missions(workspace_id: Option<String>) -> AppResult<Vec<Mission>> {
    let pool = db::pool()?;
    list_missions_in_pool(&pool, workspace_id).await
}

#[tauri::command]
pub async fn get_mission_detail(id: String) -> AppResult<MissionDetail> {
    let pool = db::pool()?;
    get_mission_detail_in_pool(&pool, &id).await
}

#[tauri::command]
pub async fn create_mission(input: CreateMissionInput) -> AppResult<Mission> {
    let pool = db::pool()?;
    create_mission_in_pool(&pool, input).await
}

#[tauri::command]
pub async fn update_mission(input: UpdateMissionInput) -> AppResult<Mission> {
    let pool = db::pool()?;
    update_mission_in_pool(&pool, input).await
}

#[tauri::command]
pub async fn delete_mission(id: String) -> AppResult<()> {
    let pool = db::pool()?;
    delete_mission_in_pool(&pool, &id).await
}

#[tauri::command]
pub async fn upsert_mission_nodes(
    mission_id: String,
    nodes: Vec<MissionNodeInput>,
    replace_existing: Option<bool>,
) -> AppResult<Vec<MissionNode>> {
    let pool = db::pool()?;
    upsert_mission_nodes_in_pool(&pool, &mission_id, nodes, replace_existing.unwrap_or(false)).await
}

#[tauri::command]
pub async fn update_mission_node(input: UpdateMissionNodeInput) -> AppResult<MissionNode> {
    let pool = db::pool()?;
    update_mission_node_in_pool(&pool, input).await
}

// =========================================================================
// 2. Storyboards & Storyboard Shots
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Storyboard {
    pub id: String,
    pub title: String,
    pub concept: String,
    pub target_duration_secs: i64,
    pub aspect_ratio: String,
    pub resolution: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub style_anchor_image_url: Option<String>,
    pub video_provider: String,
    pub video_model: String,
    pub voiceover_enabled: bool,
    pub subtitle_enabled: bool,
    pub transition: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub final_video_path: Option<String>,
    pub status: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoryboardShot {
    pub id: String,
    pub storyboard_id: String,
    pub seq: i64,
    pub prompt: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub camera_motion: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub narration_text: Option<String>,
    pub duration_secs: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_frame_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_frame_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media_generation_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audio_path: Option<String>,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoryboardDetail {
    pub storyboard: Storyboard,
    pub shots: Vec<StoryboardShot>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoryboardInput {
    #[serde(default)]
    pub id: Option<String>,
    pub title: String,
    #[serde(default)]
    pub concept: Option<String>,
    #[serde(default)]
    pub target_duration_secs: Option<i64>,
    #[serde(default)]
    pub aspect_ratio: Option<String>,
    #[serde(default)]
    pub resolution: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub style_anchor_image_url: Option<Option<String>>,
    #[serde(default)]
    pub video_provider: Option<String>,
    #[serde(default)]
    pub video_model: Option<String>,
    #[serde(default)]
    pub voiceover_enabled: Option<bool>,
    #[serde(default)]
    pub subtitle_enabled: Option<bool>,
    #[serde(default)]
    pub transition: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub final_video_path: Option<Option<String>>,
    #[serde(default)]
    pub status: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoryboardShotInput {
    #[serde(default)]
    pub id: Option<String>,
    pub seq: i64,
    pub prompt: String,
    #[serde(default)]
    pub camera_motion: Option<String>,
    #[serde(default)]
    pub narration_text: Option<String>,
    #[serde(default)]
    pub duration_secs: Option<i64>,
    #[serde(default)]
    pub first_frame_url: Option<String>,
    #[serde(default)]
    pub last_frame_url: Option<String>,
    #[serde(default)]
    pub media_generation_id: Option<String>,
    #[serde(default)]
    pub video_url: Option<String>,
    #[serde(default)]
    pub audio_path: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, FromRow)]
struct StoryboardRow {
    id: String,
    title: String,
    concept: String,
    target_duration_secs: i64,
    aspect_ratio: String,
    resolution: String,
    style_anchor_image_url: Option<String>,
    video_provider: String,
    video_model: String,
    voiceover_enabled: i64,
    subtitle_enabled: i64,
    transition: String,
    final_video_path: Option<String>,
    status: String,
    created_at: i64,
    updated_at: i64,
}

impl From<StoryboardRow> for Storyboard {
    fn from(row: StoryboardRow) -> Self {
        Self {
            id: row.id,
            title: row.title,
            concept: row.concept,
            target_duration_secs: row.target_duration_secs,
            aspect_ratio: row.aspect_ratio,
            resolution: row.resolution,
            style_anchor_image_url: row.style_anchor_image_url,
            video_provider: row.video_provider,
            video_model: row.video_model,
            voiceover_enabled: row.voiceover_enabled != 0,
            subtitle_enabled: row.subtitle_enabled != 0,
            transition: row.transition,
            final_video_path: row.final_video_path,
            status: row.status,
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }
}

#[derive(Debug, Clone, FromRow)]
struct StoryboardShotRow {
    id: String,
    storyboard_id: String,
    seq: i64,
    prompt: String,
    camera_motion: Option<String>,
    narration_text: Option<String>,
    duration_secs: i64,
    first_frame_url: Option<String>,
    last_frame_url: Option<String>,
    media_generation_id: Option<String>,
    video_url: Option<String>,
    audio_path: Option<String>,
    status: String,
    error_message: Option<String>,
}

impl From<StoryboardShotRow> for StoryboardShot {
    fn from(row: StoryboardShotRow) -> Self {
        Self {
            id: row.id,
            storyboard_id: row.storyboard_id,
            seq: row.seq,
            prompt: row.prompt,
            camera_motion: row.camera_motion,
            narration_text: row.narration_text,
            duration_secs: row.duration_secs,
            first_frame_url: row.first_frame_url,
            last_frame_url: row.last_frame_url,
            media_generation_id: row.media_generation_id,
            video_url: row.video_url,
            audio_path: row.audio_path,
            status: row.status,
            error_message: row.error_message,
        }
    }
}

pub async fn list_storyboards_in_pool(pool: &SqlitePool) -> AppResult<Vec<Storyboard>> {
    let rows = sqlx::query_as::<_, StoryboardRow>(
        "SELECT id, title, concept, target_duration_secs, aspect_ratio, resolution,
                style_anchor_image_url, video_provider, video_model, voiceover_enabled,
                subtitle_enabled, transition, final_video_path, status, created_at, updated_at
         FROM storyboards
         ORDER BY updated_at DESC",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(Storyboard::from).collect())
}

async fn get_storyboard_in_pool(pool: &SqlitePool, id: &str) -> AppResult<Storyboard> {
    let row = sqlx::query_as::<_, StoryboardRow>(
        "SELECT id, title, concept, target_duration_secs, aspect_ratio, resolution,
                style_anchor_image_url, video_provider, video_model, voiceover_enabled,
                subtitle_enabled, transition, final_video_path, status, created_at, updated_at
         FROM storyboards
         WHERE id = ?1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("storyboard {id}")))?;
    Ok(Storyboard::from(row))
}

async fn list_storyboard_shots_in_pool(
    pool: &SqlitePool,
    storyboard_id: &str,
) -> AppResult<Vec<StoryboardShot>> {
    let rows = sqlx::query_as::<_, StoryboardShotRow>(
        "SELECT id, storyboard_id, seq, prompt, camera_motion, narration_text,
                duration_secs, first_frame_url, last_frame_url, media_generation_id,
                video_url, audio_path, status, error_message
         FROM storyboard_shots
         WHERE storyboard_id = ?1
         ORDER BY seq ASC, id ASC",
    )
    .bind(storyboard_id)
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(StoryboardShot::from).collect())
}

pub async fn get_storyboard_detail_in_pool(
    pool: &SqlitePool,
    id: &str,
) -> AppResult<StoryboardDetail> {
    let storyboard = get_storyboard_in_pool(pool, id).await?;
    let shots = list_storyboard_shots_in_pool(pool, &storyboard.id).await?;
    Ok(StoryboardDetail { storyboard, shots })
}

pub async fn upsert_storyboard_in_pool(
    pool: &SqlitePool,
    input: StoryboardInput,
) -> AppResult<Storyboard> {
    let title = input.title.trim().to_string();
    if title.is_empty() {
        return Err(AppError::InvalidInput("分镜项目标题不能为空".into()));
    }

    let id =
        trim_non_empty(input.id).unwrap_or_else(|| format!("sb_{}", Uuid::new_v4().simple()));
    let existing = sqlx::query_as::<_, StoryboardRow>(
        "SELECT id, title, concept, target_duration_secs, aspect_ratio, resolution,
                style_anchor_image_url, video_provider, video_model, voiceover_enabled,
                subtitle_enabled, transition, final_video_path, status, created_at, updated_at
         FROM storyboards
         WHERE id = ?1",
    )
    .bind(&id)
    .fetch_optional(pool)
    .await?
    .map(Storyboard::from);

    let now = now_ms();
    let concept = match input.concept {
        Some(c) => c.trim().to_string(),
        None => existing
            .as_ref()
            .map(|e| e.concept.clone())
            .unwrap_or_default(),
    };
    let target_duration_secs = input
        .target_duration_secs
        .or_else(|| existing.as_ref().map(|e| e.target_duration_secs))
        .unwrap_or(DEFAULT_TARGET_DURATION_SECS);
    if !(1..=600).contains(&target_duration_secs) {
        return Err(AppError::InvalidInput(
            "目标时长必须在 1..=600 秒之间".into(),
        ));
    }

    let aspect_ratio = trim_non_empty(input.aspect_ratio)
        .or_else(|| existing.as_ref().map(|e| e.aspect_ratio.clone()))
        .unwrap_or_else(|| "16:9".to_string());
    let resolution = trim_non_empty(input.resolution)
        .or_else(|| existing.as_ref().map(|e| e.resolution.clone()))
        .unwrap_or_else(|| "1080p".to_string());
    let style_anchor_image_url = match input.style_anchor_image_url {
        Some(opt) => trim_non_empty(opt),
        None => existing.as_ref().and_then(|e| e.style_anchor_image_url.clone()),
    };
    let video_provider = match trim_non_empty(input.video_provider) {
        Some(p) => p,
        None => existing
            .as_ref()
            .map(|e| e.video_provider.clone())
            .unwrap_or_default(),
    };
    let video_model = match trim_non_empty(input.video_model) {
        Some(m) => m,
        None => existing
            .as_ref()
            .map(|e| e.video_model.clone())
            .unwrap_or_default(),
    };
    let voiceover_enabled = input
        .voiceover_enabled
        .or_else(|| existing.as_ref().map(|e| e.voiceover_enabled))
        .unwrap_or(false);
    let subtitle_enabled = input
        .subtitle_enabled
        .or_else(|| existing.as_ref().map(|e| e.subtitle_enabled))
        .unwrap_or(false);
    let transition = match trim_non_empty(input.transition) {
        Some(raw) => validate_storyboard_transition(&raw)?,
        None => existing
            .as_ref()
            .map(|e| e.transition.clone())
            .unwrap_or_else(|| "cut".to_string()),
    };
    let final_video_path = match input.final_video_path {
        Some(opt) => trim_non_empty(opt),
        None => existing.as_ref().and_then(|e| e.final_video_path.clone()),
    };
    let status = match trim_non_empty(input.status) {
        Some(raw) => validate_storyboard_status(&raw)?,
        None => existing
            .as_ref()
            .map(|e| e.status.clone())
            .unwrap_or_else(|| "draft".to_string()),
    };
    let created_at = existing.as_ref().map_or(now, |e| e.created_at);

    sqlx::query(
        "INSERT INTO storyboards
         (id, title, concept, target_duration_secs, aspect_ratio, resolution,
          style_anchor_image_url, video_provider, video_model, voiceover_enabled,
          subtitle_enabled, transition, final_video_path, status, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
         ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          concept = excluded.concept,
          target_duration_secs = excluded.target_duration_secs,
          aspect_ratio = excluded.aspect_ratio,
          resolution = excluded.resolution,
          style_anchor_image_url = excluded.style_anchor_image_url,
          video_provider = excluded.video_provider,
          video_model = excluded.video_model,
          voiceover_enabled = excluded.voiceover_enabled,
          subtitle_enabled = excluded.subtitle_enabled,
          transition = excluded.transition,
          final_video_path = excluded.final_video_path,
          status = excluded.status,
          updated_at = excluded.updated_at",
    )
    .bind(&id)
    .bind(&title)
    .bind(&concept)
    .bind(target_duration_secs)
    .bind(&aspect_ratio)
    .bind(&resolution)
    .bind(&style_anchor_image_url)
    .bind(&video_provider)
    .bind(&video_model)
    .bind(i64::from(voiceover_enabled))
    .bind(i64::from(subtitle_enabled))
    .bind(&transition)
    .bind(&final_video_path)
    .bind(&status)
    .bind(created_at)
    .bind(now)
    .execute(pool)
    .await?;

    Ok(Storyboard {
        id,
        title,
        concept,
        target_duration_secs,
        aspect_ratio,
        resolution,
        style_anchor_image_url,
        video_provider,
        video_model,
        voiceover_enabled,
        subtitle_enabled,
        transition,
        final_video_path,
        status,
        created_at,
        updated_at: now,
    })
}

struct PreparedStoryboardShot {
    id: String,
    seq: i64,
    prompt: String,
    camera_motion: Option<String>,
    narration_text: Option<String>,
    duration_secs: i64,
    first_frame_url: Option<String>,
    last_frame_url: Option<String>,
    media_generation_id: Option<String>,
    video_url: Option<String>,
    audio_path: Option<String>,
    status: String,
    error_message: Option<String>,
}

pub async fn upsert_storyboard_shots_in_pool(
    pool: &SqlitePool,
    storyboard_id: &str,
    shots: Vec<StoryboardShotInput>,
    replace_existing: bool,
) -> AppResult<Vec<StoryboardShot>> {
    // Ensure parent storyboard exists
    let _ = get_storyboard_in_pool(pool, storyboard_id).await?;

    let mut prepared = Vec::with_capacity(shots.len());
    let mut incoming_ids = HashSet::with_capacity(shots.len());

    for item in shots {
        let prompt = item.prompt.trim().to_string();
        if prompt.is_empty() {
            return Err(AppError::InvalidInput("分镜提示词不能为空".into()));
        }
        let duration_secs = item.duration_secs.unwrap_or(DEFAULT_SHOT_DURATION_SECS);
        if !(1..=30).contains(&duration_secs) {
            return Err(AppError::InvalidInput(
                "单镜时长必须在 1..=30 秒之间".into(),
            ));
        }
        let status = match trim_non_empty(item.status) {
            Some(raw) => validate_shot_status(&raw)?,
            None => "pending".to_string(),
        };
        let id = trim_non_empty(item.id)
            .unwrap_or_else(|| format!("shot_{}", Uuid::new_v4().simple()));

        incoming_ids.insert(id.clone());
        prepared.push(PreparedStoryboardShot {
            id,
            seq: item.seq,
            prompt,
            camera_motion: trim_non_empty(item.camera_motion),
            narration_text: trim_non_empty(item.narration_text),
            duration_secs,
            first_frame_url: trim_non_empty(item.first_frame_url),
            last_frame_url: trim_non_empty(item.last_frame_url),
            media_generation_id: trim_non_empty(item.media_generation_id),
            video_url: trim_non_empty(item.video_url),
            audio_path: trim_non_empty(item.audio_path),
            status,
            error_message: trim_non_empty(item.error_message),
        });
    }

    let mut tx = pool.begin().await?;

    if replace_existing {
        let existing_ids: Vec<(String,)> =
            sqlx::query_as("SELECT id FROM storyboard_shots WHERE storyboard_id = ?1")
                .bind(storyboard_id)
                .fetch_all(&mut *tx)
                .await?;
        for (existing_id,) in existing_ids {
            if !incoming_ids.contains(&existing_id) {
                sqlx::query("DELETE FROM storyboard_shots WHERE storyboard_id = ?1 AND id = ?2")
                    .bind(storyboard_id)
                    .bind(&existing_id)
                    .execute(&mut *tx)
                    .await?;
            }
        }
    }

    for shot in prepared {
        if let Some((owner_sb_id,)) = sqlx::query_as::<_, (String,)>(
            "SELECT storyboard_id FROM storyboard_shots WHERE id = ?1",
        )
        .bind(&shot.id)
        .fetch_optional(&mut *tx)
        .await?
        {
            if owner_sb_id != storyboard_id {
                return Err(AppError::InvalidInput(format!(
                    "镜头 {} 已归属其他分镜项目，禁止跨项目覆盖",
                    shot.id
                )));
            }
        }

        sqlx::query(
            "INSERT INTO storyboard_shots
             (id, storyboard_id, seq, prompt, camera_motion, narration_text, duration_secs,
              first_frame_url, last_frame_url, media_generation_id, video_url, audio_path,
              status, error_message)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
             ON CONFLICT(id) DO UPDATE SET
              seq = excluded.seq,
              prompt = excluded.prompt,
              camera_motion = excluded.camera_motion,
              narration_text = excluded.narration_text,
              duration_secs = excluded.duration_secs,
              first_frame_url = excluded.first_frame_url,
              last_frame_url = excluded.last_frame_url,
              media_generation_id = excluded.media_generation_id,
              video_url = excluded.video_url,
              audio_path = excluded.audio_path,
              status = excluded.status,
              error_message = excluded.error_message",
        )
        .bind(&shot.id)
        .bind(storyboard_id)
        .bind(shot.seq)
        .bind(&shot.prompt)
        .bind(&shot.camera_motion)
        .bind(&shot.narration_text)
        .bind(shot.duration_secs)
        .bind(&shot.first_frame_url)
        .bind(&shot.last_frame_url)
        .bind(&shot.media_generation_id)
        .bind(&shot.video_url)
        .bind(&shot.audio_path)
        .bind(&shot.status)
        .bind(&shot.error_message)
        .execute(&mut *tx)
        .await?;
    }

    sqlx::query("UPDATE storyboards SET updated_at = ?2 WHERE id = ?1")
        .bind(storyboard_id)
        .bind(now_ms())
        .execute(&mut *tx)
        .await?;

    tx.commit().await?;

    list_storyboard_shots_in_pool(pool, storyboard_id).await
}

pub async fn delete_storyboard_in_pool(pool: &SqlitePool, id: &str) -> AppResult<()> {
    sqlx::query("DELETE FROM storyboards WHERE id = ?1")
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn list_storyboards() -> AppResult<Vec<Storyboard>> {
    let pool = db::pool()?;
    list_storyboards_in_pool(&pool).await
}

#[tauri::command]
pub async fn get_storyboard_detail(id: String) -> AppResult<StoryboardDetail> {
    let pool = db::pool()?;
    get_storyboard_detail_in_pool(&pool, &id).await
}

#[tauri::command]
pub async fn upsert_storyboard(input: StoryboardInput) -> AppResult<Storyboard> {
    let pool = db::pool()?;
    upsert_storyboard_in_pool(&pool, input).await
}

#[tauri::command]
pub async fn upsert_storyboard_shots(
    storyboard_id: String,
    shots: Vec<StoryboardShotInput>,
    replace_existing: Option<bool>,
) -> AppResult<Vec<StoryboardShot>> {
    let pool = db::pool()?;
    upsert_storyboard_shots_in_pool(&pool, &storyboard_id, shots, replace_existing.unwrap_or(false))
        .await
}

#[tauri::command]
pub async fn delete_storyboard(id: String) -> AppResult<()> {
    let pool = db::pool()?;
    delete_storyboard_in_pool(&pool, &id).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use sqlx::sqlite::SqlitePoolOptions;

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
    async fn mission_crud_nodes_upsert_update_and_cascade_delete() {
        let pool = fresh_pool().await;

        let created = create_mission_in_pool(
            &pool,
            CreateMissionInput {
                id: None,
                title: "构建 Claw v3.0 演示".to_string(),
                goal: "完成端到端自主任务规划与执行".to_string(),
                status: None,
                approval_mode: Some("plan_first".to_string()),
                max_steps: Some(25),
                max_cost_usd: Some(2.5),
                workspace_id: Some("ws_1".to_string()),
            },
        )
        .await
        .unwrap();

        assert_eq!(created.status, "planning");
        assert_eq!(created.approval_mode, "plan_first");
        assert_eq!(created.max_steps, 25);
        assert!((created.max_cost_usd - 2.5).abs() < 1e-9);
        assert_eq!(created.workspace_id.as_deref(), Some("ws_1"));

        let listed_ws = list_missions_in_pool(&pool, Some("ws_1".to_string()))
            .await
            .unwrap();
        assert_eq!(listed_ws.len(), 1);
        assert_eq!(listed_ws[0].id, created.id);

        let listed_other = list_missions_in_pool(&pool, Some("ws_other".to_string()))
            .await
            .unwrap();
        assert!(listed_other.is_empty());

        let nodes = upsert_mission_nodes_in_pool(
            &pool,
            &created.id,
            vec![
                MissionNodeInput {
                    id: Some("n_arch".to_string()),
                    seq: 1,
                    title: "架构拆解".to_string(),
                    description: "输出任务 DAG".to_string(),
                    role: "architect".to_string(),
                    deps: vec![],
                    status: Some("completed".to_string()),
                    attempts: Some(1),
                    input: Some(json!({ "scope": "full" })),
                    output_markdown: Some("# Plan".to_string()),
                    artifacts: vec![json!({ "kind": "markdown", "title": "plan.md" })],
                    tool_logs: vec![],
                    started_at: Some(1000),
                    finished_at: Some(2000),
                },
                MissionNodeInput {
                    id: Some("n_code".to_string()),
                    seq: 2,
                    title: "实现模块".to_string(),
                    description: "编写核心代码与测试".to_string(),
                    role: "coder".to_string(),
                    deps: vec!["n_arch".to_string()],
                    status: None,
                    attempts: None,
                    input: None,
                    output_markdown: None,
                    artifacts: vec![],
                    tool_logs: vec![],
                    started_at: None,
                    finished_at: None,
                },
            ],
            false,
        )
        .await
        .unwrap();
        assert_eq!(nodes.len(), 2);
        assert_eq!(nodes[0].id, "n_arch");
        assert_eq!(nodes[1].deps, vec!["n_arch".to_string()]);
        assert_eq!(nodes[1].status, "pending");

        let updated_node = update_mission_node_in_pool(
            &pool,
            UpdateMissionNodeInput {
                id: "n_code".to_string(),
                seq: None,
                title: None,
                description: None,
                role: None,
                deps: None,
                status: Some("running".to_string()),
                attempts: Some(1),
                input: None,
                output_markdown: Some(Some("正在执行...".to_string())),
                artifacts: None,
                tool_logs: Some(vec![json!({ "tool": "run_shell", "ok": true })]),
                started_at: Some(Some(3000)),
                finished_at: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(updated_node.status, "running");
        assert_eq!(updated_node.attempts, 1);
        assert_eq!(updated_node.tool_logs.len(), 1);
        assert_eq!(updated_node.started_at, Some(3000));

        // Replace existing prunes removed nodes atomically
        let replaced = upsert_mission_nodes_in_pool(
            &pool,
            &created.id,
            vec![MissionNodeInput {
                id: Some("n_code".to_string()),
                seq: 1,
                title: "保留节点".to_string(),
                description: "更新后".to_string(),
                role: "coder".to_string(),
                deps: vec![],
                status: Some("completed".to_string()),
                attempts: Some(2),
                input: None,
                output_markdown: Some("Done".to_string()),
                artifacts: vec![],
                tool_logs: vec![],
                started_at: Some(3000),
                finished_at: Some(4000),
            }],
            true,
        )
        .await
        .unwrap();
        assert_eq!(replaced.len(), 1);
        assert_eq!(replaced[0].id, "n_code");

        let updated_mission = update_mission_in_pool(
            &pool,
            UpdateMissionInput {
                id: created.id.clone(),
                title: None,
                goal: None,
                status: Some("completed".to_string()),
                approval_mode: None,
                max_steps: None,
                max_cost_usd: None,
                steps_used: Some(6),
                cost_usd: Some(0.42),
                workspace_id: None,
                summary: Some(Some("全部完成".to_string())),
                reflection: Some(Some(json!({ "memories": ["prefer WAL"] }))),
            },
        )
        .await
        .unwrap();
        assert_eq!(updated_mission.status, "completed");
        assert_eq!(updated_mission.steps_used, 6);
        assert!((updated_mission.cost_usd - 0.42).abs() < 1e-9);
        assert_eq!(updated_mission.summary.as_deref(), Some("全部完成"));
        assert!(updated_mission.reflection.is_some());

        let detail = get_mission_detail_in_pool(&pool, &created.id).await.unwrap();
        assert_eq!(detail.mission.id, created.id);
        assert_eq!(detail.nodes.len(), 1);

        // Cascade delete mission -> removes mission_nodes
        delete_mission_in_pool(&pool, &created.id).await.unwrap();
        let remaining_nodes: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM mission_nodes WHERE mission_id = ?1")
                .bind(&created.id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(remaining_nodes, 0);
        assert!(get_mission_detail_in_pool(&pool, &created.id)
            .await
            .is_err());
    }

    #[tokio::test]
    async fn storyboard_crud_shots_upsert_and_cascade_delete() {
        let pool = fresh_pool().await;

        let sb = upsert_storyboard_in_pool(
            &pool,
            StoryboardInput {
                id: None,
                title: "30 秒品牌宣传片".to_string(),
                concept: Some("极简工业设计风格，展示桌面 AGI 工作台".to_string()),
                target_duration_secs: Some(30),
                aspect_ratio: Some("16:9".to_string()),
                resolution: Some("1080p".to_string()),
                style_anchor_image_url: Some(Some("https://example.com/anchor.png".to_string())),
                video_provider: Some("openai".to_string()),
                video_model: Some("sora-2".to_string()),
                voiceover_enabled: Some(true),
                subtitle_enabled: Some(true),
                transition: Some("fade".to_string()),
                final_video_path: None,
                status: None,
            },
        )
        .await
        .unwrap();

        assert_eq!(sb.status, "draft");
        assert_eq!(sb.transition, "fade");
        assert!(sb.voiceover_enabled);
        assert!(sb.subtitle_enabled);

        // Partial update via upsert preserves created_at, concept, provider & style_anchor_image_url
        let sb_updated = upsert_storyboard_in_pool(
            &pool,
            StoryboardInput {
                id: Some(sb.id.clone()),
                title: "30 秒品牌宣传片（终版）".to_string(),
                concept: None,
                target_duration_secs: None,
                aspect_ratio: None,
                resolution: None,
                style_anchor_image_url: None,
                video_provider: None,
                video_model: None,
                voiceover_enabled: None,
                subtitle_enabled: None,
                transition: None,
                final_video_path: Some(Some("/tmp/final.mp4".to_string())),
                status: Some("completed".to_string()),
            },
        )
        .await
        .unwrap();
        assert_eq!(sb_updated.created_at, sb.created_at);
        assert_eq!(sb_updated.concept, sb.concept);
        assert_eq!(
            sb_updated.style_anchor_image_url.as_deref(),
            Some("https://example.com/anchor.png")
        );
        assert_eq!(sb_updated.final_video_path.as_deref(), Some("/tmp/final.mp4"));
        assert_eq!(sb_updated.video_provider, "openai");
        assert_eq!(sb_updated.status, "completed");

        let shots = upsert_storyboard_shots_in_pool(
            &pool,
            &sb.id,
            vec![
                StoryboardShotInput {
                    id: Some("shot_1".to_string()),
                    seq: 1,
                    prompt: "清晨阳光洒在极简工作台上".to_string(),
                    camera_motion: Some("slow_push_in".to_string()),
                    narration_text: Some("当工作台开始自主思考".to_string()),
                    duration_secs: Some(10),
                    first_frame_url: Some("https://example.com/anchor.png".to_string()),
                    last_frame_url: Some("data:image/png;base64,AAA".to_string()),
                    media_generation_id: Some("mg_1".to_string()),
                    video_url: Some("https://example.com/s1.mp4".to_string()),
                    audio_path: Some("/tmp/s1.mp3".to_string()),
                    status: Some("succeeded".to_string()),
                    error_message: None,
                },
                StoryboardShotInput {
                    id: Some("shot_2".to_string()),
                    seq: 2,
                    prompt: "镜头平滑推进至屏幕 DAG 任务图".to_string(),
                    camera_motion: Some("pan_right".to_string()),
                    narration_text: Some("一切复杂流程化繁为简".to_string()),
                    duration_secs: Some(10),
                    first_frame_url: Some("data:image/png;base64,AAA".to_string()),
                    last_frame_url: None,
                    media_generation_id: None,
                    video_url: None,
                    audio_path: None,
                    status: None,
                    error_message: None,
                },
            ],
            false,
        )
        .await
        .unwrap();
        assert_eq!(shots.len(), 2);
        assert_eq!(shots[0].seq, 1);
        assert_eq!(shots[1].status, "pending");

        // Replace existing reorders and removes deleted shot
        let pruned = upsert_storyboard_shots_in_pool(
            &pool,
            &sb.id,
            vec![StoryboardShotInput {
                id: Some("shot_2".to_string()),
                seq: 1,
                prompt: "更新后的第一镜".to_string(),
                camera_motion: None,
                narration_text: None,
                duration_secs: Some(15),
                first_frame_url: None,
                last_frame_url: None,
                media_generation_id: None,
                video_url: None,
                audio_path: None,
                status: Some("generating".to_string()),
                error_message: None,
            }],
            true,
        )
        .await
        .unwrap();
        assert_eq!(pruned.len(), 1);
        assert_eq!(pruned[0].id, "shot_2");
        assert_eq!(pruned[0].duration_secs, 15);

        let detail = get_storyboard_detail_in_pool(&pool, &sb.id).await.unwrap();
        assert_eq!(detail.shots.len(), 1);

        let all_sbs = list_storyboards_in_pool(&pool).await.unwrap();
        assert_eq!(all_sbs.len(), 1);

        // Cascade delete storyboard -> removes storyboard_shots
        delete_storyboard_in_pool(&pool, &sb.id).await.unwrap();
        let remaining_shots: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM storyboard_shots WHERE storyboard_id = ?1",
        )
        .bind(&sb.id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(remaining_shots, 0);
        assert!(get_storyboard_detail_in_pool(&pool, &sb.id)
            .await
            .is_err());
    }

    #[tokio::test]
    async fn validation_rejects_invalid_statuses_roles_and_cross_owner_upserts() {
        let pool = fresh_pool().await;

        assert!(create_mission_in_pool(
            &pool,
            CreateMissionInput {
                id: None,
                title: "t".to_string(),
                goal: "   ".to_string(),
                status: None,
                approval_mode: None,
                max_steps: None,
                max_cost_usd: None,
                workspace_id: None,
            },
        )
        .await
        .is_err());

        let m1 = create_mission_in_pool(
            &pool,
            CreateMissionInput {
                id: None,
                title: String::new(),
                goal: "自动派生标题的目标".to_string(),
                status: None,
                approval_mode: None,
                max_steps: None,
                max_cost_usd: None,
                workspace_id: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(m1.title, "自动派生标题的目标");

        let m2 = create_mission_in_pool(
            &pool,
            CreateMissionInput {
                id: None,
                title: "M2".to_string(),
                goal: "G2".to_string(),
                status: None,
                approval_mode: None,
                max_steps: None,
                max_cost_usd: None,
                workspace_id: None,
            },
        )
        .await
        .unwrap();

        upsert_mission_nodes_in_pool(
            &pool,
            &m1.id,
            vec![MissionNodeInput {
                id: Some("shared_node_id".to_string()),
                seq: 1,
                title: "Node 1".to_string(),
                description: String::new(),
                role: "researcher".to_string(),
                deps: vec![],
                status: None,
                attempts: None,
                input: None,
                output_markdown: None,
                artifacts: vec![],
                tool_logs: vec![],
                started_at: None,
                finished_at: None,
            }],
            false,
        )
        .await
        .unwrap();

        // Cross-mission node ID overwrite must be rejected
        assert!(upsert_mission_nodes_in_pool(
            &pool,
            &m2.id,
            vec![MissionNodeInput {
                id: Some("shared_node_id".to_string()),
                seq: 1,
                title: "Hijack".to_string(),
                description: String::new(),
                role: "coder".to_string(),
                deps: vec![],
                status: None,
                attempts: None,
                input: None,
                output_markdown: None,
                artifacts: vec![],
                tool_logs: vec![],
                started_at: None,
                finished_at: None,
            }],
            false,
        )
        .await
        .is_err());

        // Invalid role rejected
        assert!(upsert_mission_nodes_in_pool(
            &pool,
            &m2.id,
            vec![MissionNodeInput {
                id: None,
                seq: 1,
                title: "Bad Role".to_string(),
                description: String::new(),
                role: "hacker".to_string(),
                deps: vec![],
                status: None,
                attempts: None,
                input: None,
                output_markdown: None,
                artifacts: vec![],
                tool_logs: vec![],
                started_at: None,
                finished_at: None,
            }],
            false,
        )
        .await
        .is_err());
    }
}
