# Authentication and secrets — rules (the /api gate, access scopes, CRM writes, other holdings)

<!-- Part 8 of the auth spec; see auth.md for the list of parts and the "Tested by" form. -->

**Code:** `kernel/src/auth/publicPaths.ts`, `kernel/src/routes/adminTokenMount.ts`, `kernel/src/accessScopes`,
`…/plugin-api/src/accessScopes.ts`, `…/harness-agent-runtime/src/{toolAccessScope,turnCallAudience}.ts`,
`kernel/src/issues/adminGithubStore.ts`; CRM writes in `byte5ai/idaria-integration-odoo` (`src/crm/`)
**Decisions:** [ADR-0424](../adr/0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md) access scopes, [ADR-0421](../adr/REDIRECTS.md#0421) CRM writes,
[ADR-0014](../adr/0014-plugins-are-only-the-delivery-form.md) secrets stay in the vault

## The /api gate

<a id="aut-49"></a>**AUT-49** — `app.use('/api', requireAuth, …)` runs for every `/api/*` request, whichever router
answers; routers with their own `requireAuth` are defence in depth. Only the public-path mount (plugin grants,
[PLG-47](plugin-platform-access.md#plg-47)) and the `ADMIN_TOKEN` surface sit before it: `mountAdminTokenSurface`
claims only `/api/admin` requests that present a bearer, audits first, and leaves every other request to the session
gate unchanged; it is not a public-path entry. The exemption list `STATIC_PUBLIC_PATHS` is closed and kernel-owned, each
entry for a route that authenticates itself: `/api/v1/auth/*`, the install OAuth callback and the MCP
OAuth callback (signed single-use `state`), the Bot Framework messaging paths (including the multi-bot Teams spellings),
the CIMD document, the directory connect routes `/api/v1/directory/connect/(go|mcp)/` (Teams SSO), `POST
/api/public/v1/chat` and the public MCP endpoint (API key). `publicPaths()` takes no
configuration; entries from a shared path constant match exactly, never by a prefix that catches siblings; plugins never
extend it; `staticPublicPathsClosedSet.test.ts` pins the array. Every ingest route (source install, package upload,
Builder, profile import, runtime admin) is session-gated. Accepted: a self-authenticating route under `/api` is 401 until
the kernel lists it; paths outside `/api` (`/p/…`, `/diagrams`, `/.well-known/…`) are outside the blanket gate and each mount
states its own.
*Source: ADR 0105; ADR 0301; ADR 0411.*
Tested by: `test/auth/staticPublicPathsClosedSet.test.ts` › 401s {path} with no session · answers 401 rather than 404 — the guard runs before routing · holds exactly one entry per core-owned exemption, and no others · does not exempt plugin routes under /p/ · is what the production accessor returns · takes no configuration that could re-open a path
Tested by: `test/auth/adminTokenSurface.test.ts` › serves a bearer-only request and audits it first · leaves a request without a bearer to the session gate · does not claim other admin prefixes: /api/v1/admin/* still meets the gate · mounts the token surface before the blanket /api session gate
Tested by: `test/builder/builderInstallRoutes.test.ts` › returns 401 when session is missing
Tested by: none for the session gate of the other ingest mounts

## Access scopes: who holds them

<a id="aut-50"></a>**AUT-50** — A scope is held as the capability `scope:<plugin id>:<id>`; no wildcard covers it (no
`scope:*`; `tool:*` does not include it); an API key's scopes and `*` never answer an access scope. A binding names a
person or a group, never an API key or an agent: a group is a Conductor group `group:<key>` resolved through the member
registry that awaits and availability use, from a snapshot at most 30 s old, and a partial or unavailable lookup
confers nothing; a person is named as availability names them, `user:<e-mail>` where a sign-in provider, the directory or
a channel vouches for the address, else `user:<channel user kind>:<id>`. An administrator holds every scope of every
plugin, bound or not (a scope the installed manifest does not declare is held by nobody); a scope nobody is bound to
admits administrators only; the kernel reports `binding` before `administrator`. Administrators, by keys the kernel
holds: a `session` route caller always; a `teams-sso` caller when the token's tenant is the instance's Entra sign-in
tenant, `users` has a row `provider = 'entra'` with `provider_user_id` = the token's `oid`, and that account is active
and passes the allow-list read against the stored address; a person in a chat when the turn is a web chat turn
and the person is its account, or a Teams participant meeting the same three conditions with the tenant from the
activity the Teams channel verified; an unattended run's originator when on record as an account that is active and
passes the allow-list now, or as such a Teams person; the owner of an API key when that account is active, passes the
allow-list and is not a local account. So a local-password account is an administrator in the browser and as
originator of work it set up there, never through its API keys: a key of a local account holds only what its owner
is bound to. Anything else is not an administrator (no Entra sign-in, another tenant, no row, disabled, off the
allow-list, a store that cannot answer) but may hold a scope through a binding; a Teams participant's `oid` is trusted as far as the origin check goes.
*Source: ADR 0424.*
Tested by: `packages/plugin-api/test/accessScopes.test.ts` › round-trips a token, also for a plugin id with a scope and a slash · builds no token for an invalid scope id and reads none from a wildcard
Tested by: `test/accessScopes/routeAccess.test.ts` › refuses a tenant member who is not bound, with a body that names no scope · admits a member of a bound group, and refuses while the group cannot be read · states a frozen caller: the account, an administrator, every declared scope via administrator · reports a binding before administrator status, and records no use for listing · admits an administrator by Entra object id, and records the use · is not an administrator with {no Entra sign-in on the instance | another tenant | a disabled account | an address off the allow-list | a user store that cannot answer}
Tested by: `test/accessScopes/webChatSessionAccount.test.ts` › an administrator account holds an unbound scope in its own web chat, though the cluster id differs · (the web chat reader cases and the per-route session account cases)
Tested by: `test/accessScopes/oneMembershipSource.test.ts` › answers unknown before the first load and for a partial group, member/not_member otherwise · names the sender as routed, others by verified e-mail, else by channel user kind and id
Tested by: `test/accessScopes/consentGrants.test.ts` › refuses an API key, an agent-like id and a malformed principal
Tested by: `test/accessScopes/callAudienceAndAuthority.test.ts` › makes a Teams participant an administrator only with the verified activity tenant · holds for a bound reader and an administrator account, not for others · does not carry a run for an originator whose account is disabled or off the allow-list · applies the allow-list to an account of any provider but local · makes a local account an administrator for work it set up, not for its API key · ignores a tenant stated on a non-Teams origin · takes a Teams tenant only in its GUID form

<a id="aut-51"></a>**AUT-51** — What a scope narrows today: a scoped `session` route admits every account (each is an
administrator); a scoped `teams-sso` route admits administrators and bound people and refuses every other tenant member;
a scoped tool passes in a web chat for its account, in a channel chat only when every person present is bound or
an administrator, in an unattended run only when the originator is (so a routine an account set up in the browser, or a
key of an Entra account, passes today; a key of a local account, and a routine created through it, which keeps the key
as originator, passes only where its owner is bound), never in a workflow step until the run state carries discretion
labels (ADR 0424 §10), and a scoped result later only where every reader of the later answer holds it. A route caller without
the scope gets `403 access.scope_required` (`{ code, message }`, naming no scope or group), also when a handler lets an
`AccessScopeRequiredError` escape. A route caller's principal: `session` → `user:<session e-mail>`; `teams-sso` → the
token's `oid` must name an active directory person of its tenant, principal their mail, else their directory sign-in
name (cached 30 s per tenant and `oid`); no listed, active person or no directory source → no principal, and a token's
sign-in-name claim is never matched; without a principal no binding holds, but administrator status rests on the `oid`
alone. Unattended kind `api_key` (public API channel, public tool server): originator is the key's owning account, by
the account id the key records, never by address; a key without owner has none. `GET /api/v1/ui/navigation` hides
entries whose scope the caller lacks (a throwing check hides too) and `GET /api/v1/auth/me` lists `access_scopes`
(left out when unreadable); both are convenience, the route check is the boundary. `users.role` stays `'admin'`.
Accepted by the owner: every administrator is always included and `admin_use` is a record, not a control; on `session`
routes a scope narrows nothing yet; an unowned key cannot use a scoped tool; without a directory source a scoped
`teams-sso` route admits administrators only; a binding follows the address; one person under two principals needs two
bindings; a newly scoped `teams-sso` page is closed to non-administrators until bound; a removed group member keeps
access for up to 30 s.
*Source: ADR 0424.*
Tested by: `test/accessScopes/routeAccess.test.ts` › a scoped session route admits every account and records the administrator use · admits a member the scope is bound to directly, under the directory mail address · names nobody the directory lists as deprovisioned, so no binding holds · never matches a binding against the token sign-in name: no directory source, no principal
Tested by: `test/accessScopes/toolCheckPoint.test.ts` › refuses when a reader does not hold it, and when readers cannot be established
Tested by: `test/accessScopes/callAudienceAndAuthority.test.ts` › never treats a group chat as one reader, whatever scope it is filed under · names the web account, the 1:1 sender and an API key run · names an API key’s owner by the account id the key records, never by address
Tested by: `test/accessScopes/kernelHeldRecords.test.ts` › does not turn a dispatch caller with an API key into an audience
Tested by: `test/accessScopes/reviewFindings.test.ts` › answers 403 access.scope_required and names no scope · names nobody and no administrator without a session; a non-uuid uid stays out of the actor · leaves access_scopes out of /auth/me when they cannot be read
Tested by: `packages/plugin-api/test/accessScopes.test.ts` › carries a response that names no scope · keeps scope and reason out of what a serializer of own properties sees · answers 403 and does not call the handler without the scope
Tested by: `test/accessScopes/uiSurfaces.test.ts` › leaves out an entry the caller may not see, and one whose check throws · lists every declared scope of installed plugins with how it is held
Tested by: none for `users.role` staying `'admin'`

<a id="aut-52"></a>**AUT-52** — Access-scope audit: `access_scope.grant` and `access_scope.revoke`, one row per changed
binding with plugin, scope and principal, the session's account as actor (the kernel's own clean-up on update or
uninstall writes `revoke` as the kernel); `access_scope.admin_use`, one row per account, scope and UTC day for access
resting on administrator status alone, the surface (`route` | `tool`) in `after`, best-effort and loud, with the
written-today set in memory (a restart may write a second row); a binding-covered use and listing write none;
`access_scope.unattended_use`, one row per run and scope (agent, plugin, scope, tool, run kind and id, originator and
how they hold it), actor `system:access-scope`, written before the tool runs, and no audit store or a failed write
refuses the call. A refusal is one server-log line with plugin, scope, reason and a reference to the caller (routes) or
the audience (tools: `for=readers` or `for=<run>:<ref>`); no tool input or content, and nothing of it in a response;
the tool result is a fixed sentence.
*Source: ADR 0424.*
Tested by: `test/accessScopes/consentGrants.test.ts` › binds people and groups, canonical, with the session as granted_by and one audit row each
Tested by: `test/accessScopes/reviewFindings.test.ts` › records one row with before "unknown" when the prior state could not be read · records what an update or uninstall removed with the kernel as actor · writes once per account, scope and UTC day, again on the next day · tries a failing store a few times a day, not on every use · writes nothing without a store and does not throw
Tested by: `test/accessScopes/routeAccess.test.ts` › reports a binding before administrator status, and records no use for listing
Tested by: `test/accessScopes/toolCheckPoint.test.ts` › runs an unattended run for an originator who holds it, recording one row per run and scope · refuses an unattended run without an originator, and when its audit row cannot be written
Tested by: `test/accessScopes/callAudienceAndAuthority.test.ts` › writes unattended_use as the kernel, and throws without an audit store
Tested by: none for the refusal log line

## CRM writes (Odoo plugin)

<a id="aut-53"></a>**AUT-53** — The CRM scope of `idaria-integration-odoo`, reads and writes, runs over a second,
optional connection with its own URL, database, login and API key; without it, or with a partial setup, there are no
CRM tools; a write never falls back to the main connection, which keeps its read-only method list. The CRM login is a
technical Odoo user with sales rights only. Write targets: `odoo_crm_write_hosts`, exact host names or IP literals with
optional `:port`, case-insensitive, no wildcards; empty (default) means no write whatever `odoo_crm_writes_enabled`
says; checked before every write against the CRM host as configured at that moment (a URL changed since activation is
refused, `crm_connection_changed`); writes follow no redirect, and a redirect answer is a failed write. Test mode: a list
whose entries are all local (`localhost`, `127.0.0.0/8`, `::1`, `host.docker.internal`, a dotless name; a statement
about the name) refuses a write when the CRM host equals the main connection's host, port ignored (loopback aliases are
one host; an unreadable main URL fails closed); a non-local entry is production. `idaria-dev` lists local hosts only.
The plugin logs one line per executed, refused and expired write (agent, principal, operation, record id and host where
known, `-` otherwise), never field values or note text. Accepted: the host list is
names and pins no address or certificate.
*Source: ADR 0421 (rules 6, 7).*
Tested by: `idaria-integration-odoo: tests/crmScope.test.ts` › never runs a write method in the CRM scope · odoo_query (main connection) does not route into the CRM scope · schema without the CRM connection lists no CRM-only model
Tested by: `idaria-integration-odoo: tests/crmWriteGuard.test.ts` › refuses with an empty or unset list, whatever the switch says · refuses a CRM host that is not listed, also on another port · ignores wildcards, schemes, paths and credentials · matches host names case-insensitively and IPv6 literals · knows the local hosts of ADR 0421 · test mode: refuses when the CRM host is the main host, port ignored · test mode: loopback aliases count as the same host · production is a deliberate entry: same host as main is allowed then
Tested by: `idaria-integration-odoo: tests/crmTools.test.ts` › host taken off the list: refused · a redirect answer is a failed write and is not followed
Tested by: `scripts/dev-env/odoo-crm-guard.test.mjs` › the host of the main connection is refused, even when local · non-local hosts are refused
Tested by: none for the write log line and the sales-only login (Odoo configuration)

## Other holdings

<a id="aut-54"></a>**AUT-54** — Secrets stay in the vault and agents never see them: the vault lists keys, never
values, and secrets reach plugin code through `ctx.secrets`, never the model. The credential broker reads agent and
account from `kernelTurnIdentity()`; only its offer gate may fall back to the turn scope, because it decides nothing. A
job acting on memory is audited as a job: `systemActor` (`system:<job>`) is audit-only (authorisation still checks the
owner); the row carries the nil actor uuid with the job label, the reason carries the cosine, and the pair's
`resolved_by` is `null`.
The administrator's GitHub token for issue reporting is stored in the vault under `core:github-connect`, keyed by the
account id (session `uid`; none → 401), and never returned to the browser (status says `connected` and `login` only).
Deleting the account removes it. Tokens keyed by the `sub` before #3358 are never read, so an account re-created
under a deleted one's address starts unconnected; the account delete removes those too. `admin_audit` stays
append-only, enforced in the database (auth migration 0005): triggers refuse UPDATE, DELETE and TRUNCATE. The table
owner can still disable them.
*Source: ADR 0014; ADR 0409 (item 3); ADR 0190 (rule 5); ADR 0069; ADR 0245.*
Tested by: `test/credentialBrokerTools.test.ts` › is offered only to an agent holding a credential grant · calls the broker as the turn account and returns status, content type and a scrubbed body only · refuses outside an agent turn · refuses a turn that speaks for no account, before anything is looked up
Tested by: `test/memorableLifecycle.test.ts` › retires the auto-saved copy of a hand-saved entry, audited as the system
Tested by: `test/issues/issuesRouter.test.ts` › start + poll authorizes and persists the connection · #3358 — an account re-created under a deleted one's sub does not get its connection · answers 401 to a session without an account id
Tested by: `test/auth/adminUsersRoute.test.ts` › DELETE /:id removes the account's GitHub connection, also one stored under its sub, and no other (#3358)
Tested by: `test/groupChangeAudit775.pg.test.ts` › refuses UPDATE, DELETE and TRUNCATE on admin_audit (#2851)
Tested by: none for "agents never see secrets" and the GitHub token staying out of responses
