-- ── ADR 0460 — the working-mode link table says working mode ─────────────────
--
-- 0006 created `agent_persona_skills`: the skills an agent carries as working
-- modes. The product word is "working mode" (docs/terminology.md), and since
-- ADR 0460 the code uses no other name. Applied migration files are never
-- edited, so this file renames what 0006 created:
--
--   table       agent_persona_skills                  -> agent_working_modes
--   index       agent_persona_skills_agent_idx        -> agent_working_modes_agent_idx
--   index       agent_persona_skills_skill_idx        -> agent_working_modes_skill_idx
--   primary key agent_persona_skills_pkey             -> agent_working_modes_pkey
--   foreign key agent_persona_skills_agent_id_fkey    -> agent_working_modes_agent_id_fkey
--   foreign key agent_persona_skills_skill_id_fkey    -> agent_working_modes_skill_id_fkey
--
-- Columns, rows and the cascades stay as they are. Rows of `admin_audit` with
-- the action `agent.persona_skill_change` are NOT rewritten (ADR 0460: audit
-- history keeps the words of its time); new rows carry
-- `agent.working_mode_change`.
--
-- No rollback across this file: a kernel older than ADR 0460 selects the old
-- table name and fails on every config load (docs/upgrading.md).
--
-- Idempotent. The table is renamed only while the old name exists and the new
-- one does not. If both exist (the schema CI gate applies every file twice,
-- and 0006 re-creates its empty table when it runs again), the rows of the old
-- table are carried over and the old table is dropped. Each index and
-- constraint is renamed only while it still carries the old name.

DO $$
DECLARE
  renamed RECORD;
BEGIN
  IF to_regclass('agent_persona_skills') IS NOT NULL THEN
    IF to_regclass('agent_working_modes') IS NULL THEN
      ALTER TABLE agent_persona_skills RENAME TO agent_working_modes;
    ELSE
      INSERT INTO agent_working_modes (agent_id, skill_id, position, created_at)
        SELECT agent_id, skill_id, position, created_at FROM agent_persona_skills
        ON CONFLICT (agent_id, skill_id) DO NOTHING;
      DROP TABLE agent_persona_skills;
    END IF;
  END IF;

  IF to_regclass('agent_working_modes') IS NULL THEN
    RETURN;
  END IF;

  FOR renamed IN
    SELECT * FROM (VALUES
      ('agent_persona_skills_agent_idx', 'agent_working_modes_agent_idx'),
      ('agent_persona_skills_skill_idx', 'agent_working_modes_skill_idx')
    ) AS t(old_name, new_name)
  LOOP
    IF to_regclass(renamed.old_name) IS NOT NULL AND to_regclass(renamed.new_name) IS NULL THEN
      EXECUTE format('ALTER INDEX %I RENAME TO %I', renamed.old_name, renamed.new_name);
    END IF;
  END LOOP;

  FOR renamed IN
    SELECT * FROM (VALUES
      ('agent_persona_skills_pkey',          'agent_working_modes_pkey'),
      ('agent_persona_skills_agent_id_fkey', 'agent_working_modes_agent_id_fkey'),
      ('agent_persona_skills_skill_id_fkey', 'agent_working_modes_skill_id_fkey')
    ) AS t(old_name, new_name)
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_constraint
       WHERE conrelid = to_regclass('agent_working_modes') AND conname = renamed.old_name
    ) AND NOT EXISTS (
      SELECT 1 FROM pg_constraint
       WHERE conrelid = to_regclass('agent_working_modes') AND conname = renamed.new_name
    ) THEN
      EXECUTE format('ALTER TABLE agent_working_modes RENAME CONSTRAINT %I TO %I',
                     renamed.old_name, renamed.new_name);
    END IF;
  END LOOP;
END
$$;
