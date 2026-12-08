-- ── ADR 0424 — operator bindings of a plugin's access scopes ──────────────
-- A plugin declares access scopes in `permissions.access_scopes`; the
-- declaration grants nothing. A row here binds one declared scope of one
-- plugin to one person (`user:<e-mail>` or `user:<kind>:<id>`, the form
-- agent availability uses) or one group (`role:<key>`, a Conductor role whose
-- holders the kernel resolves late). Written only from the plugin's consent
-- surface (`PUT …/runtime/installed/:id/grants`), with the session's identity
-- in `granted_by`.
--
-- Not the audience grant tables (0035): their `user:` key is the knowledge
-- graph's cluster id, a second id space, and they have a second write path
-- that knows no declaration. `plugin_id` is the manifest identity string, like
-- the sibling consent tables 0046, 0047 and 0137.
--
-- A row only counts while the installed manifest still declares its scope
-- (read per check). An update keeps rows only for scopes both versions
-- declare, and uninstall drops them all.
--
-- Idempotent: the schema CI gate applies every file twice.

CREATE TABLE IF NOT EXISTS plugin_access_scope_grants (
  plugin_id  TEXT        NOT NULL,
  scope_id   TEXT        NOT NULL,
  principal  TEXT        NOT NULL CHECK (principal ~ '^(user|role):.+'),
  granted_by TEXT        NOT NULL,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (plugin_id, scope_id, principal)
);

-- rollback: DROP TABLE plugin_access_scope_grants;
