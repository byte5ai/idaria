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

-- rollback: ALTER TABLE agent_triggers DROP COLUMN originator;
