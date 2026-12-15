# MCP — rules (the public MCP endpoint, key bindings, input requests as a server)

<!-- Part 5 of the mcp spec; see mcp.md for the parts. Paths are relative to `kernel/`. What the endpoint may
serve under privacy is PRV-16 and the rules it names; API keys and their scopes are in the auth spec. -->

**Code:** `src/mcp/{wirePublicMcp,publicMcpServer,publicMcpRouter,publicMcpPath,publicMcpKeyBindings,publicMcpKeyBindingsAdmin,publicMcpKeyBindingCascade,publicMcpPrivacy,publicMcpInputRequired,publicMcpModernMrtr,publicMcpRequestState}.ts`,
`src/routes/publicMcpBindingsRouter.ts`, `packages/harness-agent-runtime/src/{toolDispatchService,loopbackMcpServer}.ts`
**Decisions:** [ADR-0143](../adr/0143-public-mcp-endpoint-is-stateless-and-default-deny.md) the public MCP endpoint

## The endpoint

<a id="mcp-29"></a>**MCP-29** — The public MCP endpoint is dark by default: with `PUBLIC_MCP_ENABLED` `false` (the
default), or without a database pool, no router is mounted. It has one route and no session: `POST /api/v1/mcp`
(`PUBLIC_MCP_PATH`); each POST is answered by a request-scoped server and transport in SDK stateless mode, without
`initialize` and without a session id; other methods get `405` with `Allow: POST`. The session gate exempts exactly
this path ([AUT-49](auth-access.md#aut-49)). Each request's privacy turn is finalized once its work settles (interned
datasets and detector caches of the request are dropped), best effort: a finalize failure is swallowed.
*Source: ADR 0143; ADR 0271.*

<a id="mcp-61"></a>**MCP-61** — The endpoint names itself `serverInfo: { name: 'idaria-public-mcp', version }`,
`version` being the build stamp ([DEP-1](deployment.md#dep-1)), else `unknown` (the word `/health` uses).
*Source: ADR 0143.*

<a id="mcp-30"></a>**MCP-30** — Four gates. Authentication: `requireApiKey` over a verify-only key store; the endpoint
cannot mint or revoke keys. Binding: an enabled `public_mcp_key_bindings` row naming one agent; no row, a disabled row
or a malformed row means zero tools. Allowlist: the tool is named in the row and advertised by that agent, exact names,
no patterns. Scope: `mcp:list` for `tools/list`, `mcp:invoke` for calls, and for a write tool its own
`mcp:write:<tool>`; `*` never grants a write scope ([AUT-2](auth.md#aut-2)). `tools/list` equals what the key can call:
list and call use the same predicate (`callableToolNames`). Accepted by the maintainers: a revoked or changed binding
can stay in a client's cached list for up to 60 s (the call is checked every time).
*Source: ADR 0143.*

<a id="mcp-31"></a>**MCP-31** — Budgets: a body of at most 8 MB (`MAX_REQUEST_BYTES`), 30 s per tool
(`DEFAULT_TOOL_TIMEOUT_MS`), 4 concurrent calls for the whole endpoint (`DEFAULT_MAX_CONCURRENT_CALLS`), the key's
per-minute budget ([AUT-4](auth.md#aut-4)) counted by this endpoint's own limiter, apart from the chat API's, and a separate write budget per binding (default 5, 0 to 600 per minute);
`tools/list` advertises `ttlMs` 60 s. Idempotency is advisory: a caller's `params._meta.idempotencyKey` (a non-empty
string) gives a write tool process-local deduplication; a record is kept 15 minutes, the store holds about 1,000
records and evicts the oldest first, but never a call still running inside its window; a call that throws or returns
an error is not kept, so a retry runs it again. After a restart, on a second instance, or once the record expired or
was evicted, the write runs again: retry safety, not exactly-once. A write is a tool that declares write capability or
one the key's binding lists as a write tool (`treatAsWrite`). Every `tools/call` and its refusal
is logged to `mcp_call_log` with `caller_kind` `api_key` and the acting identity `apikey:<id>`; arguments and results
are never recorded. A scope refusal of `tools/list` is noted in the key's usage log only (ADR 0143). Accepted by the maintainers: two requests with the same idempotency key can both run on different
instances.
*Source: ADR 0143; ADR 0005; ADR 0141.*

## Results

<a id="mcp-32"></a>**MCP-32** — A file producer's result (`render_diagram`, `create_xlsx`, `create_docx`, the
`PUBLIC_RESULT_CHECKED_TOOLS`; every other intern-exempt tool stays unservable, [PRV-16](privacy-exemptions.md#prv-16))
is served only when `PublicMcpPrivacyGate.checkResult`, the shield's free-text detectors (`redactToolErrorText`:
baseline, administrator deny-list, C1), finds it clean: outcome `redacted`, no span, detector not degraded. A span,
`withheld`, a degraded C1, a provider without the contract (no verdict) or a throw leave `resultChecked()` false, and
the call is refused like an unmasked result ("privacy masking did not run", `-32603`); nothing is served redacted. The
check runs inside `validateResult`, before the idempotency store keeps a body, so a refused result is never cached or
replayed; it covers only what the endpoint returns (the result text), not the bytes of the file behind the link.
Accepted by the owner: a file whose name holds a detected name or e-mail address is refused, not masked (the caller
renames it); each call costs one detector run, and a false positive refuses a harmless file.
*Source: ADR 0271.*

<a id="mcp-33"></a>**MCP-33** — A tool error is answered as a tool error without its text (PRV-16): the caller learns
nothing about why a tool failed, the administrator has the server log (accepted by the maintainers). `ToolDispatchService`
returns guarded control-flow results (`Error:` text, the connect prompt) as `{ isError: true, origin: 'tool' }`
(`fromToolError`); the loopback MCP server forwards `isError` for such results to the CLI.
*Source: ADR 0212.*

## Input requests as a server

<a id="mcp-34"></a>**MCP-34** — A dispatched tool signals that it needs input in band, with the `_pendingInputRequest`
JSON sentinel (there is no third `ToolDispatchResult` variant); the endpoint renders `input_required` and also fills
`content` for older clients; the client retries the original request with `inputResponses`, and the server parks
nothing. A tool must be able to finish from `{...originalArgs, inputResponses}` alone. The dialect follows the
connection's protocol era as in [MCP-10](mcp.md#mcp-10), and translation stops at `publicMcpModernMrtr.ts`, so the
tool's view is the same. In the modern dialect `requestState` carries only `{ tool, round }` (never the arguments), is
HMAC-signed, bound to the API key and the method, and valid for one hour; the signed round enforces one round
(`PUBLIC_MCP_MAX_INPUT_ROUNDS` 1). Accepted by the maintainers: on the 2025 dialect the round cap is inferred from the
presence of `inputResponses`, so a caller that strips the key gets another card; the modern elicitation schema has no
masked input, so `secret: true` is named in prose only.
*Source: ADR 0138.*

## Key bindings

<a id="mcp-35"></a>**MCP-35** — `POST /api/v1/admin/public-mcp-bindings` for a key that already has a binding answers
`409 {"error":"conflict","code":"binding_exists","binding":{…stored row}}` and writes nothing; with `"replace": true`
it overwrites and answers `200`; a new row is `201`; a non-boolean `replace` is `400 replace_invalid_type`. Binding
write tools must match the `mcp:write:<tool>` grammar (`[A-Za-z0-9_-]{1,64}`), else
`400 invalid_request` `write_tool_name_invalid` naming the offenders, nothing stored. `BindingExistenceCheck.keyStates()`
reports each Vault key as `active`, `revoked` or `expired`; binding warnings are `key_revoked`, `key_expired` and
`key_id_unknown`, and only `key_id_unknown` may suggest a typo. A save, revoke or restore is one transaction
(ADR 0482): a per-key advisory lock, the stored row read `FOR UPDATE`, the write and the
`mcp_server.public_binding_change` audit row; a second save of the same key waits and then sees the first one's row,
and a failed read or audit write answers 500 and changes nothing. The key-state warning is read from the Vault after
the commit. Accepted by the maintainers: a script that relied on the upsert must send `replace: true`.
*Source: ADR 0213.*

<a id="mcp-36"></a>**MCP-36** — A deleted API key takes its binding with it. The kernel publishes the service
`publicMcpKeyBindings` (`forgetDeletedKey(keyId)`); `createPublicMcpKeyBindingCascade` removes a binding only when the
Vault holds no key with that id (revoked and expired keys still count as held), so any plugin calling it can remove
only orphans; a Vault read failure or a missing database keeps the binding (`unavailable`), a stale Vault read never
deletes a live binding, and an empty key id or one over 200 characters is `none`. `@idaria/channel-api` declares
`optional_requires: publicMcpKeyBindings@1` and calls `forgetDeletedKey` from `DELETE /admin/keys/:id` only after the
delete succeeded; a failure is logged and the delete stands, and an older kernel without the service leaves the
binding. Bindings of keys deleted before this keep their `key_id_unknown` warning and reach nothing; the administrator
removes them in the Bindings tab. Accepted by the maintainers: re-creating access needs a new key and a new binding.
*Source: ADR 0213; ADR 0273.*
