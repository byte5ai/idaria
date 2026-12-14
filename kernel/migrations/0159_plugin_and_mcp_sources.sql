-- ── What the store is fed from is a "source": rename the objects named after registries ──
--
-- Applied migration files are never edited, so the objects they created keep
-- the former word while the code now uses the product word (glossary of
-- 2026-12-08: the store is fed from sources; the standard source carries the
-- proper name "idaria Hub"). This file renames them, once, in the core series:
--
--   table      mcp_registries              -> mcp_sources        (0010, 0013, 0020)
--   column     mcp_servers.registry_id     -> mcp_source_id      (0010)
--   constraints and indexes of both tables whose name carries the old table
--              or column name (mcp_registries_pkey, mcp_registries_name_key,
--              mcp_registries_auth_kind_check, mcp_registries_kind_check,
--              mcp_servers_registry_id_fkey, …) -> the same name with the new one
--
-- and moves the one stored value that names the concept:
--
--   platform_settings.key  'registry.list'  -> 'plugin_source.list'
--
-- `platform_settings` belongs to the auth series; it is touched only where it
-- exists in this schema. The row holds the administrator's list of plugin
-- sources: without the move an updated instance would seed the public default
-- again and lose its private sources.
--
-- The column is `mcp_source_id`, not `source_id`: `mcp_servers.source`
-- ('manual' | 'marketplace') and `source_url` already exist and mean the origin
-- of the server row.
--
-- Not renamed, on purpose:
--   - the rows 'official' and 'smithery' and their URLs
--     (registry.modelcontextprotocol.io, registry.smithery.ai): third-party names;
--   - the vault owners `__registries__` and `@idaria/mcp-registry`: they key
--     stored secrets and a SQL migration cannot move a vault;
--   - rows of the admin audit log (`registry.create`, `registry:<name>`,
--     `mcp_server.registry_create`, `mcp-registry:<id>`): audit history is not
--     rewritten, new rows use the new names.
--
-- The fast lane needs no SQL: `agents.fast_lane` has carried the new word
-- since 0096, the plugin keeps its id, and its setup keys live in
-- `installed.json` (rewritten before plugin bootstrap).
--
-- Not reversible by an image rollback: a kernel older than this file reads
-- `mcp_registries`, `registry_id` and the old settings key (accepted residual
-- risk).
--
-- Idempotent: every rename runs only while the old name exists and the new one
-- does not; the settings update matches only the old key.
--
-- Machine-readable for scripts/migration-reapply-skips.mjs (an earlier file
-- that names the renamed column or table cannot be re-applied after this one;
-- that covers 0010, which would otherwise re-create the old table, and 0013
-- and 0020, which alter it):
-- renames-column: mcp_servers.registry_id mcp_source_id
-- renames-table: mcp_registries mcp_sources

DO $$
DECLARE
  r record;
  -- Every lookup is pinned to the schema this file runs in: with a search
  -- path of several schemas a bare to_regclass() would find a table of the
  -- same name in a later one and read the rename as already done.
  here     text := quote_ident(current_schema()) || '.';
  sources  regclass;
  servers  regclass := to_regclass(here || 'mcp_servers');
  settings regclass := to_regclass(here || 'platform_settings');
BEGIN
  -- Table.
  IF to_regclass(here || 'mcp_registries') IS NOT NULL AND to_regclass(here || 'mcp_sources') IS NULL THEN
    EXECUTE format('ALTER TABLE %s RENAME TO mcp_sources', to_regclass(here || 'mcp_registries'));
  END IF;
  sources := to_regclass(here || 'mcp_sources');

  -- Column.
  IF EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = servers AND attname = 'registry_id' AND NOT attisdropped
  ) AND NOT EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = servers AND attname = 'mcp_source_id' AND NOT attisdropped
  ) THEN
    EXECUTE format('ALTER TABLE %s RENAME COLUMN registry_id TO mcp_source_id', servers);
  END IF;

  -- Constraints of both tables (a primary-key or unique constraint takes its
  -- index with it).
  FOR r IN
    SELECT c.conrelid::regclass AS tbl, c.conname,
           replace(replace(c.conname, 'mcp_registries', 'mcp_sources'), 'registry_id', 'mcp_source_id') AS newname
      FROM pg_constraint c
     WHERE c.conrelid IN (sources, servers)
       AND (c.conname LIKE '%mcp\_registries%' OR c.conname LIKE '%registry\_id%')
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint n WHERE n.conrelid = r.tbl AND n.conname = r.newname) THEN
      EXECUTE format('ALTER TABLE %s RENAME CONSTRAINT %I TO %I', r.tbl, r.conname, r.newname);
    END IF;
  END LOOP;

  -- The remaining indexes of both tables.
  FOR r IN
    SELECT i.indexrelid::regclass AS idx,
           replace(replace(ic.relname, 'mcp_registries', 'mcp_sources'), 'registry_id', 'mcp_source_id') AS newname
      FROM pg_index i
      JOIN pg_class ic ON ic.oid = i.indexrelid
     WHERE i.indrelid IN (sources, servers)
       AND (ic.relname LIKE '%mcp\_registries%' OR ic.relname LIKE '%registry\_id%')
  LOOP
    IF to_regclass(here || quote_ident(r.newname)) IS NULL THEN
      EXECUTE format('ALTER INDEX %s RENAME TO %I', r.idx, r.newname);
    END IF;
  END LOOP;

  -- The administrator's list of plugin sources. A row under the new key wins
  -- (a kernel of this version wrote it); the old row is then only removed.
  IF settings IS NOT NULL THEN
    EXECUTE format(
      'UPDATE %1$s SET key = ''plugin_source.list''
        WHERE key = ''registry.list''
          AND NOT EXISTS (SELECT 1 FROM %1$s WHERE key = ''plugin_source.list'')',
      settings);
    EXECUTE format('DELETE FROM %s WHERE key = ''registry.list''', settings);
  END IF;

  -- The column comment of 0020 named the old word.
  IF sources IS NOT NULL THEN
    EXECUTE format(
      'COMMENT ON COLUMN %s.token IS %L',
      sources,
      'DEPRECATED (issue #463 item 5). Bearer tokens of MCP sources live in the SecretVault, never here. '
      || 'Retained only as the backfill origin; NULLed at boot.');
  END IF;
END
$$;
