# Plugin platform — rules (database, HTTP routes, network, trust model)

<!-- Part 3 of the plugin-platform spec; see plugin-platform.md for the list of parts. -->

**Code:** `kernel/src/platform/pluginSqlGrants.ts`, `…/pluginMigrations.ts`, `…/pluginHandoffPlan.ts`,
`kernel/src/plugins/pluginSqlBoot.ts`, `kernel/src/platform/pluginRouteRegistry.ts`,
`…/publicPathGrants.ts`, `…/publicPathMount.ts`, `kernel/src/channels/routeRegistry.ts`,
`kernel/src/channels/channelRouteTransition.ts`, `kernel/src/channels/scopedCoreApi.ts`,
`kernel/src/platform/httpAccessor.ts`, `…/tlsTrustDispatcher.ts`, `…/pluginTlsTrust.ts`,
`kernel/src/routes/runtimeGrants.ts`, `kernel/src/platform/systemFunctionTools.ts`
**Decisions:** [ADR-0050](../adr/0050-plugin-database-access-declared-granted-and-kernel-run-migrations.md)
plugin database access, [ADR-0052](../adr/0052-plugin-routes-auth-modes-and-public-path-grants.md) plugin HTTP
routes, [ADR-0411](../adr/0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md) plugins run in
the kernel process

## Database access

<a id="plg-41"></a>**PLG-41** — A pool-shaped capability (today only `graphPool`) is handed to a plugin
only with all three: `requires: graphPool@^1`, a `permissions.sql` block, and an administrator grant row in
`plugin_sql_grants`; otherwise `SqlPermissionError` with reason `undeclared` (the author's fix) or
`ungranted` (the administrator's). `ctx.sql` exists only with declaration and grant, never as a degraded
accessor. Bundled plugins pass on dated ramps (`LEGACY_SQL_GRANTS_2026_08_20`, and `graphPool` for
`@idaria/fact-check`, `@idaria/orchestrator-extras`, `@idaria/orchestrator`), consulted only for catalog
origin `bundled`. The pool is borrowed (PLG-31). Arbitrary SQL by a granted plugin is the consented
behaviour.
*Source: ADR 0050.*

<a id="plg-42"></a>**PLG-42** — Consent has one route, `GET|PUT /api/v1/admin/runtime/installed/:id/grants`,
for the SQL grant, the public-path grant, TLS trust and access-scope bindings; the ledger name comes from the
manifest and `granted_by` from the session, never the body; a grant takes effect by re-activation
without a restart; one change per plugin at a time (`409 runtime.grants_in_flight`). Without a database
`PUT` answers 503 (`runtime.sql_grants_unavailable`, `runtime.public_paths_unavailable`) and nothing can
be granted; `GET` answers with the view. The ledger name is the only plugin string that reaches SQL as
an identifier: `^[a-z][a-z0-9_]{2,62}$`, inside `plg_<folded plugin id>_…`, unique in the grant table.
A `PUT` (and its alias `PUT /installed/:id/public-paths`) writes every consent row it names (public paths,
SQL, kernel capabilities, MCP tool lists, direct messages, access-scope bindings) with its
`plugin.grants_change` and `access_scope.*` rows in one transaction ([AUT-114](auth-api.md#aut-114)): a failed
write, re-read or audit row answers `500 runtime.update_failed` (a taken ledger `409
runtime.ledger_already_owned`) and nothing changed. TLS trust lives in the registry file: written before the
transaction and put back when it or the registry write itself fails (a failed restore is logged; an entry installed
again meanwhile, read from `installed_at`, is left alone). Until the commit an activation applies the
trust from before the write: no plugin runs with uncommitted trust. After the commit, in order: the public-path
routing registry takes the committed set, the MCP reach policy is refreshed ([PLG-198](#plg-198)), a revoked
`kernel:sandbox` tears the plugin's sandbox down, then the grant views refresh and the plugin re-activates; none of
them runs for a rolled-back change. A transaction that rolled back leaves the routing registry untouched; it is
re-read from the table (a failed read, or a transaction that may still commit, closes every prefix) only after a
failed write without a transaction or an unknown commit outcome.
*Source: ADR 0050; ADR 0052; ADR 0482.*
Tested by: `test/runtimeGrantsRoute.test.ts` › a failing audit write answers 500 and leaves every grant, the routing registry and the plugin as they were · a commit whose outcome is unknown re-reads the routing registry from the table · a ledger owned by another plugin rolls back the paths written in the same request · the routing registry learns the committed set only after the commit
Tested by: `test/runtimeGrantsTlsTrust.test.ts` › ADR 0482 — a failing audit write answers 500 and takes the trust it wrote back out of the registry · an activation during an open consent change does not get the uncommitted trust · an HTTP client built during an open consent change trusts only the CA on record · takes the trust back out when the registry file cannot be written · a failed change does not put its earlier trust onto a plugin that was installed again meanwhile

<a id="plg-198"></a>**PLG-198** — An MCP tool-list change that committed while the reach-policy refresh after it
failed stays committed and is not answered as an error. The kernel drops that plugin's tool lists from the policy in
memory, so a server reserved for plugins refuses the plugin (a revoked tool included) until a refresh
publishes them again, retried after 1, 2, 5, 15, then every 30 s. Until then the grants view
carries `mcp_policy_pending: true`. A refresh that a newer one took over counts as published only once a refresh
started after the write has published. A write outside a transaction throws the refresh error, with the same closing and retry. After an unknown commit outcome the lists stay closed across every refresh until the
transaction has ended.
*Source: ADR 0418; ADR 0482.*
Tested by: `test/mcpPluginOnlyReach.test.ts` › a refresh that fails after the commit closes the plugin's tool lists, reports it and retries · a failed refresh after a grant keeps the tool closed until the retry publishes it
Tested by: `test/runtimeGrantsRoute.test.ts` › the view reports an MCP grant change the reach policy has not taken up · an MCP change with an unknown commit outcome reconciles the reach policy
Tested by: `test/mcpPluginOnlyReach.test.ts` › a revocation with an unknown commit outcome is reconciled from the table or closed · a revocation that commits after the reconcile asked stays closed across every refresh

<a id="plg-196"></a>**PLG-196** — Consent does not outlive the installation. `DELETE /api/v1/admin/install/installed/:id`
first removes, in one transaction ([AUT-114](auth-api.md#aut-114)), the plugin's `agent_plugins` rows, its public-path,
SQL, kernel-capability and direct-message grants, its access-scope bindings with the kernel's `access_scope.revoke`
row, and writes a `plugin.uninstall` row with `after.phase: "grants_removed"`, `completed: false`; a failure answers
`500 install.write_failed` and the plugin stays installed, running and granted. The `agent_plugins` delete runs on
the transaction's own connection while the agent runtime's store is unpublished. Only after the commit is the plugin stopped, its vault namespace purged, its sandbox
torn down, its templates unregistered and its registry entry removed (failures before the last are logged). A
registry entry that cannot be removed answers `500 install.registry_write_failed`: the plugin is stopped and
ungranted but still installed, and repeating the `DELETE` finishes the uninstall. A second `plugin.uninstall` row
(best effort) carries the outcome: `phase: "completed"`, `completed: true`, or `phase: "registry_entry_kept"`,
`completed: false`. Uninstall and a
consent change of the same plugin exclude each other: `409 install.consent_in_flight` for the uninstall,
`409 runtime.uninstalling` for the consent. The kept-data
record (ADR 0446) runs before the step and refuses the uninstall when it fails. `POST /install/jobs/:id/configure`
drops the kernel-capability grants, access-scope bindings (with their `access_scope.revoke` row) and the
direct-message grant an earlier installation left in one transaction before the sandbox, vault or registry is
touched; a failure fails the job with `install.write_failed`. Without a database the same deletes run one by one,
best effort. The `plugin.install` row records the activation outcome in the registry file and stays best effort.
*Source: ADR 0050; ADR 0482.*
Tested by: `test/installService.test.ts` › uninstall: a failing audit row leaves the grants, the bindings and the plugin as they were · uninstall: the caller's row is written in the step, before the plugin is stopped · configure: a failing clean-up audit row fails the install before the vault and the registry are written
Tested by: `test/installService.test.ts` › uninstall: a registry entry that cannot be removed leaves the plugin installed, says so in the trail, and a second uninstall finishes · uninstall: the row written with the purge names that phase, and completion is a row of its own · uninstall: the bindings are deleted on the step's client while the agent runtime store is unpublished · uninstall: a binding delete that fails while the agent runtime store is unpublished refuses the uninstall
Tested by: `test/installedRegistry.test.ts` › a removal whose file write fails keeps the entry, so it can be tried again
Tested by: `test/installService.test.ts` › refuses an uninstall while a consent change of the plugin is applied, and a consent sees the uninstall
Tested by: `test/runtimeGrantsRoute.test.ts` › answers 409 runtime.uninstalling and writes nothing

<a id="plg-197"></a>**PLG-197** — A `POST`, `PATCH` or `DELETE` on `/api/v1/admin/plugin-sources`
([PLG-2](plugin-platform.md#plg-2)) writes the source list and its `plugin_source.*` audit row in one transaction
([AUT-114](auth-api.md#aut-114)); a failed audit row answers 500 and the list is as it was. A first or replacement
token goes to the vault before the step under a key of its own, which the step publishes in the list; the token in
use is never overwritten. After a failed step the new token is deleted only when the list read back does not name
it; it stays when the list cannot be read or the commit outcome is unknown. A replaced or dropped token leaves the vault after the commit. Changes,
with their vault clean-up, and the token read for the live client run one at a time (per kernel process), so a
failed change never puts an old token back over a later one and the client never holds a refused token. The live
client is reloaded after the commit. Without a database the list write and the audit row run one after the other.
*Source: ADR 0051; ADR 0482.*
Tested by: `test/pluginSourceConfig.test.ts` › ADR 0482: a failing audit write answers 500 and leaves the list, the token and the client as they were · a failed token change does not put the old token back over a later, successful one · the clean-up of a removal does not delete the token of a source added again under its name · the list for the live client waits for an open token change and never carries a refused token · a vault write that holds the new token and then fails leaves the old token for the live client · a failed token change whose vault clean-up also fails leaves the old token stored for the next start · a token change whose step fails after its commit went through keeps the token the list names · a creation that committed unanswered keeps its token · a creation with an unknown commit outcome keeps its token · a rolled-back creation drops its token, unless the list is unreadable

<a id="plg-43"></a>**PLG-43** — The kernel runs a plugin's migrations before `activate()`: the whole batch
in one transaction under a namespace lock and then `pg_advisory_xact_lock` in namespace 4420 (kernel
migrators 4410), `lock_timeout` 2 s, `statement_timeout` 30 s per statement, 60 s per call, checksums in
the ledger (drift on an applied file refuses unless `allowChecksumDrift`); only transaction-scoped
advisory locks. "The tables exist" is an invariant `activate()` may rely on. A plugin taking over files a
kernel ledger applied names a JSON plan in `permissions.sql.handoff` (at most 128 KB, validated before
plugin code runs); a file is seeded as applied only when its witness query finds the object in the live
catalog; the donor ledger only corroborates and keeps its rows; a file without a witness is applied. The
kernel applies its own schema at boot from `DATABASE_URL` on a short-lived pool of its own, before any
plugin activates, retrying lock contention and an unreachable database.
*Source: ADR 0050.*

<a id="plg-44"></a>**PLG-44** — Accepted: a granted plugin holds the shared pool; a bundled one can read and write
kernel tables, while a plugin that is not bundled gets the SQL table guard, which refuses kernel-table names in its
statements ([PLG-31](plugin-platform-services.md#plg-31)); only blueprint plugins are confined to a schema; this is a rule for the connection the
kernel hands out, not a boundary; a slow migration blocks that plugin's activation on the boot path.
*Source: ADR 0050; ADR 0255.*

## HTTP routes

<a id="plg-45"></a>**PLG-45** — `ctx.routes.register` takes one of four auth modes, fixed at
registration: `session` (default; the kernel composes the same session evaluation as the `/api` gate,
`createSessionGate`, without public-path short-circuit, into the route's own stack, on every prefix
including `/p/…`), `public` (no kernel auth), `custom` (as `public`; the plugin asserts it
authenticates every request), `teams-sso` (reach as `public`; the kernel's Teams SSO gate, no session
fallback). There is no `none`. `public`, `custom`, `teams-sso` and `body: 'raw'` register only beneath a
prefix the plugin declared in `permissions.public_paths`; a violation throws and fails the activation,
never downgraded. A registration without the needed session handler or SSO gate throws. Stack per
route, bound once: disposed guard → auth → caller and scope ([PLG-95](plugin-platform-scopes.md#plg-95))
→ body parser → router; a deactivated plugin's prefix answers 404, not 401. A plugin admin router may
also verify the session itself through `ctx.adminSession` and fail closed with 503 where the host does
not publish it.
*Source: ADR 0052; ADR 0105.*

<a id="plg-46"></a>**PLG-46** — A public prefix passes three gates. Declaration: slash-separated
unreserved characters only (`[A-Za-z0-9._~-]`), no wildcard, query, percent-encoding or dot segment, at
least two segments, ≤256 characters, ≤16 entries (ingest rejects excess with `422
package.public_paths_too_many`; the catalog logs and drops entries beyond 16); under
`/api/plugins/` or a prefix the plugin itself registers; never overlapping a kernel-reserved root
(`/api/auth`, `/api/chat`, `/api/hooks`, `/api/messages`, `/api/public`, `/api/v1/admin`,
`/api/v1/auth`, `/api/v1/install`, `/api/v1/memory`, `/api/v1/operator`, `/api/v1/setup`) or a static
public path. Ingest rejects reserved overlaps before storage with `422 package.public_path_reserved`,
naming the path and root. Ownership: claimed exclusively at activation, first wins, an overlapping second plugin fails
to activate, a failed claim rolls back. Consent: a row in `plugin_public_path_grants`; a declared,
ungranted prefix is reserved but not served.
*Source: ADR 0052; ADR 0063.*

<a id="plg-47"></a>**PLG-47** — `createPublicPathMount` sits before the blanket `/api` gate and
terminates: a request under a granted prefix goes to the owning router; unhandled, or without a live
router, it ends 404 and never reaches the authenticated stack; anything unknown continues into the normal
gate. Only GET, HEAD, POST, PUT, PATCH, DELETE and OPTIONS pass. `public`/`custom` entries are reachable
only through this mount; revoking the grant stops them. Raw bodies are parsed before the global JSON
parser, for the longest live prefix if it is registered `raw`, limit 512 KB (`PLUGIN_RAW_BODY_LIMIT`;
a route may set `bodyLimit`), at least two segments. The static public-path list is a kernel-owned
literal; plugins never extend it. Accepted: a raw route buffers up to its limit before authentication;
`custom` is an assertion the kernel cannot check; Express cannot remove a router (a deactivated route
stays as a 404 pass-through); a same-origin plugin UI rides the administrator's cookie; a missing grant, a down
store or an inactive plugin all end in 401 or 404.
*Source: ADR 0052; ADR 0105.*

<a id="plg-48"></a>**PLG-48** — A route or router a channel registers through `core.registerRoute`
or `core.registerRouter` runs only with the kernel's record of a verified session: a record a kernel
gate already stated counts; otherwise the mount runs `createSessionGate`; the gate is resolved at
registration (none, registration refused); the rule holds inside and outside `/api`; without a session
the answer is 401. A request on a path of the kernel's closed list reaches the route without a session
only when both `req.originalUrl` and `req.baseUrl + req.path` are on it. A closed, kernel-owned
transition list (`channelRouteTransition.ts`) matches registrations, not URLs (plugin id, kind, exact
path or prefix, `GET`/`HEAD`), names the release that moves each entry, only shrinks and is pinned by a
test: today `@idaria/channel-teams` router `/attachments` and `@idaria/ui-channel` route
`/idaria-ui/info`. Each channel gets a `CoreApi` bound to its plugin id; a call stating another id is
refused and logged `[security-audit]`. Everything else a channel serves without a session goes through
`ctx.routes`. Order per mount: active flag (503 `channel.inactive`, naming no channel) → caller cleared →
listed path, a stated session or the session check → handler. `registerRoute` and `registerRouter`
are `@deprecated` since `channel-sdk` 0.5.1 and leave with `channel-sdk` 1.0.0. Accepted: the transition
list is ungranted surface until empty; a route on a kernel public path still authenticates itself; an
older kernel does not apply the rule; a broad channel router now answers 401 where it passed requests on.
*Source: ADR 0452 items 1–6.*

## Outbound network

<a id="plg-49"></a>**PLG-49** — The administrator may add certificates for one host of one installed plugin; an
`https` request of that plugin to that host is verified against Node's default store plus those
certificates, with verification and the name check always on (`rejectUnauthorized: true` on the
dispatcher; no skip setting), on every port of the host. An entry is one exact host name or IP (no
wildcard, port, scheme or path) and applies only while the plugin names the host
(`permissions.network.outbound` with resolved `$config.*` hosts, or administrator `host_list` in `allowlist`
mode; `public-web` names nothing; else `400 runtime.tls_trust_host_not_allowed`); an entry whose host is
no longer named stays stored, unapplied, and shows so. The extra certificates serve only connections to
that host; a redirect elsewhere uses the default store. Allow-list, host prohibition, model-endpoint block,
budget and the `public-web` connect-time check still apply.
*Source: ADR 0395.*

<a id="plg-50"></a>**PLG-50** — TLS trust is set as `tls_trust: [{ host, ca_pem }]`, the complete set, on
`PUT /api/v1/admin/runtime/installed/:id/grants`; an absent key leaves it alone; one consent change per plugin runs at
a time (a concurrent one is `409 runtime.grants_in_flight`). The view shows each host's certificates (subject, issuer, SHA-256 fingerprint,
validity), who set it and when, whether it applies, and the hosts the plugin names. A change
re-activates the plugin and writes one `plugin.grants_change` audit row with hosts and fingerprints;
uninstall lists the trust that leaves; every activation logs a `[security-audit]` line per entry. Values
are reduced to `CERTIFICATE` blocks; another PEM block or an unclosed one refuses; errors never quote the
value. At most 8 hosts per plugin, 4 certificates and 32,768 characters per host; expired certificates
are refused (`400 runtime.invalid_tls_trust`, reasons `invalid_host`, `invalid_pem`,
`not_a_certificate`, `too_many_certificates`, `expired`). Stored as `http_tls_trust` on the registry
entry, beside `config` and unreachable through it; it leaves with the entry. Where a plugin cannot
restart in place the view says `restart_pending`. `ctx.net` is not covered.
*Source: ADR 0395.*

<a id="plg-51"></a>**PLG-51** — A plugin declares `permissions.network.rate_limit_per_minute` (positive
integer, capped at 600); without a usable declaration its `ctx.http` budget is 60 requests per minute;
neither the plugin at run time nor an administrator can raise it; a Builder-generated plugin keeps 60. The
manifest summary always shows the effective budget as `network_rate_limit_per_minute` (60 included). Accepted by the owner: whoever holds an added CA's key can impersonate that host to that plugin;
requests to a trusted host use undici's `fetch` (its `Response` class; a global `FormData` is serialised
by the kernel); before Node 22.15 `NODE_EXTRA_CA_CERTS` does not count for such a host; the registry file
can be edited without audit; a higher budget loads the hosts more.
*Source: ADR 0395.*

## Trust model and tool registration

<a id="plg-52"></a>**PLG-52** — Every plugin's server half runs in the kernel's Node process through
dynamic `import()` (tool and channel plugins, Builder previews, migrations); no worker, child process or
isolate. A plugin is trusted code with the kernel's privileges, whatever its arrival path; for
model-written code the administrator's approval is that decision. A plugin can reach the process environment,
the vault master key, decrypted secrets in memory, the database with the kernel's connection string, the
data directory and other plugins' objects. The in-process controls (facades, bounded services, grants,
the database grant, the `ctx.http` allow-list, the egress guard for installed packages, SHA-256 and host
pins) stop mistakes of honest code, not a malicious plugin; a record that adds such a control says it is
not isolation. Before a plugin from a publisher other than byte5 can be installed from the default
source, a new decision revisits this one, at the latest on 2027-06-07. Accepted by the owner: one
malicious or compromised plugin, bundled dependency, publish token, source or ZIP is a full compromise
of the instance; a plugin fault is a kernel fault, with no per-plugin resource limits.
*Source: ADR 0411.*

<a id="plg-53"></a>**PLG-53** — `ToolRegistrationOptions.sideEffects?: 'read' | 'write' | 'none'` is set
at activation and forwarded onto the native tool entry; a declared effect at run time is not visible in
a manifest review. A system function brings no model-facing tools: when infrastructure needs one, a
capability plugin ships it and is granted per agent, and the system function offers the work as a service
it requires (for the canvas: `@idaria/canvas-publish`, requiring `canvasPublish@1` from
`@idaria/ui-orchestrator`). The kernel logs a system function's tool registration once per plugin and tool,
reading the kind from the catalogue, and does not refuse it until the next plugin-api major; the bundled
memory providers' handler for `memory` stays. The native registry throws on a duplicate tool name.
`ChatAgent.offeredToolNames()` of `agentEnvelope@1` shows a missing grant. No migration writes grants for
the split. Before it composes a new view the canvas helper (`@idaria/ui-orchestrator`) asks `offeredToolNames()`;
when the set holds no canvas-output tool (neither `canvas_publish_rows` nor a tool another plugin declares with
`canvas_output`), no skeleton is composed: the turn runs as a plain chat answer and the canvas says the agent needs
`@idaria/canvas-publish` installed and granted; deterministic actions, recipe refreshes and in-place turns on an
existing view keep working (a refresh without a model-free recipe ends in a recoverable `surface_error`); an agent
that cannot name its tools is not gated. Any plugin requiring `canvasPublish@1` can have a dataset's real rows
resolved into a canvas sentinel in a turn; restricting `privacyRedact` means restricting it too. Accepted: updating
the helper to 0.7.0 without installing `@idaria/canvas-publish` leaves canvas views unfilled, shown as a hint.
*Source: ADR 0299; ADR 0413 items 1–7.*

## Egress guard and `ctx.http` redirects

<a id="plg-155"></a>**PLG-155** — The egress guard (`pluginEgressGuard.ts`) patches the global `fetch` and
`node:http(s)` `request`/`get` and attributes a request by the call stack: the innermost frame that is neither
Node's nor a kernel dependency; a frame in an installed package's directory (its code or its own `node_modules`)
makes it that plugin's, kernel code acting for a plugin (`ctx.http`, `ctx.llm`, kernel services) stays the
kernel's. A `node:http(s)` request whose options object carries `socketPath` (no URL argument) has no host and is
neither attributed nor checked; with a URL argument the URL's host is checked. A refusal
is `PluginEgressRefusedError`, counted per plugin, host and reason and listed at `GET /api/v1/admin/model-gateway`;
past 1,000 such keys a new one is still refused but neither counted nor listed. A fault of the guard itself lets
the request through. A plugin `fetch` that would follow redirects is followed by the guard hop by hop with `ctx.http`'s helper, every hop checked first; a caller's
own `redirect: 'manual'` or `'error'` stands; `node:http(s)` follows none.
*Source: ADR 0017.*
Tested by: `test/pluginEgressGuard.test.ts`, `test/pluginEgressGuardRedirect.test.ts`

## Services for system functions and channels

<a id="plg-160"></a>**PLG-160** — `routinesIntegration@1` is minted per calling plugin
(`scopedRoutinesIntegration.ts`): `captureRoutineTurn`, `beginRoutineTurn`, `publishProactiveSend`,
`updateRoutineChatRef` and `handleRoutineAction` run only for a channel plugin that holds the routine's channel;
`web` and `http` are nobody's. A refusal is `RoutineChannelRefusedError` (`routines.channel_not_held`) with a
`[security-audit]` line. A holding channel plugin still states `canTargetOthers` itself.
*Source: ADR 0409; ADR 0302.*
Tested by: `test/scopedRoutinesIntegration.test.ts`

<a id="plg-161"></a>**PLG-161** — The kernel calls its own services as `@idaria/core` (`KERNEL_CALLER_PLUGIN_ID`);
a manifest with that id is rejected, and the Builder linter refuses it and every bundled id as a draft id (an
installed plugin's id stays editable). A Builder preview asks per-caller services as
`builder-preview:<draft id>` (`previewServiceCaller`), never under the draft's plugin id.
*Source: ADR 0446.*
Tested by: `test/kernelCallerIdReserved.test.ts`, `test/builder/manifestLinter.test.ts`

## Tool names and tool results

<a id="plg-163"></a>**PLG-163** — `ctx.tools.invoke('memory', …)` never reaches the registry handler. Without
`permissions.memory` (non-empty `reads`/`writes`) it is `ToolInvokePermissionError`; with no memory store it throws
unavailable; otherwise the kernel's `MemoryToolHandler` runs over `createPluginMemoryToolStore`, where `/memories`
is `/memories/private/<agentSlug>/plugins/<pluginId>/` (slug per call, `default` outside a turn; the same scope
as `ctx.memory`). Paths outside `/memories`, `..` and NUL are refused before any store call, store entries outside
the scope throw; `/memories/agents/<pluginId>/` is a read-only fallback for slug `default` only. Stores treat the
scope literally (`PostgresMemoryStore` escapes `%`, `_`, `\` in `LIKE`). A new native tool bound to shared state is
routed or denied the same way before it is registered.
*Source: ADR 0393.*
Tested by: `test/pluginContextToolsInvokeMemory.test.ts`

<a id="plg-164"></a>**PLG-164** — A native tool handler returns text or a `NativeToolResult` `{ output,
limitSignal?, postcondition?, structured? }`; a `postcondition` reaches the run trace of both tool loops and the
fact check; callers other than the model loop read `nativeToolResultText` (Conductor action steps also `structured`). Any other value is refused on both model-loop
dispatch paths (`nativeToolDispatchText`: a fixed notice, never passed on); `nativeToolResultText` (e.g.
`ctx.tools.invoke`) returns its JSON text (`''` where `JSON.stringify` yields `undefined`, e.g. `undefined`, a symbol, a function; a BigInt or cycle throws). On the CLI path
(`ToolDispatchService`) a `postcondition` reaches neither the run trace nor a fact check ([TRN-5](turn-pipeline.md#trn-5)).
*Source: ADR 0014; ADR 0065.*
Tested by: `test/nativeToolResult.test.ts`
