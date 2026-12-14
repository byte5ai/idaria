-- ── ADR 0424 §9 — the originator of a trigger ───────────────────────────────
-- A trigger that fires by time is an unattended run: a scoped tool runs in it
-- only when the person in whose turn the agent created the trigger holds the
-- scope now. The kernel records that person when the trigger is created, from
-- its own record of the creating turn (an account id, a routing principal, an
-- Entra object id with the tenant the channel verified; or the API key whose
-- owner it is). `created_by` stays a display string.
--
-- NULL for every trigger created before this migration and for one created
-- outside a turn the kernel can attribute: such a trigger holds no scope.
--
-- Idempotent: the schema CI gate applies every file twice.

ALTER TABLE agent_triggers ADD COLUMN IF NOT EXISTS originator JSONB;

-- Only an object (or NULL) is an originator; anything else would read as
-- "no originator" anyway, but the column should never hold it.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'agent_triggers'::regclass AND conname = 'agent_triggers_originator_object'
  ) THEN
    ALTER TABLE agent_triggers
      ADD CONSTRAINT agent_triggers_originator_object
      CHECK (originator IS NULL OR jsonb_typeof(originator) = 'object');
  END IF;
END $$;

-- rollback: ALTER TABLE agent_triggers DROP COLUMN originator; (drops the CHECK with it)
