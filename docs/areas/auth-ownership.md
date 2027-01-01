# Authentication and secrets — rules (plugin OAuth, ownership, directory connect, request identity)

<!-- Part 7 of the auth spec; see auth.md for the list of parts and the "Tested by" form. -->

**Code:** `kernel/src/plugins/oauth`, `kernel/src/routes/{chatSessionAccess,chatSessions,adminAgents,adminCredentials}.ts`,
`kernel/src/platform/agentIdentityStore.ts`, `kernel/src/channels/channelIdentityLinks.ts`,
`kernel/src/directory/directoryConnectRoutes.ts`, `kernel/src/auth/{requestIdentity,signedInMounts,verifiedCaller}.ts`,
`kernel/src/http/kernelAppStandIn.ts`

## Plugin OAuth broker

<a id="aut-42"></a>**AUT-42** — Plugin OAuth 2 runs in one generic kernel engine driven by the manifest's
`oauth_providers` descriptors (`id`, `authorize_url`, `token_url`, `token_auth_style`, `pkce`, `extra_authorize_params`,
`client_id_field`, `client_secret_field`); a setup field of type `oauth` names one by `provider`. There is no
per-provider class and no runtime-registered provider; `{field}` placeholders in the URLs are filled from the plugin's
config (a missing field throws); token styles are `body_form` (default), `body_json`, `basic`. The plugin brings its
own app: client id from its config, client secret from its vault namespace, through one resolver for broker and
token accessor. Tokens are one JSON value per plugin and field in the vault under `oauth.<fieldKey>`. `POST
/api/v1/install/oauth/start` is session-gated; `/api/v1/install/oauth/callback` is a static public path served by its
own router. The callback trusts only `state`: a JWT, HS512, issuer `idaria`, audience `plugin-oauth`, 10 minutes,
signed with the session key, carrying `flowId`, `pluginId`, `providerId`, `fieldKey`; a token without that audience is
refused. The PKCE verifier (S256) and scopes stay in an in-memory pending-flow store for 10 minutes; the callback takes
the flow once and refuses (`expired`) a missing flow or one of another plugin. The callback never throws to the browser:
every outcome redirects with `connected=ok|error` and a short reason (`missing_state`, `bad_state`, `expired`,
`no_code`, `not_configured`, `exchange_failed`, a sanitized provider error); after success the plugin is re-activated
best effort. `ctx.oauthTokens` exists only with an `oauth` setup field; `get(fieldKey)` returns only an access token,
refreshing inside the kernel when less than 5 minutes are left (a token response without `expires_in` has an unknown
expiry and is never refreshed for age; a malformed one is refused); concurrent calls of one plugin and field share one
refresh, a failed one is not kept, and a reconnect or disconnect during it stays; a rotated refresh token replaces the
stored one, an omitted one keeps it; failures are `not_connected` or `refresh_failed`; refresh token and client secret never reach the
plugin. The readiness tracker judges freshness with the same rule, and a plugin's tools are listed and dispatched only
when both its own status and the tracker say ready. Accepted: pending flows are per process; only authorization code
with optional PKCE and refresh is supported; state and session tokens differ only by audience.
*Source: ADR 0164.*
Tested by: `test/oauth/engine.test.ts` › MS fixture: exchangeCode posts the form body to the interpolated token URL · Atlassian: exchangeCode posts a JSON body with creds + code_verifier · basic style sends Authorization: Basic and omits creds from the body · interpolation throws when a referenced config field is absent · pkce descriptor without a challenge/verifier is rejected · MS fixture: refreshAccessToken sends grant_type=refresh_token + propagates rotated RT
Tested by: `test/oauth/brokerService.test.ts` › start: missing client_secret throws OAuthBrokerError (409) · start: missing client_id throws OAuthBrokerError (409) · callback: exchanges the code, persists tokens, redirects connected=ok · callback: replay of a consumed flow is rejected (single-use) · callback: user-deny stores nothing and redirects with the error reason · callback: a tampered/garbage state lands on the store list with bad_state · callback: a failed token exchange redirects connected=error, stores nothing
Tested by: `test/auth/requestIdentity.test.ts` › serve the two OAuth callbacks from their own routers, without a session
Tested by: `test/auth/staticPublicPathsClosedSet.test.ts` › holds exactly one entry per core-owned exemption, and no others
Tested by: `test/oauth/state.test.ts` › signOAuthState + verifyOAuthState round-trip · verify fails with wrong key · verify fails for tampered token · verify fails for expired token · verify fails when a required claim is missing · verify rejects JWTs without the plugin-oauth audience
Tested by: `test/oauth/pendingFlows.test.ts` › take returns the flow and removes it · TTL drops the flow after the configured window
Tested by: `test/oauth/pkce.test.ts` › computeCodeChallenge matches RFC 7636 §4.4 sample vector
Tested by: `test/pluginContextOAuthTokens.test.ts` › throws not_connected when no token is stored · returns the stored token without refreshing when still fresh · lazily refreshes an expired token and rotates the stored refresh token · keeps the old refresh token when the provider omits a new one · throws refresh_failed when expired with no refresh token · throws refresh_failed when the refresh request is rejected, leaving tokens intact
Tested by: `test/oauth/oauthReadinessTracker.test.ts` › marks a plugin with an expired, non-refreshable token as NOT ready · keeps a plugin with an expired BUT refreshable token ready · isConnected() flips to false once the cached token crosses into its refresh margin
Tested by: none for the refusal of a flow of another plugin

## Ownership and concurrent writes

<a id="aut-43"></a>**AUT-43** — A web chat belongs to the account that created it: `ownerUserId` is the session's `sub`
(local: lower-cased e-mail; Entra: IdP subject), stamped by the server on the first PUT, or on the first turn of a chat that is not stored yet: `POST /api/chat` and
`/api/chat/stream` store it with owner, agent pin and a title from the message before the agent runs (not for a turn no
agent answers, nor without an account; a storage failure is logged and the turn runs). A body cannot set or change it
and no answer returns it. The list shows own chats only; GET, PUT, DELETE, reset and re-snapshot of another account's
chat answer `404 not_found`; a request without an account saves and lists nothing (`401 no_account`). `POST /api/chat`,
`/api/chat/stream`, `/api/chat/steer`, `/api/chat/stop` and uploads with another account's `sessionId` answer 404 before any agent
resolves (`chatSessionUse`); an unstored lower-case id is allowed, others `400 non_canonical_id`. Routine deliveries
reach only the owner's chat; kernel callers keep the unfiltered list. Legacy chats without owner belong to the
instance's only active account (cached 30 s), resolved to that account's `providerUserId` so it matches its sessions'
`sub`, else to nobody (hidden, not deleted); writing one stamps the resolved owner. A deleted account's chats stay on disk but belong to nobody: after the delete
commits, every chat with its `sub` gets `ownerDeletedAt` (server-owned, never cleared, not assignable as legacy), so a
later account with the same `sub` (a local account re-created with the address, an identity-provider account re-created
for the subject) sees none of them. Every account creation (admin route, `/setup`, env seed, and an identity-provider
sign-in that finds no account for its subject) first hides the chats still keyed to its `sub`; when that fails it creates
nothing (`500 admin_users.chats_not_hidden`, `500 auth.setup_chats_not_hidden`, `500 auth.sign_in_chats_not_hidden`
with no session; the seed leaves the wizard open). A failure at the delete is only logged. Without a running agent
runtime the hide writes the chat tree through the kernel's memory store. A debug `scope` or the default
bucket is keyed `http-<account>~<scope>`, so it is shared only between session-less API callers. Accepted by the owner:
chats from before this rule are hidden on a multi-account instance until an administrator assigns them.
*Source: ADR 0180; ADR 0330; ADR 0493.*
Tested by: `test/chatSessionDeletedAndTurnOwner.test.ts` › creates a chat that is not stored yet, owned by the caller and pinned · keeps the first pin and the first owner · pins a stored chat without a pin and leaves its content alone · creates nothing without an account or for an id a new chat may not have · mirrors the turn into the created chat and keeps it through the purge of leaked transcripts · stores a chat started through POST /chat with its owner and agent pin · stores a chat started through POST /chat/stream the same way · stores nothing for a turn no agent answers · lets the web client save the chat after the turn created it, keeping pin and owner · cuts the title of a created chat to one short line
Tested by: `test/chatSessionsOwner.test.ts` › stamps the creating account on the first PUT and lists the chat only for it · a body cannot claim or move the owner, and GET does not return it · answers 404 for every route on another account’s chat and changes nothing · a request without an account saves nothing and lists nothing · a chat turn or steer into another account’s chat answers 404 · legacy chats (no owner) belong to the only account, or to nobody · is the account when there is exactly one, else nobody; failures hide · hands a legacy chat to the only account’s session, as the kernel wires it (#2845) · a turn or steer into an unreadable chat answers 404 for anyone but its legacy owner (#2875) · returns the confirmation of a selection that already changed · an unreadable chat file counts as a legacy chat: only its resolved owner may delete or overwrite it · a steer under a debug scope reaches only the same account’s turn
Tested by: `test/memoryAccess/canaryHttp.test.ts` › ${who}: no forbidden canary in any response, apart from the known leaks
Tested by: `test/chatSessionsDeleteRoutines.test.ts` › tells another account nothing about the chat's routines and pauses none
Tested by: `test/chatSessionsDeletedAccount.test.ts` › a new account with a deleted account’s address starts without its chats, and they stay on disk · hides chats left from a deletion that could not hide them when the address is used again · creates no account when the chats could not be hidden, and the retry succeeds · keeps an account deleted when hiding its chats fails · creates the account without a running chat store · a hidden chat belongs to nobody, and hiding again keeps the first stamp · hides through the kernel’s memory store while no agent runtime is up · the env seed hides the chats before the first admin exists, and seeds nothing when that fails · the setup wizard hides the chats before the first admin exists, and creates nothing when that fails
Tested by: `test/chatSessionsDeletedAccount.test.ts` › hides the chats before the account exists, and leaves another owner’s chats alone · hides nothing when the account already exists · creates no account and mints no session when the hide fails, and the retry succeeds
Tested by: none running the production wiring of the legacy owner

<a id="aut-116"></a>**AUT-116** — A web chat its owner deleted stays deleted
([ADR-0493](../adr/0493-a-web-chat-id-is-used-once.md)). `DELETE /api/chat/sessions/:id` of a
stored chat leaves a marker `/memories/chat-sessions/<id>.deleted` (`deletedAt`, the owner's `sub`, no content) that is
never removed. For a marked id without a stored chat, `POST /api/chat`, `/api/chat/stream`, `/api/chat/steer`,
`/api/chat/stop`, an upload and `PUT /api/chat/sessions/:id` answer the owner `410 chat_deleted` and every other account
`404 not_found` ([AUT-43](#aut-43)); no agent runs and the chat is not created again. GET stays `404`, a repeated
DELETE stays `200`. Deleting an id that was never stored leaves no marker. Accepted: a deleted id cannot be used again;
a chat removed by the kernel (force-invalidate `kill`) leaves no marker and an open tab can save it again; the web
client's notice for `chat_deleted` is its own change.
*Source: ADR 0493.*
Tested by: `test/chatSessionDeletedAndTurnOwner.test.ts` › refuses the owner’s save of a chat they deleted and does not create it again · answers another account like a chat that is not theirs · remembers only a chat that was stored · leaves the id free after a removal that is not the owner’s delete · does not open a deleted chat for a turn · keeps the marker out of the chat list · answers the owner `deleted` and everyone else `not_found` · maps `deleted` to 410 chat_deleted · refuses a turn and a save from a tab that still shows a chat deleted elsewhere · tells another account nothing about a deleted chat · keeps deleting a missing or already deleted chat idempotent

<a id="aut-44"></a>**AUT-44** — `PUT /api/v1/admin/agents/:slug/identity` (identity, personality, quality) takes an
optional `expected_revision` (a non-negative integer, else 400), compared with the identity row's revision in the
statement that writes; a mismatch is `409 { error: 'identity_revision_conflict', code:
'admin_agents.identity_revision_conflict', message, expected_revision, current_revision }` and nothing is written or
rebuilt. A write equal to the stored content passes whatever revision it names. An agent without a row projects
revision 0 (a stored row starts at 1); `expected_revision: 0` means "no row yet" (an existing row or a concurrent first
insert gives the same 409); above 0 without a row is refused; the Teams manifest keeps its own fallback of 1. Without
`expected_revision` the write is unchecked. Avatar upload and removal bump the same revision. Other agent resources
follow [AGT-49](agent-model.md#agt-49). Accepted: omitting clients keep last-write-wins; an avatar change counts as a
conflict for a field save.
*Source: ADR 0216.*
Tested by: `test/agentIdentityStore.pg.test.ts` › refuses a save over a revision that moved on, and takes one at the current revision · two concurrent first saves that both saw no identity: exactly one is stored · creates the row on first save and starts the revision at 1 · clearing an avatar bumps the revision once, and never when there was none
Tested by: `test/adminAgentsIdentityRoutes.test.ts` › rejects a malformed expected_revision · refuses a write based on a stale revision with 409 and keeps the other write · GET reports the agent as unauthored and resolves the registry values · refuses a second first save: expected_revision 0 means "no identity yet" · refuses a revision above 0 for an agent without an identity row · accepts a write without expected_revision (older API clients) · accepts a write at the current revision
Tested by: none for the Teams fallback of 1

<a id="aut-45"></a>**AUT-45** — The link contract is `CoreApi.channelIdentityLinks` (channel SDK, optional,
feature-detected): `listLinkableAccounts(cookie)`, `offerLink(cookie, { channelType, userId })`, `redeemLink({
channelType, channelUserId, offerId })`, `linkOf(…)`, `unlink(cookie, …)`, bound to the calling plugin's channel types
(another plugin's type is `unsupported_channel`; `web` and `api` cannot be linked). Administrator acts pass the raw `Cookie`
of the plugin's admin request; the kernel resolves the session like `ctx.adminSession` (`no_session`, picker `null`); the
plugin never names the actor. An offer lives in kernel memory, is used up by any redeem, failed ones included; an offer
of another channel type or an unknown id is `unknown_offer`; the target must still be active at redeem. The channel
redeems with the sender the platform attested, as its turns carry it (`telegram:<id>`). Unlink is audited with the
session as actor, before the graph changes. The same resolution owns the run trace; memory tiers and the tool caller
stay per channel. A turn origin whose channel type the calling plugin does not hold is dropped (`chatAgent@1`,
`channelResolver@1`) or refused (`CoreApi.handleTurnStream`). Accepted: offers do not survive a restart; the first
plugin to claim a channel type owns it ([AUT-29](auth-identity.md#aut-29)).
*Source: ADR 0280; ADR 0302.*
Tested by: `test/channelIdentityLinks.test.ts` › a plugin links accounts of its own channel type only · refuses an offer without a session, for an unknown or disabled account, or a non-channel type · lists only active accounts, and only to an administrator session · unlink needs a session and a link, and gives the sender its own identity again · an offer is single-use, bound to its channel type, and expires · offer → redeem links the sender to the account, audited under the offering admin · refuses a missing channel user id instead of throwing · links nothing it cannot record
Tested by: `test/channelIdentityLinksDirectory.test.ts` › offers, redeems into the person cluster, audits and reports the link · a deprovisioned person can be neither offered nor reported
Tested by: `test/turnOriginGuard.test.ts` › drops the origin another plugin states, and the user that came with it, and logs it · refuses a turn that states a foreign origin: its sender is not taken without it

## Directory connect

<a id="aut-46"></a>**AUT-46** — A directory person connects a `per_user` MCP server only through Teams SSO; no connect
(bearer) link is ever sent, and no authorize URL or `state` reaches the model or a message. `POST
/api/v1/directory/connect/mcp/:serverId/start` runs only with a verified Teams caller (401): the token's `oid` must name
an active person of its tenant (`403 directory.not_a_person`); the server must exist (`404 directory.unknown_server`),
be `per_user` (`409 directory.not_per_user`) and OAuth-protected (`409 directory.not_oauth`); start failures are `502
directory.connect_failed`. The flow is keyed on the `oid`, marked `completion = 'teams-sso'`, initiator
`directory:<id>`; the answer is a `startUrl` on the instance's host, `/api/v1/directory/connect/go/<state>`, which
302-redirects only to a stored `https` authorize URL (state at most 512 characters; else 404; `no-store`,
`no-referrer`). Only the connect routes are public under `/api/v1/directory`; no session is read there. For a
`teams-sso` flow the public MCP OAuth callback exchanges nothing: its page returns `state`, `code`, `iss` to the Teams
authentication window and closes (outside Teams it says to finish in Teams), with its own CSP (script hash, the Teams SDK
with subresource integrity); each value at most 4,096 characters, a provider error at most 512, else 400. `POST
/api/v1/directory/connect/mcp/complete` takes the SSO token and `{ state, code, iss }` (`400
directory.missing_code_or_state`); a completer that is not the flow's active person, or a flow not marked `teams-sso`, is
`403 directory.completer_mismatch` and consumes the flow without storing; issuer mismatch `400 directory.issuer_mismatch`;
other failures `400 directory.connect_failed` without the error. A `teams-sso` flow never completes through the session
path, nor the reverse. Success is audited `mcp_server.oauth_connect` with the person as actor. The token then serves the
person's linked channels too. Accepted: whoever holds a flow's `state` can use it up; channels without a verified user
token have no connect of their own.
*Source: ADR 0301.*
Tested by: `test/directoryConnect.test.ts` › starts a teams-sso flow keyed on the object id of an active person · refuses a token of nobody in the directory, a deprovisioned person, and a service server · runs no route without a verified Teams user, also when the refusal cannot be sent · redirects only to a stored https authorize URL · opens only the connect routes, nothing else under /api/v1/directory · embeds the payload as escaped JSON, not as script source · completes only for the same person; another token consumes the flow and stores nothing · a teams-sso flow never completes at the session callback, a session flow never via Teams
Tested by: `test/auth/teamsSsoVerifier.test.ts` › refuses a token from another tenant without fetching its keys · refuses a token for another audience
Tested by: `test/mcpOAuthFlowCompletion.pg.test.ts` › records the completion mode and the teams-sso authorize URL
Tested by: none for "no bearer link", the 4 KB bound, the page CSP and the outside-Teams text

## Keychain admin surface

<a id="aut-47"></a>**AUT-47** — A `personal` credential and its grants are revoked only by its owner, the caller being
`user:<idaria_user_id>` from the session (nothing from the body); anyone else gets `403 credential.forbidden`. A
`service` credential is revoked by any administrator session. Every administrator session lists every credential's metadata (name,
kind, owner, broker declaration, created, revoked) and its grants (principal, mode, purpose, expiry, use, revocation),
with `can_revoke` / `can_revoke_grants`; the reads need `idaria_user_id` in the session (`401 auth.required` without). No body carries the secret, sealed material or fingerprint (the route cannot read
secret material). Revocations are audited `credential.revoke` and `credential.grant_revoke`, names and principals only,
in the transaction of the revocation (ADR 0482): a failed audit write answers `500 credential.revoke_failed` and
revokes nothing.
Other answers: `404 credential.not_found` / `credential.grant_not_found`, `409 credential.already_revoked` /
`credential.grant_already_revoked`, `500 credential.list_failed` / `credential.revoke_failed`. Accepted: a grant's
purpose is visible to all administrators; an owner who left blocks revocation of their personal credential.
*Source: ADR 0360.*
Tested by: `test/adminCredentialsRoute.test.ts` › refuses a non-owner revoking a personal credential or its grant, without an audit row · lets the owner revoke a grant and the credential, audited, and 409s a second revoke · lets any administrator revoke a service credential · lists metadata only, with can_revoke following the owner rule · lists the grants of a credential and 404s an unknown id · 401s without a session · ADR 0482 — a failed audit write answers 500 and revokes nothing

## Request identity

<a id="aut-48"></a>**AUT-48** — Kernel code reads a request's identity only from module-private records through
`sessionOf(req)` and `teamsSsoUserOf(req)`; no request field is a source, nothing the caller sends names a user (a web
chat turn takes its user from the session; `x-user-id` is not read); no record means nobody. The writer is a one-time
boot handle given only to the session gates and the Teams SSO gate; the stated value is a frozen copy; a gate withdraws
the record before it checks, so a refused request has none, and reading a withdrawn record throws
(`IdentityWithdrawnError`); only the audit trail reads it afterwards (`lastSessionOf`). For every mount on the kernel's
app that lists `requireAuth`, the handlers after it run only for a request with a session record (a public path still
reaches its own route; error handlers untouched), applied once before the first mount. A route serving a public path is
not behind the gate: the two OAuth callbacks are their own routers; the public MCP endpoint is marked
`selfAuthenticated`. A kernel router with its own session check calls its router from inside the check (API key
administration, public MCP bindings, the directory connect routes); a missing session is 401 (`auth.missing` /
`auth.invalid`), missing admin session 503. Plugin route entries of mode `session` or `teams-sso` answer 401 without the
caller's record and run scope check, body parser and router from inside that check. Plugins see `req.session` and
`req.teamsSsoUser` as fixed, read-only views (assignment is a `TypeError`); a request that does not take them is not
served. `req.next` ends a request: an error passes on, no error is a 404. Tests that stand in for a gate state the caller
with `test/_helpers/requestIdentity.ts`. Accepted by the owner: a plugin assigning `req.session` must use another name;
`x-user-id` clients lose their user; the mount rule is not visible at the mount; this is a control, not isolation. No code reads `x-user-id`; the identity comments in
channel-sdk and plugin-api name the kernel's session record.
*Source: ADR 0449.*
Tested by: `test/auth/requestIdentity.test.ts` › read no identity from a field of the request · a route outside the gates reads nobody, whatever the request came with · names the caller the gate verified, and the writer is taken once · does not change with the request or with what a gate was handed · is withdrawn when a later gate refuses, and reading it then fails · still names the actor of finished work in the audit trail · read a withdrawn session for the audit trail only, and mount through the app only · wire the rule before the first mount and hand the writer to gates only · run only for a request with a verified session · let a public path through to its own route · keep settings, error handlers and mounts without the gate as they are · serve the two OAuth callbacks from their own routers, without a session · is not stated on a request with a foreign fixed view · a plugin route reads the verified session on req.session and serves nobody else · req.next ends a request and does not continue it
Tested by: `test/webAccountOrigin.test.ts` › a turn without a session user has none, whatever headers it carries
Tested by: `test/subscriptionParity/routinePrincipalHttp.test.ts` › ${route}: ignores the client-controlled x-user-id header
Tested by: `test/agentRuntime/mcpUserKeyProducer.test.ts` › W0-1 preserved: the client-controlled x-user-id header is NOT an identity
Tested by: `test/publicMcp/publicMcpKeyBindingsAdmin.test.ts` › HTTP: restore is gated exactly like every other route
Tested by: `test/http/kernelAppStandIn.test.ts` › a request that does not take the fixed route is not served
