# Channels — rules (Teams delegated sign-out, channel failure reports, Teams identity provisioning)

<!-- Part 3 of the channels spec; see channels.md for the parts. -->

**Code:** `src/platform/teamsDelegatedSignIn.ts`, `src/services/teamsDelegatedSignInService.ts`, `src/routes/adminTeamsSignIn.ts`,
`src/channels/channelErrorText.ts`, `…/harness-channel-sdk/src/chatRoster.ts`,
`src/platform/agentTeamsIdentityStore.ts`, `src/services/teamsProvisioningJob.ts`; the Teams connector in
`byte5ai/idaria-m365-connector`

## Teams delegated sign-out

<a id="chn-18"></a>**CHN-18** — `teamsProvisioner@1` offers (integration ≥ 0.15.0) the optional `forgetLocalDelegatedTokens({
tokens? })` returning `{ outcome: 'discard-stored-tokens' | 'not-signed-in', adminConsentUrl?, note }` (`adminConsentUrl` only with `discard-stored-tokens`, when a secret was passed in): synchronous and
local by contract (no network call, nothing changes at Microsoft); the provider holds no tokens, and the result tells the
caller to discard what it stored and names where the surviving consent can be withdrawn. `revokeDelegatedSignIn` stays,
deprecated, unchanged within `@1`. `supportsDelegatedCatalogUpload` requires exactly the five working methods
(`uploadToCatalogDelegated`, `startDelegatedSignIn`, `pollDelegatedSignIn`, `getDelegatedSignInStatus`,
`refreshDelegatedToken`) and no sign-out method. Sign-out prefers `forgetLocalDelegatedTokens`, falls back to
`revokeDelegatedSignIn`, calls nothing when neither exists or no token set is stored, and the kernel clears its own token
store in every case (also when the provider throws); kernel names say `signOut`. `DELETE /api/v1/admin/teams/sign-in`
answers `cleared`, `remote`, `tenantGrant: 'unchanged'` and the validated `adminConsentUrl` (absolute https only; `note`
cut at 1,000 characters and dropped when it quotes a token). `getDelegatedSignInStatus` describes the token set handed to
it (`signedIn: true` means a secret is stored, not that Microsoft accepts it); the kernel answers status from its own
store. `GET /api/v1/admin/teams/sign-in` answers `supported` and `unsupportedReason`:
`teams_provisioner_unavailable` (no provisioner published: install the connector), `delegated_sign_in_unsupported` (one
published without the five methods: upgrade it) or `null` when supported, the codes `POST` refuses with. A provider sets
`recoverableByRefresh` on every `DelegatedTokenExpiredError`; only a literal `true` refreshes
silently, anything else needs a human (`reason` is diagnostic, no fallback). Every kernel/integration pairing works (old
kernel with 0.15.0 by alias; new kernel with 0.6.0–0.14.x by fallback; older or none: store cleared, no call). A
device-code flow is not resumed after a restart. Accepted by the owner: sign-out leaves the tenant-wide consent and a
refresh token at Microsoft until it expires (withdrawing consent is manual in Entra); a restart during a flow costs a
second start; two names for one operation until `@2`.
*Source: ADR 0403.*

## Channel failure reports

<a id="chn-19"></a>**CHN-19** — A channel plugin reports a failure with a stable lower-snake-case code, one per failure class,
never built from platform text (`forbidden`, `not_found`, `rate_limited`, `platform_error`, `not_configured`, …), in the
contract's `code` field where one exists (`ChatRoster.statusCode` is optional), plus a fixed English sentence it
wrote for that code (it may hold the HTTP status and values the kernel passed in; never platform error text, a response
body, a URL, a token or a platform id); the original error goes to the plugin's log under the same code with diagnostic
fields from an allow-list (name, code, status, request id). Every string a channel provider returns in a covered field
passes `boundChannelErrorText` before it is stored, shown or given to a model: one line, at most 300 characters, withheld
when exception-shaped or carrying a URL, a bearer credential or an HTML page (then `the channel reported <code>`, logged
with channel type, operation and code, never the text); a code that is not lower snake case (one optional namespace
segment, segments up to 32 characters) becomes `channel_error`. A provider that throws is never quoted: the kernel answers
with its own sentence and logs the error, with the contract's own closed-set code for that failure where the contract
has one (readiness and consent repair `graph_error`, the people directory `source_error`, an admin direct send
`outcome_unknown`, since its message may have gone out) and `channel_error` otherwise. The people directory accepts only
its contract's codes (`source_error`, `not_configured`, `not_supported`); any other code makes the answer malformed, and
it counts as `source_error`. Covered: send,
reaction, card update, question card, targeted and scoped send (`unreachable` with `code`, `message`); roster
`statusDetail`/`statusCode`; own bots and co-invite; readiness, directory and people sources, group members. Not covered:
plugin tool results, activation failures, what `chat()` reports to a channel. A plugin's own administrator-facing status
follows the same rule by review. The bound is a net: a plugin passing foreign text still breaks the rule. Accepted:
administrators read codes, not the platform's words (the log has them); the shape check can withhold a harmless sentence.
*Source: ADR 0406.*

## Teams identity provisioning

<a id="chn-42"></a>**CHN-42** — An agent's Teams identity is provisioned by the kernel through `teamsProvisioner@1` only (the
Microsoft 365 connector); the kernel makes no Graph or ARM call itself. `agent_teams_identities` holds one row per agent
(globally unique `bot_slug`, `state` checked against `pending`, `app_registered`, `bot_created`, `package_built`,
`catalog_uploaded`, `installed`, `failed`) and no secret: the bot password stays in the connector's vault, referred to as
`teams_bot_password:<appId>`, and the accessor strips top-level `secretText` and `clientSecret` from a
`createAppRegistration` result (nothing else). The messaging endpoint is the base `TEAMS_PUBLIC_BASE_URL ?? PUBLIC_BASE_URL`
(trailing slashes trimmed) plus `/api/teams/<botSlug>/messages`; a non-https or malformed base, one with credentials, query
or fragment, or a slug that reshapes the path, is refused. `POST /api/v1/admin/agents/:slug/teams-identity` checks the body and the agent
first (400, `404 not_found`), then answers `503 teams_provisioner_unavailable` without the connector; a different target
than a running one, or than an installed one when no installs store (migration 0051) is bound, is `409
team_install_conflict` (with the store, a second team gets its own row), a taken slug `409 bot_slug_taken`; else `202 { ok, agent,
team_id, target_kind, bot_slug, state, running }` (`running` true only when the runner holds a run). `GET …` answers `404
teams_identity_not_found` without a row. One run per agent: an enqueue for the same target joins it, for another target
is `rejected`. Terminal on the first attempt (`failed`): `ConsentMissingError` (missing scopes recorded), a taken bot
handle, a retired bot app id, a refused device-code flow, an install refused by the target's RSC consent check (also from the Graph body;
`rsc_consent_refused`), any other deterministic 4xx. A missing, expired or unconsented
delegated sign-in parks the run (`halted`, state kept); `ArmNotConfiguredError` keeps `app_registered` with the missing
setup fields. A follow-up 403 on the app registration (created or found, also on resume) and an install 400 or 404 after this run's catalog
upload or adoption whose message has none of `ResourceSpecificPermissionsMismatch`, `Forbidden`, `Unauthorized`, `AccessDenied`,
`consent`, `permission` (case-insensitive) wait boundedly for replication; throttling and a missing connector retry with backoff and keep the state when exhausted; other errors
retry boundedly, then `failed`. At boot, rows neither `installed` nor `failed` with a team target resume (never for a deleted
agent). A half install (the install reports `already-existed` where this process's install failed) is removed once per run
and installed again, retried while Graph still lists it; without the connector's uninstall methods it stays `installed`
with a log line.
Tested by: `test/teamsProvisionerService.test.ts` › passes through the contract shape: opaque secretRef, no cleartext · strips cleartext-looking fields a mis-implemented provider attaches · rejects non-https bases — the value is handed to Azure as the bot endpoint
Tested by: `test/agentTeamsIdentityStore.pg.test.ts` › the CHECK constraint enforces exactly the exported state union · listResumable returns interrupted runs only (non-terminal, with a team target)
*Source: ADR 0134.*

<a id="chn-43"></a>**CHN-43** — A provisioning failure is written as `last_error` (an English sentence) together with
`error_code` and `error_detail` (JSONB) in one update, and the store's clear empties all three; an older build after a
rollback writes and clears `last_error` alone, which the seal below catches. `error_code` is the closed
`TeamsProvisioningErrorCode` union, deliberately without a database `CHECK`; a coded write's `error_detail` always
carries `sentenceSha256` of the sentence it was written with. `GET …/teams-identity` answers `identity.last_error_detail`,
`null` without `last_error`, else `{ code, raw, scopes?, fields?, retryAfterSeconds?, adminConsentUrl?, reason?, graphCode?,
innerCode?, backendRequest? }` (the last three for `rsc_consent_refused`): a known code whose seal matches the current sentence is read
from the columns and validated (consent URL absolute https only, lists of strings only, retry-after finite ≥ 0); anything
else (no code, an unknown code, a seal that does not match) is classified from the sentence. The UI never parses `last_error`;
it renders from `code` and its arguments.
Tested by: `test/agentTeamsIdentityStore.pg.test.ts` › a coded write never stores a NULL error_detail — the seal is always there (#897) · an older build rewriting last_error alone leaves a code that no reader trusts (#897)
*Source: ADR 0134.*
