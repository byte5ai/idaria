-- ── ADR 0461 — the personality column says personality ───────────────────────
--
-- 0053 added `agent_identities.persona`: the axes, template and custom notes
-- that set how an agent speaks. The product word is "personality"
-- (docs/terminology.md), and since ADR 0461 the code uses no other name.
-- Applied migration files are never edited, so this file renames the column:
--
--   agent_identities.persona -> agent_identities.personality
--
-- The JSON inside keeps its keys (`axes`, `custom_notes`, `template`).
-- `composed_prompt` and `composed_prompts` are caches that still hold the old
-- section tag; the kernel recompiles every row whose text differs at boot
-- (`recomposeStaleIdentities`), so no SQL rewrites them. Rows of
-- `builder_audit` with the action `persona_updated` are NOT rewritten
-- (ADR 0461: audit history keeps the words of its time).
--
-- No rollback across this file: a kernel older than ADR 0461 selects the old
-- column name and fails on every identity read (docs/upgrading.md).
--
-- Idempotent: the rename runs only while the old column exists and the new
-- one does not; the comments are set again on every run.
--
-- Machine-readable for scripts/migration-reapply-skips.mjs (an earlier file
-- that names the renamed column would add it again on a second run):
-- renames-column: agent_identities.persona personality

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = to_regclass('agent_identities')
       AND attname = 'persona' AND NOT attisdropped
  ) AND NOT EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = to_regclass('agent_identities')
       AND attname = 'personality' AND NOT attisdropped
  ) THEN
    ALTER TABLE agent_identities RENAME COLUMN persona TO personality;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = to_regclass('agent_identities')
       AND attname = 'personality' AND NOT attisdropped
  ) THEN
    COMMENT ON COLUMN agent_identities.personality IS
      'PersonalityConfig (12 axes 0-100, template, custom_notes).';
    COMMENT ON COLUMN agent_identities.composed_prompt IS
      'CACHE: instructions + <personality> + boundaries + sycophancy, compiled on write. ConfigStore joins this into AgentRow.instructions; NULL falls back to the raw instructions.';
  END IF;
END
$$;
