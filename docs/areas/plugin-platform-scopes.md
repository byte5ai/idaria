# Plugin platform — rules (MCP dependencies, caller-bound services, access scopes)

<!-- Part 7 of the plugin-platform spec; see plugin-platform.md for the list of parts. -->

**Code:** `kernel/src/plugins/mcpDependencies.ts`, `…/pluginMcpToolGrants.ts`,
`kernel/src/platform/callerBoundServicesWiring.ts`, `…/tigrisStoreFacade.ts`, `…/kernelCatalogFacades.ts`,
`…/pluginKindGate.ts`, `kernel/src/channels/channelDirectoryFacade.ts`,
`kernel/src/conductor/awaitResolverV2.ts`, `kernel/src/accessScopes`,
`kernel/src/routes/runtimeGrantsAccessScopes.ts`, `…/harness-agent-runtime/src/toolAccessScope.ts`,
`kernel/packages/plugin-api/src/accessScopes.ts`
**Decisions:** [ADR-0418](../adr/0418-remote-mcp-servers-come-from-a-curated-hub-catalog-and-a-plugin-is-granted-named-tools.md) remote MCP servers from
a curated catalog, [ADR-0424](../adr/0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md)
access scopes

## A plugin's MCP reach

<a id="plg-88"></a>**PLG-88** — A plugin declares the curated MCP services it needs as `mcp_dependencies:
[{ catalog_id, tools: [...] }]` (requires `permissions.mcp`; at most 16 entries, 128 tools each,
`catalog_id` `^[a-z0-9][a-z0-9._-]{0,63}$`, unique ids, non-empty unique tool lists); a block the loader
cannot read in full rejects the manifest. A plugin's MCP grant carries a tool list
(`plugin_mcp_grants.tools`, an empty list is no grant); `ctx.mcp` lists and calls only those tools and
refuses another before sending anything. A granted tool must be one the server was found to offer (`400
runtime.mcp_tool_unknown`). On a `plugin_only` server the declaration is mandatory: only tools listed for
its catalog entry may be granted (`400 runtime.mcp_dependency_required`, `runtime.mcp_tool_not_declared`;
without `permissions.mcp` `runtime.mcp_not_declared`) and a server-wide grant is refused at grant and at
call time; consent never exceeds the declaration. A server-wide grant (no list) on an ordinary server keeps
meaning every tool, and the consent surface does not silently remove one (`409
runtime.mcp_grant_server_wide`). An agent or workflow reaches a `plugin_only` server only through the
plugin's code and granted tools.
*Source: ADR 0418.*

<a id="plg-89"></a>**PLG-89** — The grants view shows declared dependencies and granted tools per server;
`missing[]` names each declared, ungranted tool (`kind: 'mcp_tools'`). A missing tool grant does not fail
the activation; the tool is refused when used. Each change writes `plugin.grants_change` with the lists
before and after. On ingest, before the swap, a tool stays granted only when both the old and the new
version declare it, and a grant left empty is deleted (a failed write is `package.grant_cleanup_failed`).
`SetupFieldType` `mcp_server` (optional `catalog_id`) holds the id of a connected server, checked on save
and at install (the server exists and its catalog id matches; `400 runtime.setup_field_invalid`); it
grants nothing. An activation that fails while only kernel capabilities or MCP tools are missing is
`installed_activation_failed`, not `installed_missing_permissions`. Accepted: tool list and `plugin_only` are in-process
checks; a tool the vendor adds counts as writing and cannot be granted on a `plugin_only` server until a
plugin version declares it; the grant has two shapes.
*Source: ADR 0418.*

## Services bound to the caller

<a id="plg-90"></a>**PLG-90** — A kernel service a plugin outside the image may resolve has an SDK contract
and reaches the plugin as a facade with exactly that contract, minted per calling plugin
(`perCallerService`): whatever a member acts on belongs to that caller, and the kernel names the owner
from `ServiceCaller` and its own records (key space, channel types held, entries registered); an argument
selects within what the caller owns, never widens it. Reading the whole is a read-only contract answering
copies; contributions are written through surfaces that bind the caller (`ctx.uiRoutes`, manifest). A
service acting on what only one kind of plugin can state is resolved only by that catalogue kind; a
bundled module passes whatever its kind (the same gate guards the `turnContext` bridge). Outside what the
caller owns a read answers as for something nonexistent and a write throws `PluginServiceRefusedError`
(except where the contract has an outcome, or where removing nothing is the answer), logged
`[security-audit]`. The kernel's own reads keep the kernel object; a bundled module gets the same facade
unless a record names it (only the agent runtime for `tigrisStore`). Each such service is covered by
`pluginServiceFacades.test.ts` with one refusal case per member. Services bind to the plugin id, not the
activation ([PLG-63](plugin-platform-tools.md#plg-63)).
*Source: ADR 0446 rules 1–7.*

<a id="plg-91"></a>**PLG-91** — `tigrisStore@1` (`exists`, `put`, `getStream`, `delete` where available,
read-only `keyPrefix`): every plugin has one key space `plugins/<encoded plugin id>/`, never a prefix of
another or of a kernel root (`plugins/`, `web-chat/`, `documents/`, `default/`). Keys stay complete; the
facade serves only keys in the caller's space (refusing empty, `.`, `..`, backslash and control
segments); outside, `exists` is `false`, `getStream` fails as missing, `put` and `delete` are refused.
`@idaria/channel-teams` has the space of its attachment prefix plus `/` (setup field
`teams_attachment_key_prefix`, else `TEAMS_ATTACHMENT_KEY_PREFIX`, default `teams-attachments`, read from
configuration; an overlapping prefix is no key space); plugin-data deletion reads the prefix from the same
source. Files of other producers are read only through `turnUploads@1` and signed links of generated
files. The bundled agent runtime keeps the store without a key space to read bound attachments for the
kernel. Accepted: a plugin's key layout is the kernel's.
*Source: ADR 0446.*

<a id="plg-92"></a>**PLG-92** — `conductorAwaitResolver@2` (channel plugins only; `@1` is no longer
registered and reads `undefined`; the name stays the kernel's): the facade answers only for an await whose
channel type the caller holds (others, kernel types `http`, `web`, `timer`, and ids over 128 characters or
unreadable read as `already_resolved`) and only while the plugin holds a live activation. The plugin
states the responder as a `ChannelUserRef` of its own channel; the kernel reads `kind` and `id` and
resolves the person (administrator link first, then the directory person); unresolvable, a disabled account or
a deprovisioned person is `not_a_holder`; holder check, quorum and outcomes are unchanged.
`channelDirectoryRegistry@1` (channel-sdk; channel plugins only): `register` takes a directory only for a
channel type the caller holds (a type nobody holds is claimed; kernel types never; `api` only for the
public API channel; a refused call claims nothing), `originPluginId` is the caller's; `unregister` removes
only the caller's entry; entries drop on deactivation; the aggregate is kernel-only. `uiRouteCatalog@1`
(`list()`, frozen copies) and `canvasOutputRegistry@1` (`has`, from manifests' `canvas_output: true`) are
read-only. These came as minor SDK bumps; `ConductorAwaitResolver` stays exported, deprecated. Accepted: an
in-chat answer needs a person the kernel can resolve; which person of its channel answered is the channel
plugin's statement; until `@idaria/channel-teams` is updated with the kernel it has no in-chat approval (the card
answers that the Conductor is unavailable) and approval is given in the administration.
*Source: ADR 0446.*

## Access scopes

<a id="plg-93"></a>**PLG-93** — `permissions.access_scopes` is a list of `{ id, label, reason }`: `id`
`^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$`, at most 64 characters; `label` (at most 80) and `reason` (at most
400) are a locale map (at most 32 locales) or a bare string read as English; at most 16 entries; duplicates
and extras rejected. `parseAccessScopesDeclaration` is the one reader; an invalid entry is left out with a
warning, never repaired, and a route or tool naming a scope the kernel did not read fails to register. The
kernel names a scope `<plugin id>:<id>`; a plugin cannot declare, ask for or check another plugin's scope.
*Source: ADR 0424 point 1.*

<a id="plg-94"></a>**PLG-94** — The administrator binds scopes to people and groups on `GET|PUT
/api/v1/admin/runtime/installed/:id/grants`, revision-checked (a PUT without `expected_revision` applies
unchecked); `access_scopes` in a PUT is the complete set; the binder comes from the session. An undeclared
scope cannot be bound (`400 runtime.access_scope_not_declared`); a binding whose scope a later version
drops is orphaned and grants nothing. A binding names a person or a group (`user:` or `group:`; at most 500
per scope, each at most 320 characters), never an API key (`user:custom:key:` refused) or an agent (`400
runtime.invalid_access_scope_principal`). Without a database the view says `access_scopes_unavailable` and
PUT answers `503 runtime.access_scopes_unavailable`. Who holds a scope, administrators and audit rows are in
the auth spec.
*Source: ADR 0424 point 2.*

<a id="plg-95"></a>**PLG-95** — `ctx.routes.register(prefix, router, { auth, scope })`: stack disposed
guard → auth → scope → body parser → router. `scope` only with `session` or `teams-sso`; registration
throws with `public` or `custom`, for an undeclared scope, with `body: 'raw'`, and for a scoped prefix
beneath an earlier differently scoped one; a scoped route registered before the check is wired answers
`503 access.unavailable`. On every plugin route the kernel first removes `req.idariaCaller`; on `session`
and `teams-sso` routes it then states the caller (`RouteCaller`: `kind`, `principal`, `administrator`,
this plugin's held scopes with how) as a frozen, non-writable, non-configurable property backed by a
private record. Finer checks use `requireRouteScope(req, id)`, `routeScopeGuard(id)` (both refuse
without a stated caller, `no_caller`; the guard passes any other failure to `next` as an `Error`) or `ctx.accessScopes.routeCallerHolds`, which re-reads bindings and
recognises the request by the kernel's record, never by reading the property back.
*Source: ADR 0424 points 6–7, 11.*

<a id="plg-96"></a>**PLG-96** — A tool states its scope at registration (`ctx.tools.register(spec, handler,
{ accessScope })`, also `registerHandler`); an undeclared scope throws; there is no per-capability scope in
the manifest. The registry stores only a wrapper and calls the handler from one function that checks the
scope first, so no caller is without the check (pinned structurally by `toolCheckPoint.test.ts`). Whom a
call is for comes from the kernel's record of the running turn or run: in a turn a person's message started
(model loop, fast lane, learned plan, CLI loopback) the chat's readers, all of whom must hold it;
a plugin job, a plugin route, `ctx.tools.invoke` without a recorded start, or work a turn left running is
for nobody and never runs. The kernel asks per call; an unresolvable reader, an unreadable roster, a
partial membership lookup or readers that cannot be enumerated (also with the audience floor off) are
refusals. A refusal reaches the model as a fixed kernel sentence naming no person, group or scope; the
handler is not called. `ctx.accessScopes.turnAudienceHolds(id)` answers `held` (readers or originator,
labelling the turn) or `refused` with a reason. An unattended run is work no person's message started (not
the turn flag of ADR 0242), with kind and originator stated by the kernel at the entry point; a run whose
readers cannot be established is refused, not unattended.
*Source: ADR 0424 points 8–9; ADR 0439.*

<a id="plg-97"></a>**PLG-97** — `ctx.accessScopes` exists only on a kernel enforcing points 6–10, for a
plugin that declares a scope; a plugin registers scoped routes or tools only when it is present. A plugin
using scopes raises `compat.core` to the first kernel publishing `ctx.accessScopes` (plugin-api 1.135.0; the Builder writes
`>=2.0 <3.0`, `ACCESS_SCOPES_MIN_CORE`). Accepted by the owner: a scope protects against callers, not plugin code; the
write-back case rests on the plugin's word; to be decided again when the Hub opens to third parties.
*Source: ADR 0424 point 11.*

<a id="plg-186"></a>**PLG-186** — A key prefix `@idaria/channel-teams` wrote under is recorded in
`plugin_kept_object_key_prefixes` (migration 0150) whenever it may stop being current: at uninstall, on a config
change that replaces or clears `teams_attachment_key_prefix` (the environment's `TEAMS_ATTACHMENT_KEY_PREFIX` when the
field was unset), and at every boot (best effort). A failed record refuses the uninstall or the change; with a
database configured but not reachable the record fails closed. A prefix that names no key space is not recorded.
The plugin-data purge and the user purge delete only object files whose keys a plugin-owned row holds, that lie under
the current prefix or the recorded ones of that plugin, and that no kernel row still references
([PLG-101](plugin-platform-data.md#plg-101)); a file no such row names is not touched; another plugin's prefix never makes a key deletable, and a failed read of the recorded prefixes
fails the plan. A recorded prefix is trimmed and at most 1,024 characters; a failed record answers `503 install.write_failed`.
*Source: ADR 0446; ADR 0425; ADR 0426.*
Tested by: `test/keptObjectKeyPrefixes.test.ts` › the uninstall records the effective prefix, the environment one for an unset field; another plugin records nothing · a config change records the previous prefix when it is replaced or cleared · fails closed without the database it is configured for; without one there is nothing to purge · a prefix recorded for another plugin never makes a key deletable · a failing read of the recorded prefixes fails the plan
