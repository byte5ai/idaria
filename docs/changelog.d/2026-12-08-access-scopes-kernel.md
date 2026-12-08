### Added — the kernel checks access scopes at plugin routes (ADR 0424, part 1) (2026-12-08)

A plugin's declared access scopes now take effect at its routes. Tool scopes and
`ctx.accessScopes` follow in a second kernel change; until then the kernel still refuses a tool
registration that names a scope.

- **Declaration and consent:** the catalogue reads `permissions.access_scopes`
  (`permissions_summary.access_scopes`). The operator binds each scope to people (`user:<e-mail>`,
  `user:<kind>:<id>`) and groups (`role:<key>`, Conductor roles) on the plugin's consent surface
  (`PUT …/runtime/installed/:id/grants` with `access_scopes`, the complete set, revision-checked,
  `granted_by` from the session). The view shows `declared.access_scopes`,
  `granted.access_scopes`, `orphaned_access_scopes` and `access_scopes_unreadable`. Every binding
  change writes `access_scope.grant` or `access_scope.revoke`; a change of bindings alone does
  not re-activate the plugin. Uninstall and a fresh install drop the bindings; an update keeps
  them only for scopes both versions declare.
- **The caller on the request:** every plugin route first clears `req.idariaCaller`; `session`
  and `teams-sso` routes then state it (principal, administrator, the plugin's held scopes), in
  a property that is neither writable nor configurable. A Teams caller is named through the
  directory person behind the token's `oid`, never through the token's sign-in name, and is an
  administrator only by the Entra object id of an active, allow-listed account in the
  instance's sign-in tenant.
- **The check:** a route registered with a declared `scope` refuses a caller without it with
  `403 access.scope_required` after authentication and before the body; the body names no scope.
  `scope` with `public`, `custom` or `body: 'raw'`, and an undeclared scope, fail the
  registration. An `AccessScopeRequiredError` a handler lets escape gets the same answer.
  Administrators hold every scope; their use without a binding is recorded once per account,
  scope and day (`access_scope.admin_use`).
- **One group membership source:** the Conductor's role snapshot answers availability, scope
  group bindings and, newly, the audience floor's roles (its role source was wired empty, so
  rows in `audience_role_grants` and `audience_role_denials` reached nobody; they now apply).
  Each person present is looked up under their routing principal; an incomplete lookup confers
  no membership and closes the floor. The floor reads the snapshot only once it has loaded, so
  a boot does not close every shared room.
- **UI convenience:** `GET /api/v1/ui/navigation` leaves out entries whose plugin route needs a
  scope the caller lacks; `GET /api/v1/auth/me` lists `access_scopes`.

Migration **0144** (`plugin_access_scope_grants`). No new environment variable, no plugin-api
change.
