-- Claw v3.0 AGI Workstation & Long-Video Director Schema Migration (idempotent)

CREATE TABLE IF NOT EXISTS missions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  goal TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'planning',
  approval_mode TEXT NOT NULL DEFAULT 'guard_risky',
  max_steps INTEGER NOT NULL DEFAULT 40,
  max_cost_usd REAL NOT NULL DEFAULT 3.0,
  steps_used INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0.0,
  workspace_id TEXT,
  summary TEXT,
  reflection_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_missions_updated_at
  ON missions(updated_at DESC);

CREATE TABLE IF NOT EXISTS mission_nodes (
  id TEXT PRIMARY KEY,
  mission_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  role TEXT NOT NULL,
  deps_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  input_json TEXT,
  output_markdown TEXT,
  artifacts_json TEXT NOT NULL DEFAULT '[]',
  tool_logs_json TEXT NOT NULL DEFAULT '[]',
  started_at INTEGER,
  finished_at INTEGER,
  FOREIGN KEY (mission_id) REFERENCES missions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_mission_nodes_mission
  ON mission_nodes(mission_id, seq);

CREATE TRIGGER IF NOT EXISTS trg_missions_delete_nodes
AFTER DELETE ON missions
BEGIN
  DELETE FROM mission_nodes WHERE mission_id = OLD.id;
END;

CREATE TABLE IF NOT EXISTS storyboards (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  concept TEXT NOT NULL,
  target_duration_secs INTEGER NOT NULL DEFAULT 25,
  aspect_ratio TEXT NOT NULL DEFAULT '16:9',
  resolution TEXT NOT NULL DEFAULT '1080p',
  style_anchor_image_url TEXT,
  video_provider TEXT NOT NULL,
  video_model TEXT NOT NULL,
  voiceover_enabled INTEGER NOT NULL DEFAULT 0,
  subtitle_enabled INTEGER NOT NULL DEFAULT 0,
  transition TEXT NOT NULL DEFAULT 'cut',
  final_video_path TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_storyboards_updated_at
  ON storyboards(updated_at DESC);

CREATE TABLE IF NOT EXISTS storyboard_shots (
  id TEXT PRIMARY KEY,
  storyboard_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  prompt TEXT NOT NULL,
  camera_motion TEXT,
  narration_text TEXT,
  duration_secs INTEGER NOT NULL DEFAULT 5,
  first_frame_url TEXT,
  last_frame_url TEXT,
  media_generation_id TEXT,
  video_url TEXT,
  audio_path TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  error_message TEXT,
  FOREIGN KEY (storyboard_id) REFERENCES storyboards(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_storyboard_shots_sb
  ON storyboard_shots(storyboard_id, seq);

CREATE TRIGGER IF NOT EXISTS trg_storyboards_delete_shots
AFTER DELETE ON storyboards
BEGIN
  DELETE FROM storyboard_shots WHERE storyboard_id = OLD.id;
END;
