-- ── ADR-0418 — curated MCP catalog + plugin grants with a tool list ──
-- `mcp_servers.catalog_id`: the curated catalog entry (registry.idaria.ai) a
-- server was created from. Set only by `POST /mcp-servers/from-catalog`, after
-- the entry's endpoint and the server's own OAuth metadata (RFC 9728/8414)
-- matched. A plugin setup field of type `mcp_server` filters on it.
--
-- `mcp_servers.plugin_only`: the server is reserved for plugins that hold a
-- grant WITH a tool list. No agent, helper or skill may hold or call one of
-- its tools, and it offers no `mcp:<serverId>:<tool>` Conductor action, also
-- under `service` delegation (plan gap L14). Existing rows stay open.
--
-- `plugin_mcp_grants.tools`: the tools the plugin may call. NULL is the
-- pre-0141 server-wide grant, kept for installed plugins on open servers and
-- refused on a `plugin_only` server. A tool outside the list is refused at
-- call time (fail closed). An empty list is not a grant, hence the CHECK.
--
-- Idempotent: the schema CI gate applies every file twice.

ALTER TABLE mcp_servers
  ADD COLUMN IF NOT EXISTS catalog_id TEXT;

ALTER TABLE mcp_servers
  ADD COLUMN IF NOT EXISTS plugin_only BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE plugin_mcp_grants
  ADD COLUMN IF NOT EXISTS tools TEXT[];

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'plugin_mcp_grants_tools_not_empty'
      AND conrelid = 'plugin_mcp_grants'::regclass
  ) THEN
    ALTER TABLE plugin_mcp_grants
      ADD CONSTRAINT plugin_mcp_grants_tools_not_empty
      CHECK (tools IS NULL OR cardinality(tools) > 0);
  END IF;
END $$;

-- rollback: ALTER TABLE plugin_mcp_grants DROP CONSTRAINT plugin_mcp_grants_tools_not_empty,
--   DROP COLUMN tools; ALTER TABLE mcp_servers DROP COLUMN plugin_only, DROP COLUMN catalog_id;
