# Authentication and secrets — rules (audit trail, error shape, dev endpoints, first-user setup)

<!-- Part 5 of the auth spec; see auth.md for the list of parts and the "Tested by" form. -->

**Code:** `kernel/src/auth/{adminAuditLog,adminSessionAccessor,loginFailureAudit,setupToken,loopbackOnly,publicPaths}.ts`,
`kernel/src/routes/{adminAudit,authSetup,authRenew,graphRouterMounts}.ts`, `kernel/src/http/{terminalHandler,uuidParam,requestFlags}.ts`,
`kernel/test/devEndpoints/`
**Decisions:** [ADR-0100](../adr/REDIRECTS.md#0100) audit trail, [ADR-0104](../adr/REDIRECTS.md#0104) error shape,
[ADR-0062](../adr/REDIRECTS.md#0062) dev endpoints, [ADR-0103](../adr/REDIRECTS.md#0103) first-user setup,
[ADR-0476](../adr/0476-the-person-who-runs-an-instance-is-the-admin-in-code.md) admin in code,
[ADR-0482](../adr/0482-a-business-step-commits-its-rows-and-its-audit-row-together.md) a step and its audit row commit together

## The admin audit trail

<a id="aut-32"></a>**AUT-32** — One table `admin_audit` (`actor_id` uuid nullable, `actor_email`, `action`, `target`,
`before`, `after` JSONB, `created_at`), append-only: no code updates or deletes a row and there is no update or delete
route. A row written for a signed-in user takes its actor from `auditActorFromRequest(req)`: `actor_id` is the session's
`uid` (`users.id`), `actor_email` its e-mail; never the body, `sub` or `idaria_user_id`; a non-uuid `uid` is dropped; no
session, no actor. A writer holding only a label uses `auditActorFromLabel` (uuid → id, else e-mail column); a kernel job
uses `systemAuditActor('system:<name>')`; sign-in refusals and the env-seeded first administrator carry no actor. `AuditAction`
is a closed union of dotted verbs; a new event extends the type. Plugins write only through the kernel:
`PLUGIN_AUDIT_POLICY` admits an action for named plugins and a target shape (`api_key.create|revoke|delete` →
`@idaria/channel-api`, `api-key:<uuid>`), everything else resolves `false`; the kernel's per-plugin wrapper stamps the
plugin id last into `before.plugin`/`after.plugin`; each payload is capped at 4,096 bytes of JSON; the actor comes from
the kernel's session evaluation, with the same uuid check (a non-uuid `uid` is dropped, the e-mail kept).
*Source: ADR 0100.*
Tested by: `test/auth/adminAuditRoute.test.ts` › takes the users.id from the uid claim and the email · never puts a non-uuid into the id — not the sub, not the KG id · is the system actor without a session · puts only a uuid into the id and keeps any other label as text
Tested by: `test/auth/requestIdentity.test.ts` › still names the actor of finished work in the audit trail
Tested by: `test/auth/adminSessionAudit.test.ts` › drops a uid that is not a uuid and keeps the e-mail actor (#2840)
Tested by: `test/groupChangeAudit775.pg.test.ts` › an email-sub session lands a row (the exact case that used to throw)
Tested by: `test/webhookChangeAudit1707.test.ts` › an email sub never lands in the uuid id slot · a session uuid is threaded to id, the sub still to email
Tested by: `test/auth/userStoreFirstAdmin.pg.test.ts` › an env-seeded admin is audited as a system action
Tested by: `test/auth/loginRoute.test.ts` › audits the first refusal of an episode, without the account
Tested by: `test/auth/adminSessionAudit.test.ts` › writes the row with the session actor and the plugin id stamped by the scope wrapper · refuses kernel actions, other plugins, foreign targets, big payloads and unscoped writes · sessionPrincipal resolves users.id (uid) and email; null without a valid session · a failing audit write resolves false instead of throwing · a non-kernel accessor gets no audit writer when scoped
Tested by: none for append-only and the closed vocabulary (compile time)

<a id="aut-33"></a>**AUT-33** — `before`/`after` come from the stored, non-secret view, never the request body; no
secret, token, hash or password in a row; a failed sign-in names the account only as the `users` row it resolves to.
Where the row is the guarantee it comes first or in the same transaction: `auth.session_renew` before the renewed cookie
(a failed write answers 500 and sets no cookie), `auth.first_admin_create` in the transaction that creates the user.
A change stored in Postgres commits with its row in one transaction ([AUT-59](#aut-59)). A change stored only outside
Postgres (plugin registry file, vault) keeps the best-effort write: logged as an error, the action stands. Where the
main effect is external and irreversible (update, memory purge, admin-token memory write, the ownerless delete and
unretire behind the knowledge-graph contract) the row stays first and a failed write refuses. `PATCH /api/v1/admin/users/<id>`
acts only on a field whose value differs from the account read at the start of the request: when none does it answers
200 with that account and writes nothing, no `user.update` row, and runs no follow-up; a `status` the account already
has ends no session, forgets no device and clears no sign-in backoff. Any other patch writes only the fields that
differ and one `user.update` row.
`GET /api/v1/admin/audit` is behind
the session gate and readable by every signed-in user; filters `action` (exact, or prefix ending in `.`, pattern
`^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*\.?$`, at most 64 characters) and `actor_id` (uuid) are validated and bound as
parameters; `limit` 1–200 (default 50), `offset` at most 100,000; a bad query is `400 admin_audit.invalid_query`.
Accepted by the maintainers: the trail is not tamper-proof against database access; a best-effort write can miss; a token
minted before `uid` yields no `actor_id`; no retention or export policy.
*Source: ADR 0100.*
Tested by: `test/auth/loginFailureAudit.test.ts` › never records the submitted text — a password in the email field included · an address with no account of its own names none, even if its fold matches one · never under the account its folded form happens to match
Tested by: `test/auth/adminUsersRoute.test.ts` › an unchanged save of an active account writes nothing, audits nothing and unlocks nothing · a rename next to an unchanged status is one row and no status follow-up · a real disable is one row, ends the sessions and forgets the devices · an unchanged save of a disabled account moves no session version and audits nothing · a real re-enable is one row, clears the sign-in backoff and forgets the devices
Tested by: `test/auth/renewRoute.test.ts` › answers 500 without a cookie when the audit write fails · renews a valid local session: same auth_time, later exp, one audit row
Tested by: `test/auth/userStoreFirstAdmin.test.ts` › a failing audit write rolls the user back with it
Tested by: `test/auth/userStoreFirstAdmin.pg.test.ts` › writes the audit row and consumes a persisted setup token in the same transaction
Tested by: `test/runtimeSecretsRoute.test.ts` › a failing audit write leaves the change whole: config and secret written, no cause in the answer

<a id="aut-59"></a>**AUT-59** — A request that changes several rows in Postgres, its `admin_audit` row included, runs them
in one `withTransaction` (`kernel/src/platform/transaction.ts`): one pooled client, `BEGIN` … `COMMIT`, `ROLLBACK` and
the original error on any failure, a client whose `ROLLBACK` failed is destroyed. A store joins only when handed the
`Transaction` (`tx` argument; `AdminAuditLog.record`, `UserStore.create`/`update`/`deleteById`,
`PlatformSettingsStore.set`); nothing patches the shared pool. In-memory effects run after the commit
(`tx.afterCommit`, or after `withTransaction` returns); a failing one is logged and the commit stands. No external
call (HTTP, vault, docker, a model) runs inside a transaction; an external effect the step needs runs before it
(with a compensation where it can be undone), one that follows from the change runs after the commit. Postgres turns
`COMMIT` on an aborted transaction into a rollback; `withTransaction` reports that as `TransactionAbortedError`
instead of success. A store that catches a unique violation inside a step uses `ON CONFLICT` or a savepoint instead.
This holds for every admin route that changes Postgres rows; the area rules name each route's step and its residual
([CON-42](conductor.md#con-42), [MCP-51](mcp-servers.md#mcp-51), [PLG-137](plugin-platform-access.md#plg-137),
[AGT-83](agent-model-teams.md#agt-83), [AGT-112](agent-model-rooms.md#agt-112), [PRV-10](privacy-receipts.md#prv-10),
[MEM-23](memory-purge.md#mem-23), [BLD-21](builder-plugin-builder.md#bld-21)). The account routes: `POST /api/v1/admin/users`,
`PATCH`/`DELETE /api/v1/admin/users/:id`, `POST /api/v1/admin/users/:id/reset-password` (sessions announced, device
cookies and sign-in backoff cleared after the commit), and `POST /api/v1/admin/auth/providers/:id/enable`|`disable`
(stored set and row first, the in-memory registry after the commit). A failed audit write answers 500 and leaves the
account, password, sessions and provider set as they were (#2998). `DELETE /api/v1/admin/users/:id` counts the
account's routines before the step (`after: { routines_owned }`, `null` when the count failed) and deletes them after
the commit, since that stops schedules and purges transcripts; a failure there is logged and the account stays
deleted.
*Source: ADR 0482.*
Tested by: `test/platform/transaction.test.ts` › runs every statement on one client between BEGIN and COMMIT, then the effects · rolls back, skips the effects and rethrows the original error · rolls back when the COMMIT itself fails · destroys the client when the ROLLBACK fails, and still reports the first error · a failing effect does not undo the commit or stop the later effects · reports a COMMIT that Postgres turned into a ROLLBACK as a failure, and runs no effect
Tested by: `test/auth/adminAuditTransaction.pg.test.ts` › commits the account and its row together, then tells the listeners · a blocked audit insert leaves no account and tells no listener · a blocked audit insert leaves the password and the session version unchanged · a blocked audit insert leaves the account undeleted · a failed statement caught inside the step does not pass as a commit · a blocked audit insert leaves the stored provider set as it was
Tested by: `test/auth/adminUsersRoute.test.ts` › POST / answers 500, creates no account, and the retry succeeds · PATCH /:id answers 500 and leaves the account as it was · POST /:id/reset-password answers 500 and keeps the old password and sessions · DELETE /:id answers 500, keeps the account and its routines, and the retry succeeds
Tested by: `test/auth/adminAuthProvidersRoute.test.ts` › POST /providers/entra/disable changes nothing when the audit row cannot be written (#2998) · POST /providers/entra/enable changes nothing when the audit row cannot be written (#2998)
Tested by: `test/auth/adminAuditRoute.test.ts` › refuses malformed paging and filters with 400 · binds an exact action, an escaped prefix and the actor as parameters · passes an action prefix and an actor uuid through · pages newest-first entries and reports has_more by reading one row ahead
Tested by: none for the session gate on the audit route

<a id="aut-107"></a>**AUT-107** — What the trail records for configuration. `GET /api/v1/admin/audit` answers `{ entries, limit,
offset, has_more }`, newest first (`has_more` reads one row ahead); the `action` prefix's LIKE metacharacters are escaped.
Consent: every change of a plugin's public paths, SQL ledger, TLS trust, kernel capabilities, direct messages or MCP
grants writes one `plugin.grants_change` with the granted sets re-read from the stores (`before: "unknown"` when the
prior state could not be read; the change still goes through). `plugin.install` when the install wizard ends `active`
or `errored`, `plugin.uninstall` with the grants that left (omitted when they could not be read); `plugin.package_upload` with version, replaced version and
source (`upload`, `builder`) after an ingest. `plugin_source.create|update|delete` (target `plugin_source:<name>`) carry
`url` and `has_token`, never the token. `plugin.config_change` carries counts and only boolean and integer values of
typed fields (privacy settings apart); `plugin.secret_change` only the operation and count or presence. Routine rows
name the acting administrator and the routine owner (`owner_id`) separately; a delete keeps name, cron and channel (`before: "unknown"` when the routine could not be read). MCP
OAuth connect rows take the actor saved in the pending flow. Agent instructions and arbitrary config values stay out.
All of these are best-effort and loud ([AUT-33](#aut-33)).
*Source: ADR 0100.*
Tested by: `test/auth/adminAuditRoute.test.ts` › binds an exact action, an escaped prefix and the actor as parameters
Tested by: `test/runtimeGrantsRoute.test.ts` › grant then revoke a public path writes two rows; the revoke keeps the history
Tested by: `test/pluginSourceConfig.test.ts` › POST, PATCH and DELETE each write an audit row without the token
Tested by: `test/runtimePrivacyPostureRoute.test.ts` › records privacy and other config changes separately, with no arbitrary config values
Tested by: `test/installRouteKeptData.test.ts` › creates the job on adopt_kept_data: true and records the adoption in the install audit row
Tested by: none for `plugin.uninstall`, `plugin.package_upload`, `plugin.secret_change` and the routine rows

## Error shape

<a id="aut-34"></a>**AUT-34** — Every unanswered request ends in JSON `{ code, message }`. `createAppServer` builds the
`http.Server` and calls `app(req, res, done)`; `done` runs only after the whole router stack, including routes mounted
later, has declined; `app.listen` is not used. The terminal handler answers with `application/json` and `nosniff`;
`code` is a stable dotted identifier, `message` never a stack. Body-parser errors map by type (`entity.parse.failed` →
`400 request.invalid_json`, `entity.too.large` → `413 request.payload_too_large`, `entity.verify.failed` →
`request.invalid_body`, `encoding.unsupported` → `request.unsupported_encoding`, `charset.unsupported` →
`request.unsupported_charset`, `parameters.too.many` → `request.too_many_parameters`, `request.aborted`,
`request.size.invalid` → `request.size_mismatch`); another 4xx keeps its status and is named by it (`unauthorized`,
`forbidden`, `not_found`, `method_not_allowed`, `request.unsupported_media_type`) or `request.invalid`; no route →
`404 not_found`; a declared but ungranted plugin public prefix → `404 public_path.not_granted`; an escaped
`AccessScopeRequiredError` → `403 access.scope_required`; anything else → `500 internal`, detail in the log only. A
client error is one `warn` line; when headers were already sent the socket is destroyed. The session gate, failed
password sign-ins (one fixed message, never the provider's text), setup and `/me` refusals, the Teams SSO gate, the uuid
guard and the Conductor routes answer the same shape; new routes use it. Rate-limited and busy sign-ins answer
`{ code, retry_after_s }` instead. A route whose `:id` is a uuid
column registers `requireUuidParam('<area>.not_found')` (default 404; Conductor 400). Flags in request text are read with
`isTruthyFlag`: `1`, `true`, `yes` (trimmed, any case) are on, everything else, arrays included, off; only a route that
opts in (`allow_downgrade`, `confirm_blueprint`, query string only) also reads an empty or whitespace-only value as on
(`?flag`, `?flag=`, `?flag=%20`), on purpose: the caller still has to name the flag.
Accepted: many older routes still send `{ error }`; the terminal callback relies on an undeclared Express argument; the
global JSON parser reads up to 10 MB before any route.
*Source: ADR 0104; ADR 0424.*
Tested by: `test/terminalHandler.test.ts` › lets a route mounted after boot answer, instead of the terminal 404 · answers an unknown /api path with a JSON 404 · answers an unknown path outside /api with a JSON 404 too · answers an unhandled route error with 500 internal and keeps the detail server-side · answers malformed JSON with 400 request.invalid_json, before any route runs · answers an oversized body with 413 request.payload_too_large · keeps the status of a thrown 4xx error and names it by status · names a declared-but-ungranted public prefix instead of a bare 404 · drops the connection when a route fails after sending headers
Tested by: `test/publicMcp/publicMcpKeyBindingsAdmin.test.ts` › no Cookie header → 401 auth.missing
Tested by: `test/platform/teamsSsoRouteAuth.test.ts` › ${label} → 401 with the generic body, reason only in the server log
Tested by: `test/auth/adminUsersRoute.test.ts` › ${method} /:id${suffix} answers 404 admin_users.not_found for a non-UUID id
Tested by: `test/auth/loginRoute.test.ts` › a disabled account answers invalid_credentials for a wrong password, user_disabled only for the right one
Tested by: `test/conductorRouteIdGuards.test.ts` › ${method} ${path} answers 400 without touching the store
Tested by: `test/requestFlags.test.ts` › accepts the spellings a client actually sends · rejects everything that is not consent · rejects non-strings, including the array a repeated parameter produces · treats an empty value as consent only for a bare query flag
Tested by: none for the `nosniff` header

<a id="aut-108"></a>**AUT-108** — Server texts without a request locale (install flow, package upload, setup-field
validation, `json_file` errors) carry a stable code plus the parameters the client cannot know, and the client renders
the text from its catalog; `message` stays as fallback (in German for `current_step`). `InstallJob.step_code` stands beside `current_step`;
`install.validation_failed` `details[]` are `{ key, code, message, params? }` (`invalid_host` → `host`); upload
refusals carry `IngestFailure.params`; `json_file` params name key, path, target, expected value and the actual scalar at a
mismatched `expect` key; that scalar (also in `message`) is an extracted value when the manifest asserts on a key it
also extracts, which the loader does not forbid (#3099). Exception: `POST /installed/:id/secrets/from-json` answers a `json_file` failure with `code`, `message` and
`field` only, without params (#3096). A new text on these paths gets a code and params.
*Source: #1401 (no ADR).*
Tested by: `test/setupJsonFile.test.ts` › #1401 — failures carry params for the UI, and never a secret
Tested by: `test/installJobActivationState.test.ts` › names the step with a stable code the UI can localize (#1401)
Tested by: `test/installServiceJsonFileConfigure.test.ts` (`install.validation_failed` with `step_code`)
Tested by: `test/installUploadErrorContract.test.ts` › keeps params and details in the body, and only when present

## Dev endpoints

<a id="aut-35"></a>**AUT-35** — `/api/dev` is authenticated scaffolding: `publicPaths()` takes no configuration and has
no `/api/dev` entry, so every `/api/dev/*` request passes the `/api` session gate; no configuration value may turn an
authenticated surface public. `DEV_ENDPOINTS_ENABLED` (default `false`) decides whether the read-only graph browser
`/api/dev/graph` is mounted, and on every boot is mirrored into the memory plugins' `dev_memory_endpoints_enabled`, which
decides `/api/dev/memory`. Administrator surfaces are not dev scaffolding: KG lifecycle
`/api/v1/admin/kg-lifecycle`, priorities `/api/v1/admin/kg-priorities` and plugin domains `/api/admin/domains` mount
behind the session gate through `mountKnowledgeGraphAdmin`, whose dependencies cannot carry the dev flag; the security
checklist says so. An address gate covers the whole `/api/dev` prefix ahead of the graph browser and later plugin routes:
when `DEV_ENDPOINTS_LOOPBACK_ONLY` is on or `NODE_ENV` is `production`, a request not over a loopback socket
(`127.0.0.0/8`, `::1`, `::ffff:127.x`, read from `req.socket.remoteAddress`, never forwarded headers) is `403
dev.loopback_only`, after the 401 for a missing session. `kernel/test/devEndpoints/` holds one no-credentials case per
route, a wiring test for the guard position, spoofing cases and a mutation check; the e2e suites may not skip silently
when a loopback listener is refused. Accepted: with the flag on, any administrator reads raw graph state; a same-host reverse
proxy makes everything loopback; plugin routes with `auth: 'public'` or `'custom'` run before the guard (none under
`/api/dev`, by review).
*Source: ADR 0062; ADR 0260.*
Tested by: `test/publicPaths.test.ts` › does not exempt ${path} · exposes no configuration switch that could re-open it
Tested by: `test/devEndpoints/devEndpointsAuth.e2e.test.ts` › ${route.method} ${route.path} → 401 without a session · goes open again when the legacy /api/dev allowlist entry is restored · does not mount the dev graph at all when DEV_ENDPOINTS_ENABLED is off · serves the dev graph to an authenticated admin · GET ${path} → 200 for an administrator with the dev flag OFF · GET ${path} → 401 without a session · POST ${KG_LIFECYCLE_ADMIN_PATH}/${sweep} → 401 without a session · never reaches the lifecycle service on an unauthenticated POST · does not reopen the moved admin surfaces · refuses a non-loopback session on ${path} with 403 · still answers 401 before 403 for a non-loopback request without a session · refuses a non-loopback administrator session on ${path} with 403 · forces loopback under production · keeps the opt-in setting outside production
Tested by: `test/bootstrap.test.ts` › reconciles dev_memory_endpoints_enabled from false→true on subsequent boots when env flips on
Tested by: `test/devEndpoints/loopbackGuard.wiring.test.ts` › passes DEV_ENDPOINTS_LOOPBACK_ONLY through resolveDevLoopbackOnly · mounts the guard before the graph browser and the plugin routes
Tested by: `test/devEndpoints/loopbackOnly.test.ts` › refuses a non-loopback request with 403 · is not defeated by a spoofed X-Forwarded-For · accepts the whole 127.0.0.0/8 block · refuses a request with no discoverable socket address
Tested by: `test/sandboxListenGuard.test.ts` › refuses to skip on EPERM when CI is set · refuses to skip on EPERM when IDARIA_EXPECT_LOOPBACK is set

## First-user setup

<a id="aut-36"></a>**AUT-36** — `POST /api/v1/auth/setup` first compares the body field `setup_token` in constant time
(SHA-256 both sides; non-string, empty or over 512 characters refused before hashing) with this boot's token; a miss is
`403 auth.setup_token_invalid`, before the body is validated; no header spelling. The token is `ADMIN_SETUP_TOKEN` (16–512
characters, empty = unset, never logged; out of range fails the boot), else a generated 24-byte base64url value stored
set-if-absent in `platform_settings` `auth.setup_token` (shared by replicas and restarts), printed once per boot, deleted
in the transaction that creates the first administrator; a boot that finds setup done clears a leftover. The process keeps
the token it read at boot: a generated one until the restart after the first administrator exists, a configured one on
every boot. Until then a set-up instance answers without the valid token `403`, with it the state's `410`
(`auth.setup_no_local_provider` without the local provider, else `auth.setup_locked`), and
`/providers` reports `setup_token_required: true` beside `setup_required: false`. Nothing opens the
wizard without a token: no bind address, no header, no `PUBLIC_BASE_URL` (the desktop app's exemption went with it,
ADR 0481). `resolveSetupState` (`available`,
`disabled_at_boot`, `no_local_provider`, `locked`) is the one source for `setup_required` on `GET /api/v1/auth/providers`
and for the handler's `410 auth.setup_disabled` / `auth.setup_no_local_provider` / `auth.setup_locked`.
`createFirstAdmin` runs in one transaction: `lock_timeout` 2 s, `LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE`, count,
insert (role `admin`), audit `auth.first_admin_create`, token delete, commit; the password is hashed before; a lock wait
past 2 s is `409 auth.setup_in_progress`; a writer that won first, `410 auth.setup_locked`. The env seed
(`ADMIN_BOOTSTRAP_*`) uses the same path, so replicas seed one administrator and the loser logs a skip. The wizard's argon2 takes
a slot of the sign-in limiter's capacity (`503 auth.busy` with `Retry-After`). Accepted: a generated token stays in the
log; log or database readers can finish setup first.
*Source: ADR 0103; ADR 0481.*
Tested by: `test/auth/setupRoute.test.ts` › a missing token is refused with 403 before the store is touched or the body is read · a wrong, truncated or non-string token is refused with 403 · the token travels in the body only — a header copy is not a second credential · setupAllowed=false, table emptied since boot: discovery says no setup AND the handler refuses · setupAllowed=false with a user present: 410 auth.setup_locked, not auth.setup_disabled · a user already exists: both report locked, and the fast path answers before the lock · no local provider: discovery says no setup and the handler answers 410 auth.setup_no_local_provider · a writer that won between the fast path and the lock → 410 auth.setup_locked, no session · lock_timeout (55P03) → 409 auth.setup_in_progress, no session · after setup, the right token still cannot create a second admin · after setup, the token gate stays: no token is 403, not 410, and discovery still asks for it
Tested by: `test/auth/setupToken.test.ts` › accepts exactly the expected value · refuses everything else · is base64url, 32 characters, and fresh every call · generated: persists the token, logs it exactly once, and gates the wizard with it · generated: a token another replica already stored wins over this boot’s candidate · generated: a store failure still gates the wizard, with a replica-local token · env: gates with the configured token and never prints it · not needed: clears a token left over from a finished setup · an empty ADMIN_SETUP_TOKEN= line means unset instead of failing boot · a token shorter than 16 characters fails boot and names the variable · a token longer than the matcher accepts fails boot instead of never matching · every open wizard generates a token · a valid token parses through; the dropped desktop flag is ignored, not an error
Tested by: `test/auth/userStoreFirstAdmin.test.ts` › created: BEGIN → bounded wait → lock → COUNT → INSERT user → audit → token delete → COMMIT · the lock is requested after the wait is bounded and before the emptiness check · not_empty: the COUNT sees a user → ROLLBACK, nothing written · lock timeout: rolls back, releases, and rethrows the 55P03 error
Tested by: `test/auth/userStoreFirstAdmin.pg.test.ts` › writes the audit row and consumes a persisted setup token in the same transaction · replicas claiming concurrently all end up with the same token · a restart keeps the stored token instead of rotating it · ${N} concurrent calls with distinct emails create exactly one admin · ${N} concurrent calls with the same email: one admin, no unique violation · waits for an uncommitted OIDC first sign-in, then reports not_empty · a lock held past ${FIRST_ADMIN_LOCK_WAIT_MS}ms fails fast with 55P03
Tested by: `test/auth/setupRouteConcurrency.pg.test.ts` › ${N} parallel requests with distinct emails create exactly one admin · ${N} parallel requests with the same email: one admin, never a 500
Tested by: `test/auth/bootstrap.test.ts` › seeds through the atomic first-admin path, once · another replica seeding first is a logged skip, not a crash
Tested by: `test/auth/loginRoute.test.ts` › refuses with 503 auth.busy while every argon2 slot is taken
Tested by: `test/auth/loginRateLimiterFairness.test.ts` › unknown browsers cannot hold the in-flight slot reserved for known ones

## Code names

<a id="aut-57"></a>**AUT-57** — The person who runs an instance is the `admin` in code. Every session route
`/api/v1/operator/<rest>` is `/api/v1/admin/<rest>`; nothing answers under the old prefix except the path of
[AUT-58](#aut-58). Skill promotion moved to `/api/v1/admin/skill-promotions`. A plugin gets the admin session as
`ctx.adminSession` (refusal `admin_session.unavailable`); the kernel services are `adminJobs@1` and
`adminDirectSend@1`; the setup audience of a plugin setting is `admin`; the stored values that say who acted are
`admin_job`, `admin_override`, `admin_grant`, `admin_cancel` and `admin`. Core migration `0160_admin_names.sql`
renames `operator_direct_sends` to `admin_direct_sends` with its indexes and rewrites
`model_work_runs.context_kind`, the room-access `how`, `privacy_field_candidates.decision_basis` (each with its
CHECK) and `agent_triggers.pause_reason`; it refuses to drop a re-created old table that holds rows. Before the
plugins start, `rewriteAdminNamesInInstalledRegistry` moves `origin` and the key `ai_disclosure_admin_note` in
`installed.json` ([PLG-135](plugin-platform-data.md#plg-135)). Refused by name: a set
`OPERATOR_TOOLS_DAILY_MODEL_CALLS` stops `loadConfig` with `ADMIN_TOOLS_DAILY_MODEL_CALLS`
(`src/retiredAdminEnv.ts`); a manifest that names `operatorJobs`, `operatorDirectSend` or the audience `operator`
is refused as [PLG-132](plugin-platform.md#plg-132). "Operator" in other senses (query, shell, formula) and the
customer's IT administrator in a plugin's texts are untouched. Accepted: no rollback across the migration; every
script and idaria Admin build against the old prefix breaks.
Tested by: `test/adminRetiredNames.test.ts` › the kernel config does not load while it is set, and loads without it · the audience value, with what to write instead · the two kernel services, in requires and optional_requires, keeping the version
Tested by: `test/adminRegistryNamesRewrite.test.ts` › is idempotent: a second run finds nothing and does not write the file
Tested by: `test/adminRenameMigration.pg.test.ts` › renames the send log and rewrites the stored values, and a second run changes nothing · refuses to drop a re-created old table that holds rows
Tested by: `test/adminVocabularyGuard.test.ts` › no file outside the allow-list spells it, apart from the frozen names
*Source: ADR 0476.*

<a id="aut-58"></a>**AUT-58** — Five names of the administrator rename are frozen. (1)
`/api/v1/operator/mcp-oauth/callback`: the redirect URI registered at third-party authorization servers; the path
stays on the closed list of public paths, and `/api/v1/operator` stays a reserved root no plugin can claim. (2)
The keys `operatorClearedFields` and `reason: 'operator_setting'` of the privacy evidence: the record is
hash-chained and signed, the kernel keeps writing and reading them. (3) `SERVICE_USER_KEY = 'operator'`, the key
of the instance's shared MCP token in `mcp_oauth_tokens` / `mcp_oauth_flows`: a per-user key is an opaque subject
of an identity provider, so no other literal is provably free of a collision. (4) `operator_direct_sends` stays in
`kernelSqlRelations.ts` next to the new name. (5) `/api/admin`, the bearer-token surface
([AUT-49](auth-access.md#aut-49)), is not `/api/v1/admin`: the two differ by the version segment and by how they
authenticate. Rows of `admin_audit` and `conductor_run_steps.actor` keep the words of their time.
Tested by: `test/adminFrozenNames.test.ts` › is a public path under its former prefix, and the renamed prefix has no such path · no plugin can claim a public path under the root the callback lives on · the receipt lists fields an administrator cleared under its stored key · a bypass states its reason with the stored value · is the literal the token table has stored since migration 0015 · both the old and the new relation name are protected · lives under /api/admin, outside /api/v1/admin
*Source: ADR 0476.*
