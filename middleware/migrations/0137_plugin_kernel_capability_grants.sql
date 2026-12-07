-- ── ADR-0407 (#2417) — operator grants of kernel capabilities to a plugin ──
-- A plugin may ask in `permissions.kernel_capabilities` to run a kernel
-- capability through `ctx.tools.invoke` when the call runs for no agent (a
-- job, a route). The request grants nothing: only a row here does, written
-- when the operator confirms that exact capability for that exact plugin on
-- the plugin's consent surface (`PUT …/runtime/installed/:id/grants`).
--
-- `plugin_id` is the manifest identity string, like the sibling tables
-- `plugin_public_path_grants` (0046) and `plugin_sql_grants` (0047).
-- `capability` is the grant id of the capability (`kernel:<capability>`,
-- ADR-0366). One row per pair, so a new version that asks for one more
-- capability finds no row for it and stays ungranted until confirmed.
--
-- A row only counts while the installed manifest still declares its
-- capability (the gate reads it per call). A version change keeps rows only
-- for capabilities both versions declare (ingest), activation repeats that
-- clean-up as a best effort, and uninstall and a fresh install drop them all.
--
-- Idempotent: the schema CI gate applies every file twice.

CREATE TABLE IF NOT EXISTS plugin_kernel_capability_grants (
  plugin_id  TEXT        NOT NULL,
  capability TEXT        NOT NULL,
  granted_by TEXT        NOT NULL,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (plugin_id, capability)
);

-- rollback: DROP TABLE plugin_kernel_capability_grants;
