# Authentication and secrets — rules (sign-out, renewal, revocation, live connections, return paths, setup)

<!-- Part 9 of the auth spec; see auth.md for the list of parts and the "Tested by" form. -->

**Code:** `kernel/src/auth/{sessionJwt,sessionRevocation,refreshStore,requireAuth,adminSessionAccessor}.ts`,
`kernel/src/auth/providers/EntraProvider.ts`, `kernel/src/routes/{auth,authLogout,authRenew,authSetup,builderEvents,builderEventsSession}.ts`,
`kernel/src/channels/{webSocketRegistry,webSocketUpgradeAuth,channelSessionAuth,channelSessionLifetime,channelSessionCheck}.ts`
**Decisions:** [ADR-0106](../adr/0106-operator-sessions-stateless-jwt-with-server-side-revocation.md) administrator sessions,
[ADR-0483](../adr/0483-a-session-ends-when-its-sign-in-method-is-disabled.md) sessions of a disabled sign-in method,
[ADR-0136](../adr/REDIRECTS.md#0136) channel WebSockets, [ADR-0103](../adr/REDIRECTS.md#0103) first-user setup

## Sign-out

<a id="aut-59"></a>**AUT-59** — `POST /api/v1/auth/logout` sits under the public `/api/v1/auth/*` prefix. A request
whose `Sec-Fetch-Site` lists `cross-site` (any case or spacing) gets `403 auth.cross_site_refused` and changes nothing,
no cookie cleared. For a signature-valid cookie whose row still vouches for it (`accountVouchesFor`: row present,
`active`, same row, same `sv`) the route bumps `users.session_version` (`revokeSessions: true`), calls
`SessionRevocation.announce`, and for an `entra` session forgets the refresh token (`RefreshStore.forget`, a failure is
logged). A stale cookie (row gone or not vouching) changes nothing server-side and forgets no refresh token; an expired
or malformed cookie is `200` with nothing bumped. A row that cannot be read or written answers `503
auth.logout_revocation_failed`, keeps the cookie and the version, but for an `entra` session still tries to forget the
refresh token (a renewal reads the token at its start, so one in flight can still succeed and save a rotated token; later
renewals need a token on file, which a new sign-in can save; a failed forget is logged, but the file vault cleared the token in memory first, and a restart
restores it only if no later vault write replaced the file); a retry after recovery revokes. The route clears only
cookies the request carried: `idaria_session` and the UI prefs cookie `idaria-ui-prefs`. It answers `{ ok: true,
logout_urls }`, naming an IdP sign-out URL only for a verified session of an active OIDC provider that offers one.
*Source: ADR 0106; #2623 (no ADR); #2621 (no ADR).*
Tested by: `test/auth/logoutRevokesSession.test.ts` › a cookie copied before sign-out is refused on every route afterwards (401) · a stale cookie cannot sign its owner out of their current session · answers 200 and bumps nothing for a garbage or expired cookie · answers 503 and keeps the cookie when the users row cannot be written · answers 503 when the users row cannot be read · a retry after the store recovers revokes the session and the copied cookie · forgets the Entra refresh token for a current cookie, not for a stale one · refuses a cross-site request (403) and sets no cookie, even when one arrives · a request without cookies clears none (what a SameSite=Lax browser sends cross-site) · a same-origin sign-out clears the session and the UI-prefs cookie it carried · reads the fetch-metadata header in any case and spacing · a session cookie alone clears only the session cookie
Tested by: `test/auth/logoutIdpUrls.test.ts` › names none without a cookie · names none for a cookie that does not verify · names none for an expired session, even one from the IdP · names none for a password session · names none when the IdP is no longer an active sign-in method · names the IdP
Tested by: `test/auth/renewRoute.test.ts` › /logout ends the session server-side; the Entra refresh token is forgotten too · /logout with a stale cookie changes nothing server-side

## Renewal and minting

<a id="aut-60"></a>**AUT-60** — Session claims besides identity: `auth_time` (the original sign-in; a token without it
reads `iat`), `sv` (default 0), `sid` (a fresh random UUID per sign-in), `uid` (`users.id`). `POST /renew` checks in
this order: `evaluateSessionToken`; `now >= auth_time + cap` → `401 auth.renew_expired`; provider still in the registry,
row `active` and vouching, OIDC `revalidateSession` (a provider without it is denied) → `401 auth.renew_denied`; current
`exp` already at the cap → `auth.renew_expired`; the audit row (actor and target the `users` id, `before` provider, `exp`,
`auth_time`, `after` the new `exp`); the cookie. It re-signs the same claims with `auth_time`, `sv`, `sid` carried over
and `uid` set to the row it verified (first set for a token without `uid`), and answers `{ expires_at, server_now,
renewable_until }`. Without renewal wiring `/renew` is `503 auth.renew_unavailable`; `GET /me` reports
`renewable_until` = `auth_time + cap`, or `null` without it. Entra re-validation redeems the refresh token stored for
the lower-cased e-mail (none on file: denied); a token-endpoint 400 or 401 denies and forgets the token; any other
failure, an unreachable IdP or an undecodable id_token is `502 auth.renew_idp_unavailable` and keeps it; the new
id_token must carry the same `oid` and e-mail, the e-mail must pass the allow-list, and the rotated refresh token is
stored. A renewal never moves `sv`, so sockets and streams opened before it keep the old token's `exp`.
*Source: ADR 0106.*
Tested by: `test/auth/renewRoute.test.ts` › treats iat as auth_time for a legacy token without the claim · refuses a token without uid once its row was deleted and re-created (auth.renew_denied) · answers 503 auth.renew_unavailable when renewal is not wired · refuses a revoked session (stale sv) even without the guard wired · refuses a token minted for a replaced row (auth.renew_denied) · with the guard wired, refuses a revoked session up front (auth.revoked) · /me reports renewable_until = auth_time + cap · /me reports renewable_until = null when renewal is not wired
Tested by: `test/auth/entraProviderRevalidate.test.ts` › denies when no refresh token is on file (e.g. after logout) · denies on 400 invalid_grant and forgets the dead token · reports unavailable on HTTP ${String(status)} and keeps the token · reports unavailable when the IdP cannot be reached · returns ok for the same identity and stores the rotated refresh token · denies an id_token for another oid or another email · denies an email that has left the whitelist
Tested by: `test/auth/sessionJwt.test.ts` › stamps auth_time = iat when the input carries none · falls back to iat for a legacy token without auth_time · defaults sv to 0 and mints a fresh sid per signing
Tested by: `test/auth/liveSocketRevocation.test.ts` › a renewal keeps the socket opened with the pre-renew token; sign-out closes it (4403)

<a id="aut-61"></a>**AUT-61** — Every sign-in stamps `sv` and `uid` from the row it checked: the password path from the
same read that verified the password (`PasswordAuthSuccess.account`), so a reset landing after that check ends the new
session; the OIDC callback from the row it upserts, refusing a non-active row with `auth.user_disabled` and no session;
`/setup` from the row it creates. A token without `uid` is bound to a row whose `created_at`, in whole seconds, is not
later than its `auth_time`. Every route that revokes (sign-out, admin reset, disable, delete) calls
`SessionRevocation.announce({ provider, sub })`, which closes that user's channel sockets (4403) and builder event
streams on this replica; a listener that throws is logged and the others still hear it. `hasValidSession` resolves
`false` on every refusal and on an outage and never throws. An OIDC callback refusal answers the code only
(`auth.<code>`); the provider's message goes to the server log. Accepted: a token without `uid` is matched in whole
seconds between the database clock and the server clock, so a row re-created in the second of its sign-in still vouches
for it, and clock skew shifts that boundary.
*Source: ADR 0106.*
Tested by: `test/auth/logoutRevokesSession.test.ts` › binds the session to the row id and its current version · refuses to mint a session for a disabled account
Tested by: `test/auth/setupSessionRevocation.test.ts` › stamps the new row into the cookie, serves it, and ends it on sign-out
Tested by: `test/auth/sessionRevocation.test.ts` › binds a token with uid by id alone, whenever its row was created · binds a token without uid to the row that existed when it signed in · resolves false — never throws — when the lookup fails · delivers announce() to every listener until it unsubscribes · keeps notifying the rest when one listener throws, and logs it
Tested by: `test/auth/allowListEveryProvider.test.ts` › answers a provider refusal with its code only, never its message
Tested by: none for "the password path stamps from the read that verified"

<a id="aut-115"></a>**AUT-115** — A session stands only while the sign-in provider that minted it is active. The
revocation guard reads the kernel process's provider registry before the account read and answers `revoked` for a
provider that is not in it, so every caller of `evaluateSessionToken` refuses the session with `401 auth.revoked`
(an address off the allow-list gets `403 auth.not_whitelisted` first, [AUT-6](auth.md#aut-6)). The registry is attached
where the `users` table is; without Postgres neither exists and every signature-valid session passes ([AUT-7](auth.md#aut-7)). This covers a provider disabled under Access → Sign-in methods, one the stored subset
leaves inactive after a restart, and one that is no longer whitelisted or configured. Nothing is written: enabling the
provider again admits its unexpired sessions again; disabling the accounts, or rotating the signing key and restarting every kernel
process, ends them for good. `POST /renew` keeps its own provider check (`auth.renew_denied`) behind the evaluation. Accepted: the registry
is per process, so another replica honours the sessions, like new sign-ins, until its next start; nothing announces
the change, so an open channel socket ends at its next frame or idle re-check and a builder event stream at its
next heartbeat ([AUT-7](auth.md#aut-7)), not at once.
*Source: ADR 0483.*
Tested by: `test/auth/sessionRevocation.test.ts` › refuses a session whose sign-in method was disabled, and admits it again once enabled · refuses a session of an inactive sign-in method without a users table too

## Live connections

<a id="aut-62"></a>**AUT-62** — Channel sockets ([CHN-7](channels.md#chn-7), [AUT-7](auth.md#aut-7)) in detail. The
upgrade answers `401` for a missing, invalid or revoked cookie (a revoked one logged), `403` off the allow-list, `503`
when the lookup fails; a rejection reason reaches only the server log, JSON-quoted. The channel's `active` flag is read
again after the cookie check, so a deactivation during it is `503`. Payload caps, `authTimeoutMs` and the re-check
intervals are validated as integers within `2^31 − 1` (`WS_SESSION_FRAME_RECHECK_MS` may be 0); every accepted socket
has an `'error'` listener. A token without `exp`, or one that expired during the upgrade, closes with 4401 before the
handler runs; a revocation of that user announced during the upgrade check closes with 4403 before it runs (the last
256 announcements are kept). After `exp`, inbound and outbound frames are dropped by the wall clock even when the timer
runs late. A frame on a stale verdict waits with the frames behind it, in order, while the socket stops reading;
verdict and frame ages use `performance.now`. 4403 carries `session revoked` or, off the allow-list, `session
forbidden`. During an outage waiting frames go to the handler's optional `onRefusedMessage` (dropped without one), the
grace of the earlier verdict ends, one check runs per socket at a time, and a refusal after the deadline still closes.
Once closed no frame reaches the handler, its sends are dropped, and `onClose` fires at once; a deactivated channel
closes with 1001. A kernel route whose credential can expire or be revoked closes its own sockets.
*Source: ADR 0136.*
Tested by: `test/webSocketRegistry.test.ts` › rejects a revoked session with a raw 401 before any 101 (handler never runs) · rejects with a raw 503 when the account cannot be read (an outage, not a verdict) · rejects an entra session whose email is no longer whitelisted with 403 (handler never runs)
Tested by: `test/webSocketRegistryHardening.test.ts` › a CR/LF rejection reason never reaches the wire · a channel deactivated during cookie verification answers 503 · maxPayload must be a positive integer that ws can represent · channelFrameRecheckMs must be a non-negative integer (0 checks every frame)
Tested by: `test/webSocketRegistrySession.test.ts` › closes a token without exp with 4401 before the handler runs · closes with 4401 before the handler runs when the token expires during the upgrade check · a frame that arrives after the session was closed never reaches the handler · the periodic re-check closes an Entra session that left the whitelist (4403) · deactivateChannel still closes with 1001 and stops the re-checks
Tested by: `test/channelSessionTracker.test.ts` › drops a frame that arrives after exp while the expiry timer is late, and closes · drops a frame the handler sends after exp while the expiry timer is late, and closes · never starts a second check while one is still pending
Tested by: `test/channelSessionFrameGate.test.ts` › a frame past the bound waits for a new check; one check serves the whole burst, in order · an outage on the sweep ends the grace of the verdict before it · a check past its deadline withholds the frame; the next frame checks anew; a late refusal still closes · a revocation of this user announced during the upgrade check closes at accept · defaults to performance.now, never to the wall clock
Tested by: none for "`onClose` fires at once" and the kernel-route duty

<a id="aut-63"></a>**AUT-63** — `GET /api/v1/builder/drafts/:id/events` (server-sent events) is bound to the session that
opened it: no session cookie or no `exp` → `401 auth.missing` and no stream; a draft of another owner → `404
builder.draft_not_found`. The stream ends at the token's `exp` (an event due after it is dropped even when the timer
runs late), at once when `announce` names its owner on this replica, and when `evaluateSessionToken` refuses on a check;
the check runs right after opening and with every heartbeat (25 s). A check that fails, throws or misses its 10 s
deadline keeps the stream open, still bounded by `exp`; a later refusal still ends it. After the end the route writes
nothing and drops its bus subscription, heartbeat, expiry timer and revocation listener. The stream sends `retry: 3000`.
Accepted: a revocation on another replica ends an open stream at the first heartbeat check that observes it (a
check that read the row before it does not); a slow or unavailable check delays that, up to `exp`.
*Source: ADR 0106.*
Tested by: `test/builder/builderEventsSession.test.ts` › stays open across several heartbeats and checks the session with each · ends at exp exactly, not a millisecond earlier, and writes nothing after it · drops an event due after exp while the expiry timer runs late, and ends the stream · ends at once when the owner’s sessions are revoked here, and only then · ends at the next heartbeat’s check when the store no longer vouches for the session · ends right after opening when the revocation landed before its listener existed · keeps the stream through an outage and ends it once a check refuses the session · does not double a slow check, and a refusal after the deadline still ends the stream · drops every listener and timer when the client goes away first · refuses to open a stream it cannot bind to a session · keeps the owner scope: another user’s session cannot open the draft
Tested by: `test/builder/builderEventsRoutes.test.ts` › rejects with 401 when the request carries no session cookie to bind the stream to · ends the open stream on the wire when the owner signs out on this replica

## Return paths

<a id="aut-64"></a>**AUT-64** — The kernel accepts a `return` value only as a root-relative path: it starts with `/`,
its second character is neither `/` nor `\`, and it holds no C0 control character or DEL; anything else is dropped
(`null`), never normalised. `GET /api/v1/auth/login` (old bookmarks) redirects to the web UI's `/login`, with
`?return=` only for a value that passes; `GET /login/:providerId/start` hands the provider only a passing value; the
OIDC callback redirects to `publicBaseUrl` plus the passing value from its pending state, else the default path. The
password sign-in takes no return value.
*Source: #1254 (no ADR).*
Tested by: `test/auth/returnPath.test.ts` › GET /login drops a return value a browser would resolve off-origin · GET /login keeps an ordinary same-origin path · GET /login/:id/start hands the provider only a safe return path · the OIDC callback falls back to the default path for a crafted pending state

## First-user setup

<a id="aut-36"></a>**AUT-36** — `POST /api/v1/auth/setup` first compares the body field `setup_token` in constant time
(SHA-256 both sides; non-string, empty or over 512 characters refused before hashing) with this boot's token; a miss is
`403 auth.setup_token_invalid`, before the body is validated; no header spelling. Wrong tokens pass the sign-in
limiter's client and account layers ([AUT-37](auth-gates.md#aut-37)) in an instance of their own without the global layer,
one pair per client: past them, `429 auth.rate_limited` with `Retry-After` before the compare, the right token included;
the shared TCP peer is not braked, so one sender cannot lock out every client behind a proxy. The token is `ADMIN_SETUP_TOKEN` (16–512
characters, empty = unset, never logged; out of range fails the boot), else a generated 24-byte base64url value stored
set-if-absent in `platform_settings` `auth.setup_token` (shared by replicas and restarts), printed once per boot, deleted
in the transaction that creates the first administrator; a boot that finds setup done clears a leftover. A boot with
no user and no active `local` provider generates and prints none, keeps a stored one, logs that the wizard is closed,
reports `setup_token_required: false` unless `ADMIN_SETUP_TOKEN` is set, and keeps the wizard closed until a restart
(`410 auth.setup_disabled` if `local` is switched on meanwhile). The process keeps
the token it read at boot: a generated one until the restart after the first administrator exists, a configured one on
every boot. Until then a set-up instance answers without the valid token `403`, with it the state's `410`
(`auth.setup_no_local_provider` without the local provider, else `auth.setup_locked`), and
`/providers` reports `setup_token_required: true` beside `setup_required: false`. Nothing opens the
wizard without a token: no bind address, no header, no `PUBLIC_BASE_URL` (the desktop app's exemption went with it,
ADR 0481). `resolveSetupState` (`available`,
`disabled_at_boot`, `no_local_provider`, `locked`) is the one source for `setup_required` and `setup_state` (the state
itself, so the setup screen says "already set up" only for `locked`) on `GET /api/v1/auth/providers`
and for the handler's `410 auth.setup_disabled` / `auth.setup_no_local_provider` / `auth.setup_locked`.
`createFirstAdmin` runs in one transaction: `lock_timeout` 2 s, `LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE`, count,
insert (role `admin`), audit `auth.first_admin_create`, token delete, commit; the password is hashed before; a lock wait
past 2 s is `409 auth.setup_in_progress`; a writer that won first, `410 auth.setup_locked`. The env seed
(`ADMIN_BOOTSTRAP_*`) uses the same path, so replicas seed one administrator and the loser logs a skip. The wizard's argon2 takes
a slot of the sign-in limiter's capacity (`503 auth.busy` with `Retry-After`). Accepted: a generated token stays in the
log; log or database readers can finish setup first; `setup_state` tells an anonymous caller that a closed wizard's
instance has no account.
*Source: ADR 0103; ADR 0481.*
Tested by: `test/auth/setupRoute.test.ts` › a client past its free wrong tokens gets 429 with Retry-After, even with the right token · other clients' wrong tokens never block the right token from a clean client · never brakes the shared TCP peer · a missing token is refused with 403 before the store is touched or the body is read · a wrong, truncated or non-string token is refused with 403 · the token travels in the body only — a header copy is not a second credential · setupAllowed=false, table emptied since boot: discovery says no setup AND the handler refuses · setupAllowed=false with a user present: 410 auth.setup_locked, not auth.setup_disabled · a user already exists: both report locked, and the fast path answers before the lock · discovery names why the wizard is closed, and reports locked only while a user exists · no local provider: discovery says no setup and the handler answers 410 auth.setup_no_local_provider · a writer that won between the fast path and the lock → 410 auth.setup_locked, no session · lock_timeout (55P03) → 409 auth.setup_in_progress, no session · after setup, the right token still cannot create a second admin · after setup, the token gate stays: no token is 403, not 410, and discovery still asks for it
Tested by: `test/auth/setupToken.test.ts` › accepts exactly the expected value · refuses everything else · is base64url, 32 characters, and fresh every call · generated: persists the token, logs it exactly once, and gates the wizard with it · generated: a token another replica already stored wins over this boot’s candidate · generated: a store failure still gates the wizard, with a replica-local token · env: gates with the configured token and never prints it · not needed: clears a token left over from a finished setup · an empty ADMIN_SETUP_TOKEN= line means unset instead of failing boot · a token shorter than 16 characters fails boot and names the variable · a token longer than the matcher accepts fails boot instead of never matching · every open wizard generates a token · no users but no local provider: the wizard is closed, so no token · the wizard is open at boot only with no user and an active local provider · no local provider: prints no token, says why the wizard is closed, keeps a stored token · env, no local provider: the gate stays, the log does not point at a wizard · a valid token parses through; the dropped desktop flag is ignored, not an error
Tested by: `test/auth/userStoreFirstAdmin.test.ts` › created: BEGIN → bounded wait → lock → COUNT → INSERT user → audit → token delete → COMMIT · the lock is requested after the wait is bounded and before the emptiness check · not_empty: the COUNT sees a user → ROLLBACK, nothing written · lock timeout: rolls back, releases, and rethrows the 55P03 error
Tested by: `test/auth/userStoreFirstAdmin.pg.test.ts` › writes the audit row and consumes a persisted setup token in the same transaction · replicas claiming concurrently all end up with the same token · a restart keeps the stored token instead of rotating it · ${N} concurrent calls with distinct emails create exactly one admin · ${N} concurrent calls with the same email: one admin, no unique violation · waits for an uncommitted OIDC first sign-in, then reports not_empty · a lock held past ${FIRST_ADMIN_LOCK_WAIT_MS}ms fails fast with 55P03
Tested by: `test/auth/setupRouteConcurrency.pg.test.ts` › ${N} parallel requests with distinct emails create exactly one admin · ${N} parallel requests with the same email: one admin, never a 500
Tested by: `test/auth/bootstrap.test.ts` › seeds through the atomic first-admin path, once · another replica seeding first is a logged skip, not a crash
Tested by: `test/auth/loginRoute.test.ts` › refuses with 503 auth.busy while every argon2 slot is taken
Tested by: `test/auth/loginRateLimiterFairness.test.ts` › unknown browsers cannot hold the in-flight slot reserved for known ones

<a id="aut-65"></a>**AUT-65** — Beyond [AUT-36](#aut-36): a refused setup token logs one line with the socket
peer; the created administrator is logged with e-mail, id and socket peer. A generated token that cannot be stored is
valid on this replica only, and the boot log says so. Order after the token and the setup state: body validation, the
optional `anthropic_api_key` (back-compat): not starting with `sk-ant-` → `400 auth.setup_invalid_anthropic_key`, a
key the provider rejects → `400 auth.setup_anthropic_key_rejected`, both before any user exists; an inconclusive ping
is logged and accepted. Then the capacity slot, the hash and `createFirstAdmin`; after it the key is seeded into the
kernel scope (a failed vault write is logged, no consumer reactivated, and setup still succeeds; the response says
`anthropic_key_stored`, false then); success sets the session cookie and the device cookie bound to the row and hash just
written. `/api/v1/setup` is no public path (401) and stays a kernel-reserved root no plugin may claim.
*Source: ADR 0103.*
Tested by: `test/auth/setupRoute.test.ts` › rejects keys without the sk-ant- prefix with 400 and creates no user · surfaces a 401 from the Anthropic ping as 400 setup_anthropic_key_rejected · succeeds without anthropic_api_key, no vault writes, no reactivate · says anthropic_key_stored: true after the seed, and false when the vault write failed · leaves the field out when no key was sent
Tested by: `test/auth/setupToken.test.ts` › generated: a store failure still gates the wizard, with a replica-local token
Tested by: `test/auth/loginRoute.test.ts` › refuses with 503 auth.busy while every argon2 slot is taken
Tested by: `test/auth/staticPublicPathsClosedSet.test.ts` › 401s {path} with no session
Tested by: none for the peer log lines and the reserved root
