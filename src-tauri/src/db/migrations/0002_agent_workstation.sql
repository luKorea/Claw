-- Claw 2.0 Agent Workstation Schema Migration (idempotent)

-- 工作区
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL,
  default_model TEXT,
  approval_mode TEXT NOT NULL DEFAULT 'ask',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_workspaces_updated_at
  ON workspaces(updated_at DESC);

-- Agent 角色配置
CREATE TABLE IF NOT EXISTS agent_profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  avatar TEXT NOT NULL DEFAULT '🤖',
  description TEXT NOT NULL DEFAULT '',
  model TEXT,
  thinking_budget INTEGER,
  system_prompt TEXT NOT NULL DEFAULT '',
  enabled_tools TEXT NOT NULL DEFAULT '[]',
  mcp_server_ids TEXT NOT NULL DEFAULT '[]',
  skill_names TEXT NOT NULL DEFAULT '[]',
  kb_ids TEXT NOT NULL DEFAULT '[]',
  builtin INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_agent_profiles_builtin_updated
  ON agent_profiles(builtin DESC, updated_at DESC);

-- 文件变更快照与回滚检查点
CREATE TABLE IF NOT EXISTS file_checkpoints (
  id TEXT PRIMARY KEY,
  conversation_id TEXT,
  message_id TEXT,
  tool_use_id TEXT,
  file_path TEXT NOT NULL,
  before_content TEXT,
  after_content TEXT NOT NULL,
  diff_text TEXT NOT NULL,
  existed_before INTEGER NOT NULL DEFAULT 1,
  reverted INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_file_checkpoints_conv
  ON file_checkpoints(conversation_id, created_at DESC);

-- Artifacts 产物
CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  message_id TEXT,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  language TEXT,
  content TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_artifacts_conv
  ON artifacts(conversation_id, created_at DESC);

-- 本地知识库
CREATE TABLE IF NOT EXISTS knowledge_bases (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  embedding_model TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS kb_documents (
  id TEXT PRIMARY KEY,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  source_path TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'text/plain',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_kb_documents_kb
  ON kb_documents(kb_id, created_at DESC);

CREATE TABLE IF NOT EXISTS kb_chunks (
  id TEXT PRIMARY KEY,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  content TEXT NOT NULL,
  token_count INTEGER NOT NULL DEFAULT 0,
  embedding TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_kb_chunks_doc
  ON kb_chunks(document_id, chunk_index ASC);

CREATE INDEX IF NOT EXISTS idx_kb_chunks_kb
  ON kb_chunks(kb_id);

CREATE VIRTUAL TABLE IF NOT EXISTS kb_chunks_fts USING fts5(
  chunk_id UNINDEXED,
  kb_id UNINDEXED,
  document_id UNINDEXED,
  content,
  tokenize='unicode61'
);

-- 长期记忆
CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL DEFAULT 'global',
  workspace_id TEXT,
  category TEXT NOT NULL DEFAULT 'fact',
  content TEXT NOT NULL,
  source_conversation_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_memories_scope_ws
  ON memories(scope, workspace_id, updated_at DESC);

-- 定时自动化任务
CREATE TABLE IF NOT EXISTS automations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  cron_expr TEXT NOT NULL,
  prompt TEXT NOT NULL,
  workspace_id TEXT,
  agent_profile_id TEXT,
  model TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at INTEGER,
  next_run_at INTEGER,
  last_status TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS automation_runs (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  summary TEXT,
  conversation_id TEXT,
  error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_automation_runs_auto
  ON automation_runs(automation_id, started_at DESC);

-- 全文消息检索 FTS5 索引
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  message_id UNINDEXED,
  conversation_id UNINDEXED,
  role UNINDEXED,
  body,
  tokenize='unicode61'
);

-- AI 视觉与媒体创作工坊（生图 / 生视频历史记录）
CREATE TABLE IF NOT EXISTS media_generations (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  mode TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt TEXT NOT NULL,
  negative_prompt TEXT,
  aspect_ratio TEXT NOT NULL,
  resolution TEXT NOT NULL,
  duration_secs INTEGER,
  status TEXT NOT NULL,
  progress INTEGER NOT NULL DEFAULT 0,
  remote_task_id TEXT,
  output_urls_json TEXT NOT NULL DEFAULT '[]',
  thumbnail_url TEXT,
  source_image_url TEXT,
  error_message TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_media_generations_kind_created
  ON media_generations(kind, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_media_generations_created
  ON media_generations(created_at DESC);
