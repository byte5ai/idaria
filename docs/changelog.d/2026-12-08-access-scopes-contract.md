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
- **What it narrows today:** Teams tab routes, tool calls in channel conversations, and runs
  started by people who are not administrators. A
  `session` route stays open to every account, because every account is an administrator
  (ADR 0113), until accounts without administrator rights exist.
- **An unattended run needs an originator who holds the scope** (owner decision). Work no
  person's message started (a routine, a trigger firing by time, a workflow run, an API key
  call) runs a scoped tool only when the creator of the routine or trigger, the account that
  saved the workflow or the owner of the key holds the scope; without an originator on record
  it does not run. Each such run is recorded first (`access_scope.unattended_use`), and the
  call is refused when the row cannot be written. The originator answers only for the
  destination they fixed when creating it; every other way out of the run is checked.
- **One place for the tool check, and the result keeps its scope** (owner decision). The
  kernel calls the handler of a scoped tool from one function at the registry, so the model's
  tool loop, `ctx.tools.invoke`, the tool servers, workflow steps and helpers are all covered.
  What the tool returned carries the scope as a discretion label (ADR 0019) into every store
  derived from it, and every later egress is checked again: to people, to another agent, and
  every tool call that leaves the kernel in a turn that holds the label. Such a call passes
  only into a tool registered with that same scope or into a system whose declared readership
  holds the scope. Not reached: the channel's own message history, and administrators.
- **Closed until enforced:** this kernel refuses a route or tool registration that names a
  scope (`platform/accessScopeRegistration.ts`) and publishes no `ctx.accessScopes`, so a
  plugin written against the new types is never served unchecked.

`@idaria/plugin-api` goes to 1.126.0 (additive): `accessScopes.ts` (declaration reader,
`RouteCaller`, `requireRouteScope`, `routeScopeGuard`, `AccessScopesAccessor`),
`RouteRegisterOptions.scope`, `ToolRegistrationOptions.accessScope`,
`PluginContext.accessScopes`. No migration, no new environment variable.
