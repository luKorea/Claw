-- Claw v4.0 Desktop AGI OS Schema Migration (idempotent)
-- Covers all 5 Pillars (15 tables + indexes + cascade cleanup triggers):
--   Pillar 1 (OS Computer Use): desktop_app_policies, desktop_action_logs
--   Pillar 2 (IM Bridge & Event Triggers): im_channels, event_triggers, im_approval_requests
--   Pillar 3 (Remote MCP 2025, Local Daemon, Ecosystem): remote_mcp_oauth_tokens, daemon_tokens, ecosystem_sources
--   Pillar 4 (Director 2.0 NLE & Cast Bible): director_cast_profiles, nle_timelines
--   Pillar 5 (Superbrain GraphRAG, Eval Replay, Git Worktrees): kb_chunk_embeddings, kb_entities, kb_relations, mission_eval_runs, mission_worktrees

-- =========================================================================
-- Pillar 1: OS Computer Use & Sandbox Policies
-- =========================================================================

CREATE TABLE IF NOT EXISTS desktop_app_policies (
  app_id TEXT PRIMARY KEY,
  app_name TEXT NOT NULL,
  policy TEXT NOT NULL DEFAULT 'ask',
  notes TEXT,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_desktop_app_policies_updated
  ON desktop_app_policies(updated_at DESC);

CREATE TABLE IF NOT EXISTS desktop_action_logs (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  app_id TEXT,
  app_name TEXT,
  target_json TEXT,
  policy_decision TEXT NOT NULL,
  ok INTEGER NOT NULL DEFAULT 0,
  message TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_desktop_action_logs_created
  ON desktop_action_logs(created_at DESC);

-- =========================================================================
-- Pillar 2: Zero-Server IM Remote Bridge & 7x24 Event Triggers
-- =========================================================================

CREATE TABLE IF NOT EXISTS im_channels (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  name TEXT NOT NULL,
  config_enc TEXT NOT NULL,
  allowed_chat_ids_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'disconnected',
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_im_channels_updated
  ON im_channels(updated_at DESC);

CREATE TABLE IF NOT EXISTS event_triggers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  mission_template_goal TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_fired_at INTEGER,
  last_hash TEXT,
  last_status TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_event_triggers_updated
  ON event_triggers(updated_at DESC);

CREATE TABLE IF NOT EXISTS im_approval_requests (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  channel_id TEXT,
  chat_id TEXT,
  mission_id TEXT,
  node_id TEXT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  risk_level TEXT NOT NULL DEFAULT 'high',
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',
  decision_by TEXT,
  decision_note TEXT,
  expires_at INTEGER,
  resolved_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_im_approval_requests_status
  ON im_approval_requests(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_im_approval_requests_channel
  ON im_approval_requests(channel_id, created_at DESC);

-- =========================================================================
-- Pillar 3: Remote MCP 2025 OAuth, Local Daemon Tokens, Ecosystem Sources
-- =========================================================================

CREATE TABLE IF NOT EXISTS remote_mcp_oauth_tokens (
  server_id TEXT PRIMARY KEY,
  access_token_enc TEXT NOT NULL,
  refresh_token_enc TEXT,
  token_type TEXT NOT NULL DEFAULT 'Bearer',
  expires_at INTEGER,
  scope TEXT,
  issuer TEXT,
  client_id TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS daemon_tokens (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_prefix TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL DEFAULT '["read"]',
  last_used_at INTEGER,
  revoked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_daemon_tokens_created
  ON daemon_tokens(created_at DESC);

CREATE TABLE IF NOT EXISTS ecosystem_sources (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'skill',
  repo_url TEXT NOT NULL,
  branch TEXT NOT NULL DEFAULT 'main',
  manifest_path TEXT NOT NULL DEFAULT 'claw-catalog.json',
  auth_token_enc TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_synced_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ecosystem_sources_updated
  ON ecosystem_sources(updated_at DESC);

-- =========================================================================
-- Pillar 4: Long-Video Director 2.0 (Cast Bible & Multi-Track NLE Timeline)
-- =========================================================================

CREATE TABLE IF NOT EXISTS director_cast_profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role_tag TEXT NOT NULL DEFAULT 'protagonist',
  prompt_anchor TEXT NOT NULL DEFAULT '',
  reference_images_json TEXT NOT NULL DEFAULT '[]',
  voice_id TEXT,
  voice_model TEXT,
  style_seed INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_director_cast_profiles_updated
  ON director_cast_profiles(updated_at DESC);

CREATE TABLE IF NOT EXISTS nle_timelines (
  id TEXT PRIMARY KEY,
  storyboard_id TEXT NOT NULL UNIQUE,
  tracks_json TEXT NOT NULL DEFAULT '[]',
  bgm_url TEXT,
  bgm_volume REAL NOT NULL DEFAULT 0.25,
  ducking_enabled INTEGER NOT NULL DEFAULT 1,
  caption_style_json TEXT NOT NULL DEFAULT '{}',
  export_path TEXT,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nle_timelines_storyboard
  ON nle_timelines(storyboard_id);

CREATE TRIGGER IF NOT EXISTS trg_storyboards_delete_nle_timelines
AFTER DELETE ON storyboards
BEGIN
  DELETE FROM nle_timelines WHERE storyboard_id = OLD.id;
END;

-- =========================================================================
-- Pillar 5: Superbrain (GraphRAG Embeddings/Entities/Relations, Eval, Worktree)
-- =========================================================================

CREATE TABLE IF NOT EXISTS kb_chunk_embeddings (
  chunk_id TEXT PRIMARY KEY,
  kb_id TEXT NOT NULL,
  model TEXT NOT NULL,
  dims INTEGER NOT NULL,
  vector_blob BLOB NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_kb_chunk_embeddings_kb
  ON kb_chunk_embeddings(kb_id);

CREATE TABLE IF NOT EXISTS kb_entities (
  id TEXT PRIMARY KEY,
  kb_id TEXT NOT NULL,
  name TEXT NOT NULL,
  entity_type TEXT NOT NULL DEFAULT 'concept',
  summary TEXT NOT NULL DEFAULT '',
  chunk_ids_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_kb_entities_kb_name
  ON kb_entities(kb_id, name);

CREATE TABLE IF NOT EXISTS kb_relations (
  id TEXT PRIMARY KEY,
  kb_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  relation TEXT NOT NULL,
  weight REAL NOT NULL DEFAULT 1.0,
  evidence_chunk_id TEXT,
  created_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_kb_relations_kb_src
  ON kb_relations(kb_id, source_id);

CREATE INDEX IF NOT EXISTS idx_kb_relations_kb_dst
  ON kb_relations(kb_id, target_id);

CREATE TRIGGER IF NOT EXISTS trg_knowledge_bases_delete_graph
AFTER DELETE ON knowledge_bases
BEGIN
  DELETE FROM kb_chunk_embeddings WHERE kb_id = OLD.id;
  DELETE FROM kb_entities WHERE kb_id = OLD.id;
  DELETE FROM kb_relations WHERE kb_id = OLD.id;
END;

CREATE TABLE IF NOT EXISTS mission_eval_runs (
  id TEXT PRIMARY KEY,
  mission_id TEXT NOT NULL,
  baseline_node_id TEXT,
  variant_label TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_override TEXT,
  output_markdown TEXT NOT NULL DEFAULT '',
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0.0,
  score REAL,
  rubric_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mission_eval_runs_mission
  ON mission_eval_runs(mission_id, created_at DESC);

CREATE TABLE IF NOT EXISTS mission_worktrees (
  id TEXT PRIMARY KEY,
  mission_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  repo_root TEXT NOT NULL,
  branch_name TEXT NOT NULL,
  worktree_path TEXT NOT NULL,
  base_branch TEXT NOT NULL DEFAULT 'HEAD',
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mission_worktrees_mission
  ON mission_worktrees(mission_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS trg_missions_delete_v4_artifacts
AFTER DELETE ON missions
BEGIN
  DELETE FROM mission_eval_runs WHERE mission_id = OLD.id;
  DELETE FROM mission_worktrees WHERE mission_id = OLD.id;
END;
