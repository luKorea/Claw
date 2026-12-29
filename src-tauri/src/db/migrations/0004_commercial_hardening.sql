-- Claw 2.0 Commercial Hardening Migration (idempotent)
-- Note: `memories.pinned` and `media_generations.base_url_override` columns are
-- added idempotently via PRAGMA table_info checks in `src-tauri/src/db/mod.rs`
-- before this SQL runs.

CREATE INDEX IF NOT EXISTS idx_memories_pinned_updated
  ON memories(pinned DESC, updated_at DESC);

-- Cascade cleanup triggers to prevent orphaned rows when deleting conversations or workspaces
CREATE TRIGGER IF NOT EXISTS trg_conversations_delete_artifacts
AFTER DELETE ON conversations
BEGIN
  DELETE FROM artifacts WHERE conversation_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_conversations_delete_checkpoints
AFTER DELETE ON file_checkpoints
BEGIN
  DELETE FROM file_checkpoints WHERE conversation_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_workspaces_delete_memories
AFTER DELETE ON workspaces
BEGIN
  DELETE FROM memories WHERE scope = 'workspace' AND workspace_id = OLD.id;
END;
