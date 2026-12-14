# Authentication and secrets — rules (secrets at rest, bot credentials, MCP client metadata, API-key internals, ADMIN_TOKEN)

<!-- Part 3 of the auth spec; see auth.md for the list of parts and the "Tested by" form. -->

**Code:** `kernel/src/secrets` (`fileVault.ts`, `vault.ts`, `vaultWriteEvents.ts`, `vaultBackup.ts`),
`kernel/src/credentials/crypto.ts`, `kernel/src/auth/coreAuthScope.ts`, `kernel/src/routes/vaultStatus.ts`,
`kernel/src/services/mcpCimd.ts`, `kernel/src/platform/{providerPoolInvalidation,sharedAnthropicClientRefresher,agentBotService}.ts`,
`kernel/src/routes/{admin,adminTokenMount,adminTokenThrottle}.ts`, `kernel/src/mcp/wirePublicMcp.ts`
**Decisions:** [ADR-0112](../adr/0112-secret-vault-and-credential-keychain-two-master-keys.md) secrets at rest,
[ADR-0007](../adr/0007-mcp-client-id-metadata-documents.md) client ID metadata documents,
[ADR-0134](../adr/0134-agents-own-bots-on-channels.md) agents' own bots,
[ADR-0101](../adr/0101-api-keys-as-second-authentication-method.md) API keys

## Secrets at rest

<a id="aut-22"></a>**AUT-22** — The vault is one file, `vault.enc.json`, encrypted as a single AES-256-GCM blob
(32-byte key) with a random 12-byte IV per write, written atomically (temp file and rename); concurrent writes in one
process are serialised. The interface is namespaced by plugin or agent id: a handle never crosses a namespace (a
plugin's `ctx.secrets` is bound to its id), there is `listKeys` but no listing of values, rotation replaces one key,
and uninstall purges the namespace. Setup fields of type `secret` and `oauth` go to the vault at install; everything
else goes to the installed registry, which holds only non-secret configuration. The kernel-only scope `core:auth`
holds the session signing key and Entra refresh tokens; its colon puts it outside the plugin id format and no plugin
context is built for it (further kernel scopes exist, such as `core:skills`).
*Source: ADR 0112.*
Tested by: `test/fileVaultPersistRace.test.ts` › a slow write cannot rename a stale snapshot over a newer one · many interleaved writes all land
Tested by: `test/pluginContextRuntimeWrite.test.ts` › secrets.set writes to vault under the plugin id · secrets.delete removes from the plugin namespace
Tested by: `test/runtimeSecretsRoute.test.ts` › PATCH routes secret-typed values to the vault and non-secret values to registry config
Tested by: none for the file format and per-write IV, the uninstall purge, the absence of value listing, and the `core:auth` isolation

<a id="aut-23"></a>**AUT-23** — Two master keys, deliberately different: `VAULT_KEY` protects the vault (dev file
`.dev-vault.key`); `CREDENTIAL_KEYCHAIN_KEY` protects the credential keychain (same cipher, each secret sealed
individually with its own IV and tag; dev file `.dev-credential-keychain.key`). Resolution: the env value (base64,
exactly 32 bytes, else boot fails), else an existing valid dev-key file under the data directory, else a fresh one
(mode 0600) with a loud warning; with `NODE_ENV=production` only the env value is accepted and boot fails naming the
missing variable. The public `/health` says nothing about key sources; the session-gated `GET
/api/v1/admin/vault-status` reports `master_key_source` and `keychain_key_source` (`env`, `dev-file-existed`,
`dev-file-created`), and `production_ready` is true only when both are `env`. The vault emits key names (or
`purged`), never values, after a write, also when persisting failed, so derived caches drop; the observer is not part
of the vault interface. The optional nightly backup (`VAULT_BACKUP_ENABLED`) uploads ciphertext, the installed
registry and the built-in opt-outs, never a master key. Accepted: Compose sets `NODE_ENV=development`, so such an
install runs on key files beside the vault until both keys are set; the vault is one file rewritten whole, with no
coordination between two kernel processes; there is no re-keying tool, so losing a key loses the data; the kernel
process holds keys and decrypted values in memory.
*Source: ADR 0112.*
Tested by: `test/credentialCrypto.test.ts` › writes its dev key to a DIFFERENT file than the provider vault · produces a different ciphertext each call · refuses a tampered ciphertext · refuses to decrypt with the wrong key · prefers CREDENTIAL_KEYCHAIN_KEY when set · rejects an env key that does not decode to exactly 32 bytes · creates a dev key file on first use, then reuses it · refuses to fall back to a dev key file when productionMode is true · the production error names CREDENTIAL_KEYCHAIN_KEY, not VAULT_KEY
Tested by: `test/platformHealth.test.ts` › does not publish master-key posture on the public endpoint
Tested by: `test/vaultStatusRoute.test.ts` › VAULT_KEY set, CREDENTIAL_KEYCHAIN_KEY unset → not production ready · CREDENTIAL_KEYCHAIN_KEY set, VAULT_KEY unset → not production ready · both keys from env → production ready
Tested by: `test/secretVaultWriteEvents.test.ts` › set, setMany and deleteKey emit the touched keys; purge emits purged · the in-memory map already changed, so derived caches must still drop
Tested by: none for the session gate on `vault-status` and the backup content

<a id="aut-100"></a>**AUT-100** — No credential (bearer token, API key, password, OAuth secret, database URL) is written
into an agent config, a plugin `manifest.yaml` or a system prompt; credentials live in the deployment vault
or the environment, and a `secret` setup field goes to the vault ([AUT-22](#aut-22)), never into a model's context. A
credential found in a prompt or config counts as leaked and is rotated before the fix merges.
*Source: ADR 0112.*
Tested by: none

<a id="aut-101"></a>**AUT-101** — A write to the kernel provider scope updates the process's LLM clients at once:
`provider:<id>/api_key` (and the legacy `anthropic_api_key`) drops that pool entry and clears the provider's breaker;
`provider:<id>/oauth_access_token` drops the entry only; a scope purge drops every entry and clears every breaker;
other keys (`verified_at`, refresh and expiry leaves) change nothing. A write or purge of the Anthropic key there, and a
reactivation of `@idaria/orchestrator`, re-sources the shared host `anthropicClient`/`llm` (plan-runner gate,
LocalHelper inner calls, Teams, Builder): the vault key, else `ANTHROPIC_API_KEY`, else an unauthenticated client;
refreshes are serialised and a failed read is logged and changes nothing. Accepted: with `ANTHROPIC_API_KEY` set, a key
removed from the vault keeps serving host consumers through the env key (the same key on installs seeded from it).
*Source: #1080 (no ADR).*
Tested by: `test/providerPoolInvalidation.wiring.test.ts` › subscribes the pool listener on the scope the pool reads, before any plugin activates · a vault write in the host scope re-sources the shared Anthropic client
Tested by: `test/sharedAnthropicClientRefresher.test.ts` › revokes to an unauthenticated client when the key is removed and no env key exists · revokes to the env key when one is set · concurrent refreshes are serialized and the last vault state wins · a failing vault read is logged and never rejects

## Agent bot credentials

<a id="aut-102"></a>**AUT-102** — An agent bot's credentials stay in its channel plugin's vault ([CHN-3](channels.md#chn-3)).
`DELETE /api/v1/admin/agents/:slug/bots/:channelType` (`404 bot_not_found` without one) first asks the plugin to
`release` the bot (stop it, delete its credentials): a plugin that throws is `502 unreachable` and nothing is removed;
with the plugin not active the row goes and the answer says `released: false` (the plugin may still hold the token; the
administrator revokes it on the platform). `agent.bot.set` records the routing key or the refusal code,
`agent.bot.delete` the channel type, key and `released`, never a credential; a release error is logged by its class
only. A provision that lost a race stops the bot unless an agent owns it now. Purging a deleted agent first runs
`releaseAll`: a bot an active plugin cannot stop is `502 bot_release_failed` and nothing is purged; bots of inactive
plugins are named in the `agent.purge` row (`bots_not_released`).
*Source: ADR 0134.*
Tested by: `test/agentBotService.test.ts` › stops the bot first, then removes the row and reloads · keeps the row when the plugin cannot stop the bot · a release error is not logged with the plugin’s text (it may carry a credential) · releaseAll stops every bot of an agent before a purge and reports what it could not · removes the row of an uninstalled plugin (nothing to stop) · a race the database caught: the bot is kept when an agent owns it now, stopped when nobody does

<a id="aut-106"></a>**AUT-106** — A delivery ref that names an agent bot (`asChannelKey`) is delivered only while that bot is
still the agent's own (`ownBotRefusal`): the trigger gate refuses it before the model turn (`bot_no_longer_agents`) and
again before sending, and the routine runner refuses it before the turn (the routine pauses and says why, also for a
manual run). A ref without a bot (shared bot, Teams, web) is never refused here. A hook set on an own bot hears only
messages that bot received (`receivedByChannelKey`). A turn through a group or an own bot passes `conductorBinding:
false` and never becomes the person's Conductor binding. `publishProactiveSend` returns a disposer that removes only its
own sender.
*Source: ADR 0134.*
Tested by: `test/triggerOwnBot.test.ts` › refuses when the bot is no longer the agent's (removed, or given to another agent) · refuses before any model turn: the send window drops a bot that is no longer the agent's · a chat of the shared bot is delivered as before · a turn with conductorBinding false opens the scope but binds nothing for reminders · publishProactiveSend returns a disposer that removes only its own sender · a hook set on an agent's own bot hears only what that bot received (a Telegram DM has one chat id for every bot)

## MCP client metadata

<a id="aut-12"></a>**AUT-12** — The CIMD document `GET /.well-known/idaria-mcp-client` is served without a session
through one public-path entry built from `CIMD_METADATA_PATH`, never a sibling path. Its reachability probe reuses
`assertPublicHttpsUrl` and answers "not reachable" without a configured public base or for plain http, private,
loopback, link-local, CGNAT, `.internal`/`.local` or such resolved hosts. MCP OAuth tokens stay in the vault;
`mcp_oauth_tokens` holds refs only. No token, `code` or `code_verifier` reaches a log line: OAuth error text goes
through `secretRedaction.ts`.
*Source: ADR 0007.*
Tested by: `test/publicPaths.test.ts` › allows the metadata document path built from the shared constant · does NOT widen the bypass to a sibling well-known path
Tested by: `test/auth/staticPublicPathsClosedSet.test.ts` › holds exactly one entry per core-owned exemption, and no others
Tested by: `test/mcpOAuth.test.ts` › refuses a loopback metadata URL without ever fetching it · refuses an RFC1918 metadata URL · refuses a link-local (cloud metadata service) URL · refuses a non-https metadata URL · answers 501 with an actionable message when FLOW_PUBLIC_BASE_URL is unset · redacts code and code_verifier from a query string or form body · redactedErrorText never leaks the refresh token from a thrown Error · redacts a bearer token echoed in an error · redacts token fields in a JSON error body we did not mint · redacts an exact secret value wherever it appears
Tested by: `test/ssrfGuard.test.ts` › refuses literal internal / loopback / metadata hosts
Tested by: none for "tokens are stored as vault refs only"

<a id="aut-55"></a>**AUT-55** — The API-key usage log, like the keys, lives in the `@idaria/channel-api` plugin's own vault
namespace (one fixed vault key, at most 200 entries), never in a database table; the plugin declares
`secrets.runtime_write`. Accepted: no SQL over keys or usage.
*Source: ADR 0141.*
Tested by: none

<a id="aut-103"></a>**AUT-103** — `requireApiKey` checks in this order: bearer, `verify()`, rate limit, scope; a request
over its budget is 429 before the scope check, so probing scopes costs quota. A present but malformed persisted
`scopes` field logs `[api-key-auth] malformed persisted scopes`. The usage log keeps a per-key `lastUsed` stamp beside
the capped entries (same vault entry), so a quiet key does not look unused once the cap pushed its entries out; deleting
a key drops its stamp and keeps its entries until the cap ages them out. `GET /api/public/v1/admin/keys/:id/usage`
reads one key's entries (administrator session). The public MCP endpoint writes the same log through a writer that may
set only the usage-log key of the namespace (anything else throws); both writers share one process-wide queue.
*Source: ADR 0101; ADR 0141.*
Tested by: `test/auth/requireApiKey.test.ts` › burns quota before the scope check, so scope probing is not free · 403s a key whose PERSISTED scopes field is malformed, instead of granting it the legacy default
Tested by: `test/channelApi/apiKeyLifecycle.test.ts` › forKey() returns one key's entries newest first; lastUsed() survives the cap · forget() drops a key's last-used stamp but keeps its entries as evidence · GET /:id/usage returns that key's entries; GET / carries lastUsedAt
Tested by: `test/publicMcp/publicMcpUsageLog.test.ts` › writes into the channel-api usage log, interleaving safely with the chat writer · refuses to write any other key in the API-key namespace

## The ADMIN_TOKEN surface

<a id="aut-104"></a>**AUT-104** — `/api/admin/*` (`routes/admin.ts`: memory priming and inspection,
`security/screening`, `run-trace`) authenticates with `Authorization: Bearer <ADMIN_TOKEN>` through
`mountAdminTokenSurface`, mounted before the public-path mount and the `/api` session gate. `ADMIN_TOKEN` unset, empty or
whitespace mounts nothing. Only a request presenting a bearer (scheme case-insensitive) is claimed; others meet the session
gate unchanged (`/api/admin/domains` stays session-gated). A claimed request is terminal: wrong token `401 unauthorized`
(logged each time, `admin_token.refused` at most once a minute); right token → audit `admin_token.use` (actor
`system:admin-token`, target `admin-api:<METHOD> <path>`) before the route runs, a failed write `503
audit_unavailable`, no trail (no database) logs the use; an unserved path `404 not_found`; a handler error the
terminal handler. It never opens `/api/admin/domains` or `/api/v1/admin/*`. The compare is `timingSafeEqual` over
SHA-256 digests. Wrong tokens fill a per-client leaky bucket (10 failures, one drained every 6 s, at most 10,000 clients,
in memory per process); a full bucket answers `429 too_many_requests` with `Retry-After` before the compare, the right
token included. Clients are keyed by `AUTH_LOGIN_CLIENT_ADDRESS`/`AUTH_LOGIN_IPV6_PREFIX`; the shared TCP peer
(`socket`) is never braked, and boot warns then, and again for a token under 32 characters. Accepted: a vouched address
shared behind NAT can be kept full and locks the administrator out until another network or a restart; a client sending
a session cookie and an unrelated bearer to `/api/admin/domains` is claimed; the surface is no way out of an
`ADMIN_ALLOWED_EMAILS` lockout.
*Source: ADR 0105.*
Tested by: `test/auth/adminTokenSurface.test.ts` › serves a bearer-only request and audits it first · refuses a wrong bearer token with 401: logged each time, one refusal row per minute · accepts the scheme case-insensitively · leaves a request without a bearer to the session gate · does not open the session-gated /api/admin/domains neighbour to the token · does not claim other admin prefixes: /api/v1/admin/* still meets the gate · refuses with 503 and does not act when the audit row cannot be written · mounts the token surface before the blanket /api session gate
Tested by: `test/auth/adminTokenThrottle.test.ts` › brakes a client after the burst and lets one try through per drain step · never brakes the shared TCP peer · warns that the shared TCP peer is unbraked, and about a short token on top · answers 429 with Retry-After once a client sent too many wrong tokens, even with the right one

## Outbound without credentials

<a id="aut-105"></a>**AUT-105** — The one kernel-initiated outbound call that is not an agent's is the cost dashboard's
unauthenticated GET of `https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml` (no credentials, no install
data; 4 s timeout; at most every 6 h, 10 min after a failure; the dashboard waits at most 1.5 s for it).
`USAGE_FX_DISABLED=true` switches it off and the dashboard stays in USD ([MOD-24](models-gateway.md#mod-24)).
*Source: #679 (no ADR).*
Tested by: `test/usageCacheSavingsAndFx.test.ts` › caches, keeps the last good rate on failure and backs off · answers null when there never was a rate
Tested by: none for `USAGE_FX_DISABLED`
