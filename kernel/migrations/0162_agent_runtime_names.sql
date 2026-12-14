-- The agent runtime's names in stored data (hard cut, docs/upgrading.md).
--
-- The code no longer says "orchestrator" for the code that runs an agent's
-- turns (the agent runtime) nor for the deterministic layer below it (the
-- management layer). This file moves what the core series and the memory
-- store hold under the old names. Nothing is read under two names afterwards.
--
--   1. The per-agent private memory tree `/memories/orchestrators/<slug>/…`
--      becomes `/memories/private/<slug>/…`:
--        - `memory_files.virtual_path` (the files themselves; the table is
--          created by @idaria/memory-postgres in its own series, so it may be
--          absent: an instance on the in-memory store keeps no files);
--        - `discretion_labels.subject_id` for `subject_kind = 'memory_file'`
--          (a label is keyed by the path of the file it labels; a row left
--          under the old path would leave the moved file unlabelled).
--   2. Nothing else in the core series carries the word: no table, column,
--      constraint, trigger or function of this series is named with it
--      (`multi_orchestrator_settings` was dropped by 0081), and the ledger of
--      this series is renamed by the migrator itself before it reads it
--      (`registry/retiredCoreLedger.ts`): a migration file runs after the
--      ledger was read and cannot move it.
--
-- Not touched, on purpose: `turn_receipts`, `audit_checkpoints`,
-- `audit_stream_heads` (hash-chained or signed: rows are never rewritten) and
-- the plugin ids `@idaria/orchestrator`, `@idaria/orchestrator-extras` and
-- `@idaria/ui-orchestrator`, which key stored configuration, grants and vault
-- scopes and stay as they are.
--
-- The knowledge-graph counterpart is a background step of that plugin
-- (agentRuntimeNamesBackfill.ts), the routines counterparts are
-- 0016_routine_target_agent_profile.sql and
-- 0017_routine_run_trace_agent_names.sql.
--
-- Idempotent: only rows still under the old tree are touched; applying the
-- file twice changes nothing. A file that already exists under the new path
-- is never overwritten: the migration stops with a message naming it.

DO $$
DECLARE
  clash TEXT;
BEGIN
  IF to_regclass('memory_files') IS NULL THEN
    RETURN;
  END IF;
  SELECT o.virtual_path INTO clash
    FROM memory_files o
    JOIN memory_files n
      ON n.virtual_path = '/memories/private' || substr(o.virtual_path, length('/memories/orchestrators') + 1)
   WHERE o.virtual_path LIKE '/memories/orchestrators/%'
   LIMIT 1;
  IF clash IS NOT NULL THEN
    RAISE EXCEPTION 'memory file % cannot move to /memories/private: a file already exists at the new path. Move or delete one of the two, then boot again', clash;
  END IF;
  UPDATE memory_files
     SET virtual_path = '/memories/private' || substr(virtual_path, length('/memories/orchestrators') + 1)
   WHERE virtual_path LIKE '/memories/orchestrators/%';
END
$$;

-- A label whose new key already exists belongs to a file that was written
-- under the new path after the move; the newer row stays.
DELETE FROM discretion_labels o
 WHERE o.subject_kind = 'memory_file'
   AND o.subject_id LIKE '/memories/orchestrators/%'
   AND EXISTS (
     SELECT 1 FROM discretion_labels n
      WHERE n.subject_kind = 'memory_file'
        AND n.subject_id = '/memories/private' || substr(o.subject_id, length('/memories/orchestrators') + 1)
   );

UPDATE discretion_labels
   SET subject_id = '/memories/private' || substr(subject_id, length('/memories/orchestrators') + 1)
 WHERE subject_kind = 'memory_file'
   AND subject_id LIKE '/memories/orchestrators/%';

-- rollback (an older kernel does not read the new tree):
--   UPDATE memory_files SET virtual_path = '/memories/orchestrators' || substr(virtual_path, length('/memories/private') + 1)
--    WHERE virtual_path LIKE '/memories/private/%';
--   UPDATE discretion_labels SET subject_id = '/memories/orchestrators' || substr(subject_id, length('/memories/private') + 1)
--    WHERE subject_kind = 'memory_file' AND subject_id LIKE '/memories/private/%';
