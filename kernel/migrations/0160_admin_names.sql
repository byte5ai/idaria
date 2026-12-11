-- ── The person who runs an instance is the `admin` in code ───────────────
--
-- The glossary calls that person the administrator; the code said `operator`.
-- This file renames what the core series created under the old word and
-- rewrites the values it stored. The cut is hard: the kernel that ships with
-- this file reads and writes only the new names.
--
--   operator_direct_sends                 -> admin_direct_sends
--     indexes operator_direct_sends_*_idx -> admin_direct_sends_*_idx
--   model_work_runs.context_kind          'operator_job'      -> 'admin_job', CHECK
--   conversation_room_access.how          'operator'          -> 'admin', CHECK
--   privacy_field_candidates.decision_basis 'operator_override' -> 'admin_override', CHECK
--   agent_triggers.pause_reason           'operator'          -> 'admin' (no CHECK)
--
-- Not rewritten, on purpose:
--   * turn_receipts.receipt: the receipt is hash-chained and signed
--     (0041). Its keys `operatorClearedFields` and `reason: 'operator_setting'`
--     are frozen names; the kernel keeps writing and reading them.
--   * admin_audit rows (`basis: 'operator_override'` of `privacy.field_override`):
--     the audit trail keeps the words of its time; new rows use the new value.
--   * mcp_oauth_tokens.user_key / mcp_oauth_flows.user_key 'operator': the key
--     of the instance's shared MCP token is a frozen name. A per-user key is an
--     identity provider's subject, an opaque string, so no other literal can be
--     shown to be free of a collision.
--   * conductor_run_steps.actor: a record of what happened, in the words of
--     the time (Conductor series, 0023).
--
-- Rollback: none. An older kernel cannot read these names (accepted residual
-- risk; docs/upgrading.md).
--
-- Idempotent: the rename runs only while the old table exists and the new one
-- does not; value rewrites match only old values; CHECKs are dropped and added
-- again. A table a deployment never created is skipped. The schema CI applies
-- every file twice: its second pass re-creates an empty `operator_direct_sends`
-- from 0140, which this file then removes again.

DO $$
DECLARE
  idx TEXT;
  con TEXT;
BEGIN
  IF to_regclass('operator_direct_sends') IS NOT NULL AND to_regclass('admin_direct_sends') IS NULL THEN
    ALTER TABLE operator_direct_sends RENAME TO admin_direct_sends;
  ELSIF to_regclass('operator_direct_sends') IS NOT NULL THEN
    -- Both exist: 0140 ran again after the rename. No kernel writes the old
    -- table, so it can only be empty; anything else is not ours to drop.
    IF EXISTS (SELECT 1 FROM operator_direct_sends) THEN
      RAISE EXCEPTION 'operator_direct_sends and admin_direct_sends both hold rows; move them by hand';
    END IF;
    DROP TABLE operator_direct_sends;
  END IF;

  IF to_regclass('admin_direct_sends') IS NOT NULL THEN
    FOREACH idx IN ARRAY ARRAY['key', 'count', 'plugin', 'person', 'decided'] LOOP
      IF to_regclass('operator_direct_sends_' || idx || '_idx') IS NOT NULL
         AND to_regclass('admin_direct_sends_' || idx || '_idx') IS NULL THEN
        EXECUTE format('ALTER INDEX %I RENAME TO %I',
                       'operator_direct_sends_' || idx || '_idx', 'admin_direct_sends_' || idx || '_idx');
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'operator_direct_sends_pkey'
                AND conrelid = to_regclass('admin_direct_sends')) THEN
      ALTER TABLE admin_direct_sends RENAME CONSTRAINT operator_direct_sends_pkey TO admin_direct_sends_pkey;
    END IF;
    -- Every other constraint that still carries the old table name (the
    -- outcome CHECK of 0140), so no CHECK violation names a table that is gone.
    FOR con IN
      SELECT conname FROM pg_constraint
       WHERE conrelid = to_regclass('admin_direct_sends') AND conname LIKE 'operator\_direct\_sends\_%'
    LOOP
      EXECUTE format('ALTER TABLE admin_direct_sends RENAME CONSTRAINT %I TO %I',
                     con, 'admin' || substr(con, length('operator') + 1));
    END LOOP;
  END IF;
END
$$;

-- Model work of an admin function (ADR 0017): the execution context.
DO $$
BEGIN
  IF to_regclass('model_work_runs') IS NOT NULL THEN
    ALTER TABLE model_work_runs DROP CONSTRAINT IF EXISTS model_work_runs_context_kind_check;
    UPDATE model_work_runs SET context_kind = 'admin_job' WHERE context_kind = 'operator_job';
    ALTER TABLE model_work_runs ADD CONSTRAINT model_work_runs_context_kind_check
      CHECK (context_kind IN ('admin_job', 'maintenance_run'));
  END IF;
END
$$;

-- Room access (ADR 0389): how a person came to an agent in a room.
DO $$
BEGIN
  IF to_regclass('conversation_room_access') IS NOT NULL THEN
    ALTER TABLE conversation_room_access DROP CONSTRAINT IF EXISTS conversation_room_access_how_check;
    UPDATE conversation_room_access SET how = 'admin' WHERE how = 'operator';
    ALTER TABLE conversation_room_access ADD CONSTRAINT conversation_room_access_how_check
      CHECK (how IN ('invited', 'joined', 'admin', 'bound'));
  END IF;
END
$$;

-- Field classification (ADR 0430): what a decision rests on.
DO $$
BEGIN
  IF to_regclass('privacy_field_candidates') IS NOT NULL
     AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('privacy_field_candidates')
                  AND attname = 'decision_basis' AND NOT attisdropped) THEN
    ALTER TABLE privacy_field_candidates
      DROP CONSTRAINT IF EXISTS privacy_field_candidates_decision_basis_check;
    UPDATE privacy_field_candidates SET decision_basis = 'admin_override'
     WHERE decision_basis = 'operator_override';
    ALTER TABLE privacy_field_candidates
      ADD CONSTRAINT privacy_field_candidates_decision_basis_check
      CHECK (decision_basis IS NULL OR decision_basis IN ('plugin_declared', 'admin_override'));
  END IF;
END
$$;

-- Triggers: who paused one.
DO $$
BEGIN
  IF to_regclass('agent_triggers') IS NOT NULL THEN
    UPDATE agent_triggers SET pause_reason = 'admin' WHERE pause_reason = 'operator';
  END IF;
END
$$;
