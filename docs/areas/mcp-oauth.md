# MCP — rules (OAuth connections: completing a flow, token state, revocation, sign-in as the user)

<!-- Part 4 of the mcp spec; see mcp.md for the parts. Paths are relative to `kernel/`. Which outbound hosts the
OAuth client may reach is AUT-10; the Teams SSO connect path for directory people is AUT-46. -->

**Code:** `src/services/{mcpOAuthService,mcpOAuthClient,mcpAuthDiscovery,mcpSignInMode}.ts`, `src/routes/agentBuilder.ts`
(`/mcp-servers/:id/authorize`, `/auth-status`, `/token`, `/sign-in-mode`, the OAuth callback), `src/index.ts`
(`onAuthFailure`), `packages/harness-agent-runtime/src/registry/agentGraphStore.ts`
**Decisions:** [ADR-0472](../adr/0472-how-an-mcp-server-is-signed-in-to-is-its-sign-in-mode.md) sign-in mode in code

## Starting and completing a flow

<a id="mcp-22"></a>**MCP-22** — An authorize URL never reaches model text. The MCP auth-failure hook (`onAuthFailure`)
never starts an OAuth flow; it returns only the connect prompt and the `<mcp-auth-required>` block (the prompt carries
no URL). A flow is started from the user's own session through `POST /mcp-servers/:id/authorize` (signed in, the flow
begun under the session's user key). A provider configuration that cannot be used is reported with its reason:
`discoveryError` in `auth-status`, `422 mcp_oauth_discovery_failed` from `/authorize`, a named message in chat
(`mcpOAuthConfigBrokenMessage`); only a missing client (`McpOAuthNeedsClientError`, `409 needs_oauth_client`, or in
chat no broker and no stored client) yields the registration hint, and only after a discovery error was ruled out. A
server off public https that refuses a call for authorization gets "OAuth only for public https servers" (AUT-10).
*Source: ADR 0175; ADR 0208.*

<a id="mcp-23"></a>**MCP-23** — Completer equals starter.
`McpOAuthService.completeAuthorization(state, code, iss, completingUserKeyFor)` resolves the user key of the session
that finishes the flow for the flow's server (`resolveMcpUserKey(server, sessionIdentity(req))`); a different key, or
no session, throws `McpOAuthCompleterMismatchError` before the code is exchanged: the flow is consumed, nothing is
stored, and the callback page answers 403. A flow completes only through the path it was started on (session or
`teams-sso`, [AUT-46](auth-ownership.md#aut-46)); a mismatch is the same error. Servers that sign in as the service resolve every
session to the shared service key, so any signed-in session may finish their flow. A flow started from a session never
completes in a browser without a session (the desktop kernel's exception went with the app, ADR 0481); a `teams-sso`
flow completes through its Teams-gated route instead (AUT-46). The public callback path
(`/api/v1/operator/mcp-oauth/callback`) gets valid session claims through `createOptionalSession`, which never answers
401 itself. Accepted by the maintainers: a user who finishes a flow in a browser not signed in to idaria gets "nothing
stored" and must sign in and connect again; a channel user without an idaria login connects a `per_user` server from
the chat only where a channel-bound flow exists (Teams SSO, AUT-46).
*Source: ADR 0175; ADR 0301; ADR 0481.*

<a id="mcp-24"></a>**MCP-24** — At authorization start the actor from `auditActorFromRequest` (the same `users.id` as
other administrator actions, plus e-mail) is copied into the one-time pending flow (`mcp_oauth_flows.audit_actor_id` and
`audit_actor_email`); there is no second flow store, and the initiator's id and e-mail go when the flow is consumed or
expires. Only after the completer check and a successful token write is `mcp_server.oauth_connect` audited, with the
actor from the consumed flow (also for shared service keys), `target: mcp-server:<id>` and `after: { authorized: true }`. This holds for the session callback; the Teams
SSO path audits the completing person (AUT-46). Accepted by the maintainers: a flow begun before the actor columns
existed completes with an unattributed event.
*Source: ADR 0246.*

<a id="mcp-59"></a>**MCP-59** — The kernel renders the OAuth callback page (`/api/v1/operator/mcp-oauth/callback`) in
German or English after `Accept-Language` (English otherwise), with one fixed text per outcome (`connected`,
`completerMismatch`, `issuerMismatch`, `providerError`, `missingCodeOrState`, `malformedIssuer`, `notConfigured`,
`failed`).
*Source: #1959 (no ADR).*

<a id="mcp-40"></a>**MCP-40** — The OAuth client is obtained by one ordered chain: `stored → cimd → dcr → manual →
McpOAuthNeedsClientError`. A stored client (registered earlier, or entered by an administrator per issuer) always wins;
without one the kernel tries a client ID metadata document (CIMD), then RFC 7591 registration (kept, logging a
deprecation notice), and otherwise throws `McpOAuthNeedsClientError`, which the routes turn into the registration
prompt. The manual per-issuer client is permanent, with no sunset, and is the path for Entra ID and Okta. CIMD is tried
only when the authorization server advertises `client_id_metadata_document_supported`, a metadata URL is configured and
the document is verifiably reachable; if any of the three fails the chain falls through. The probe accepts the URL only
when the fetched document's `client_id` equals the URL fetched (a catch-all `200` fails), refuses redirects, and caches
its verdict for 5 minutes, single-flight. A CIMD client is public: no client secret is stored, PKCE alone protects the
exchange, `token_endpoint_auth_method` is `"none"`; the document carries only `client_id`, `client_name`,
`redirect_uris`, `token_endpoint_auth_method`, `grant_types` and `response_types`. The metadata URL (the `client_id`)
is derived from `FLOW_PUBLIC_BASE_URL` alone (not the `PUBLIC_BASE_URL` fallback of the redirect URI), from
configuration and never from the inbound `Host`; it is always on the install's own origin, and no vendor-hosted relay
is offered. Without a configured public origin the document answers `501` with an actionable message (set
`FLOW_PUBLIC_BASE_URL`, or register a manual client per issuer), never `500`. The served `redirect_uris` equals
`McpOAuthService.redirectUri` exactly (one variable, asserted by a test). `mcp_oauth_clients` is keyed by issuer alone:
a CIMD `client_id` identifies the whole install. The public path and the probe's host rule are
[AUT-12](auth-secrets.md#aut-12).
*Source: ADR 0007.*

<a id="mcp-41"></a>**MCP-41** — A pending flow lives at most 15 minutes, enforced twice: every flow create prunes older
rows, and consuming a flow is an age-bounded `DELETE … RETURNING`, so a stale `state` is never redeemed even if no prune
ran. The code exchange uses the endpoints bound to the flow when it started (no fresh discovery), with RFC 9207 `iss`
validation.
*Source: ADR 0007.*

## Token state

<a id="mcp-25"></a>**MCP-25** — A stored row is not an authorization. A token row carries `invalid_reason`
(`refresh_failed` | `rejected`) and `invalid_at`. `tokenState` derives the status from the row alone and contacts
nothing: a marked row is not connected; an expired access token without a refresh token is `expired` (computed, not
stored); an expired one with a refresh token still counts. `auth-status` carries the reason as `tokenInvalid`.
`refresh_failed` is written only when the token endpoint answered and refused the refresh (`McpOAuthError.refused`: a
non-retryable status, or a 200 without `access_token`); a timeout, network error, 5xx, 408, 425 or 429 leaves the row
alone. `rejected` is written only when the MCP server's transport refused a call carrying the token
(`isTransportUnauthorized`: the SDK's `UnauthorizedError`, `SseError` code 401, `SdkHttpError` status 401, or a plain
transport error that reads as unauthorized, e.g. `(HTTP 401)`); a JSON-RPC error or a tool `isError` result never
marks. The first mark wins: the update runs only where `invalid_reason IS NULL`; only the token upsert (login or a
successful refresh) clears both columns. A mark is written only while the row still points at the failing credential
and the Vault still holds that value; the row is kept. A failed mark write is logged and dropped; bookkeeping never
changes the call. Accepted by the maintainers: a 401 for another reason, or an auth-looking transport message, marks a
working token (cost: a reconnect prompt); a login between the credential check and the mark can still be marked (one
query's window; the next login clears it).
*Source: ADR 0168.*

## Disconnect and revocation

<a id="mcp-26"></a>**MCP-26** — `DELETE /mcp-servers/:id/token`, and `DELETE /mcp-servers/:id` for every user before the
cascade, revoke at the RFC 8414 `revocation_endpoint` with RFC 7009: the refresh token first, then the access token;
the refresh token's answer decides, and an unconfirmed access-token revocation after it is only logged. Revocation goes
through the OAuth client's guarded outbound POST: a host the administrator rule refuses is not contacted, a token whose
stored issuer differs from the one the server names now is not sent, and client credentials come from the stored OAuth
client. Revocation fails open, keeping credentials fails closed: the row and both Vault values are removed whatever
revocation did, server delete also removes Vault values no row points at, and the pooled connection carrying the token
is dropped. Outcome: `revoked` | `unsupported` (no `revocation_endpoint` or no metadata) | `failed` (refused,
unreachable, host refused, issuer mismatch, no stored client) | `not_connected` (nothing stored); the disconnect route
answers `200 { revocation }`. Each removed authorization is audited `mcp_server.oauth_disconnect` with server name,
identity, cause (`disconnect` | `server_delete`) and outcome, actor per `auditActorFromRequest`, never a token.
Accepted by the maintainers: without a revocation endpoint, or when revocation fails, the grant stays live at the
provider until it expires or the user revokes it; the outcome tells the user.
*Source: ADR 0168.*

## Sign-in as the user and clients

<a id="mcp-27"></a>**MCP-27** — `PUT /mcp-servers/:id/sign-in-mode` switching from `per_user` to `service` answers
`409 sign_in_mode_confirmation_required` with `affects: ['chats','routines','workflows']` unless the body carries
`confirm: true`; a malformed id is 404 `mcp_server_not_found`. The same confirmation holds where `PUT /mcp-grants`
sets a server's sign-in mode. Every change of the sign-in mode is audited `mcp_server.sign_in_mode_change` with before and after.
Under `service`, `auth-status` says `sharedAuthorization: true` and names who stored the shared token
(`sharedAuthorizationStoredBy`). Accepted by the maintainers: API clients that switched the sign-in mode without `confirm`
now get 409.
*Source: ADR 0208.*

<a id="mcp-28"></a>**MCP-28** — `describeAuth` reports dynamic client registration as advertised and never registers a
client; registration happens on Connect, and an issuer whose registration then declines is remembered (in process) and
reported as needing a manual client. When the last server of an issuer is deleted, its registered client (dynamic or
CIMD) and Vault secret are removed (`McpOAuthService.forgetClient`); an administrator-entered client is kept, a server whose
issuer cannot be told keeps it too, and the registration at the provider stays. Accepted by the owner: an administrator-entered client outlives its
last server (no delete action yet).
Accepted by the maintainers: a gated registration issuer reads as zero-setup until its first Connect in this process.
*Source: ADR 0208.*

<a id="mcp-48"></a>**MCP-48** — How an MCP server is signed in to is its sign-in mode in code: column
`mcp_servers.sign_in_mode` (CHECK `mcp_servers_sign_in_mode_chk`), `McpSignInMode`, `PUT
/mcp-servers/:id/sign-in-mode`, fields `signInMode` / `signInModeScope`, catalog key `recommended_sign_in_mode`,
codes `invalid_sign_in_mode`, `sign_in_mode_confirmation_required`, `sign_in_mode_identity_unresolved`, audit
`mcp_server.sign_in_mode_change`. The values `per_user` and `service` are unchanged. Core migration
`0158_bot_sign_in_mode_acknowledgement.sql` renames the column and the CHECK; no row changes. A body that still
carries `delegation` on `PUT /mcp-servers/:id/sign-in-mode` or `PUT /mcp-grants` answers `400 retired_field` with
`renamed_to: signInMode` and stores nothing; a catalog entry with `recommended_delegation` is a `CatalogFormatError`
`retired_catalog_key`. Kept: Microsoft's "delegated" sign-in and tokens (`teamsDelegated*`), a third party's word.
The key of the shared token stays `SERVICE_USER_KEY = 'operator'` ([AUT-58](auth-api.md#aut-58)). Audit rows written
before keep `mcp_server.delegation_change` and the key `delegation`. Accepted: no rollback (an older kernel reads the
missing column as `per_user`; shared servers stop working for routines and workflows).
Tested by: `test/signInModeVocabularyGuard.test.ts` › frozen: the two stored values are still per_user and service
Tested by: `test/botSignInModeAcknowledgementMigration.pg.test.ts` › every server keeps exactly the sign-in mode it had, and the CHECK still holds
*Source: ADR 0472.*
