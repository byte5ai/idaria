-- ── ADR 0446 — object key prefixes a plugin used, kept past its uninstall ────
-- A plugin whose object key space comes from its own setup field
-- (`@idaria/channel-teams`: `teams_attachment_key_prefix`) loses that field
-- with the uninstall. The kernel records the prefix here when it stops being
-- the current one (the plugin is uninstalled, or the field is changed), so
-- the plugin data purge of ADR 0425 and the user purge of ADR 0426 delete
-- the files under the prefix the plugin wrote with, not only under the
-- environment's default.
--
-- One row per plugin and prefix: a plugin installed again with another prefix
-- and uninstalled again keeps both. The plugin data purge deletes the rows of
-- its plugin with the data. A prefix that overlaps a root the kernel writes
-- under names no key at deletion time (ADR 0446); the row does not change
-- that rule.
--
-- `plugin_id` is the manifest identity string, like 0149. Idempotent: the
-- schema CI gate applies every file twice.

CREATE TABLE IF NOT EXISTS plugin_kept_object_key_prefixes (
  plugin_id   TEXT        NOT NULL,
  key_prefix  TEXT        NOT NULL CHECK (length(key_prefix) BETWEEN 1 AND 1024),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (plugin_id, key_prefix)
);

-- rollback: DROP TABLE plugin_kept_object_key_prefixes;
