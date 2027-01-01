use std::collections::{HashMap, HashSet, VecDeque};
use std::net::IpAddr;
use std::time::Duration;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{FromRow, QueryBuilder, Sqlite, SqlitePool};
use uuid::Uuid;

use crate::commands::conversation::build_fts5_query;
use crate::commands::web::{is_blocked_ssrf_ip, validate_public_fetch_url_lexical};
use crate::commands::workstation::compute_local_embedding;
use crate::db;
use crate::error::{AppError, AppResult};
use crate::util::{apply_configured_proxy, normalize_openai_api_key, sanitize_secret};

const DEFAULT_OLLAMA_BASE_URL: &str = "http://127.0.0.1:11434";
const DEFAULT_OPENAI_BASE_URL: &str = "https://api.openai.com/v1";
const EMBEDDING_HTTP_TIMEOUT_SECS: u64 = 45;
const MAX_ENTITIES_PER_CHUNK: usize = 12;
const MAX_GRAPH_ENTITIES: usize = 500;
const MAX_GRAPH_RELATIONS: usize = 1500;

fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

fn default_true() -> bool {
    true
}

fn default_entity_type() -> String {
    "concept".to_string()
}

fn default_top_k() -> usize {
    8
}

fn default_max_hops() -> usize {
    2
}

// ── Float32 Little-Endian Vector Serialization & Cosine Math ────────────────

/// 将 `f32` 切片编码为紧凑 Little-Endian 字节数组存入 SQLite BLOB。
pub fn encode_f32_le(vec: &[f32]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(vec.len() * 4);
    for &v in vec {
        let safe = if v.is_finite() { v } else { 0.0 };
        bytes.extend_from_slice(&safe.to_le_bytes());
    }
    bytes
}

/// 将 SQLite BLOB 解码为 `Vec<f32>`（忽略尾部不足 4 字节的残余）。
pub fn decode_f32_le(bytes: &[u8]) -> Vec<f32> {
    let count = bytes.len() / 4;
    let mut out = Vec::with_capacity(count);
    for chunk in bytes.chunks_exact(4) {
        let val = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        out.push(if val.is_finite() { val } else { 0.0 });
    }
    out
}

/// 计算两个浮点向量的余弦相似度，维度不匹配或零向量时安全返回 `0.0`。
pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f64 {
    if a.is_empty() || a.len() != b.len() {
        return 0.0;
    }
    let mut dot = 0.0_f64;
    let mut norm_a = 0.0_f64;
    let mut norm_b = 0.0_f64;
    for (&x, &y) in a.iter().zip(b.iter()) {
        let xf = x as f64;
        let yf = y as f64;
        dot += xf * yf;
        norm_a += xf * xf;
        norm_b += yf * yf;
    }
    let denom = norm_a.sqrt() * norm_b.sqrt();
    if denom <= 1e-12 {
        return 0.0;
    }
    (dot / denom).clamp(-1.0, 1.0)
}

// ── GraphRAG DTOs ───────────────────────────────────────────────────────────

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KbIndexEmbeddingsInput {
    pub kb_id: String,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default)]
    pub force_reindex: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KbIndexEmbeddingsResult {
    pub kb_id: String,
    pub model: String,
    pub dims: usize,
    pub indexed_count: usize,
    pub skipped_count: usize,
    pub backend: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KbGraphTripleInput {
    pub source: String,
    #[serde(default = "default_entity_type")]
    pub source_type: String,
    pub relation: String,
    pub target: String,
    #[serde(default = "default_entity_type")]
    pub target_type: String,
    #[serde(default)]
    pub evidence_chunk_id: Option<String>,
    #[serde(default)]
    pub summary: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KbExtractGraphInput {
    pub kb_id: String,
    #[serde(default = "default_true")]
    pub clear_existing: bool,
    #[serde(default)]
    pub llm_triples: Vec<KbGraphTripleInput>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KbExtractGraphResult {
    pub kb_id: String,
    pub entity_count: usize,
    pub relation_count: usize,
    pub processed_chunks: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KbEntity {
    pub id: String,
    pub kb_id: String,
    pub name: String,
    pub entity_type: String,
    pub summary: String,
    pub chunk_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KbRelation {
    pub id: String,
    pub kb_id: String,
    pub source_id: String,
    pub target_id: String,
    pub relation: String,
    pub weight: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub evidence_chunk_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KbGraphSnapshot {
    pub kb_id: String,
    pub entities: Vec<KbEntity>,
    pub relations: Vec<KbRelation>,
    pub embedded_chunk_count: usize,
    pub total_chunk_count: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KbHybridGraphSearchInput {
    pub kb_ids: Vec<String>,
    pub query: String,
    #[serde(default = "default_top_k")]
    pub top_k: usize,
    #[serde(default)]
    pub query_vector: Option<Vec<f32>>,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default = "default_max_hops")]
    pub max_hops: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KbHybridGraphHit {
    pub chunk_id: String,
    pub kb_id: String,
    pub document_id: String,
    pub document_title: String,
    pub source_path: String,
    pub chunk_index: i64,
    pub content: String,
    pub score: f64,
    pub bm25_score: f64,
    pub vector_score: f64,
    pub graph_score: f64,
    pub matched_entities: Vec<String>,
    pub graph_paths: Vec<String>,
}

// ── Mission Eval & Replay DTOs ──────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MissionEvalRun {
    pub id: String,
    pub mission_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub baseline_node_id: Option<String>,
    pub variant_label: String,
    pub model: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt_override: Option<String>,
    pub output_markdown: String,
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub latency_ms: i64,
    pub cost_usd: f64,
    pub score: f64,
    pub rubric: Value,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveMissionEvalRunInput {
    #[serde(default)]
    pub id: Option<String>,
    pub mission_id: String,
    #[serde(default)]
    pub baseline_node_id: Option<String>,
    pub variant_label: String,
    pub model: String,
    #[serde(default)]
    pub prompt_override: Option<String>,
    #[serde(default)]
    pub output_markdown: String,
    #[serde(default)]
    pub tokens_in: i64,
    #[serde(default)]
    pub tokens_out: i64,
    #[serde(default)]
    pub latency_ms: i64,
    #[serde(default)]
    pub cost_usd: f64,
    #[serde(default)]
    pub score: f64,
    #[serde(default)]
    pub rubric: Option<Value>,
}

#[derive(Debug, Clone, FromRow)]
struct MissionEvalRunRow {
    id: String,
    mission_id: String,
    baseline_node_id: Option<String>,
    variant_label: String,
    model: String,
    prompt_override: Option<String>,
    output_markdown: String,
    tokens_in: i64,
    tokens_out: i64,
    latency_ms: i64,
    cost_usd: f64,
    score: Option<f64>,
    rubric_json: String,
    created_at: i64,
}

impl From<MissionEvalRunRow> for MissionEvalRun {
    fn from(row: MissionEvalRunRow) -> Self {
        let rubric = serde_json::from_str::<Value>(&row.rubric_json)
            .unwrap_or_else(|_| Value::Object(serde_json::Map::new()));
        Self {
            id: row.id,
            mission_id: row.mission_id,
            baseline_node_id: row.baseline_node_id,
            variant_label: row.variant_label,
            model: row.model,
            prompt_override: row.prompt_override,
            output_markdown: row.output_markdown,
            tokens_in: row.tokens_in,
            tokens_out: row.tokens_out,
            latency_ms: row.latency_ms,
            cost_usd: row.cost_usd,
            score: row.score.unwrap_or(0.0),
            rubric,
            created_at: row.created_at,
        }
    }
}

// ── Embedding Provider Helpers (OpenAI-compat / Ollama / Deterministic Local)

async fn validate_embedding_url(raw: &str) -> AppResult<reqwest::Url> {
    let parsed = reqwest::Url::parse(raw.trim())
        .map_err(|e| AppError::InvalidInput(format!("Embedding 服务地址无效: {e}")))?;
    let host = parsed
        .host_str()
        .unwrap_or_default()
        .trim_matches(|c| c == '[' || c == ']');
    if matches!(host, "localhost" | "127.0.0.1" | "::1")
        && matches!(parsed.scheme(), "http" | "https")
    {
        return Ok(parsed);
    }

    let checked = validate_public_fetch_url_lexical(raw)?;
    let port = checked.port_or_known_default().unwrap_or(443);
    if host.parse::<IpAddr>().is_err() {
        let lookup = tokio::time::timeout(
            Duration::from_secs(5),
            tokio::net::lookup_host((host, port)),
        )
        .await
        .map_err(|_| AppError::Other(format!("Embedding 域名 DNS 解析超时: {host}")))?
        .map_err(|e| AppError::Other(format!("Embedding 域名 DNS 解析失败 ({host}): {e}")))?;

        for addr in lookup {
            if is_blocked_ssrf_ip(addr.ip()) {
                return Err(AppError::InvalidInput(format!(
                    "安全限制：Embedding 域名 {host} 解析到内网受限地址 ({})",
                    addr.ip()
                )));
            }
        }
    }
    Ok(checked)
}

#[derive(Debug, Clone)]
enum EmbeddingBackend {
    LocalHash,
    Ollama { base_url: String, model: String },
    OpenAiCompat {
        base_url: String,
        model: String,
        api_key: String,
    },
}

impl EmbeddingBackend {
    fn tag(&self) -> &'static str {
        match self {
            Self::LocalHash => "local_hash",
            Self::Ollama { .. } => "ollama",
            Self::OpenAiCompat { .. } => "openai_compat",
        }
    }

    fn model_name(&self) -> String {
        match self {
            Self::LocalHash => "claw-local-128d".to_string(),
            Self::Ollama { model, .. } => model.clone(),
            Self::OpenAiCompat { model, .. } => model.clone(),
        }
    }
}

async fn resolve_embedding_backend(
    pool: &SqlitePool,
    provider: Option<&str>,
    model: Option<&str>,
    base_url: Option<&str>,
) -> AppResult<EmbeddingBackend> {
    let prov = provider
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("local");

    if prov.eq_ignore_ascii_case("local") || prov.eq_ignore_ascii_case("hash") {
        return Ok(EmbeddingBackend::LocalHash);
    }

    if prov.eq_ignore_ascii_case("ollama") {
        let base = base_url
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_OLLAMA_BASE_URL)
            .trim_end_matches('/')
            .to_string();
        let m = model
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("nomic-embed-text")
            .to_string();
        return Ok(EmbeddingBackend::Ollama {
            base_url: base,
            model: m,
        });
    }

    // OpenAI or custom OpenAI-compatible provider
    let resolved_base = if let Some(u) = base_url.map(str::trim).filter(|s| !s.is_empty()) {
        u.trim_end_matches('/').to_string()
    } else if prov.starts_with("custom:") {
        let row = sqlx::query_as::<_, (String,)>(
            "SELECT base_url FROM custom_providers WHERE id = ?1",
        )
        .bind(prov)
        .fetch_optional(pool)
        .await?;
        match row {
            Some((b,)) => b.trim_end_matches('/').to_string(),
            None => DEFAULT_OPENAI_BASE_URL.to_string(),
        }
    } else {
        DEFAULT_OPENAI_BASE_URL.to_string()
    };

    let api_key = crate::commands::settings::get_api_key_from_pool(pool, prov)
        .await?
        .map(|k| normalize_openai_api_key(&k))
        .filter(|k| !k.is_empty())
        .ok_or_else(|| {
            AppError::NotFound(format!(
                "未配置 {prov} 的 API Key，无法调用远程 Embedding 接口（可切换为 local 或 ollama）"
            ))
        })?;

    let m = model
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("text-embedding-3-small")
        .to_string();

    Ok(EmbeddingBackend::OpenAiCompat {
        base_url: resolved_base,
        model: m,
        api_key,
    })
}

async fn embed_single_text(backend: &EmbeddingBackend, text: &str) -> AppResult<Vec<f32>> {
    match backend {
        EmbeddingBackend::LocalHash => Ok(compute_local_embedding(text)),
        EmbeddingBackend::Ollama { base_url, model } => {
            let endpoint = format!("{base_url}/api/embeddings");
            let url = validate_embedding_url(&endpoint).await?;
            let client = apply_configured_proxy(reqwest::Client::builder())
                .timeout(Duration::from_secs(EMBEDDING_HTTP_TIMEOUT_SECS))
                .build()
                .map_err(|e| AppError::Other(format!("构建 HTTP 客户端失败: {e}")))?;

            let resp = client
                .post(url)
                .json(&json!({ "model": model, "prompt": text }))
                .send()
                .await
                .map_err(|e| AppError::Other(format!("调用 Ollama Embedding 失败: {e}")))?;
            if !resp.status().is_success() {
                return Err(AppError::Other(format!(
                    "Ollama Embedding 返回 HTTP {}",
                    resp.status()
                )));
            }
            let body: Value = resp
                .json()
                .await
                .map_err(|e| AppError::Other(format!("解析 Ollama Embedding 响应失败: {e}")))?;
            let arr = body
                .get("embedding")
                .and_then(Value::as_array)
                .ok_or_else(|| AppError::Other("Ollama 响应缺少 embedding 数组".into()))?;
            let vec: Vec<f32> = arr
                .iter()
                .filter_map(|v| v.as_f64().map(|f| f as f32))
                .collect();
            if vec.is_empty() {
                return Err(AppError::Other("Ollama 返回了空向量".into()));
            }
            Ok(vec)
        }
        EmbeddingBackend::OpenAiCompat {
            base_url,
            model,
            api_key,
        } => {
            let endpoint = if base_url.ends_with("/embeddings") {
                base_url.clone()
            } else if base_url.ends_with("/v1") {
                format!("{base_url}/embeddings")
            } else {
                format!("{base_url}/v1/embeddings")
            };
            let url = validate_embedding_url(&endpoint).await?;
            let client = apply_configured_proxy(reqwest::Client::builder())
                .timeout(Duration::from_secs(EMBEDDING_HTTP_TIMEOUT_SECS))
                .build()
                .map_err(|e| AppError::Other(format!("构建 HTTP 客户端失败: {e}")))?;

            let resp = client
                .post(url)
                .bearer_auth(api_key)
                .json(&json!({ "model": model, "input": text }))
                .send()
                .await
                .map_err(|e| {
                    AppError::Other(sanitize_secret(
                        &format!("调用 OpenAI 兼容 Embedding 失败: {e}"),
                        api_key,
                    ))
                })?;
            if !resp.status().is_success() {
                let status = resp.status();
                let txt = resp.text().await.unwrap_or_default();
                return Err(AppError::Other(sanitize_secret(
                    &format!("Embedding 接口返回 HTTP {status}: {txt}"),
                    api_key,
                )));
            }
            let body: Value = resp
                .json()
                .await
                .map_err(|e| AppError::Other(format!("解析 Embedding 响应失败: {e}")))?;
            let arr = body
                .pointer("/data/0/embedding")
                .and_then(Value::as_array)
                .ok_or_else(|| AppError::Other("Embedding 响应缺少 data[0].embedding".into()))?;
            let vec: Vec<f32> = arr
                .iter()
                .filter_map(|v| v.as_f64().map(|f| f as f32))
                .collect();
            if vec.is_empty() {
                return Err(AppError::Other("Embedding 接口返回了空向量".into()));
            }
            Ok(vec)
        }
    }
}

// ── Deterministic Bilingual Entity & Relation Extractor ─────────────────────

fn is_stopword(word: &str) -> bool {
    matches!(
        word.to_ascii_lowercase().as_str(),
        "the"
            | "and"
            | "for"
            | "with"
            | "from"
            | "that"
            | "this"
            | "into"
            | "using"
            | "based"
            | "when"
            | "where"
            | "which"
            | "while"
            | "about"
            | "after"
            | "before"
            | "under"
            | "over"
            | "should"
            | "would"
            | "could"
            | "their"
            | "there"
            | "these"
            | "those"
            | "other"
            | "also"
            | "have"
            | "will"
            | "must"
            | "true"
            | "false"
            | "null"
            | "none"
            | "return"
            | "const"
            | "function"
            | "async"
            | "await"
            | "export"
            | "import"
            | "struct"
            | "impl"
    )
}

fn classify_entity_type(name: &str) -> &'static str {
    let lower = name.to_ascii_lowercase();
    if name.contains("::") || name.contains('/') || name.ends_with(".rs") || name.ends_with(".ts") {
        return "code";
    }
    if lower.contains("api")
        || lower.contains("sql")
        || lower.contains("mcp")
        || lower.contains("http")
        || lower.contains("ffmpeg")
        || lower.contains("oauth")
        || lower.contains("sqlite")
        || lower.contains("rag")
        || lower.contains("daemon")
        || lower.contains("worktree")
        || lower.contains("git")
        || lower.contains("rust")
        || lower.contains("react")
        || lower.contains("tauri")
    {
        return "technology";
    }
    if name.chars().all(|c| !c.is_ascii()) {
        if name.ends_with("系统") || name.ends_with("引擎") || name.ends_with("模块") || name.ends_with("平台") {
            return "system";
        }
        return "concept";
    }
    if name
        .chars()
        .next()
        .is_some_and(|c| c.is_ascii_uppercase())
    {
        return "entity";
    }
    "concept"
}

/// 从单段文本确定性抽取候选实体（支持 Markdown 标题/粗体/反引号标识符、CamelCase/ACRONYM 专名、中文书名号/引号术语及高频领域词）。
pub fn extract_entities_from_text(text: &str) -> Vec<(String, String)> {
    let mut scores: HashMap<String, (String, usize)> = HashMap::new();
    let mut add = |raw: &str, kind: &str, weight: usize| {
        let cleaned = raw
            .trim()
            .trim_matches(|c: char| matches!(c, '`' | '*' | '"' | '\'' | '「' | '」' | '《' | '》' | '【' | '】' | '(' | ')' | ',' | '.' | ':' | ';'));
        let char_len = cleaned.chars().count();
        if !(2..=48).contains(&char_len) || is_stopword(cleaned) {
            return;
        }
        if cleaned.chars().all(|c| c.is_ascii_digit()) {
            return;
        }
        let key = cleaned.to_lowercase();
        scores
            .entry(key)
            .and_modify(|(_, w)| *w += weight)
            .or_insert_with(|| (cleaned.to_string(), weight));
        let _ = kind;
    };

    // 1. Backtick code/symbol terms & Markdown bold & CJK quoted terms
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'`' {
            if let Some(end_rel) = text[i + 1..].find('`') {
                let inner = &text[i + 1..i + 1 + end_rel];
                if !inner.contains('\n') {
                    add(inner, "code", 4);
                }
                i += end_rel + 2;
                continue;
            }
        }
        i += 1;
    }

    for (open, close) in [('《', '》'), ('「', '」'), ('【', '】')] {
        let mut cursor = text;
        while let Some(s) = cursor.find(open) {
            let after = &cursor[s + open.len_utf8()..];
            if let Some(e) = after.find(close) {
                add(&after[..e], "concept", 4);
                cursor = &after[e + close.len_utf8()..];
            } else {
                break;
            }
        }
    }

    // 2. Proper nouns / acronyms / technical identifiers (ASCII)
    for token in text.split(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-' && c != '.') {
        let t = token.trim_matches(|c: char| c == '.' || c == '-' || c == '_');
        if t.len() < 2 || t.len() > 40 || is_stopword(t) {
            continue;
        }
        let has_upper = t.chars().any(|c| c.is_ascii_uppercase());
        let has_internal_sep = t.contains('_') || t.contains('-') || t.contains('.');
        let is_camel = t.chars().next().is_some_and(|c| c.is_ascii_uppercase())
            && t.chars().skip(1).any(|c| c.is_ascii_lowercase());
        let is_acronym = t.len() >= 2 && t.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit());
        if is_acronym || is_camel || (has_upper && has_internal_sep) || t.contains("::") {
            add(t, classify_entity_type(t), 3);
        } else if has_internal_sep && t.len() >= 4 {
            add(t, classify_entity_type(t), 2);
        }
    }

    // 3. CJK contiguous runs (2..=8 chars)
    let mut cjk_run = String::new();
    for ch in text.chars() {
        if db::is_cjk_char(ch) {
            cjk_run.push(ch);
        } else {
            let len = cjk_run.chars().count();
            if (2..=8).contains(&len) {
                add(&cjk_run, classify_entity_type(&cjk_run), 2);
            }
            cjk_run.clear();
        }
    }
    let tail_len = cjk_run.chars().count();
    if (2..=8).contains(&tail_len) {
        add(&cjk_run, classify_entity_type(&cjk_run), 2);
    }

    let mut ranked: Vec<(String, usize)> = scores.into_values().collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    ranked.truncate(MAX_ENTITIES_PER_CHUNK);

    ranked
        .into_iter()
        .map(|(name, _)| {
            let et = classify_entity_type(&name).to_string();
            (name, et)
        })
        .collect()
}

fn infer_cooccurrence_relation(sentence: &str) -> &'static str {
    let lower = sentence.to_ascii_lowercase();
    if lower.contains("depend") || sentence.contains("依赖") {
        "depends_on"
    } else if lower.contains("call") || lower.contains("invoke") || sentence.contains("调用") {
        "calls"
    } else if lower.contains("store") || lower.contains("persist") || sentence.contains("存储") {
        "stores_in"
    } else if lower.contains("use") || sentence.contains("使用") || sentence.contains("采用") {
        "uses"
    } else if lower.contains("connect") || lower.contains("bridge") || sentence.contains("连接") {
        "connects_to"
    } else if lower.contains("implement") || sentence.contains("实现") {
        "implements"
    } else {
        "related_to"
    }
}

// ── Core Pool Operations (Unit-Testable With In-Memory SQLite) ──────────────

pub async fn kb_index_embeddings_in_pool(
    pool: &SqlitePool,
    input: KbIndexEmbeddingsInput,
) -> AppResult<KbIndexEmbeddingsResult> {
    let kb_id = input.kb_id.trim().to_string();
    if kb_id.is_empty() {
        return Err(AppError::InvalidInput("kbId 不能为空".into()));
    }
    let kb_exists: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM knowledge_bases WHERE id = ?1")
        .bind(&kb_id)
        .fetch_one(pool)
        .await?;
    if kb_exists == 0 {
        return Err(AppError::NotFound(format!("知识库不存在: {kb_id}")));
    }

    let backend = resolve_embedding_backend(
        pool,
        input.provider.as_deref(),
        input.model.as_deref(),
        input.base_url.as_deref(),
    )
    .await?;
    let model_name = backend.model_name();

    let chunks = sqlx::query_as::<_, (String, String)>(
        "SELECT id, content FROM kb_chunks WHERE kb_id = ?1 ORDER BY created_at ASC",
    )
    .bind(&kb_id)
    .fetch_all(pool)
    .await?;

    let existing_ids: HashSet<String> = if input.force_reindex {
        HashSet::new()
    } else {
        sqlx::query_scalar::<_, String>(
            "SELECT chunk_id FROM kb_chunk_embeddings WHERE kb_id = ?1 AND model = ?2",
        )
        .bind(&kb_id)
        .bind(&model_name)
        .fetch_all(pool)
        .await?
        .into_iter()
        .collect()
    };

    let mut indexed_count = 0usize;
    let mut skipped_count = 0usize;
    let mut dims = 0usize;
    let now = now_ms();

    for (chunk_id, content) in chunks {
        if !input.force_reindex && existing_ids.contains(&chunk_id) {
            skipped_count += 1;
            continue;
        }
        let vec = embed_single_text(&backend, &content).await?;
        dims = vec.len();
        let blob = encode_f32_le(&vec);
        sqlx::query(
            "INSERT INTO kb_chunk_embeddings (chunk_id, kb_id, model, dims, vector_blob, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(chunk_id) DO UPDATE SET
              kb_id = excluded.kb_id,
              model = excluded.model,
              dims = excluded.dims,
              vector_blob = excluded.vector_blob,
              updated_at = excluded.updated_at",
        )
        .bind(&chunk_id)
        .bind(&kb_id)
        .bind(&model_name)
        .bind(dims as i64)
        .bind(&blob)
        .bind(now)
        .execute(pool)
        .await?;
        indexed_count += 1;
    }

    if dims == 0 {
        let existing_dim: Option<i64> = sqlx::query_scalar(
            "SELECT dims FROM kb_chunk_embeddings WHERE kb_id = ?1 LIMIT 1",
        )
        .bind(&kb_id)
        .fetch_optional(pool)
        .await?;
        dims = existing_dim.unwrap_or(128) as usize;
    }

    sqlx::query("UPDATE knowledge_bases SET embedding_model = ?1, updated_at = ?2 WHERE id = ?3")
        .bind(&model_name)
        .bind(now)
        .bind(&kb_id)
        .execute(pool)
        .await?;

    Ok(KbIndexEmbeddingsResult {
        kb_id,
        model: model_name,
        dims,
        indexed_count,
        skipped_count,
        backend: backend.tag().to_string(),
    })
}

pub async fn kb_extract_graph_in_pool(
    pool: &SqlitePool,
    input: KbExtractGraphInput,
) -> AppResult<KbExtractGraphResult> {
    let kb_id = input.kb_id.trim().to_string();
    if kb_id.is_empty() {
        return Err(AppError::InvalidInput("kbId 不能为空".into()));
    }
    let kb_exists: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM knowledge_bases WHERE id = ?1")
        .bind(&kb_id)
        .fetch_one(pool)
        .await?;
    if kb_exists == 0 {
        return Err(AppError::NotFound(format!("知识库不存在: {kb_id}")));
    }

    let chunks = sqlx::query_as::<_, (String, String)>(
        "SELECT id, content FROM kb_chunks WHERE kb_id = ?1 ORDER BY created_at ASC",
    )
    .bind(&kb_id)
    .fetch_all(pool)
    .await?;

    struct EntityAccum {
        id: String,
        name: String,
        entity_type: String,
        summary: String,
        chunk_ids: Vec<String>,
        chunk_set: HashSet<String>,
    }

    let mut entities_by_key: HashMap<String, EntityAccum> = HashMap::new();
    let mut relations_by_key: HashMap<(String, String, String), (f64, Option<String>)> =
        HashMap::new();

    let mut upsert_entity =
        |name: &str, entity_type: &str, summary_hint: &str, chunk_id: Option<&str>| -> String {
            let trimmed = name.trim();
            let key = trimmed.to_lowercase();
            let entry = entities_by_key.entry(key).or_insert_with(|| EntityAccum {
                id: format!("ent_{}", Uuid::new_v4().simple()),
                name: trimmed.to_string(),
                entity_type: if entity_type.trim().is_empty() {
                    classify_entity_type(trimmed).to_string()
                } else {
                    entity_type.trim().to_string()
                },
                summary: summary_hint.chars().take(180).collect(),
                chunk_ids: Vec::new(),
                chunk_set: HashSet::new(),
            });
            if entry.summary.is_empty() && !summary_hint.is_empty() {
                entry.summary = summary_hint.chars().take(180).collect();
            }
            if let Some(cid) = chunk_id {
                if !cid.is_empty() && entry.chunk_set.insert(cid.to_string()) {
                    entry.chunk_ids.push(cid.to_string());
                }
            }
            entry.id.clone()
        };

    // 1. Deterministic entity & co-occurrence extraction over chunks
    let processed_chunks = chunks.len();
    for (chunk_id, content) in &chunks {
        let snippet: String = content.lines().next().unwrap_or(content).chars().take(140).collect();
        let extracted = extract_entities_from_text(content);
        let mut chunk_entity_ids: Vec<String> = Vec::new();

        for (name, etype) in &extracted {
            let eid = upsert_entity(name, etype, &snippet, Some(chunk_id));
            chunk_entity_ids.push(eid);
        }

        // Pairwise co-occurrence relations within chunk sentences/paragraphs
        let rel_kind = infer_cooccurrence_relation(content).to_string();
        for i in 0..chunk_entity_ids.len() {
            for j in (i + 1)..chunk_entity_ids.len().min(i + 5) {
                let (src, dst) = (&chunk_entity_ids[i], &chunk_entity_ids[j]);
                if src == dst {
                    continue;
                }
                let rkey = (src.clone(), dst.clone(), rel_kind.clone());
                relations_by_key
                    .entry(rkey)
                    .and_modify(|(w, _)| *w += 0.5)
                    .or_insert_with(|| (1.0, Some(chunk_id.clone())));
            }
        }
    }

    // 2. Merge optional LLM-extracted structured triples (higher weight)
    for triple in &input.llm_triples {
        if triple.source.trim().is_empty()
            || triple.target.trim().is_empty()
            || triple.relation.trim().is_empty()
        {
            continue;
        }
        let summary = triple.summary.as_deref().unwrap_or("");
        let src_id = upsert_entity(
            &triple.source,
            &triple.source_type,
            summary,
            triple.evidence_chunk_id.as_deref(),
        );
        let dst_id = upsert_entity(
            &triple.target,
            &triple.target_type,
            summary,
            triple.evidence_chunk_id.as_deref(),
        );
        if src_id != dst_id {
            let rel = triple.relation.trim().to_string();
            relations_by_key
                .entry((src_id, dst_id, rel))
                .and_modify(|(w, ev)| {
                    *w += 1.5;
                    if ev.is_none() {
                        *ev = triple.evidence_chunk_id.clone();
                    }
                })
                .or_insert_with(|| (2.0, triple.evidence_chunk_id.clone()));
        }
    }

    // Cap graph size deterministically by entity mention richness & relation weight
    let mut all_entities: Vec<EntityAccum> = entities_by_key.into_values().collect();
    all_entities.sort_by(|a, b| {
        b.chunk_ids
            .len()
            .cmp(&a.chunk_ids.len())
            .then_with(|| a.name.cmp(&b.name))
    });
    all_entities.truncate(MAX_GRAPH_ENTITIES);
    let kept_ids: HashSet<String> = all_entities.iter().map(|e| e.id.clone()).collect();

    type RelationEntry = ((String, String, String), (f64, Option<String>));
    let mut all_relations: Vec<RelationEntry> =
        relations_by_key
            .into_iter()
            .filter(|((s, d, _), _)| kept_ids.contains(s) && kept_ids.contains(d))
            .collect();
    all_relations.sort_by(|a, b| {
        b.1 .0
            .partial_cmp(&a.1 .0)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    all_relations.truncate(MAX_GRAPH_RELATIONS);

    let now = now_ms();
    let mut tx = pool.begin().await?;
    if input.clear_existing {
        sqlx::query("DELETE FROM kb_relations WHERE kb_id = ?1")
            .bind(&kb_id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM kb_entities WHERE kb_id = ?1")
            .bind(&kb_id)
            .execute(&mut *tx)
            .await?;
    }

    for ent in &all_entities {
        let chunk_ids_json = serde_json::to_string(&ent.chunk_ids)?;
        sqlx::query(
            "INSERT INTO kb_entities (id, kb_id, name, entity_type, summary, chunk_ids_json, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET
              name = excluded.name,
              entity_type = excluded.entity_type,
              summary = excluded.summary,
              chunk_ids_json = excluded.chunk_ids_json,
              updated_at = excluded.updated_at",
        )
        .bind(&ent.id)
        .bind(&kb_id)
        .bind(&ent.name)
        .bind(&ent.entity_type)
        .bind(&ent.summary)
        .bind(&chunk_ids_json)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    }

    for ((src, dst, rel), (weight, evidence_chunk_id)) in &all_relations {
        let rel_id = format!("rel_{}", Uuid::new_v4().simple());
        sqlx::query(
            "INSERT INTO kb_relations (id, kb_id, source_id, target_id, relation, weight, evidence_chunk_id, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        )
        .bind(&rel_id)
        .bind(&kb_id)
        .bind(src)
        .bind(dst)
        .bind(rel)
        .bind(*weight)
        .bind(evidence_chunk_id)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;

    Ok(KbExtractGraphResult {
        kb_id,
        entity_count: all_entities.len(),
        relation_count: all_relations.len(),
        processed_chunks,
    })
}

pub async fn kb_get_graph_snapshot_in_pool(
    pool: &SqlitePool,
    kb_id: &str,
) -> AppResult<KbGraphSnapshot> {
    let trimmed = kb_id.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("kbId 不能为空".into()));
    }

    let ent_rows = sqlx::query_as::<_, (String, String, String, String, String, String)>(
        "SELECT id, kb_id, name, entity_type, summary, chunk_ids_json
         FROM kb_entities
         WHERE kb_id = ?1
         ORDER BY updated_at DESC
         LIMIT 500",
    )
    .bind(trimmed)
    .fetch_all(pool)
    .await?;

    let entities: Vec<KbEntity> = ent_rows
        .into_iter()
        .map(|r| KbEntity {
            id: r.0,
            kb_id: r.1,
            name: r.2,
            entity_type: r.3,
            summary: r.4,
            chunk_ids: serde_json::from_str::<Vec<String>>(&r.5).unwrap_or_default(),
        })
        .collect();

    let rel_rows =
        sqlx::query_as::<_, (String, String, String, String, String, f64, Option<String>)>(
            "SELECT id, kb_id, source_id, target_id, relation, weight, evidence_chunk_id
             FROM kb_relations
             WHERE kb_id = ?1
             ORDER BY weight DESC
             LIMIT 1500",
        )
        .bind(trimmed)
        .fetch_all(pool)
        .await?;

    let relations: Vec<KbRelation> = rel_rows
        .into_iter()
        .map(|r| KbRelation {
            id: r.0,
            kb_id: r.1,
            source_id: r.2,
            target_id: r.3,
            relation: r.4,
            weight: r.5,
            evidence_chunk_id: r.6,
        })
        .collect();

    let embedded_chunk_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM kb_chunk_embeddings WHERE kb_id = ?1")
            .bind(trimmed)
            .fetch_one(pool)
            .await?;

    let total_chunk_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM kb_chunks WHERE kb_id = ?1")
            .bind(trimmed)
            .fetch_one(pool)
            .await?;

    Ok(KbGraphSnapshot {
        kb_id: trimmed.to_string(),
        entities,
        relations,
        embedded_chunk_count: embedded_chunk_count.max(0) as usize,
        total_chunk_count: total_chunk_count.max(0) as usize,
    })
}

/// 3-Way Hybrid GraphRAG 检索：FTS5 BM25 + SQLite Float32 余弦向量 + 2-hop 实体关系图谱邻居重排。
pub async fn kb_hybrid_graph_search_in_pool(
    pool: &SqlitePool,
    input: KbHybridGraphSearchInput,
) -> AppResult<Vec<KbHybridGraphHit>> {
    let trimmed = input.query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let k = input.top_k.clamp(1, 50);
    let max_hops = input.max_hops.min(2);
    let kb_list: Vec<String> = input
        .kb_ids
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let filter_active = !kb_list.is_empty();

    // 1. Channel A: FTS5 BM25
    let mut bm25_scores: HashMap<String, f64> = HashMap::new();
    if let Some(fts_query) = build_fts5_query(trimmed) {
        let mut fts_qb: QueryBuilder<'_, Sqlite> = QueryBuilder::new(
            "SELECT chunk_id, bm25(kb_chunks_fts) AS rank FROM kb_chunks_fts WHERE kb_chunks_fts MATCH ",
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
            .build_query_as::<(String, f64)>()
            .fetch_all(pool)
            .await
        {
            for (pos, (chunk_id, rank)) in rows.into_iter().enumerate() {
                let mag = (-rank).max(0.0);
                let norm = (0.65 / (1.0 + pos as f64 * 0.25)) + 0.35 * (mag / (1.0 + mag));
                bm25_scores.insert(chunk_id, norm);
            }
        }
        if bm25_scores.len() < k && fts_query.contains(" AND ") {
            let or_query = fts_query.replace(" AND ", " OR ");
            let mut or_qb: QueryBuilder<'_, Sqlite> = QueryBuilder::new(
                "SELECT chunk_id, bm25(kb_chunks_fts) AS rank FROM kb_chunks_fts WHERE kb_chunks_fts MATCH ",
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
                .build_query_as::<(String, f64)>()
                .fetch_all(pool)
                .await
            {
                for (pos, (chunk_id, rank)) in rows.into_iter().enumerate() {
                    let mag = (-rank).max(0.0);
                    let norm =
                        0.7 * ((0.55 / (1.0 + pos as f64 * 0.25)) + 0.45 * (mag / (1.0 + mag)));
                    bm25_scores
                        .entry(chunk_id)
                        .and_modify(|s| {
                            if norm > *s {
                                *s = norm;
                            }
                        })
                        .or_insert(norm);
                }
            }
        }
    }

    // 2. Channel B: Pure-SQLite Float32 BLOB Vector Cosine
    let query_vec = if let Some(qv) = input.query_vector.filter(|v| !v.is_empty()) {
        qv
    } else if input.provider.as_deref().is_some_and(|p| !p.trim().is_empty() && !p.eq_ignore_ascii_case("local")) {
        match resolve_embedding_backend(
            pool,
            input.provider.as_deref(),
            input.model.as_deref(),
            input.base_url.as_deref(),
        )
        .await
        {
            Ok(backend) => embed_single_text(&backend, trimmed)
                .await
                .unwrap_or_else(|_| compute_local_embedding(trimmed)),
            Err(_) => compute_local_embedding(trimmed),
        }
    } else {
        compute_local_embedding(trimmed)
    };

    let mut blob_qb: QueryBuilder<'_, Sqlite> = QueryBuilder::new(
        "SELECT chunk_id, vector_blob FROM kb_chunk_embeddings",
    );
    if filter_active {
        blob_qb.push(" WHERE kb_id IN (");
        let mut sep = blob_qb.separated(", ");
        for id in &kb_list {
            sep.push_bind(id);
        }
        sep.push_unseparated(")");
    }
    blob_qb.push(" LIMIT 4000");

    let blob_rows = blob_qb
        .build_query_as::<(String, Vec<u8>)>()
        .fetch_all(pool)
        .await?;
    let mut vec_scores: HashMap<String, f64> = HashMap::new();
    for (chunk_id, blob) in blob_rows {
        let emb = decode_f32_le(&blob);
        if emb.len() == query_vec.len() {
            let sim = cosine_similarity(&query_vec, &emb).max(0.0);
            if sim > 0.01 {
                vec_scores.insert(chunk_id, sim);
            }
        }
    }

    // 3. Channel C: 2-Hop Entity-Relation GraphRAG Traversal Boost
    let mut ent_qb: QueryBuilder<'_, Sqlite> = QueryBuilder::new(
        "SELECT id, kb_id, name, entity_type, summary, chunk_ids_json FROM kb_entities",
    );
    if filter_active {
        ent_qb.push(" WHERE kb_id IN (");
        let mut sep = ent_qb.separated(", ");
        for id in &kb_list {
            sep.push_bind(id);
        }
        sep.push_unseparated(")");
    }
    let ent_rows = ent_qb
        .build_query_as::<(String, String, String, String, String, String)>()
        .fetch_all(pool)
        .await?;

    let mut entity_map: HashMap<String, KbEntity> = HashMap::new();
    for r in ent_rows {
        entity_map.insert(
            r.0.clone(),
            KbEntity {
                id: r.0,
                kb_id: r.1,
                name: r.2,
                entity_type: r.3,
                summary: r.4,
                chunk_ids: serde_json::from_str::<Vec<String>>(&r.5).unwrap_or_default(),
            },
        );
    }

    let mut rel_qb: QueryBuilder<'_, Sqlite> = QueryBuilder::new(
        "SELECT id, kb_id, source_id, target_id, relation, weight, evidence_chunk_id FROM kb_relations",
    );
    if filter_active {
        rel_qb.push(" WHERE kb_id IN (");
        let mut sep = rel_qb.separated(", ");
        for id in &kb_list {
            sep.push_bind(id);
        }
        sep.push_unseparated(")");
    }
    let rel_rows = rel_qb
        .build_query_as::<(String, String, String, String, String, f64, Option<String>)>()
        .fetch_all(pool)
        .await?;

    type AdjEdge = (String, String, f64, Option<String>);
    let mut adj: HashMap<String, Vec<AdjEdge>> = HashMap::new();
    for (_, _, src, dst, rel, weight, ev_chunk) in rel_rows {
        adj.entry(src.clone())
            .or_default()
            .push((dst.clone(), rel.clone(), weight, ev_chunk.clone()));
        adj.entry(dst)
            .or_default()
            .push((src, rel, weight, ev_chunk));
    }

    let lower_query = trimmed.to_lowercase();
    let query_tokens: Vec<String> = lower_query
        .split(|c: char| !c.is_alphanumeric() && c != '_' && c != '-')
        .filter(|s| s.chars().count() >= 2)
        .map(ToString::to_string)
        .collect();

    // Find seed entities matching query text or query tokens
    let mut seed_entities: Vec<(String, f64)> = Vec::new();
    for ent in entity_map.values() {
        let lower_name = ent.name.to_lowercase();
        let exact = lower_query.contains(&lower_name) || lower_name.contains(&lower_query);
        let token_hit = !exact
            && query_tokens
                .iter()
                .any(|tok| lower_name.contains(tok.as_str()));
        if exact {
            seed_entities.push((ent.id.clone(), 1.0));
        } else if token_hit {
            seed_entities.push((ent.id.clone(), 0.7));
        }
    }

    let mut graph_chunk_scores: HashMap<String, f64> = HashMap::new();
    let mut chunk_entities: HashMap<String, HashSet<String>> = HashMap::new();
    let mut chunk_paths: HashMap<String, Vec<String>> = HashMap::new();

    // BFS up to `max_hops` (default 2) from each seed entity
    let mut best_entity_depth: HashMap<String, usize> = HashMap::new();
    let mut queue: VecDeque<(String, usize, f64, String)> = VecDeque::new();
    for (eid, seed_score) in seed_entities {
        if let Some(ent) = entity_map.get(&eid) {
            best_entity_depth.insert(eid.clone(), 0);
            queue.push_back((eid, 0, seed_score, ent.name.clone()));
        }
    }

    while let Some((curr_id, depth, strength, path_str)) = queue.pop_front() {
        if let Some(ent) = entity_map.get(&curr_id) {
            for cid in &ent.chunk_ids {
                graph_chunk_scores
                    .entry(cid.clone())
                    .and_modify(|s| *s = (*s + strength * 0.55).min(1.5))
                    .or_insert(strength);
                chunk_entities
                    .entry(cid.clone())
                    .or_default()
                    .insert(ent.name.clone());
                if depth > 0 {
                    let paths = chunk_paths.entry(cid.clone()).or_default();
                    if paths.len() < 4 && !paths.contains(&path_str) {
                        paths.push(path_str.clone());
                    }
                }
            }
        }

        if depth >= max_hops {
            continue;
        }

        if let Some(neighbors) = adj.get(&curr_id) {
            for (next_id, rel_label, weight, ev_chunk) in neighbors {
                let next_depth = depth + 1;
                if best_entity_depth
                    .get(next_id)
                    .is_some_and(|&prev| prev <= next_depth)
                {
                    continue;
                }
                let Some(next_ent) = entity_map.get(next_id) else {
                    continue;
                };
                let decay = if next_depth == 1 { 0.65 } else { 0.38 };
                let weight_factor = (weight.clamp(0.5, 4.0) / 2.0).clamp(0.5, 1.35);
                let next_strength = (strength * decay * weight_factor).min(1.0);
                let next_path = format!("{path_str} -[{rel_label}]-> {}", next_ent.name);

                if let Some(cid) = ev_chunk {
                    graph_chunk_scores
                        .entry(cid.clone())
                        .and_modify(|s| *s = (*s + next_strength * 0.4).min(1.5))
                        .or_insert(next_strength);
                    chunk_entities
                        .entry(cid.clone())
                        .or_default()
                        .insert(next_ent.name.clone());
                    let paths = chunk_paths.entry(cid.clone()).or_default();
                    if paths.len() < 4 && !paths.contains(&next_path) {
                        paths.push(next_path.clone());
                    }
                }

                best_entity_depth.insert(next_id.clone(), next_depth);
                queue.push_back((next_id.clone(), next_depth, next_strength, next_path));
            }
        }
    }

    // 4. Load candidate chunks & compute 3-way fused score (weighted + RRF blend)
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

    // Compute per-channel ranks for RRF
    let build_rank_map = |scores: &HashMap<String, f64>| -> HashMap<String, usize> {
        let mut items: Vec<(&String, f64)> = scores.iter().map(|(k, &v)| (k, v)).collect();
        items.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        items
            .into_iter()
            .enumerate()
            .map(|(idx, (id, _))| (id.clone(), idx + 1))
            .collect()
    };

    let bm25_ranks = build_rank_map(&bm25_scores);
    let vec_ranks = build_rank_map(&vec_scores);
    let graph_ranks = build_rank_map(&graph_chunk_scores);

    let mut hits: Vec<KbHybridGraphHit> = Vec::new();
    for (chunk_id, kb_id, document_id, document_title, source_path, chunk_index, content, legacy_emb) in
        rows
    {
        let bm25 = bm25_scores.get(&chunk_id).copied().unwrap_or(0.0);
        let vec_score = match vec_scores.get(&chunk_id).copied() {
            Some(v) => v,
            None => legacy_emb
                .as_deref()
                .and_then(|raw| serde_json::from_str::<Vec<f32>>(raw).ok())
                .filter(|emb| emb.len() == query_vec.len())
                .map(|emb| cosine_similarity(&query_vec, &emb).max(0.0))
                .unwrap_or(0.0),
        };
        let graph_score = graph_chunk_scores.get(&chunk_id).copied().unwrap_or(0.0);

        let rrf = |ranks: &HashMap<String, usize>| -> f64 {
            ranks
                .get(&chunk_id)
                .map(|&r| 1.0 / (60.0 + r as f64))
                .unwrap_or(0.0)
        };
        let rrf_bonus = (rrf(&bm25_ranks) + rrf(&vec_ranks) + rrf(&graph_ranks)) * 12.0;
        let exact_bonus = if content.to_lowercase().contains(&lower_query) {
            0.18
        } else {
            0.0
        };

        let fused = 0.38 * bm25 + 0.34 * vec_score + 0.28 * graph_score.min(1.0) + rrf_bonus + exact_bonus;
        if fused > 0.04 {
            let mut matched_entities: Vec<String> = chunk_entities
                .remove(&chunk_id)
                .map(|s| s.into_iter().collect())
                .unwrap_or_default();
            matched_entities.sort();
            let graph_paths = chunk_paths.remove(&chunk_id).unwrap_or_default();

            hits.push(KbHybridGraphHit {
                chunk_id,
                kb_id,
                document_id,
                document_title,
                source_path,
                chunk_index,
                content,
                score: (fused * 10000.0).round() / 10000.0,
                bm25_score: (bm25 * 10000.0).round() / 10000.0,
                vector_score: (vec_score * 10000.0).round() / 10000.0,
                graph_score: (graph_score * 10000.0).round() / 10000.0,
                matched_entities,
                graph_paths,
            });
        }
    }

    hits.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    hits.truncate(k);
    Ok(hits)
}

// ── Mission Eval & Replay CRUD Pool Operations ──────────────────────────────

pub async fn list_mission_eval_runs_in_pool(
    pool: &SqlitePool,
    mission_id: Option<&str>,
) -> AppResult<Vec<MissionEvalRun>> {
    let rows = match mission_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(mid) => {
            sqlx::query_as::<_, MissionEvalRunRow>(
                "SELECT id, mission_id, baseline_node_id, variant_label, model, prompt_override,
                        output_markdown, tokens_in, tokens_out, latency_ms, cost_usd, score, rubric_json, created_at
                 FROM mission_eval_runs
                 WHERE mission_id = ?1
                 ORDER BY created_at DESC",
            )
            .bind(mid)
            .fetch_all(pool)
            .await?
        }
        None => {
            sqlx::query_as::<_, MissionEvalRunRow>(
                "SELECT id, mission_id, baseline_node_id, variant_label, model, prompt_override,
                        output_markdown, tokens_in, tokens_out, latency_ms, cost_usd, score, rubric_json, created_at
                 FROM mission_eval_runs
                 ORDER BY created_at DESC
                 LIMIT 200",
            )
            .fetch_all(pool)
            .await?
        }
    };
    Ok(rows.into_iter().map(MissionEvalRun::from).collect())
}

pub async fn save_mission_eval_run_in_pool(
    pool: &SqlitePool,
    input: SaveMissionEvalRunInput,
) -> AppResult<MissionEvalRun> {
    let mission_id = input.mission_id.trim().to_string();
    if mission_id.is_empty() {
        return Err(AppError::InvalidInput("missionId 不能为空".into()));
    }
    let variant_label = input.variant_label.trim().to_string();
    if variant_label.is_empty() {
        return Err(AppError::InvalidInput("variantLabel 不能为空".into()));
    }
    let model = input.model.trim().to_string();
    if model.is_empty() {
        return Err(AppError::InvalidInput("model 不能为空".into()));
    }

    let id = input
        .id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("eval_{}", Uuid::new_v4().simple()));
    let baseline_node_id = input
        .baseline_node_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let prompt_override = input
        .prompt_override
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let tokens_in = input.tokens_in.max(0);
    let tokens_out = input.tokens_out.max(0);
    let latency_ms = input.latency_ms.max(0);
    let cost_usd = if input.cost_usd.is_finite() && input.cost_usd >= 0.0 {
        input.cost_usd
    } else {
        0.0
    };
    let score = if input.score.is_finite() {
        input.score.clamp(0.0, 100.0)
    } else {
        0.0
    };
    let rubric = input
        .rubric
        .unwrap_or_else(|| Value::Object(serde_json::Map::new()));
    let rubric_json = serde_json::to_string(&rubric)?;
    let created_at = now_ms();

    sqlx::query(
        "INSERT INTO mission_eval_runs
         (id, mission_id, baseline_node_id, variant_label, model, prompt_override,
          output_markdown, tokens_in, tokens_out, latency_ms, cost_usd, score, rubric_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
         ON CONFLICT(id) DO UPDATE SET
          baseline_node_id = excluded.baseline_node_id,
          variant_label = excluded.variant_label,
          model = excluded.model,
          prompt_override = excluded.prompt_override,
          output_markdown = excluded.output_markdown,
          tokens_in = excluded.tokens_in,
          tokens_out = excluded.tokens_out,
          latency_ms = excluded.latency_ms,
          cost_usd = excluded.cost_usd,
          score = excluded.score,
          rubric_json = excluded.rubric_json",
    )
    .bind(&id)
    .bind(&mission_id)
    .bind(&baseline_node_id)
    .bind(&variant_label)
    .bind(&model)
    .bind(&prompt_override)
    .bind(&input.output_markdown)
    .bind(tokens_in)
    .bind(tokens_out)
    .bind(latency_ms)
    .bind(cost_usd)
    .bind(score)
    .bind(&rubric_json)
    .bind(created_at)
    .execute(pool)
    .await?;

    Ok(MissionEvalRun {
        id,
        mission_id,
        baseline_node_id,
        variant_label,
        model,
        prompt_override,
        output_markdown: input.output_markdown,
        tokens_in,
        tokens_out,
        latency_ms,
        cost_usd,
        score,
        rubric,
        created_at,
    })
}

pub async fn delete_mission_eval_run_in_pool(pool: &SqlitePool, id: &str) -> AppResult<()> {
    sqlx::query("DELETE FROM mission_eval_runs WHERE id = ?1")
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

// ── Tauri Commands ──────────────────────────────────────────────────────────

#[tauri::command]
pub async fn kb_index_embeddings(
    input: KbIndexEmbeddingsInput,
) -> AppResult<KbIndexEmbeddingsResult> {
    let pool = db::pool()?;
    kb_index_embeddings_in_pool(&pool, input).await
}

#[tauri::command]
pub async fn kb_extract_graph(input: KbExtractGraphInput) -> AppResult<KbExtractGraphResult> {
    let pool = db::pool()?;
    kb_extract_graph_in_pool(&pool, input).await
}

#[tauri::command]
pub async fn kb_hybrid_graph_search(
    input: KbHybridGraphSearchInput,
) -> AppResult<Vec<KbHybridGraphHit>> {
    let pool = db::pool()?;
    kb_hybrid_graph_search_in_pool(&pool, input).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn kb_get_graph_snapshot(kb_id: String) -> AppResult<KbGraphSnapshot> {
    let pool = db::pool()?;
    kb_get_graph_snapshot_in_pool(&pool, &kb_id).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn list_mission_eval_runs(mission_id: Option<String>) -> AppResult<Vec<MissionEvalRun>> {
    let pool = db::pool()?;
    list_mission_eval_runs_in_pool(&pool, mission_id.as_deref()).await
}

#[tauri::command]
pub async fn save_mission_eval_run(input: SaveMissionEvalRunInput) -> AppResult<MissionEvalRun> {
    let pool = db::pool()?;
    save_mission_eval_run_in_pool(&pool, input).await
}

#[tauri::command]
pub async fn delete_mission_eval_run(id: String) -> AppResult<()> {
    let pool = db::pool()?;
    delete_mission_eval_run_in_pool(&pool, &id).await
}

// ── Unit Tests ──────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::workstation::create_knowledge_base_in_pool;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn setup_test_pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        crate::db::apply_migrations(&pool).await.unwrap();
        pool
    }

    async fn seed_kb_chunk(
        pool: &SqlitePool,
        kb_id: &str,
        doc_id: &str,
        title: &str,
        chunk_id: &str,
        idx: i64,
        content: &str,
    ) {
        let now = now_ms();
        sqlx::query(
            "INSERT OR IGNORE INTO kb_documents
             (id, kb_id, title, source_path, mime_type, size_bytes, chunk_count, created_at)
             VALUES (?1, ?2, ?3, ?4, 'text/markdown', 128, 1, ?5)",
        )
        .bind(doc_id)
        .bind(kb_id)
        .bind(title)
        .bind(format!("/kb/{title}"))
        .bind(now)
        .execute(pool)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO kb_chunks (id, kb_id, document_id, chunk_index, content, token_count, embedding, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 32, NULL, ?6)",
        )
        .bind(chunk_id)
        .bind(kb_id)
        .bind(doc_id)
        .bind(idx)
        .bind(content)
        .bind(now)
        .execute(pool)
        .await
        .unwrap();

        let fts_body = db::normalize_for_fts(content);
        sqlx::query(
            "INSERT INTO kb_chunks_fts (chunk_id, kb_id, document_id, content)
             VALUES (?1, ?2, ?3, ?4)",
        )
        .bind(chunk_id)
        .bind(kb_id)
        .bind(doc_id)
        .bind(fts_body)
        .execute(pool)
        .await
        .unwrap();
    }

    #[test]
    fn f32_le_roundtrip_and_cosine_similarity_math() {
        let a = vec![1.0_f32, 0.0, -2.5, 3.25];
        let bytes = encode_f32_le(&a);
        assert_eq!(bytes.len(), 16);
        let decoded = decode_f32_le(&bytes);
        assert_eq!(decoded, a);

        assert!((cosine_similarity(&[1.0, 0.0], &[1.0, 0.0]) - 1.0).abs() < 1e-6);
        assert!((cosine_similarity(&[1.0, 0.0], &[0.0, 1.0])).abs() < 1e-6);
        assert!((cosine_similarity(&[1.0, 0.0], &[-1.0, 0.0]) + 1.0).abs() < 1e-6);
        assert_eq!(cosine_similarity(&[1.0, 2.0], &[1.0]), 0.0);
        assert_eq!(cosine_similarity(&[0.0, 0.0], &[1.0, 1.0]), 0.0);
    }

    #[tokio::test]
    async fn indexes_sqlite_embeddings_extracts_graph_and_boosts_2hop_neighbors() {
        let pool = setup_test_pool().await;
        let kb = create_knowledge_base_in_pool(&pool, "AGI 架构知识库".into(), "test".into(), None)
            .await
            .unwrap();

        seed_kb_chunk(
            &pool,
            &kb.id,
            "doc_1",
            "architecture.md",
            "chk_1",
            0,
            "`HyperionCore` 引擎负责调度 `NebulaBus` 消息总线，实现毫秒级任务编排。",
        )
        .await;
        seed_kb_chunk(
            &pool,
            &kb.id,
            "doc_2",
            "transport.md",
            "chk_2",
            0,
            "`NebulaBus` 通过加密隧道连接 `QuasarVault` 密钥库以验证签名。",
        )
        .await;
        seed_kb_chunk(
            &pool,
            &kb.id,
            "doc_3",
            "vault.md",
            "chk_3",
            0,
            "`QuasarVault` 使用硬件安全模块定期轮换主密钥并输出审计轨迹。",
        )
        .await;

        // 1. Index embeddings (local deterministic 128d Float32 BLOB)
        let idx_res = kb_index_embeddings_in_pool(
            &pool,
            KbIndexEmbeddingsInput {
                kb_id: kb.id.clone(),
                provider: Some("local".to_string()),
                model: None,
                base_url: None,
                force_reindex: false,
            },
        )
        .await
        .unwrap();
        assert_eq!(idx_res.indexed_count, 3);
        assert_eq!(idx_res.skipped_count, 0);
        assert_eq!(idx_res.dims, 128);
        assert_eq!(idx_res.backend, "local_hash");

        // Second pass skips already embedded chunks
        let idx_skip = kb_index_embeddings_in_pool(
            &pool,
            KbIndexEmbeddingsInput {
                kb_id: kb.id.clone(),
                provider: Some("local".to_string()),
                model: None,
                base_url: None,
                force_reindex: false,
            },
        )
        .await
        .unwrap();
        assert_eq!(idx_skip.indexed_count, 0);
        assert_eq!(idx_skip.skipped_count, 3);

        // 2. Extract graph + structured triples bridging HyperionCore -> NebulaBus -> QuasarVault
        let graph_res = kb_extract_graph_in_pool(
            &pool,
            KbExtractGraphInput {
                kb_id: kb.id.clone(),
                clear_existing: true,
                llm_triples: vec![
                    KbGraphTripleInput {
                        source: "HyperionCore".to_string(),
                        source_type: "system".to_string(),
                        relation: "dispatches_via".to_string(),
                        target: "NebulaBus".to_string(),
                        target_type: "system".to_string(),
                        evidence_chunk_id: Some("chk_1".to_string()),
                        summary: Some("调度总线".to_string()),
                    },
                    KbGraphTripleInput {
                        source: "NebulaBus".to_string(),
                        source_type: "system".to_string(),
                        relation: "authenticates_with".to_string(),
                        target: "QuasarVault".to_string(),
                        target_type: "security".to_string(),
                        evidence_chunk_id: Some("chk_2".to_string()),
                        summary: Some("密钥验证".to_string()),
                    },
                ],
            },
        )
        .await
        .unwrap();
        assert!(graph_res.entity_count >= 3);
        assert!(graph_res.relation_count >= 2);
        assert_eq!(graph_res.processed_chunks, 3);

        let snap = kb_get_graph_snapshot_in_pool(&pool, &kb.id).await.unwrap();
        assert_eq!(snap.embedded_chunk_count, 3);
        assert_eq!(snap.total_chunk_count, 3);
        assert!(snap.entities.iter().any(|e| e.name == "QuasarVault"));

        // 3. Query only "HyperionCore": chk_3 ("QuasarVault") has zero lexical overlap with "HyperionCore",
        //    yet 2-hop GraphRAG (HyperionCore -> NebulaBus -> QuasarVault) surfaces & boosts chk_3!
        let hits = kb_hybrid_graph_search_in_pool(
            &pool,
            KbHybridGraphSearchInput {
                kb_ids: vec![kb.id.clone()],
                query: "HyperionCore".to_string(),
                top_k: 5,
                query_vector: None,
                provider: None,
                model: None,
                base_url: None,
                max_hops: 2,
            },
        )
        .await
        .unwrap();

        assert!(hits.iter().any(|h| h.chunk_id == "chk_1"));
        let two_hop_hit = hits
            .iter()
            .find(|h| h.chunk_id == "chk_3")
            .expect("2-hop GraphRAG neighbor chk_3 must be surfaced");
        assert!(two_hop_hit.graph_score > 0.0);
        assert!(two_hop_hit
            .graph_paths
            .iter()
            .any(|p| p.contains("HyperionCore") && p.contains("QuasarVault")));
    }

    #[tokio::test]
    async fn mission_eval_runs_crud_roundtrip() {
        let pool = setup_test_pool().await;

        let run1 = save_mission_eval_run_in_pool(
            &pool,
            SaveMissionEvalRunInput {
                id: None,
                mission_id: "mis_v4_test".to_string(),
                baseline_node_id: Some("node_2".to_string()),
                variant_label: "Claude Sonnet Baseline".to_string(),
                model: "claude-sonnet-4-5".to_string(),
                prompt_override: Some("请用表格列出所有架构风险".to_string()),
                output_markdown: "## 风险评估\n- 零容器 GraphRAG".to_string(),
                tokens_in: 1200,
                tokens_out: 480,
                latency_ms: 2150,
                cost_usd: 0.014,
                score: 92.5,
                rubric: Some(json!({ "accuracy": 95, "completeness": 90 })),
            },
        )
        .await
        .unwrap();

        let run2 = save_mission_eval_run_in_pool(
            &pool,
            SaveMissionEvalRunInput {
                id: None,
                mission_id: "mis_other".to_string(),
                baseline_node_id: None,
                variant_label: "GPT-5 Variant".to_string(),
                model: "gpt-5".to_string(),
                prompt_override: None,
                output_markdown: "ok".to_string(),
                tokens_in: 800,
                tokens_out: 300,
                latency_ms: 1450,
                cost_usd: 0.009,
                score: 88.0,
                rubric: None,
            },
        )
        .await
        .unwrap();

        let filtered = list_mission_eval_runs_in_pool(&pool, Some("mis_v4_test"))
            .await
            .unwrap();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].id, run1.id);
        assert_eq!(filtered[0].rubric["accuracy"], 95);

        let all = list_mission_eval_runs_in_pool(&pool, None).await.unwrap();
        assert_eq!(all.len(), 2);

        delete_mission_eval_run_in_pool(&pool, &run1.id)
            .await
            .unwrap();
        let after_del = list_mission_eval_runs_in_pool(&pool, Some("mis_v4_test"))
            .await
            .unwrap();
        assert!(after_del.is_empty());
        let remaining = list_mission_eval_runs_in_pool(&pool, None).await.unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, run2.id);
    }
}
