-- ── ADR 0426 — what a user purge does to a plugin's data ─────────────────────
-- A plugin declares its tables with their person keys
-- (`permissions.sql.tables`) and its per-person memory files
-- (`permissions.memory.person_paths`). The kernel writes one row per plugin
-- and target here when the plugin activates (after its migrations, before
-- `activate()`), and the user purge reads it, also after the plugin was
-- uninstalled: no plugin code runs during a purge.
--
--  * `target_kind` 'table': `target` is the unqualified table name,
--    `schema_name` the schema it resolves in (a plugin that owns its database,
--    ADR 0166) or NULL for the shared schema; `declaration` is the `person`
--    block (`"none"` or keys/action/set/free_text).
--  * `target_kind` 'memory_path': `target` is the path template,
--    `declaration` names the identity form of its placeholder.
--
-- The version activated last wins per target. A target a newer version no
-- longer declares keeps its last declaration with `withdrawn_since` set; the
-- purge keeps using it while the table exists. Rows survive the uninstall;
-- only the plugin data purge of ADR 0425 deletes them. `position` keeps the
-- manifest order, which is the statement order of a purge.
--
-- `plugin_id` is the manifest identity string, like the sibling consent
-- tables 0046, 0047 and 0144. Idempotent: the schema CI gate applies every
-- file twice.

CREATE TABLE IF NOT EXISTS plugin_person_data_declarations (
  plugin_id       TEXT        NOT NULL,
  target_kind     TEXT        NOT NULL CHECK (target_kind IN ('table', 'memory_path')),
  target          TEXT        NOT NULL CHECK (length(target) BETWEEN 1 AND 256),
  schema_name     TEXT,
  declaration     JSONB       NOT NULL,
  plugin_version  TEXT        NOT NULL,
  position        INTEGER     NOT NULL DEFAULT 0,
  ledger          TEXT,
  declared_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  withdrawn_since TIMESTAMPTZ,
  PRIMARY KEY (plugin_id, target_kind, target)
);

-- Contested tables: the purge looks a table up across plugins.
CREATE INDEX IF NOT EXISTS plugin_person_data_declarations_target_idx
  ON plugin_person_data_declarations (target_kind, target);

-- rollback: DROP TABLE plugin_person_data_declarations;
