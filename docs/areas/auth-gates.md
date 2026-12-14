# Authentication and secrets — rules (sign-in limiting, principals, request trust, Teams SSO)

<!-- Part 6 of the auth spec; see auth.md for the list of parts and the "Tested by" form. -->

**Code:** `kernel/src/auth/{loginRateLimiter,clientAddress,loginDeviceCookie,loginDevices,loginAccount,teamsSsoGate,teamsSsoVerifier}.ts`,
`kernel/src/routes/authLogin.ts`, `kernel/src/http/requestTrust.ts`, `kernel/src/platform/teamsSsoAudiences.ts`,
`…/harness-channel-sdk/src/principal.ts`
**Decisions:** [ADR-0109](../adr/REDIRECTS.md#0109) sign-in limiting, [ADR-0110](../adr/REDIRECTS.md#0110) principals,
[ADR-0463](../adr/0463-a-named-set-of-people-is-a-group-in-code.md) group and member in code,
[ADR-0111](../adr/REDIRECTS.md#0111) request trust boundary, [ADR-0114](../adr/REDIRECTS.md#0114) Teams SSO routes

## Password sign-in limiting

<a id="aut-37"></a>**AUT-37** — The limiter runs in `POST /api/v1/auth/login/:providerId` before `provider.verify`;
there is no account lockout, and a router without a limiter still limits. Client keys: `device` (a genuine device cookie
for this account), `address` (an address a trusted hop vouched for), `shared` (the TCP peer, including any fallback to
it). `AUTH_LOGIN_CLIENT_ADDRESS` is `socket` (default), `xff:<n>` counted from the right (n 1–8) or `header:<name>`;
anything else fails the boot; the limiter never reads `req.ip`; IPv6 clients are keyed by `AUTH_LOGIN_IPV6_PREFIX` bits
(32–64, default 64). Client layer (`address` keys only): a leaky bucket of failures, burst 100, then one per 6 s; full →
`429 auth.rate_limited` with `Retry-After` (at most 15 s). Account layer, per (account, client) pair: five free failures,
then a wait of 1 s × 2^(failures − 5), capped at 2 minutes; a success clears the pair; a pair is forgotten 30 minutes
after its last failure; a pending attempt counts as a failure at admission. Global layer: at most
`AUTH_LOGIN_MAX_INFLIGHT` (1–16, default 4) verifications at once and 300 admitted attempts a minute (`503 auth.busy`);
one in-flight slot (none when the cap is 1) and 60 of the 300 are reserved for `device` attempts. Other thresholds are
module constants (at most 10,000 tracked keys).
*Source: ADR 0109.*
Tested by: `test/auth/loginRoute.test.ts` › while blocked, even the correct password is refused without being verified · without a loginLimiter dep the router still limits · xff:1 keys by the right-most X-Forwarded-For entry; a forged left-most entry changes nothing · socket ignores X-Forwarded-For entirely · unknown-email spam from one client trips the client layer · the 6th wrong password for one account from one client answers 429 with Retry-After · a correct sign-in after the block resets the pair: the next typo is a 401 again · on one pair, each wait stays within the 2-minute cap · holds at most the unreserved in-flight slots for unknown browsers; the next gets 503 auth.busy · a verify that throws still releases its slot · documents every knob in .env.example
Tested by: `test/auth/loginLockoutDos.test.ts` › one sender exhausting it cannot stop other users with the right password · AUTH_LOGIN_IPV6_PREFIX=48 folds the allocation into one client key · cannot drain the capacity for a browser with a device cookie
Tested by: `test/auth/clientAddress.test.ts` › accepts socket, xff:1..8 and header:<name> · rejects anything else, so a typo stops the boot instead of weakening the key · returns the TCP peer and ignores a spoofed X-Forwarded-For and req.ip · xff:1 takes the right-most entry · a spoofed left-most entry never changes the key · returns the header an edge sets, with a socket fallback when absent · marks the socket peer shared, and an address a trusted hop vouched for not · a fallback to the socket peer is shared too, whatever the policy · two addresses in one /64 share a key; another /64 does not
Tested by: `test/auth/loginRateLimiter.test.ts` › admits a burst of clientMaxFailures failures, then refuses with a short integer Retry-After · pinned semantics: once full, ONE failure per drain step (6 s), each wait at most 15 s · 5 free failures, then blocks of 1 s, 2 s, 4 s … capped at 120 s · lockout-DoS: an attacker blocking (victim, attacker) leaves (victim, victim-client) open · a success clears the pair but not the client layer · forgets a pair accountStateTtlMs after its last failure · pins the documented thresholds · acquireSlot() refuses once the unreserved slots are held, and recovers on release · refuses unknown browsers past the unreserved part of the per-minute budget · attempts refused by the client or account layer never consume global budget · parallel attempts are counted at admission: the free budget cannot be raced · once the free budget is spent, one attempt per pair at a time
Tested by: `test/auth/loginRateLimiterFairness.test.ts` › refuses that address once its burst is spent; another address is unaffected · keeps no per-client state for it · many client keys fill the budget for unknown browsers; a device-keyed attempt still gets in · known browsers may use the whole budget, the reserve included, and no more · with AUTH_LOGIN_MAX_INFLIGHT=1 there is nothing to reserve

<a id="aut-38"></a>**AUT-38** — The device cookie `idaria_login_device` is minted only by a successful password sign-in
and the first-user wizard, bound by HMAC to the verified account and the credential epoch that sign-in checked, valid
365 days, and kept on logout; all device cookies of one account count as one client. The account key folds further than
the database (`loginAccountKey`: NFKD, combining marks dropped, lower-cased, dotless ı and final ς folded); a local
sign-in succeeds only for an account whose stored address folds to the key the attempt was counted under. Every
well-formed attempt that did not prove the password answers `401 auth.invalid_credentials` after one argon2 verify (a
dummy hash on a miss); `user_disabled` only behind a correct password; a malformed body or an over-long password is `invalid_credentials` before the provider's
lookup and without argon2 (with a device cookie the route may already have read the account's credential epoch). The first refusal per
scope and client per minute writes one `auth.login_rate_limited` row (without the account), the first failure per pair
per minute one `auth.login_failed` row; neither records typed text. Accepted: counters live per process (a restart clears
them, replicas multiply ceilings); under `socket` one sender can hold browsers without a device cookie at the 2-minute
wait; distributed guessing is bounded only by the global layer, and a wrong `xff:<n>` lets a client choose its key.
*Source: ADR 0109.*
Tested by: `test/auth/loginDevices.test.ts` › reads back what it minted, for that account only, within the cookie size cap · refuses an expired, re-pointed, foreign-key, older-format or malformed value · mints under the epoch the sign-in checked, never the one the account has by then · honours a current cookie, and no longer once the epoch moves
Tested by: `test/auth/loginDeviceRevocation.test.ts` › GET /me sets no device cookie, so a session alone buys no budget · six device ids for one account still get five wrong guesses in all · after a reset, earlier cookies are only the shared address: no extra guesses · the sign-in that proved the old password gets no cookie the new password counts
Tested by: `test/auth/loginRateLimiterFairness.test.ts` › every device id of one account shares that one pair
Tested by: `test/auth/loginRoute.test.ts` › a device cookie from an earlier sign-in keeps the administrator out of the attacker’s budget · a forged, expired, foreign, stale or old-format device cookie falls back to the address key · account keys are normalised: case and whitespace do not open a new budget · a disabled account answers invalid_credentials for a wrong password, user_disabled only for the right one · audits the first refusal of an episode, without the account · records failed passwords once per account and client per minute, never the password
Tested by: `test/auth/loginAccount.test.ts` › folds a capital dotted İ (U+0130) to a plain i, as Postgres LOWER() does · drops the combining dot JavaScript adds, and folds the dotless ı · folds a final ς and a capital Σ to σ wherever they stand · folds compatibility forms (NFKD): fullwidth letters, ligatures, the Kelvin sign
Tested by: `test/auth/loginAccountFold.pg.test.ts` › every pair of spellings this LOWER() treats as one account has one bucket key · spellings of one account share one guessing budget through the router
Tested by: `test/auth/localPasswordProvider.test.ts` › refuses an account the table matches beyond the limiter’s fold, even with the right password · signs in under a spelling the table matches like Postgres LOWER() does · rejects unknown user with invalid_credentials (not unknown_user) · rejects a disabled user with a wrong password as invalid_credentials · pays argon2 for a disabled account, like an unknown address does · refuses an over-long password before the lookup and before argon2
Tested by: `test/auth/loginRateLimiter.test.ts` › flags the first refusal per (scope, client) and again after reportIntervalMs
Tested by: `test/auth/loginFailureAudit.test.ts` › writes one row and one log line per (account, client) per minute — never the password
Tested by: none for "the device cookie survives logout"

<a id="aut-66"></a>**AUT-66** — An unknown or non-password provider is `404 auth.unknown_provider` before the limiter, with no
budget and no argon2. Every refusal carries `Retry-After` and `retry_after_s`, sets no cookie and calls no `verify`;
anything but a successful sign-in, a throwing `verify` included, is a failure, and the global slot is released in a
`finally`. A refusal episode logs `[auth] login refused (<scope> limit) client=<key> retry_after_s=<n>` and audits
target `login-client:<key>`, or `login:capacity` for the global scope. Failure audit tracks at most 10,000 pairs a
minute; beyond them the minute's further failures share one `auth.login_failed` row with target
`login:failures-overflow`. The client address of `xff:<n>` / `header:<name>` must parse as an IP once a port, IPv6
brackets and `::ffff:` are stripped; a missing header, fewer than n entries or junk fall back to the socket peer (a
`shared` key). The boot logs `[auth] login rate limiter armed (client address=…, IPv6 prefix=/…, max in-flight=…)`.
Admin reset and re-enable clear every pair of the account under its folded key (`clearAccount`); a save that leaves an
active account active clears nothing. Accepted: a restart is the out-of-band unlock; accounts whose addresses fold
together share every pair.
*Source: ADR 0109.*
Tested by: `test/auth/loginRoute.test.ts` › an unknown provider stays 404 and consumes no budget · a verify that throws still releases its slot · audits the first refusal of an episode, without the account
Tested by: `test/auth/loginFailureAudit.test.ts` › folds a spray past the tracking cap into one overflow row per minute
Tested by: `test/auth/clientAddress.test.ts` › falls back to the socket peer when the header is missing or shorter than n · falls back to the socket peer when the entry is not an IP address · strips a port and IPv6 brackets before validating · normalises the IPv4-mapped IPv6 form a dual-stack listener reports · describes a policy in its own env spelling (boot log line)
Tested by: `test/auth/adminUsersRoute.test.ts` › POST /:id/reset-password clears the backoff under the folded (lower-cased) account key · a real re-enable is one row, clears the sign-in backoff and forgets the devices · an unchanged save of an active account writes nothing, audits nothing and unlocks nothing

<a id="aut-67"></a>**AUT-67** — The device cookie value is `v3.<id>.<exp>.<ep>.<tag>`: `ep` fingerprints the credential
epoch (SHA-256 over the `users` row id and password hash of an active row; none for a disabled, missing or hash-less
row), `tag` is an HMAC-SHA256 over the device key (`<providerId>:` plus the stored address, ASCII letters
lower-cased: `loginDeviceAccountKey`, not the limiter's fold), id, expiry and `ep`; both keys derive from the session signing key,
so rotating it voids every device cookie. The cookie is HttpOnly, `SameSite=Lax`, `Path=/`, `Secure` by
`requestIsSecure`; `v2` cookies no longer read. A request is a known browser only when its typed address has the
cookie's device key and the lookup lands on the row and epoch it was minted under. The epoch is looked up only for a
cookie whose tag checks, one lookup at a time per device key, cached 10 s; admin create, reset, status change and delete
call `loginDevices.forget`. A failed lookup counts the browser as unknown (warned at most once a minute) and never fails
a sign-in. Accepted: re-enabling without a reset lets earlier cookies count again; a cookie holder observes a disable as a
budget change; another replica may honour a revoked epoch for up to 10 s after a lookup completes, plus that lookup's duration when it read the old epoch before the change.
*Source: ADR 0109.*
Tested by: `test/auth/loginDevices.test.ts` › refuses an expired, re-pointed, foreign-key, older-format or malformed value · is null for a missing, disabled or hash-less account · mints for the verified account by its stored address, and checks the typed one by ASCII case only · never counts one account’s cookie for another the users table keeps apart · reuses a looked-up epoch for ${String(EPOCH_CACHE_TTL_MS)} ms; forget() re-reads at once · concurrent checks for one account share one lookup · a failing lookup counts the browser as unknown and warns at most once a minute
Tested by: `test/auth/loginDeviceRevocation.test.ts` › a disabled account’s cookies do not count while it stays disabled · cookies of a deleted account are no known browsers
Tested by: none for "rotating the signing key voids every device cookie"

## Principals

<a id="aut-39"></a>**AUT-39** — `Principal` (channel SDK) is `{ kind: 'user', userId } | { kind: 'group', groupKey }`;
`PRINCIPAL_KINDS` is exactly `user`, `group`. `canonicalizePrincipalRef` is the one rule: user references trimmed and
lower-cased, group keys trimmed only. The wire form is `user:<id>` / `group:<key>` (`role:<key>` is an unknown
prefix, [AUT-56](#aut-56)); `parsePrincipal` splits on the first
separator and canonicalises; an empty reference (`makePrincipal`) or an unknown prefix gives `undefined`, never a user;
a user and a group are never equal. A principal says who, never what they may do: the module evaluates no permission.
Consumers canonicalise on write and on read with the same rule (credential store, credential ask store, audience grant
store, Conductor's `canonicalizePrincipalId`). Accepted: a person's other identifiers (session `sub`, `idaria_user_id`,
`users.id`, the channel forms) stay separate namespaces; `conductor-core` has its own `Principal` type; lower-casing user
ids assumes case-insensitive id sources.
*Source: ADR 0110.*
Tested by: `test/principal.test.ts` › is exactly the two kinds `principal_kind IN (user, group)` allows · reads the kind-appropriate field · user ids fold case, because the binding match is a case-sensitive = · group keys keep their case, because createGroup writes them verbatim · the two rules actually differ for the same input · canonicalizes per kind · splits on the FIRST colon — a platform id like `user:teams:<oid>` survives whole · round-trips through formatPrincipal · canonicalizes what it parses · refuses an empty reference rather than minting an unmatchable principal · returns undefined — never a user — for anything unparseable · a group is never a user, even spelled identically · same kind + same ref is equal · canonicalizePrincipalId is byte-identical to the user rule
Tested by: `test/resolveTurnOwnerPrincipal.test.ts` › a resolution failure degrades to no principal, not a guessed one
Tested by: `test/postgresCredentialStore.pg.test.ts` › finds an active grant through a differently-cased principal spelling
Tested by: `test/credentialKeychainDataModel.test.ts` › activeGrant matches a principal across the #333 user-canonicalisation rule · activeGrant re-canonicalises a RAW, not-yet-canonical principal literal
Tested by: `test/postgresCredentialAskStore.pg.test.ts` › #778 S1: an omitted owner is derived from the credential, in its canonical spelling
Tested by: none for "who, never may"

<a id="aut-56"></a>**AUT-56** — The principal kind of a named set of people is `group`, never `role`.
`parsePrincipal('role:x')` is `undefined`; a targeted send, an availability entry or an access-scope
binding in the old form is refused as an invalid principal with a message naming `group:<key>`. Core
migration `0154_group_principals.sql` renames `audience_role_grants` / `audience_role_denials` to
`audience_group_*` (`group_key`), rewrites `role:<key>` to `group:<key>` in
`agent_availability_principals` and `plugin_access_scope_grants` (CHECKs follow; the binding column
admits 321 characters so a principal stored at the limit survives, the kernel writes at most 320), and
the kind `role` to `group` in the credential tables, `audience_direct_*` and `dev_job_gates`;
`dev_repos.approver_role_key` becomes `approver_group_key`. Routes: `/api/v1/admin/audience-grants/groups`
and `/groups/deny` with `groupKey`. A principal `group:<key>` and a scope id `group:<groupRef>` (owner
scope of a skill or memory partition, a Teams team) never meet: `Principal` and `ScopeId` are different
unions, no module calls both `parsePrincipal` and `parseSessionScope`, no column stores both, and a
sender's routing principal is always `user:…`. Accepted: no rollback past the migration; a plugin that
hands a scope string to a targeted send gets "no members", not "invalid principal".
*Source: ADR 0463.*
Tested by: `test/groupPrincipalScopeSeparation.test.ts` › ADR 0463 — a group principal and a group scope never meet
Tested by: `test/groupRenameMigrations.pg.test.ts` › renames the audience tables and rewrites stored principals and kinds · a binding stored at the length limit still fits: the new prefix is one character longer
Tested by: `test/principal.test.ts` › is exactly the two kinds `principal_kind IN (user, group)` allows

## Request trust boundary

<a id="aut-40"></a>**AUT-40** — `TRUSTED_PROXY_ADDRESSES` is Express's `trust proxy`: IPs, `IP/bits` blocks or the aliases
`loopback`, `linklocal`, `uniquelocal`, at most 16; empty (default, or `none`) trusts no hop; a bare number, `true`, a
`/0` block or anything else fails the boot with its reason. `requestIsSecure` reads `req.secure` (under
`PUBLIC_SCHEME=auto`), never a header, for all three cookie writers (session, login device, OIDC PKCE).
`PUBLIC_SCHEME` (`auto` | `https` | `http`, default and empty `auto`; anything else fails the boot) is the administrator's
statement for a TLS proxy that cannot be named; it governs the cookies and the pairing descriptor's `wss://`/`https://`
alike. Security decisions never read `req.ip`, `req.ips` or `req.protocol`; the sign-in limiter has its own address
policy and the dev loopback guard reads the socket peer. Accepted: `PUBLIC_SCHEME=https` (and the UI's
`WEB_UI_PUBLIC_SCHEME`) cannot be checked, and on plain HTTP every login fails; an alias or block trusts its whole
range, and a compose network block contains the bridge gateway, so it trusts every client on the Docker host (where
`loopback` does not match a host proxy: it arrives from a bridge address); no shipped topology names a proxy; `X-Forwarded-Host` stays client-settable on the pairing path, bounded by
`IDARIA_UI_PUBLIC_WS_URL`.
*Source: ADR 0111.*
Tested by: `test/http/requestTrust.test.ts` › reads an unset, empty or whitespace value as trusting no hop · accepts `none` as the spelled-out form of the same thing · takes Express's subnet aliases, lower-cased · rejects a hop count, and says why a count is not the fix · rejects `true` — the setting this replaced · rejects a /0 block — it is `trust proxy = true` wearing a netmask · rejects hostnames, junk and a malformed block · rejects a list longer than any shipped topology has hops · is false for the rejected ones, so boot reports a config error · accepts exactly the three modes, trimmed · rejects anything else, so a typo is a boot error and not a silent default
Tested by: `test/http/cookieSecure.test.ts` › a forged x-forwarded-proto on a direct HTTP connection sets no Secure · ignores a multi-valued forged header · still ignores it when a DIFFERENT proxy address is the trusted one · honours x-forwarded-proto from a proxy the administrator named · marks nothing Secure when that same trusted hop reports http · accepts a CIDR block, not just a bare address · `https` marks every auth cookie Secure behind a proxy that sets no header · `http` marks none of them, even on a header from a trusted hop · `auto` is the default an app that sets nothing gets
Tested by: `test/pairingDiscovery.test.ts` › resolveScheme: a raw x-forwarded-proto does NOT make the scheme https · resolveScheme: a trusted hop reporting https (req.secure) → wss
Tested by: `test/auth/clientAddress.test.ts` › returns the TCP peer and ignores a spoofed X-Forwarded-For and req.ip
Tested by: `test/devEndpoints/loopbackOnly.test.ts` › is not defeated by a spoofed X-Forwarded-For
Tested by: none for the `PUBLIC_SCHEME` wiring into the pairing descriptor

## Teams SSO routes

<a id="aut-41"></a>**AUT-41** — A plugin route registered with `auth: 'teams-sso'` is guarded by the kernel's gate, bound
once per route entry: it reads `Authorization: Bearer` and nothing else; a session cookie neither opens nor is consulted.
The verifier accepts a token only with `alg` RS256 and a valid signature against the tenant's Entra keys (`kid`
required); `tid` the tenant of a configured bot and `iss` its v2 or v1 issuer; `aud` that bot's app id (bare, or
`api://<host>/<appId>` only for the instance's own host); `azp`/`appid` one of Microsoft's Teams/M365 clients (7 ids);
`scp` and `oid` present (never app-only); no foreign `idp` (guests refused); `exp` required and `exp`/`nbf` within 5
minutes of skew; at most 16 KB. Audiences are the bots of the installed, active Teams channel (its `teams_bots` plus the
legacy app id/tenant pair), read per request; with none, every token is refused and no key is fetched. Only a
configured tenant reaches key discovery; keys are cached 1 hour per tenant; an unknown `kid` refetches at most every 5
minutes; a failed fetch backs off 60 s and keeps cached keys; fetch timeout 5 s; concurrent refreshes share one fetch.
Every failure is one `401 auth.teams_sso_required` ("Microsoft Teams sign-in required") with `WWW-Authenticate: Bearer`,
`Cache-Control: no-store`, `Vary: Authorization`; the reason goes to the log only; a verifier crash is a refusal. The
handler gets `req.teamsSsoUser = { oid, tenantId, appId, upn? }`, cleared first by the gate. A real Teams tab also needs
"Expose an API" on the bot's app registration. Accepted by the owner: every member of a bot's tenant passes; the
administrator's grant of the prefix is the consent (narrowing: Entra "Assignment required", a handler check on `oid`, or an
access scope).
*Source: ADR 0114; ADR 0449.*
Tested by: `test/platform/teamsSsoRouteAuth.test.ts` › an administrator session cookie alone does NOT open it · a session cookie next to a forged token is still refused · a deactivated teams-sso route answers 404, not 401 · ${label} → 401 with the generic body, reason only in the server log · valid Teams token → 200, and the handler sees the verified user · a request cannot smuggle its own teamsSsoUser past the gate
Tested by: `test/auth/teamsSsoVerifier.test.ts` › extracts a bearer token and rejects everything else · accepts a valid delegated Teams token and returns the user · accepts the v1 shape: sts issuer, api:// audience, appid, upn · refuses an expired token · refuses a token that is not yet valid · refuses a token whose issuer names another tenant · refuses a token for another audience · refuses an api:// audience on a host that is not this deployment · accepts only the bare app id when no deployment host is configured · refuses a guest account (foreign idp), accepts idp = issuer · refuses a forged signature · refuses a tampered payload under the original signature · refuses an app-only token (roles, no scp) · refuses a token issued to a non-Teams client · refuses alg 'none' and HS256 · refuses garbage and oversized tokens · refuses every token while no Teams bot is installed · follows the audience source per call · refuses a token from another tenant without fetching its keys · fetches the keys once and serves later tokens from the cache · shares one in-flight fetch between concurrent requests · an unknown kid does not refetch within the floor · backs off after a failed key fetch instead of refetching per request · a failed refresh keeps serving the keys it already had
Tested by: `test/platform/teamsSsoAudiences.test.ts` › no channel-teams installed → no audiences · an inactive or errored channel-teams → no audiences · the legacy scalar bot resolves through the Microsoft 365 integration · teams_bots[] (JSON string form) merges with the legacy bot, deduplicated · a half-set scalar pair describes no bot
Tested by: none for the 5 s fetch timeout, `Vary: Authorization` and the crash-as-refusal path
