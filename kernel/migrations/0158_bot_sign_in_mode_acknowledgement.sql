-- ── The code says "bot", "sign-in mode" and "acknowledgement": rename the objects ──
--
-- Applied migration files are never edited, so the objects they created keep
-- the former words while the code now uses the product words (glossary of
-- 2026-12-08). This file renames them, once, in the core series:
--
--   table      agent_channel_identities        -> agent_bots                         (0105)
--   constraints agent_channel_identities_pkey, _type_check, _key_check,
--              _key_unique, _agent_id_fkey     -> agent_bots_*                       (0105)
--   trigger    agent_channel_identities_notify -> agent_bots_notify                  (0105)
--
--   column     mcp_servers.delegation          -> sign_in_mode                       (0031)
--   constraint mcp_servers_delegation_chk      -> mcp_servers_sign_in_mode_chk       (0031)
--
--   table      skill_verdict_acks              -> skill_verdict_acknowledgements     (0007)
--   table      mcp_tool_verdict_acks           -> mcp_tool_verdict_acknowledgements  (0008)
--   columns    acked_by, acked_at of both      -> acknowledged_by, acknowledged_at
--   constraints and indexes of both tables whose name starts with the old
--              table name (…_pkey, …_server_id_fkey) -> the new table name
--   columns    plugin_verdicts.ack_by, ack_at, ack_severity
--                                              -> acknowledged_by, acknowledged_at,
--                                                 acknowledged_severity              (0021)
--
-- Stored values do not move. The two sign-in modes keep their values
-- (`per_user`, `service`): a row is renamed, never re-decided, so a server
-- that asked every caller to sign in still does and a shared one stays
-- shared. An acknowledgement keeps its row, its content hash and its time.
-- Rows of the admin audit log keep their old action strings
-- (`agent.channel_identity.set`, `mcp_server.delegation_change`,
-- `mcp_server.verdict_ack`) and the `delegation` key in before/after: audit
-- history is not rewritten, new rows use the new names.
--
-- The code matches three of these names as strings, so they change with it:
-- `agent_bots_key_unique` and `agent_bots_pkey` (unique-violation mapping in
-- `agentBotStore.ts`) and the column `sign_in_mode` (`AgentGraphStore`).
-- `notify_agents_changed()` has no branch for the bot table (a change there
-- is a full reload), so the function is not re-created.
--
-- Not reversible by an image rollback: a kernel older than this file reads
-- `agent_channel_identities` as "no table, no bots" (own bots other than Teams
-- stop routing, silently), reads a missing `delegation` as `per_user` (shared
-- servers stop working for routines and workflows) and fails on the verdict
-- tables. Accepted residual risk; `docs/upgrading.md` says so.
--
-- Idempotent: every rename runs only while the old name exists and the new one
-- does not; nothing else is written.
--
-- Machine-readable for scripts/migration-reapply-skips.mjs (an earlier file
-- that names a renamed column cannot be re-applied after this one; that covers
-- 0031, which would otherwise add `delegation` again and backfill it, 0007 and
-- 0008, which would re-create the old tables, and 0021):
-- renames-column: mcp_servers.delegation sign_in_mode
-- renames-column: skill_verdict_acks.acked_by acknowledged_by
-- renames-column: skill_verdict_acks.acked_at acknowledged_at
-- renames-column: plugin_verdicts.ack_by acknowledged_by
-- renames-column: plugin_verdicts.ack_at acknowledged_at
-- renames-column: plugin_verdicts.ack_severity acknowledged_severity
--
-- 0105 renames no column, so it is re-applied and re-creates an empty
-- `agent_channel_identities`. The first block below removes that table again
-- when the renamed one exists and the old one holds no row.

DO $$
DECLARE
  r record;
  -- Every lookup is pinned to the schema this file runs in: with a search
  -- path of several schemas a bare to_regclass() would find a table of the
  -- same name in a later one and read the rename as already done.
  here       text := quote_ident(current_schema()) || '.';
  tbl        regclass;
  leftover   boolean;
  pair       text[];
  renames    text[][] := ARRAY[
    ARRAY['agent_channel_identities', 'agent_bots'],
    ARRAY['skill_verdict_acks', 'skill_verdict_acknowledgements'],
    ARRAY['mcp_tool_verdict_acks', 'mcp_tool_verdict_acknowledgements']
  ];
  columns    text[][] := ARRAY[
    ARRAY['mcp_servers', 'delegation', 'sign_in_mode'],
    ARRAY['skill_verdict_acknowledgements', 'acked_by', 'acknowledged_by'],
    ARRAY['skill_verdict_acknowledgements', 'acked_at', 'acknowledged_at'],
    ARRAY['mcp_tool_verdict_acknowledgements', 'acked_by', 'acknowledged_by'],
    ARRAY['mcp_tool_verdict_acknowledgements', 'acked_at', 'acknowledged_at'],
    ARRAY['plugin_verdicts', 'ack_by', 'acknowledged_by'],
    ARRAY['plugin_verdicts', 'ack_at', 'acknowledged_at'],
    ARRAY['plugin_verdicts', 'ack_severity', 'acknowledged_severity']
  ];
BEGIN
  -- An empty old bot table next to the renamed one is the re-created shell of
  -- a re-applied 0105 (see above). A table with rows is never dropped.
  IF to_regclass(here || 'agent_channel_identities') IS NOT NULL AND to_regclass(here || 'agent_bots') IS NOT NULL THEN
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s)', to_regclass(here || 'agent_channel_identities')) INTO leftover;
    IF leftover THEN
      RAISE EXCEPTION 'agent_channel_identities holds rows next to agent_bots; move them by hand before this migration';
    END IF;
    EXECUTE format('DROP TABLE %s', to_regclass(here || 'agent_channel_identities'));
  END IF;

  -- Tables, then what hangs on them.
  FOREACH pair SLICE 1 IN ARRAY renames LOOP
    IF to_regclass(here || pair[1]) IS NOT NULL AND to_regclass(here || pair[2]) IS NULL THEN
      EXECUTE format('ALTER TABLE %s RENAME TO %I', to_regclass(here || pair[1]), pair[2]);
    END IF;
    tbl := to_regclass(here || pair[2]);
    CONTINUE WHEN tbl IS NULL;

    -- Constraints (a primary-key or unique constraint takes its index with it).
    FOR r IN
      SELECT c.conname
        FROM pg_constraint c
       WHERE c.conrelid = tbl
         AND left(c.conname, length(pair[1])) = pair[1]
         AND NOT EXISTS (
           SELECT 1 FROM pg_constraint n
            WHERE n.conrelid = c.conrelid AND n.conname = pair[2] || substr(c.conname, length(pair[1]) + 1)
         )
    LOOP
      EXECUTE format('ALTER TABLE %s RENAME CONSTRAINT %I TO %I', tbl, r.conname, pair[2] || substr(r.conname, length(pair[1]) + 1));
    END LOOP;

    -- The remaining indexes.
    FOR r IN
      SELECT i.indexrelid::regclass AS idx, ic.relname
        FROM pg_index i
        JOIN pg_class ic ON ic.oid = i.indexrelid
       WHERE i.indrelid = tbl
         AND left(ic.relname, length(pair[1])) = pair[1]
         AND to_regclass(here || quote_ident(pair[2] || substr(ic.relname, length(pair[1]) + 1))) IS NULL
    LOOP
      EXECUTE format('ALTER INDEX %s RENAME TO %I', r.idx, pair[2] || substr(r.relname, length(pair[1]) + 1));
    END LOOP;

    -- Triggers named after the table.
    FOR r IN
      SELECT t.tgname
        FROM pg_trigger t
       WHERE t.tgrelid = tbl
         AND NOT t.tgisinternal
         AND left(t.tgname, length(pair[1])) = pair[1]
         AND NOT EXISTS (
           SELECT 1 FROM pg_trigger n
            WHERE n.tgrelid = t.tgrelid AND n.tgname = pair[2] || substr(t.tgname, length(pair[1]) + 1)
         )
    LOOP
      EXECUTE format('ALTER TRIGGER %I ON %s RENAME TO %I', r.tgname, tbl, pair[2] || substr(r.tgname, length(pair[1]) + 1));
    END LOOP;
  END LOOP;

  -- Columns.
  FOREACH pair SLICE 1 IN ARRAY columns LOOP
    tbl := to_regclass(here || pair[1]);
    CONTINUE WHEN tbl IS NULL;
    IF EXISTS (
      SELECT 1 FROM pg_attribute WHERE attrelid = tbl AND attname = pair[2] AND NOT attisdropped
    ) AND NOT EXISTS (
      SELECT 1 FROM pg_attribute WHERE attrelid = tbl AND attname = pair[3] AND NOT attisdropped
    ) THEN
      EXECUTE format('ALTER TABLE %s RENAME COLUMN %I TO %I', tbl, pair[2], pair[3]);
    END IF;
  END LOOP;

  -- The CHECK on the sign-in mode. Postgres rewrote its expression with the
  -- column; only the name is left to follow.
  tbl := to_regclass(here || 'mcp_servers');
  IF tbl IS NOT NULL
     AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = tbl AND conname = 'mcp_servers_delegation_chk')
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = tbl AND conname = 'mcp_servers_sign_in_mode_chk')
  THEN
    EXECUTE format('ALTER TABLE %s RENAME CONSTRAINT mcp_servers_delegation_chk TO mcp_servers_sign_in_mode_chk', tbl);
  END IF;
END
$$;

COMMENT ON TABLE agent_bots IS
  'spec 2042 §5.3: an agent''s own bot on a channel other than Teams. The token stays in the channel plugin''s vault.';

COMMENT ON COLUMN mcp_servers.sign_in_mode IS
  'Whose identity a call to this server acts as: per_user (the caller signs in, or nothing is sent) or service (one shared sign-in). A property of the server, never of a grant.';

-- rollback: not supported by an image rollback (see above). By hand: rename
-- the objects back.
