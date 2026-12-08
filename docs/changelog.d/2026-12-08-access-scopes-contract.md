### Added — ADR 0424 and its contract: a plugin declares access scopes, the operator binds them to people and groups (2026-12-08)

A plugin route knew two kinds of caller, a signed-in account and a member of the bot's tenant,
and a tool knew only its agent's grant. Neither could be limited to a part of the organisation.
ADR 0424 records the model and this change lands its types; the kernel's checks follow in their
own pull request.

- **The model:** a plugin declares scopes in `permissions.access_scopes` (`id`, `label`,
  `reason`). The operator binds a scope to people and groups on the plugin's consent surface; a
  group is a Conductor role (product term "group", code name `role`). The kernel checks a scope
  at a route registered with `{ scope }` (`session` and `teams-sso`) and at a tool registered
  with `{ accessScope }`, there for everyone the turn's answer reaches.
- **Administrators hold every scope** (owner decision). Outside a browser session a caller is
  an administrator only by the Entra object id of an active administrator account; an address
  or a linked channel account never makes one. Use that rests on administrator status alone is
  recorded once per account, scope and day (`access_scope.admin_use`).
- **What it narrows today:** Teams tab routes and tool calls in channel conversations. A
  `session` route stays open to every account, because every account is an administrator
  (ADR 0113), until accounts without administrator rights exist. A scoped tool does not run in
  a turn without readers (a schedule outside the web chat, a trigger, a workflow step).
- **Closed until enforced:** this kernel refuses a route or tool registration that names a
  scope (`platform/accessScopeRegistration.ts`) and publishes no `ctx.accessScopes`, so a
  plugin written against the new types is never served unchecked.

`@idaria/plugin-api` goes to 1.123.0 (additive): `accessScopes.ts` (declaration reader,
`RouteCaller`, `requireRouteScope`, `routeScopeGuard`, `AccessScopesAccessor`),
`RouteRegisterOptions.scope`, `ToolRegistrationOptions.accessScope`,
`PluginContext.accessScopes`. No migration, no new environment variable.
