# MCP — rules (connection pool, tool-list cache, re-sending, typed outcomes, input requests)

<!-- Part 1 of the mcp spec; the parts are mcp.md and the files mcp-*.md beside it: mcp.md (the MCP client),
mcp-content.md (what a result carries to a model), mcp-servers.md (server configuration, headers, stdio servers),
mcp-oauth.md (OAuth connections), mcp-public.md (the public MCP endpoint and its key bindings) and mcp-catalog.md
(the curated catalog and servers reserved for plugins). Paths are relative
to `kernel/` unless they name another top folder; `orch` is `packages/harness-agent-runtime/src`. -->

**Code:** `orch/mcp/mcpClient.ts` (`McpManager`), `orch/mcp/pendingMcpInput.ts`, `src/routes/agentBuilder.ts` (MCP
routes), `src/services/{mcpRescan,mcpDiscoveryPersist}.ts`, `src/services/mcpSignInMode.ts`
**Decisions:** [ADR-0143](../adr/0143-public-mcp-endpoint-is-stateless-and-default-deny.md) the public MCP endpoint, [ADR-0211](../adr/0211-stdio-mcp-servers-share-the-middleware-trust-domain.md) stdio servers and trust

## Connection pool

<a id="mcp-1"></a>**MCP-1** — The pool key is exactly the inputs the transport consumes: a `stdio` server is keyed by its
server id alone (one long-lived child per stdio server, never one per token); an `http`/`sse` server by server id, `#`
and the first 12 hex characters of the SHA-256 of the bearer token (a token-less call uses the server id). The pool is
one `Map<key, { promise, lastUsedAt }>`; the promise is the entry's state (pending means connecting), there is no
second map. A rejected connect removes its own entry and is never cached; closing an entry that is still connecting
tears the client down when it lands. `close(id)` is server-scoped: it drops every key equal to `id` or starting with
`id#` (the one rule, exported as `mcpPoolScopeMatches`) and never crosses server ids (`abc` never closes `abcd`).
Accepted by the maintainers: `close(<bare id>)` closes every token-scoped entry of the server, also for out-of-repo
callers (the cost is a reconnect, never a leak); a stdio child serves several callers, so per-connection server state
is shared between `tools/call`s, as in the MCP model.
*Source: ADR 0008.*

<a id="mcp-2"></a>**MCP-2** — An entry ends on a failed connect, when a stale token is rejected, on explicit
invalidation, when idle longer than `idleTtlMs` (default 5 minutes, `MCP_POOL_IDLE_TTL_MS`), and on `closeAll()`.
Eviction is lazy: the idle sweep runs inside `getOrConnect`, no background timer, and an entry with a call in flight is
not evicted. A failed tool call drops its entry only when the connection is really gone (the SDK reported the
transport closed, or the server answered "session not found"), only under the exact key the call used and only while
that key still holds the connection the call used (`dropEntryIfCurrent`), never by `close(<server id>)`. JSON-RPC
errors and `http`/`sse` timeouts leave the connection in place; a `stdio` request timeout retires the entry at once
(`retireEntryIfCurrent`): the next call gets a new child, and the old child is closed when its in-flight requests
settle or after `MCP_STDIO_RETIRE_GRACE_MS` (30 s). Accepted by the maintainers:
an idle entry can outlive its TTL until the next connect attempt for any server; idle eviction closes an `sse`
transport's long-lived stream, so a future consumer of server notifications must revisit the TTL for `sse`.
*Source: ADR 0008; ADR 0205.*

<a id="mcp-3"></a>**MCP-3** — Explicit invalidation: `DELETE /mcp-servers/:id`, `PUT /mcp-servers/:id/config`,
`PUT /mcp-servers/:id/headers` and `DELETE /mcp-servers/:id/token` drop the server's connections in the Builder
router's manager and, through the `onMcpServerChanged` callback, in the runtime manager; an invalidation failure never
fails the write. On SIGTERM and SIGINT, `shutdownBuilder` calls `closeAll()` on the runtime manager and on the Builder router's
manager (handed over through `onShutdownCloseMcp`), started together with the preview cache's close so a slow one does
not hold the others past the shutdown deadline, so established stdio children of either that end on stdin EOF or
SIGTERM do not outlive the kernel (the MCP SDK sends SIGKILL only after 4 s, past the 3 s deadline, so a child that
ignores both may).
Known gaps: a connection still in its initialize handshake is closed only once that handshake settles, and the process
exits at the shutdown deadline (3 s) without waiting for it, so a stdio child still starting then may outlive the kernel
(whether it does depends on the server reacting to its closed stdin); requests that reach the Builder pool after its close
are not refused during shutdown.
*Source: ADR 0008.*

## Tool-list cache

<a id="mcp-4"></a>**MCP-4** — `McpManager` caches a `tools/list` result that carries no `ttlMs` for 60 s
(`MCP_TOOLLIST_DEFAULT_TTL_MS`, set by `IDARIA_MCP_TOOLLIST_TTL_MS`; `0` turns the cache off, as the MCP specification
reads it). A server's own `ttlMs` is clamped to at most 15 minutes (`MCP_TOOLLIST_MAX_TTL_MS`, 900 000; a negative
value reads as 0). Discovery and re-scan always bypass the cache (`fresh: true`). `notifications/tools/list_changed`,
`close` and every invalidation purge the server's cached lists at once. Entries are keyed like the pool: the caller's
pool key for `cacheScope` `private`, absent or unknown; the bare server id only for `cacheScope: "public"`. A tool call
is never gated on a cached list. Accepted by the maintainers: this deviates on purpose from MCP 2026-07-28 (no
`ttlMs` means no cache); for `stdio` and `sse` peers, which cannot carry `ttlMs`, the default TTL always applies.
*Source: ADR 0009.*

<a id="mcp-37"></a>**MCP-37** — A server's `tools/list` result is stored sorted by tool name with the same locale-pinned
comparison as advertisement (`compareToolNames`, `'en'`, `normalizeDiscoveredToolOrder`), so a server that lists in
another order per call does not rewrite the stored list; entries without a string `name` keep their order after the
named ones. Sorting only: duplicate names are not folded here.
*Source: ADR 0077.*

<a id="mcp-55"></a>**MCP-55** — The tool-list cache stores and hands out deep copies (`structuredClone`), so a caller
that changes a returned list (a plugin's `ctx.mcp.listTools()`) never changes the cache. The bare-server-id lookup
returns only an entry stored under `cacheScope: "public"`, so a token-less caller's private list, which has the same
key, is never served to another caller. The `list_changed` handler is registered before `connect`; expiry is checked
when an entry is read. idaria's own servers advertise: the loopback MCP server `ttlMs` 300 000 with
`cacheScope: "public"` (its list is fixed per turn instance), the public endpoint `ttlMs` 60 000 with
`cacheScope: "private"` (its list is filtered per API key; `tools/call` checks the binding every time,
[MCP-30](mcp-public.md#mcp-30)). Neither sends `notifications/tools/list_changed`.
*Source: ADR 0009.*

<a id="mcp-56"></a>**MCP-56** — `IDARIA_MCP_CALL_TIMEOUT_MS`, `IDARIA_MCP_CALL_MAX_TOTAL_TIMEOUT_MS` and
`IDARIA_MCP_TOOLLIST_TTL_MS` are read from the process environment on every call or listing, outside the config
schema, so a change applies without a restart. A blank value is the default; for the two timeouts a value that is not
a positive number is the default, with one warning per distinct value; for the TTL a non-numeric value is the default
and a negative one 0.
*Source: ADR 0205; ADR 0009.*

## Discovery and granted tools

<a id="mcp-53"></a>**MCP-53** — Discover (`POST /mcp-servers/:id/discover`), Re-scan all
(`POST /mcp-servers/rescan-all`) and the periodic re-scan store a server's tools one way (`persistDiscoveredTools`):
list fresh, scan every tool and store its verdict, prune the verdicts of tools that are gone (acknowledgements are
kept, bound to the verdict's content hash), then store the list. An empty list after a non-empty one is not stored and
nothing is pruned: Discover answers `409 mcp_tool_list_empty` (with `serverId`), a re-scan reports it as that server's
failure. The periodic re-scan covers every enabled server every `MCP_RESCAN_INTERVAL_MS` (default 21 600 000, 6 h;
read from the process environment, not the config schema, so `0` or a blank value switches it off; only with a
database pool) and then reloads the agent runtimes. Every re-scan stamps `lastScanAt` and `lastScanError` (secrets
redacted) per server, best effort, except for an empty list after a non-empty one, which keeps the previous
stamp.
`GET /api/v1/admin/mcp-servers` returns both per server and, beside `stdioIsolated`, `stdioEnabled` (the value of
`MCP_STDIO_ENABLED`).
*Source: #1916, #1917 (no ADR).*

<a id="mcp-54"></a>**MCP-54** — An MCP tool reaches a model as `mcp__<server name>__<tool name>`, every character
outside `[A-Za-z0-9_-]` replaced by `_`; a name over 64 characters is cut to 55 and gets `_` plus the first 8 hex
characters of SHA-256 of `<server>\0<tool>` (`mcpNativeToolName`). Granting a tool whose model name equals that of
another tool the same holder holds on that server is refused (`409 config_validation`, message
`mcp_tool_name_collision: …`). A granted tool that a discovered server no longer lists is handed to no model, for
agents and helpers alike (`offeredMcpDescriptor`); the grant stays stored and works again when the tool returns; a
server never discovered gets a name-only descriptor. A helper's MCP tool carries the same discovered description,
input schema and hints as the agent's. Writing the same helper grant twice keeps one row.
*Source: #1910, #1917, #1948 (no ADR).*

## Re-sending and time limits

<a id="mcp-5"></a>**MCP-5** — A request that reached the server and got no answer is sent again at most once, within
the shared time budget, and only when the server declared the tool `readOnlyHint: true` or `idempotentHint: true` in
`tools/list` (the latest descriptor wins; the hints count for this purpose only). Discovery keeps both hints on the
descriptor (`McpToolDescriptor.readOnlyHint`/`idempotentHint`) and the persisted descriptor restores them, so the rule
survives a restart. Under an exactly-once idempotency scope (or `runSendingEachCallOnce`) no such re-send happens.
"No answer" is a timeout, a dropped or reset connection, a transient-looking JSON-RPC error (`-32000`/`-32001`) or an
HTTP 5xx from the transport, classified on the error itself, never on the composed failure text. Requests that were
provably not processed are sent again for every tool, also under an exactly-once scope: an HTTP 404 on a request
that carried an `Mcp-Session-Id` (a new session is started) and a failed connect whose error looks transient on a call
that carries a token; a token-less or non-transient connect failure is not re-sent and goes to the failure handling
(an auth prompt or `failed`). Accepted by the maintainers: tools without
annotations lose the transparent retry (a proxy that drops answers shows "outcome unknown" for them); a server that
lies about `idempotentHint` gets its own tool re-sent.
*Source: ADR 0205.*

<a id="mcp-6"></a>**MCP-6** — Every other request without an answer returns
`Error: outcome unknown — … Tell the user to check the result in the target system before trying again.`
(`mcpOutcomeUnknownError`) with status `outcome_unknown`, audited as `fail` with `outcome_unknown: <reason>`; only a
token-less call may get the connect prompt instead when the auth provider has one, never an unattended call (MCP-8).
Each attempt writes its own audit row: an attempt followed by a re-send gets a `fail` row saying it was sent again (a
connect that sent nothing writes none). `MCP_CALL_MAX_ATTEMPTS` is 2 and the attempts share one absolute budget;
attempt 2 gets only the remainder and is not started below `MCP_RETRY_MIN_REMAINING_MS` (1 000 ms). Every `tools/call`
passes an `onprogress` callback (so both SDK families send `_meta.progressToken`) with `resetTimeoutOnProgress`: a
server reporting progress keeps the idle timeout (`IDARIA_MCP_CALL_TIMEOUT_MS`, default 60 000) alive up to
`IDARIA_MCP_CALL_MAX_TOTAL_TIMEOUT_MS` (default 180 000).
*Source: ADR 0205.*

## Typed outcomes and unattended callers

<a id="mcp-7"></a>**MCP-7** — `McpManager.callToolResult(cfg, tool, args, replay?, opts?)` returns `{ text, status }`
with `status` one of `ok`, `tool_error`, `failed`, `auth_required`, `input_required`, `blocked`, `outcome_unknown`; a
delivered result is `ok` whatever its text says. `callTool` keeps returning the text (`Promise<string>`) for plugins
(`ctx.mcp`) and adapters. A caller that acts on the outcome reads `status`, never the text; the MCP Control Center test
call and the Hub wizard test route report `ok: status === 'ok'` plus `status`. A failure the server answered (an
`isError` result, a JSON-RPC error) is not turned into an auth prompt only because the call had no token; only text that
looks like auth, or a token-less call the server never answered, may get the prompt.
*Source: ADR 0206.*

<a id="mcp-8"></a>**MCP-8** — `opts.unattended`, defaulting to the turn scope's `mcpUnattended`, marks a caller with no
human. In that mode an auth failure never reaches `onAuthFailure` (which would begin an OAuth flow) and returns a plain
`auth_required` refusal, and an `input_required` answer is not parked and returns an `input_required` refusal. Before
anything is resolved or dialled the auth provider may answer `blockedReason(cfg)`; the manager then sends nothing (no
headers, connect or request) and returns `blocked`. The runtime provider and the Builder router's provider block exactly
a `per_user` server that is OAuth-protected (`McpOAuthService.isProtected`) when the call has no caller identity; a
server without OAuth (stdio, open, static vault headers) is not blocked. The runtime provider also counts a turn the
kernel marked unattended and an API-key dispatch as unattended. Which turns set `mcpUnattended` is
[TRN-27](turn-pipeline-origin.md#trn-27).
*Source: ADR 0206.*

<a id="mcp-38"></a>**MCP-38** — The kernel's MCP token provider (`getToken`, `resolveIdentity`, `blockedReason`, and with
them `onTokenRejected` and `onAuthFailure`) keys a call to the identity the kernel established: inside an agent turn (or
for a stated acting agent) the `mcpUserKey` of `kernelTurnIdentity()`, never the turn scope's copy a plugin handler
could change; outside one (a route, the public MCP path) the scope the kernel's entry point set. The public MCP path
keeps `currentDispatchCaller()` as fallback, and an API-key dispatch counts as unattended in `blockedReason`. A
plugin's `ctx.mcp` is [PLG-67](plugin-platform-identity.md#plg-67).
*Source: ADR 0409.*

<a id="mcp-9"></a>**MCP-9** — The audit row's caller is derived in this order: an explicit skill or plugin override, the
helper named by `LocalHelper` (`mcpHelperName`), an API-key dispatch (`ToolDispatchCallerContext.principalKind =
'api_key'`, set by the public MCP endpoint), the agent runtime's turn, the dispatching agent. A turn id marked
`turnIdIsPlaceholder` is recorded as no turn. Accepted by the maintainers: the fast lane's own turn id is not visible to
the audit, so its rows carry no turn.
*Source: ADR 0206.*

## Input requests

<a id="mcp-10"></a>**MCP-10** — As a client, on `input_required` nothing waits: the turn ends, and the answer arrives as
a fresh turn that replays the original call with `inputResponses`. The parked record is keyed by
`{userId, sessionId, correlationId}`; a lookup that differs in any part misses and does not consume the record. Limits:
TTL `PENDING_MCP_INPUT_TTL_MS` 15 minutes, at most `PENDING_MCP_INPUT_MAX_ENTRIES` 500 records and
`MCP_INPUT_REQUEST_MAX_FIELDS` 8 fields, and `MCP_INPUT_MAX_REPLAY_DEPTH` 1: a replay that asks again is refused. The
dialect follows the connection's protocol era, never configuration: 2025-era servers get a flat field array with answers
in `arguments.inputResponses`, byte for byte; 2026-07-28 servers a map with one embedded `elicitation/create` request
and answers as top-level `inputResponses`. Accepted by the maintainers: the replay is a new `tools/call`, possibly on a
rebuilt connection, so a stdio server holding process state sees a fresh call.
*Source: ADR 0138.*

<a id="mcp-57"></a>**MCP-57** — A chat saved now never keeps what a user typed into an MCP input card. A user message
that is an MCP input reply envelope is replaced by the field-names-only label of the turn log
(`scrubMcpInputEnvelopes`) when the web client saves the chat, and the chat store's one-time sweep on its first
`list()` rewrites chats stored before; other messages stay as they are. Until the sweep has rewritten a chat (a
failed rewrite is logged and retried on the next `list()`), the store's `get()` scrubs it as it reads it.
Tested by: `test/chatSessionsMcpInputScrub.test.ts` › replaces an envelope with the field-names label, dropping every value · leaves ordinary and assistant messages untouched (same object) · rewrites a stored envelope once and leaves other chats alone · a chat opened before any list reads without its input-card values (#3119)
*Source: #1953, #2311 (no ADR).*

## Kernel state

<a id="mcp-39"></a>**MCP-39** — The MCP managers are holders the kernel marks when it builds them
([PLG-72](plugin-platform-identity.md#plg-72)). The MCP grant policy (`src/services/mcpGrantPolicy.ts`) has a one-time boot
handle: `installMcpGrantPolicy()` returns `{ bindGraph, reset }` once (a second take throws), and `src/index.ts` binds
the store before it builds the MCP manager. `refreshMcpGrantPolicy()` stays exported, takes no argument and only
re-reads the bound store; before a store is bound the policy is empty, so every MCP call is refused as unscanned and no
server is named for the privacy bypass or the knowledge-graph ingest. The readers `mcpDispatchDenial`,
`mcpReachDenial`, `runtimeMcpCallDenial`, `isMcpGrantBlocked`, `isMcpServerPluginOnly` and `isMcpGrantHiddenFromAgents`
stay exported. The pending MCP input store is a slotted handle: `installPendingMcpInputStore(consumer)` serves the one
store per process to its named holders (`mcpManager` parks requests, `agentRuntime` reads them, `kernel` for tests),
each reading through a frozen accessor so all see the same store after a reset; only the `kernel` slot's writer has
`dropStore`, and the replayer handle is slotted the same way (`agentRuntime`, `kernel`). Neither is exported from the
package index. Accepted by the owner: a `refreshMcpGrantPolicy()` before the store is bound leaves the policy empty, so
MCP calls are refused until boot has bound the store and refreshed once.
*Source: ADR 0447.*

<a id="mcp-47"></a>**MCP-47** — An agent's MCP grant names one tool and one server. The graph route
`POST /api/v1/admin/agents/:slug/graph/edges` refuses a `tool_grant` whose target is an `mcp:` server node, or a
`tool:mcp:` target without `toolKind: 'mcp'`, with `409 config_validation`, code `config.mcp_tool_required`. Removing an
MCP tool grant is audited `mcp_server.agent_grant_change`.
*Source: ADR 0238.*
