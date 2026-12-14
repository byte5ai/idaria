# Plugin platform — rules (uploads, directory people, direct sends, conductor-only tools)

<!-- Part 6 of the plugin-platform spec; see plugin-platform.md for the list of parts. -->

**Code:** `kernel/src/turnUploads`, `kernel/src/directory/directoryPeopleService.ts`,
`kernel/src/directory/directoryResolveQuota.ts`, `kernel/src/channels/adminDirectSend`,
`kernel/src/routes/runtimeGrantsDirectMessages.ts`, `…/harness-agent-runtime/src/conductorOnlyGate.ts`,
`…/conductorActionScope.ts`, `…/nativeToolRegistry.ts`, `kernel/packages/plugin-api/src`
(`turnUploads.ts`, `directoryPeople.ts`, `adminDirectSend.ts`, `conductorOnly.ts`)
**Decisions:** [ADR-0415](../adr/0415-a-plugin-tool-reads-the-bound-uploads-of-its-turn-through-a-kernel-service.md) a plugin tool
reads the bound uploads of its turn, [ADR-0005](../adr/0005-two-phase-confirmation-for-writes.md)
two-phase confirmation for writes

## Turn uploads

<a id="plg-75"></a>**PLG-75** — `turnUploads@1` is a facade bound to the calling plugin with exactly
`list()` (at most 50), `read(uploadId)` and `release(uploadId, reason)`; no plugin may provide, wrap or
replace it. An upload is readable only when all hold, else `not_found` without saying why: (1) the call
runs in an open agent turn answering a person's channel message, and the turn's agent holds the calling
plugin (consultations, trigger and routine firings, workflow steps, jobs, routes and callbacks that
outlive the turn read nothing); (2) a channel adapter stated it and it is bound to that turn's
chat; (3) its sender, recorded at binding as the author's chat principal (`chatPrincipal`), is the person
the turn answers (a quote is not rebound; a forward is the forwarder's upload; bindings without a
recorded sender are not readable); (4) it came with the message the turn answers, or that message
replied (`replyToMessageId`) to a message this plugin sent through the turn's agent (the `admin_direct_sends`
log); (5) it was bound after the plugin was assigned to the agent; (6) it is neither
released nor past retention. `turn_upload_window_minutes` (default 0, at most 1,440) widens only (4) to
the sender's uploads of the last minutes. Without Postgres the answer is `unavailable`.
*Source: ADR 0415.*

<a id="plg-76"></a>**PLG-76** — A plugin sees `TurnUpload` only: opaque `uploadId`, file name (cut to 120
characters, control, format and path parts removed; treat as data), stated media type, size, upload
time, `inCurrentTurn`, `replyToMessageId`; no storage key or URL. The declaration
`permissions.turn_uploads: { media_types: [...], max_bytes, requires_upload_ingest_off? }` (at most 20
types, no wildcards; malformed means none) is the consent, with no separate grant; without it
`not_declared`; with `requires_upload_ingest_off` and the agent's upload ingest on, `model_ingest_on`
(before `not_found`). A version that newly declares it, widens the types, raises `max_bytes` or drops
`requires_upload_ingest_off` needs the update confirmation (`adds_turn_uploads`). If the Hub opens to
other publishers the declaration becomes an administrator grant.
*Source: ADR 0415; ADR 0433.*

<a id="plg-77"></a>**PLG-77** — `read` decides `not_found` first, then size against `max_bytes` and 25 MiB
(`too_large`), the stated type against the declaration (`media_type_not_declared`), and leading bytes
against PDF, JPEG, PNG, GIF and HEIC signatures (a different known type, or a stated signature type whose
signature is missing, is `media_type_mismatch`; an undeclared detected type is
`media_type_not_declared`). Success returns the bytes, their SHA-256, the upload and `detectedMediaType`;
content is not scanned. `unavailable` (store failed, or the read audit could not be written) is the one
answer a later read may not repeat. The service is the only way to the bytes, and it hands them to plugin
code, never the tool loop. Plugin-code rule (boilerplate checklist): bytes go only into the plugin's
outbound call, never into a tool result, `ctx.memory`, the graph, a run context or a log; the plugin
names a file by SHA-256, name and size; an upload URL of the target system counts the same.
*Source: ADR 0415.*

<a id="plg-78"></a>**PLG-78** — `release(uploadId, 'delivered' | 'discarded')`, only for an upload the call
could read, makes it unreadable for everyone at once and deletes the object (a store without `delete`
keeps it for its own lifecycle; failed deletes are retried by the sweep). An upload a plugin read and did
not release ends 14 days after the first read (hourly sweep). `chat_upload_retention_days` (1–365, unset
by default) ends every bound upload that many days after binding, also for `read_attachment`. What a turn
learned from a file is memory and untouched. Each read and release writes an audit row (plugin, agent,
chat, sender, upload id, size, media type; SHA-256 on reads only; the reason on releases; only the
extension of the name; no bytes). A retention release writes a row only for an upload a plugin read, as
the kernel, with chat, sender, upload id and reason but no agent, size, media type or extension; the read row under the same upload id carries
them, unless that read's audit insert failed (the read then answered `unavailable`). A failed release audit insert, direct or
by retention, is logged and not retried; the release stands. Uploads, bindings and these rows
are part of the user purge. `NativeToolCallContext.replyToMessageId` carries the same value as
`TurnOrigin.replyToMessageId`.
*Source: ADR 0415.*

<a id="plg-79"></a>**PLG-79** — Exception to two-phase confirmation: attaching a handed-over file to a
record in an outside system needs no separate confirm step only when all hold: the file is an upload the
sender made in a private chat with the agent, read through this service in that sender's turn;
the target is exactly one record determined without a model's judgement (the upload replies to an agent
message naming exactly one open record of the sender, or the sender has exactly one open record, or the
sender picked it in an explicit choice, which is then the confirmation); the tool verified ownership from
the kernel-stated caller (a model-stated owner, id or "confirmed" counts for nothing); the write only adds
the file; the agent then names the record recognisably (merchant, date, amount) and offers a tool that
removes exactly that attachment. Otherwise the tool does not write and returns the choice; a file in a
group chat is never written on this ground. Accepted by the owner: "the bytes go nowhere else" is
a plugin-code rule, not kernel-enforced; a steered model can only pass on a file the same person handed
over in this exchange; a person replying to the wrong reminder attaches the wrong file.
*Source: ADR 0415.*

## Directory people

<a id="plg-80"></a>**PLG-80** — `directoryPeople@1` is a frozen facade bound to the calling plugin with
exactly `resolveByEmail(emails)` and `currentTurnPerson()`; the store is unreachable through it; no plugin
may provide or wrap it. It confirms, never browses: up to 200 addresses per call (each at most 320
characters), one answer per address in order, no search, listing or paging. A resolved entry carries only
`personId`, `tenantId`, `objectId`. Matching is exact, case-insensitive, trimmed, first on `mail`, then
on `upn` for an address no person has as mail (`matchedOn`); aliases do not match. `resolved` only for
exactly one active match; else `unresolved` with `not_found`, `ambiguous`, `inactive` or `invalid_email`.
When the directory cannot say, the call answers `unavailable` (`not_declared`, `no_directory`,
`never_synced`, `invalid_request`, `quota_exceeded`, `failed`); answers carry `syncedAt`. It reads the
store only, never Graph or a channel plugin.
*Source: ADR 0416.*

<a id="plg-81"></a>**PLG-81** — A plugin may ask about at most `directory_resolve_daily_limit` (default
2,000) distinct addresses per UTC day; a call that would exceed it resolves nothing (`quota_exceeded`).
`currentTurnPerson()` answers the active directory person the current turn answers, from the kernel's
turn identity, else `undefined`; a tool deciding "is this the sender's record" compares `personId`s.
Declared, not granted: `permissions.directory: { resolve: [email] }`, else `not_declared`; a version that
newly declares it needs confirmation (`adds_directory`). Each call writes one log line with counts, never
addresses. Without Postgres or a directory source: `no_directory`. Accepted by the owner: a plugin can
test whether addresses belong to colleagues and learn from `inactive` that a person left (declaration,
quota and log bound it); aliases and guests do not resolve; answers are as old as the last sync. If the Hub
opens to other publishers the declaration becomes an administrator grant (as for `turnUploads@1`, [PLG-76](#plg-76)).
*Source: ADR 0416.*

## Administrator direct sends

<a id="plg-82"></a>**PLG-82** — `adminDirectSend@1` (`send(request)`, `policy()`) is a facade bound to the
calling plugin; the kernel's own code has no grant. A request names `agentSlug`, channel type, a recipient
as directory `personId` (a UUID; never a channel id, address or principal), text (1–4,000), an
`idempotencyKey` (1–200), optionally `dryRun` and `purpose` (`^[a-z0-9_-]{1,64}$`). The text goes out as
plain text (control and invisible characters removed, HTML and Markdown escaped, bare links kept). A
plugin requests `permissions.direct_messages: { channels, reason }` (at most 8 channels, reason at most
500 characters); the administrator grants on the plugin's consent surface with a policy: `channel_types` and
`agents` (none ticked by default, at most 8 and 20); `recipients` `list` (default, empty, at most 1,000
people) or `directory` (which requires `daily_limit_total`, at most 2,000); `daily_limit_per_recipient`
per agent and local day (default 1, at most 5); `rate_per_minute` (default 30, at most 120); `window`
(IANA zone, weekdays, from–until; default Monday–Friday 09:00–17:00 in the instance zone). Consent never
exceeds the declaration (undeclared channel, unknown agent or person refused); a new declaration or
channel needs confirmation (`adds_direct_messages`) and starts ungranted; dropping it ends the grant;
uninstall deletes it. The policy is read on every send (unreadable: `refused: unavailable`). Every change
writes `plugin.grants_change` with the policy, naming a widening from `list` to `directory`.
*Source: ADR 0420.*

<a id="plg-83"></a>**PLG-83** — Checks in order, the first failure decides and nothing is sent: well-formed
(`refused: invalid_request`); not inside a model turn by the kernel's own turn register (`refused:
in_model_turn`, a brake against wrong wiring, not the boundary); policy readable, channel granted, agent
named (`unavailable`, `not_granted`, `agent_not_allowed`); the agent's own bot on the channel with
`supports.asChannelKey` (`no_identity`; no bot stands in; no provider: `unavailable`); with `list`, the
person is on it (`recipient_not_allowed`, before existence is revealed); the person exists and is active
(`unreachable: person_not_found`, `person_inactive`); the idempotency key (`delivered` with `replayed:
true`, `refused: in_flight`, `refused: idempotency_conflict`, `unreachable: outcome_unknown`); inside the
window (`deferred: outside_window`; a window that never opens is `not_granted`); per-recipient, total and
rate limits (`deferred: daily_limit`, `daily_limit_total`, `rate_limit`). Then the kernel sends through
the channel's targeted-send provider as the agent's bot with the person's channel reference (today
only Teams; other channels answer `unreachable: user_not_found`), marked AI-generated like every
own-bot send; provider outcomes `user_not_found`, `app_not_installed`, `blocked`, `channel_error`
pass unchanged (unknown codes become `channel_error`). A deferred send is not queued.
*Source: ADR 0420.*

<a id="plg-84"></a>**PLG-84** — Reserve in one transaction under a transaction-level advisory lock per
plugin, counting today's delivered and reserved sends and inserting a `sending` row unique on (plugin,
key hash); send after commit; record `delivered` or `unreachable`. Same key: `delivered` replays; a young
`sending` row is `in_flight` and counts against limits; one older than 10 minutes is `outcome_unknown`
for good and is never resent; another recipient, agent, channel or text (a stored hash) is
`idempotency_conflict`; other ended rows do not hold the key. A dry run makes every check, reserves,
sends and counts nothing, answers `would_deliver` or the real refusal, and is logged. The outcome is a
closed contract (`delivered` with `messageId`, `chatId`, `deliveredAt`, `replayed`;
`would_deliver`; `deferred` with `notBefore`; `refused`; `unreachable`), each with a code from a closed
union; `send` never throws for them; adding a code changes the contract; the `message` is the kernel's or
the channel plugin's bounded sentence. `delivered.messageId` is what a reply carries as
`replyToMessageId`. A delivered send creates only its log row (no subscription, scope or membership).
`admin_direct_sends` stores every decided request (plugin, agent, channel, person, time, outcome,
message id, dry-run flag, `purpose`, key hash, content hash; run and step from the kernel's action
context; never the text), is the source of counts, idempotency and the administrator's list (`GET
/installed/:id/direct-sends`), is kept 90 days and is purged with the person. Without a directory:
`unavailable`; without Postgres: `unavailable` too. `@1` sends text only.
*Source: ADR 0420.*

<a id="plg-85"></a>**PLG-85** — Plugin-code rule: neither recipient nor text of a direct send comes from a
model's or an agent step's output; recipients come from the connected system and the directory, text
from administrator-set templates and that data; both boilerplate guides state this rule. Accepted by the owner: inside the policy the plugin decides
the text (misleading text with a link, once a day per allowed person) and the kernel does not review it;
`in_model_turn` does not prove no model influenced a send; a deferred message needs a caller that comes
back; after a crash mid-send that message is `outcome_unknown` and not resent; on Teams a first contact
needs the agent's app installed for the person.
*Source: ADR 0420.*

## Conductor-only tools

<a id="plg-86"></a>**PLG-86** — A capability may declare `conductor_only: true` in the manifest, read
before `activate()`; it requires `deterministic_action: true`, excludes `canvas_output: true`, and a
non-boolean or a violation fails the activation naming the capability; absent means `false`. The kernel
stamps it on both registration calls, so a tool never exists without its flag; it is read from the
registering plugin's manifest only, and an action step runs only the tool of the plugin that declared
that action id (nothing runs for an id two plugins declare). Such a tool runs only when the Conductor's
run executor dispatches it as a step's action, decided from the kernel's action scope (`{ runId,
stepId, actionId, declaringPluginId }`, written only by the run executor, for one handler call until the
step settles). Every ordinary registry lookup hides it. `ctx.tools.invoke` refuses it (`code:
'conductor_only'`) ahead of the grant, for the owner too and inside an action step; setup option
resolvers and other callers refuse it. The registry never hands out the handler: a gate beside it runs
the handler only inside the matching action scope of the declaring plugin, else `ConductorOnlyError`
logged as an error every time.
*Source: ADR 0423.*

<a id="plg-87"></a>**PLG-87** — Every dispatcher treats a `conductor_only` tool as nonexistent: agent
hydration (tool list, prompt docs, grant summary), helpers (`holdsNativeTool` false), trigger data actions
(refused at save and firing), the Agent Builder (helper grants refused; preview offers it to no model and
runs it only as a stubbed workflow action), the model's tool loop, the fast lane and learned plans, the
tool servers (public MCP, CLI loopback); every turn entry clears the action scope, and a workflow agent
step is a model turn outside it. The refusal is `ToolInvokePermissionError` with `name` and `code`, kept
kernel-local; models, canvases and tool-server clients see the unknown-tool answer. Each refusal writes
one log line (tool, plugin, route `model_loop`, `helper`, `tools_invoke`, `fast_lane`,
`trigger_data_action`, `canvas_action`, `tool_server`, `builder_preview`, `handler_gate`, `other`,
caller), folded per tool, route and caller for an hour except `handler_gate`. Runs are recorded only in
`conductor_runs` and `conductor_run_steps`. Adding the flag needs no confirmation; removing it needs
`removes_conductor_only` naming the agents that would gain the tool, on every version-changing path, and
an unattended reconcile does not activate the version until an administrator confirms. A plugin declaring it
sets its `compat` minimum to the checking kernel and keeps its own refusal until then. MCP and webhook
actions are not plugin tools. `conductor_only` says who dispatches, not what the input holds.
The flag binds the kernel's dispatch only: the handler is the plugin's function, and a job, route or other tool
of the same plugin can call its logic directly; that a plugin's agent tools do not reach into its workflow actions
is a rule for plugin code, checked in review (boilerplate checklist). Accepted: two checks for one rule; silence on
older kernels; a person's text can reach an action's input through a workflow built that way.
*Source: ADR 0423.*

## Counting, attestation and plugin MCP grants

<a id="plg-165"></a>**PLG-165** — Upload facts exist only for a turn the kernel attested for its room and channel
user (`attestedChannelTurn.ts`, module-private, written through a boot handle): by the dispatcher, or by the
`chatAgent@1` facade when a channel plugin states a turn of its own channel (channel kind, origin type and the
channel named by the scope's leading segment all its own; a scope naming no channel attests nothing). Every other
plugin-stated turn runs with the attestation cleared, also inside a real one, so no plugin opens a person turn
that `turnUploads@1` reads.
*Source: ADR 0415; ADR 0409.*
Tested by: `test/turnUploadsAttestation.test.ts`, `test/turnUploadsBinding.test.ts`

<a id="plg-166"></a>**PLG-166** — `directory_resolve_quota` (migration 0142) holds SHA-256 over plugin, UTC day
and address, never the address; each call counts under a per-plugin transaction advisory lock and deletes the
plugin's earlier days; a call that would pass the bound reads nothing.
*Source: ADR 0416.*
Tested by: `test/directoryPeopleService.pg.test.ts`

<a id="plg-167"></a>**PLG-167** — A direct send's rate per minute counts every decided send (also channel answers
`blocked`, `app_not_installed`, `channel_error`); the daily limits count only key-holding sends that may have
arrived. A thrown channel call is `unreachable: outcome_unknown` and keeps the key. Deleting an agent first removes
it from every direct-message grant (a grant left with no agent is deleted, audited `plugin.grants_change`); when
that fails nothing is deleted (`503 direct_message_grants_cleanup_failed`, audit `agent.delete` with the refusal).
*Source: ADR 0420.*
Tested by: `test/adminDirectSend.test.ts`, `test/adminAgentsRouter.test.ts`

<a id="plg-168"></a>**PLG-168** — `PUT /api/v1/admin/plugin-mcp-grants` (server-wide grants) answers
`409 mcp_server_plugin_only` on a `plugin_only` server and `409 plugin_grant_has_tool_list` when the plugin's
grant on the server names tools; a server-wide upsert never widens a stored tool list. An update ingest keeps a
listed tool only when both versions declare it ([PLG-89](plugin-platform-scopes.md#plg-89)); an ingest for a
plugin that is not installed keeps no tool-listed grant; a failed write fails the ingest.
*Source: ADR 0418.*
Tested by: `test/mcpPluginOnlyReach.test.ts`
