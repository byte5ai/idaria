-- ── ADR 0462 — the code says "helper": rename the objects named after sub-agents ──
--
-- Applied migration files are never edited, so the objects they created keep
-- the former word while the code now uses the product word (glossary, ADR
-- 0462). This file renames them, once, in the core series:
--
--   table      agent_subagents                -> agent_helpers               (0003)
--   column     agent_tool_grants.subagent_id  -> helper_id                   (0003)
--   constraints and indexes of both tables whose name carries "subagent"
--              (agent_subagents_pkey, agent_subagents_parent_agent_id_name_key,
--               agent_subagents_parent_idx, agent_tool_grants_subagent_uidx, …)
--                                             -> the same name with "helper"
--   trigger    agent_subagents_notify         -> agent_helpers_notify        (0003)
--   function   notify_agents_changed()        branch on 'agent_helpers'      (0003)
--
-- and moves the stored values that name the concept:
--
--   mcp_call_log.caller_kind      'subagent'       -> 'helper'      (0009, 0033)
--   tasks.kind                    'subagent.<n>'   -> 'helper.<n>'  (0034)
--   privacy_field_candidates.tool_name 'sub-agent' -> 'helper'      (0065)
--
-- `token_usage.source` lives in the knowledge-graph series and is moved there
-- (0042_helper_usage_source.sql). Rows of the admin audit log keep their old
-- action and target strings (`agent.subagent_change`, `subagent:<id>`): audit
-- history is not rewritten, new rows use the new names (ADR 0462).
--
-- The code matches two of these names as strings, so they change with it:
-- `agent_helpers_parent_agent_id_name_key` (unique-violation mapping) and the
-- column list of `agent_tool_grants_helper_uidx` (ON CONFLICT target), both in
-- `AgentGraphStore`.
--
-- Not reversible by an image rollback: a kernel older than this file reads
-- `agent_subagents` and `subagent_id` and fails on every graph read (accepted
-- residual risk, ADR 0462).
--
-- Idempotent: every rename runs only while the old name exists and the new one
-- does not; the value updates match only rows that still carry the old value.
--
-- Machine-readable for scripts/migration-reapply-skips.mjs (an earlier file
-- that names the renamed column cannot be re-applied after this one; that
-- covers 0003, which would otherwise re-create the old table and the old
-- trigger branch, and 0118):
-- renames-column: agent_tool_grants.subagent_id helper_id

DO $$
DECLARE
  r record;
  -- Every lookup is pinned to the schema this file runs in: with a search
  -- path of several schemas a bare to_regclass() would find a table of the
  -- same name in a later one and read the rename as already done.
  here    text := quote_ident(current_schema()) || '.';
  helpers regclass;
  grants  regclass := to_regclass(here || 'agent_tool_grants');
BEGIN
  -- Table.
  IF to_regclass(here || 'agent_subagents') IS NOT NULL AND to_regclass(here || 'agent_helpers') IS NULL THEN
    EXECUTE format('ALTER TABLE %s RENAME TO agent_helpers', to_regclass(here || 'agent_subagents'));
  END IF;
  helpers := to_regclass(here || 'agent_helpers');

  -- Column.
  IF EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = grants AND attname = 'subagent_id' AND NOT attisdropped
  ) AND NOT EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = grants AND attname = 'helper_id' AND NOT attisdropped
  ) THEN
    EXECUTE format('ALTER TABLE %s RENAME COLUMN subagent_id TO helper_id', grants);
  END IF;

  -- Constraints of both tables (a primary-key or unique constraint takes its
  -- index with it).
  FOR r IN
    SELECT c.conrelid::regclass AS tbl, c.conname
      FROM pg_constraint c
     WHERE c.conrelid IN (helpers, grants)
       AND c.conname LIKE '%subagent%'
       AND NOT EXISTS (
         SELECT 1 FROM pg_constraint n
          WHERE n.conrelid = c.conrelid AND n.conname = replace(c.conname, 'subagent', 'helper')
       )
  LOOP
    EXECUTE format('ALTER TABLE %s RENAME CONSTRAINT %I TO %I', r.tbl, r.conname, replace(r.conname, 'subagent', 'helper'));
  END LOOP;

  -- The remaining indexes of both tables.
  FOR r IN
    SELECT i.indexrelid::regclass AS idx, ic.relname
      FROM pg_index i
      JOIN pg_class ic ON ic.oid = i.indexrelid
     WHERE i.indrelid IN (helpers, grants)
       AND ic.relname LIKE '%subagent%'
       AND to_regclass(here || quote_ident(replace(ic.relname, 'subagent', 'helper'))) IS NULL
  LOOP
    EXECUTE format('ALTER INDEX %s RENAME TO %I', r.idx, replace(r.relname, 'subagent', 'helper'));
  END LOOP;

  -- Trigger.
  IF helpers IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM pg_trigger
        WHERE tgrelid = helpers AND tgname = 'agent_subagents_notify' AND NOT tgisinternal
     )
     AND NOT EXISTS (
       SELECT 1 FROM pg_trigger
        WHERE tgrelid = helpers AND tgname = 'agent_helpers_notify' AND NOT tgisinternal
     )
  THEN
    EXECUTE format('ALTER TRIGGER agent_subagents_notify ON %s RENAME TO agent_helpers_notify', helpers);
  END IF;
END
$$;

-- The trigger function names the table: without this branch a change to a
-- helper would notify 'platform' (a full reload) instead of its agent.
CREATE OR REPLACE FUNCTION notify_agents_changed() RETURNS trigger AS $$
DECLARE
  payload TEXT;
BEGIN
  IF TG_TABLE_NAME = 'multi_orchestrator_settings' THEN
    payload := 'platform';
  ELSIF TG_TABLE_NAME = 'agents' THEN
    payload := COALESCE((CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END)::text, 'platform');
  ELSIF TG_TABLE_NAME IN ('agent_plugins', 'channel_bindings', 'agent_schedules') THEN
    payload := COALESCE((CASE WHEN TG_OP = 'DELETE' THEN OLD.agent_id ELSE NEW.agent_id END)::text, 'platform');
  ELSIF TG_TABLE_NAME = 'agent_helpers' THEN
    payload := COALESCE((CASE WHEN TG_OP = 'DELETE' THEN OLD.parent_agent_id ELSE NEW.parent_agent_id END)::text, 'platform');
  ELSE
    -- skills, mcp_servers, agent_tool_grants — fan-out potential, full reload.
    payload := 'platform';
  END IF;
  PERFORM pg_notify('agents_changed', payload);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- mcp_call_log.caller_kind: the CHECK lists the values, so it goes first.
ALTER TABLE mcp_call_log
  DROP CONSTRAINT IF EXISTS mcp_call_log_caller_kind_chk;
UPDATE mcp_call_log SET caller_kind = 'helper' WHERE caller_kind = 'subagent';
ALTER TABLE mcp_call_log
  ADD CONSTRAINT mcp_call_log_caller_kind_chk
  CHECK (caller_kind IN ('agent', 'helper', 'skill', 'plugin', 'unattributed', 'api_key'));

-- tasks.kind: 'subagent.<display name>' -> 'helper.<display name>'. The kind
-- is a label (list filter, logs); no reader resumes a task by its prefix.
UPDATE tasks SET kind = 'helper.' || substr(kind, length('subagent.') + 1) WHERE kind LIKE 'subagent.%';

-- The privacy pseudo-tool of a helper's narration. Such rows are never
-- candidates (the guard does not observe the pseudo-tool); one written before
-- that rule follows the new name so it stays excluded. A row that already
-- exists under the new name wins, and the old one goes.
UPDATE privacy_field_candidates o
   SET tool_name = 'helper'
 WHERE o.tool_name = 'sub-agent'
   AND NOT EXISTS (
     SELECT 1 FROM privacy_field_candidates n
      WHERE n.tool_name = 'helper' AND n.scope = o.scope AND n.field_path = o.field_path
   );
DELETE FROM privacy_field_candidates WHERE tool_name = 'sub-agent';

-- rollback: not supported by an image rollback (see above). By hand: rename
-- the objects back and reverse the three value updates.
