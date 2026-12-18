# Turn pipeline — rules (turn identity, clock, origin, failure, fact-check re-reads)

<!-- Part 3 of the turn-pipeline spec; see turn-pipeline.md for the list of parts. -->

**Code:** `…/harness-agent-runtime/src` (`toolCallContext.ts`, `chatPrincipal.ts`, `toolsOffTurn.ts`,
`turnContext.ts`, `turnStop.ts`, `liveTurns.ts`, `turnFailure.ts`, `kernelTurnIdentity.ts`, `unattendedWork.ts`,
`fastLaneAgent.ts`, `factCheckJudge.ts`, `factCheckScope.ts`), `kernel/packages/harness-channel-sdk/src/chatTurnError.ts`,
`kernel/src/routes/adminTurns.ts`
**Decisions:** [ADR-0072](../adr/0072-chat-stream-events-done-is-authoritative.md) chat stream events,
[ADR-0409](../adr/0409-a-turns-identity-is-the-kernels.md) a turn's identity is the kernel's,
[ADR-0484](../adr/0484-a-person-can-stop-a-web-chat-turn-and-it-keeps-its-partial-answer.md) stopping a turn

## Who is calling

<a id="trn-24"></a>**TRN-24** — `NativeToolCallContext.callerPrincipalId` comes from the turn's channel
user, in order: the speaker the channel named (`origin.speaker.id`), the channel identity
(`channelIdentity.channelUserId`), the stated `TurnOrigin.principal` only for a turn without a channel user
(web chat), then the turn's user id; an engine turn's stated caller wins over all. The value is the
chat form `user:<channel user id>`, trimmed and lower-cased, never the routing form of spec 2042
§5.3. One helper, `chatPrincipal`, makes it for the tool caller and for stored message authors and
roster participants. Accepted: a plugin needing the routing form derives it with `channelUserPrincipal`
from `callerUserRef`.
*Source: ADR 0032.*

<a id="trn-25"></a>**TRN-25** — The kernel opens the agent turn where a turn starts (`AgentRuntime.chat` and
`chatStream`, the subscription-CLI backend) with an `AgentTurnIdentity` (`agentSlug`, `userId`,
`resolvedIdariaUserId`, `accountUserId`, `mcpUserKey`, `mcpUnattended`) and an `AgentTurnRecord` (`turnId`,
`toolCall`) computed at turn start, copied field by field and frozen, plus the call audience; it ends the
turn when it returns (a streamed turn its consumer neither finishes nor closes is not ended). Whose turn it
is lives in a kernel-own store, never in `TurnContextValue` or the `turnContext` service; work a returned
turn left running is nobody's. `kernelTurnIdentity()` answers acting agent, else agent turn, else none;
`kernelTurnRecord()` is kernel-only. Kernel code states the agent it acts for (`actingAgent`); the fast-lane
wrapper states the agent's grant check for the triage only, ending when the triage returns. Until ADR 0447
rule 5's later step lands, the CLI backend and the fast lane take identity from their scope, so a plugin
passing on a turn without holding its channel gets no user there.
*Source: ADR 0393 item 3; ADR 0409 item 1; ADR 0427 rule 2; ADR 0447.*

<a id="trn-26"></a>**TRN-26** — The CLI tool-call context store has one binder, taken by `cliChatAgent.ts`
at module load, writing only for a kernel-built CLI runtime and only the context a CLI turn builds from its
own input. `currentToolCallContext()` returns that binding only while `kernelTurnRecord()` agrees (same
agent turn, or no record and bound without one, and then outside a turn only without an acting agent or a
plugin-invoked handler); otherwise it answers from the record, never from the scope's copy, and a handler
without a record is told only its agent. A holder whose kernel-built check fails on an already degrading
path (fast-lane triage, the fact check's HR read) writes nothing and logs; the triage then hands the turn to
the agent, and the claim stays unverified.
*Source: ADR 0442 items 12, 14; ADR 0447 rules 3, 9.*

## Unattended turns

<a id="trn-27"></a>**TRN-27** — `ChatTurnInput.unattended` marks a turn nobody attends; only the routine
runner, the trigger turn executor and the engine turn service (for an engine turn without an inbound event
stored at most 10 minutes before, by the kernel's own `receivedAt` stamp, not the platform's `occurredAt`;
a stamp up to 10 minutes ahead of the process clock is skew and counts as fresh) set it; such a late turn
still answers the event with its author as caller; channel input never does. Such a turn offers no interactive tool
(`ask_user_choice`, `suggest_follow_ups`, on both loops and the CLI loopback), runs no card router, gets the
static `UNATTENDED_DIRECTIVE` (no questions, state an assumption and continue, fetch current data), and gets
no recent-turns block (memory reads stay). Unattended work is also the kernel's own mark
(`runAsUnattendedWork`), entered at the routine run, trigger firing, Conductor agent step and engine turn
without inbound event; the agent turn records it as `mcpUnattended`, and the scope keeps `mcpUnattended` for
the MCP client: a scope may add it, nothing lifts it, every rebuilt scope carries it. A routine turn runs outside
any routines principal (`routineTurnContext.outside`): started by cron, the administrator route or a smart-card click inside
a chat turn, it is never offered `manage_routine` and does not inherit the clicking turn's routines principal.
*Source: ADR 0242; ADR 0442 items 4, 6, 7, 13; ADR 0206.*

<a id="trn-70"></a>**TRN-70** — `CoreApi.handleTurnStream` is the generic producer of a chat turn's routines principal
(`routineTurn`, wired only when routines exist): it installs one unless the turn's user id is blank or the adapter
already captured a context for the same user id (`hasContextFor`; a context of another user is stale and replaced),
and wraps every pull of the stream (`withRoutineTurnScope`), so the scope covers the whole turn and ends with it. The
binding is written once per turn (`beginRoutineTurn`). Tenant: `IncomingTurn.tenantId` when non-blank, else the
deployment's `graphTenantId`; user id: `turn.userRef.id` unchanged; channel: the short binding type (`channelType`,
lower-cased, else `channelTypeFor`, the dispatcher's resolution); chat ref `{ kind: 'channel', channelId, chatId }`;
`canTargetOthers` stays false. Adapters that call the `chatAgent` capability directly must install their own context
(`captureRoutineTurn`/`beginRoutineTurn`); without one `manage_routine` answers `ROUTINE_NO_CONTEXT_ERROR`. Routines are
keyed on `(tenant, userId)` with the channel-native id, so one person has one routine list per channel and a channel
must use ids that cannot collide with another channel's (a `key:` or `telegram:` prefix); on the public API the owner
is the API key (`key:<uuid>`), so each key has its own list, even for one person.
*Source: #1086 (no ADR).*

## The turn's clock and language

<a id="trn-28"></a>**TRN-28** — One reading, `turnClock(at, zone)`, gives `turnDate`, `turnStartedAt` (ISO
UTC) and `turnTimeZone` from one instant. Turn entry points (`chat`, `chatStream`, a CLI turn, Builder
turns) freeze it into their scope; a CLI helper keeps its parent's clock; explicit-copy sub-scopes
(`runWithChatParticipants`, skill-bound tools, plugin `ctx.mcp` calls) carry `turnStartedAt` and `turnTimeZone`; a
consultation hands the asker's `userTimeZone` to the colleague's turn, which freezes its own clock in that zone. The header reads
`Current date and time: <Weekday>, <YYYY-MM-DD>, <HH:mm> (<zone>, GMT±hh:mm), taken at the start of this
turn.`; outside a turn it reads now once; a scope with a frozen date but no start time gets the date-only
header. It sits in the agent runtime's uncached date block, the uncached second system block of a local
helper, or a leading CLI `System Hint:` line, never a cached block or `--system-prompt`; every model call
of a turn sees the same header. The zone is `ChatTurnInput.userTimeZone` (web chat: the `idaria-tz` cookie
when valid), kept by `resolveTurnTimeZone` only when it is at most 64 IANA-shaped characters `Intl` can use,
else the instance zone: `PROACTIVE_TIMEZONE` (default `Europe/Berlin`, an invalid value means UTC), which the kernel
sets at boot (`setInstanceTimeZone`) so a turn without a reported zone and the trigger or routine it creates read one
clock ([AGT-34](agent-model.md#agt-34), [AGT-36](agent-model.md#agt-36)); before boot the built-in `TURN_TIME_ZONE`
(`Europe/Berlin`) applies; one zone per turn, the triggering person's; the value is the sender's own
clock and grants nothing; turn-less fallbacks use
`today()` in the instance zone; routine and trigger turns name no zone. Recalled turns name their time in the same
zone ([MEM-61](memory-recall.md#mem-61)). Accepted: a long turn names its start
time; group members read an answer grounded in the speaker's clock; the zone is coarse location data in the
uncached block.
*Source: ADR 0340; ADR 0350.*
Tested by: `test/agentRuntime/instanceTimeZone.test.ts` › a set zone is the fallback of the clock, the date and the header · a turn without a zone and the routine it creates read one clock · an invalid PROACTIVE_TIMEZONE means UTC for both, with a warning · the kernel applies it at boot

<a id="trn-29"></a>**TRN-29** — Every notice the agent runtime writes into a turn instead of or next to the
answer (model refusal, withheld answer, degraded turn, turn failed, the CLI refusal under
`IDARIA_PRIVACY_FORCE_SHIELDED`) is in `AgentRuntime.turnLocale(input)` = `detectAnswerLocale(userMessage)
?? ai_disclosure_locale`, deterministic; the CLI runtime gets it as `noticeLocale(input)`; composers
default to German. A withheld answer's stored transcript text stays in the administrator locale. Accepted: a
message without a clear language signal gets the administrator locale.
*Source: ADR 0332.*

## Running turns

<a id="trn-30"></a>**TRN-30** — One module-private list of running turns per process (`liveTurns()`),
filled by the outermost wrapper `withAgentTurnExecution`: a turn enters at its first step and leaves when
its call settles or its stream ends or closes. A routine on an in-process runtime calls the agent runtime's `runTurn`
past that wrapper, so the routine wiring (`routineAgentRuntimeOf`) lists the `runTurn` call itself. Metadata only: agent slug, channel type (`http` listed as
`web`), the channel's chat id, the asking agent of a consultation (as the broker states it, only
when the consultation's agent is this turn's), start and end, tool names waiting or called (the route adds
the registering plugin); never message text, tool input or output, a user id or a principal. Tool calls
come from the stream, and a non-streamed loop (`chat()`, `runTurn()`, the CLI `chat()`) reports its own
dispatches; a held-back result keeps its call open until the turn ends; reporting never fails or changes a
turn. `GET /api/v1/admin/turns` (session, `Cache-Control: no-store`) answers `running`, `recent` (ended
within `linger_ms` = 15 s, at most 200), `linger_ms`, `generated_at`; an entry older than 60 minutes is
dropped and not listed again. The list is a view: no limit, kill switch, routing or rights decision reads
it; only the web chat mirror reads a turn's start ([TRN-31](#trn-31)). Accepted: an administrator sees one process's turns; a turn over 60 minutes disappears; a direct chat keyed by
the person names it; the two paths can list a refused call differently.
*Source: ADR 0368; ADR 0371; ADR 0442; ADR 0376 item 6.*

<a id="trn-31"></a>**TRN-31** — Each listed turn carries `origin { kind, ref }` (`channel`, `web`,
`consultation`, `routine`, `trigger`, `workflow`, `discussion`; `ref` = routine, trigger or workflow id, or
the engine process id; `null` for channel, web and consultation, and for a Conductor step without a workflow
id) and `asked_by_turn`. Precedence: a consultation run of this agent; then the stated origin
(`runWithLiveTurnOrigin`, kernel start paths only, cleared inside a listed turn); then the channel. Each
listed turn's id is held for the whole turn (`currentLiveTurnId()`), and the broker passes it as
`askedByTurn`; its start is held with it (`currentLiveTurnStartedAt()`), which the web chat mirror reads
([CHN-44](channels-turns.md#chn-44)). The route adds both fields additively; no decision reads them.
Accepted: a new start path must state its origin (with a test) or shows `null`; `asked_by_turn` names a turn
of this process only; a wrong statement grants nothing.
*Source: ADR 0376.*

<a id="trn-71"></a>**TRN-71** — `GET /api/v1/admin/execution` (session; `503 execution.unavailable` without a database)
answers `kill_switches`, open `scopes` (at most 500, no truncation flag), `discussions` (every unreaped ephemeral workflow: `workflow_id`, `slug`,
`opened_by`, `participants`, `topic`, `chat`, `status`, `started_at`, `stop_requested_at`, `expires_at`, `incomplete`),
`discussions_failed` and `reservations` (at most 500, likewise). A failed discussion listing sets `discussions_failed: true` and leaves the
rest; a failed per-row lookup sets `incomplete: true`, never an invented value. `POST …/discussions/:workflowId/stop`
flags the active runs for cancel (a waiting run ends at once, a running step finishes and the run stops at the next step
boundary) and disposes the workflow by the reaper's path (`disposeEphemeralWorkflow`, binding and chat reservation
included, both best effort: a failed binding removal or reservation release is only logged and the stop still succeeds;
a failed reap or delete answers `500 execution.failed` after the cancels); if any cancel fails nothing is disposed and
runs already cancelled stay cancelled (`502 execution.discussion_stop_failed`); unknown or not ephemeral is `404
execution.unknown_discussion`; a stop is audited `conductor.discussion_stop`. Discussions hold no execution scope: a
process kill switch does not reach them (an instance or agent switch refuses their model calls once a process's gate reloads the switches: right after the
route, else every 10 s; a failed reload keeps the last state and the route still succeeds), and the disposal
is final. `POST …/kill-switches { level, agent_slug?, process_id?, reason?
}`: `level` `instance`, `agent` (needs `agent_slug`) or `process` (needs `process_id`; without `agent_slug` the agent
comes from the process's scopes, counting live agents only: no scope `404 execution.unknown_process`, no live agent `404
execution.unknown_agent`, several `400 execution.ambiguous_process`); invalid input `400 execution.invalid`; reason cut at 500 characters; audited
`execution.kill_switch_set`. `DELETE …/kill-switches/:id` (`404 execution.unknown_kill_switch`) is audited
`execution.kill_switch_clear`. The three audit writes are best effort: a rejected write is swallowed after the action
and the route still answers success.
*Source: ADR 0018; ADR 0030.*
Tested by: `test/executionKernelSeams.test.ts` › answers 503 without a database · a process switch without agent_slug says why it cannot name the agent · clears a switch once, with an audit entry; `test/conductorDiscussionAdmin.test.ts` › disposes of nothing when a cancel fails, so the discussion stays listed · keeps the row and marks it incomplete when a lookup fails

<a id="trn-72"></a>**TRN-72** — `GET /api/admin/run-trace` (on the `ADMIN_TOKEN` surface) answers `{ outcomes,
droppedTotal, captureTailOnlyTurns }`: `outcomes` counts `recorded`, `no-graph-sink`, `transcript-failed`,
`turn-ingest-failed`, `run-ingest-failed`; `droppedTotal` sums all but `recorded`; `captureTailOnlyTurns` counts turns
the capture filter wrote tail-only and is not part of `droppedTotal`. One `RunTraceOutcomeStats` instance, published
as service `runTraceStats`, is shared by every session logger of the agent runtime; `503 { error:
'run_trace_stats_unavailable' }` while no agent runtime is active. The counters live in process memory and restart at
zero on a restart or a reactivation of the agent runtime; `/health` does not carry them.
*Source: #684, #1082 (no ADR).*
Tested by: `test/adminRunTraceRoute.test.ts` › requires the admin token · answers 503 while no agent runtime has published the tally

<a id="trn-77"></a>**TRN-77** — A person stops a turn by aborting its turn-context `abortSignal` with a
`TurnStoppedError`. From then on no model call and no tool call starts: the running model request is cancelled
(no retry, no fallback model), a call not yet started answers `Error: the person stopped this turn; this tool did
not run.`, and a call still running is signalled, its late result discarded, and it counts as possibly run. The turn
ends with `done` marked `stopped: true` (channel SDK 0.6.0), not `error` and not degraded; its `answer` is the text
shown until the stop, or empty with `keepText: false`. The turn row and the chat mirror keep that text; the memory
text appends `[The person stopped this turn before the answer was finished. Tools that ran or may have run: …]`, and
a stopped chat message replayed to the subscription CLI carries the same note, naming the tools its message shows as
run. The subscription-CLI runtime starts no child after a stop, ends a running one and refuses later loopback calls;
the fast lane runs no triage for a turn stopped before it began. The identity guard still checks the stopped text
(its judge may call a model; it starts no turn step) and, when it withholds it, its notice stays `stopped`. The run
trace records the stop as `error` "stopped by the person", as for a degraded turn. Any other abort reason (a routine
timeout) still fails the turn. Accepted: a tool already running at the stop may still complete its side effect; a
fast-lane triage already running finishes, and its answer goes out unmarked.
*Source: ADR 0484.*

## Failed and degraded turns

<a id="trn-32"></a>**TRN-32** — A turn through `chat()` ends like the stream: an answer; a degraded answer
(a tool call committed and a later step threw: `degraded: true`, `committedTools`, `correlationId`); or a
rejection with `ChatTurnError` (`@idaria/channel-sdk`: `code` `'idaria.chat_turn_error'`, `correlationId` =
the turn id of the kernel's `turn failed` log line, absent only when the turn had no id yet, `stage` ∈
`model`, `limit`, `internal` from the place and class of the failure, never message text; stages may be
added in a minor version and unknown ones read as `internal`; the stream's `error` carries the
same `stage`). The message is a fixed sentence with stage and reference; the original is `cause`, logged once.
`ChatTurnError` means nothing committed. It is thrown in `AgentRuntime.runTurn`; errors the kernel catches to
steer a request (`ToolReplayAbortError`, blocked prompt mask, unavailable primary model) are not wrapped; a
branded error keeps its reference; a failed turn always rejects. The stream's `error` text is the same fixed
sentence (`composeTurnFailedText`), also on the CLI runtime.
*Source: ADR 0404.*

<a id="trn-33"></a>**TRN-33** — The non-streamed loop records committed tools like the stream (distinct ids,
first-commit order); a degraded `runTurn()` returns the `<turn-incomplete …>` marker, which the session log
stores, and `chat()` expands it to `composeTurnIncompleteText` in the notice language (not for a v4-rendered
answer). Callers that retry failed turns do not retry a degraded one; callers that use the answer as a result
(workflow step, consultation, trigger delivery, the API route) read `degraded`. Decoration `turn_error_details`
(kind `details`, justification `next_action`, channels `['teams']`) is a convenience: the notice text
carries the reference everywhere. Accepted: "committed" includes read-only calls; a caller ignoring `degraded`
takes a notice for a result; a failure outside the turn stays an unbranded throw; kernel code that needs a
turn error's text reads `cause`, and an administrator-facing record that does not (a failed workflow step, a
failed firing) stores the fixed sentence with the reference (the kernel's step, firing and routine records
read `cause` via `turnFailureDetail`).
*Source: ADR 0404.*

<a id="trn-68"></a>**TRN-68** — How callers take a degraded turn: a workflow agent step throws
`AgentStepIncompleteError` (tool ids and reference, no notice text; the step fails and is not repeated); a consultation
contribution is `failed` with a text naming what the colleague already ran and not to ask again, no second try; a
trigger firing is recorded as failed (tool ids and reference), its recipients are sent the notice (or the answer Privacy
Shield already rendered; a failed send only sets `delivered: false`), a headless firing delivers
nothing; a routine delivers the notice (or the answer Privacy Shield already rendered) instead of its template and the
run is `error`; `POST /api/chat` answers 200 with `degraded`, `committedTools`, `correlationId`, and a failed turn 500
with `correlationId` and `stage`. A degraded turn is a failure for the administrator health signal and the API-key
audit. A route that catches an error outside the turn (`/api/chat`, `/api/chat/stream`, the public API stream) answers
with a `ChatTurnError`'s fixed sentence rebuilt from stage and reference (a branded error keeps its own, else a new one
is minted and logged); the original reaches only the server log, `classifyTurnError` (reads the class on `cause`)
and, for a top-level turn a person started in any channel and on `/api/chat[/stream]`, with its first line `GET /api/v1/admin/last-turn`.
*Source: ADR 0404.*

<a id="trn-69"></a>**TRN-69** — The subscription-CLI runtime keeps the same contract: a bridge tool counts as committed
once its loopback dispatch returned without error (`committingDispatch`), not when the CLI prints the result; a bridge
call still running at abort is awaited up to `FORCE_KILL_DELAY_MS` (2 s); one still pending then counts as committed. A failure after a
commit ends in a degraded `done` (the notice; the marker row via `recordCliDegradedTurn`, best effort: a failed write is
logged and the notice still goes out; session log `cli emergency done`, no facts, excerpt or hooks; `runTrace.error` the
first line, at most 300 characters, which for a nonzero exit without an `is_error` result is `CLI exited with code N`,
plus `: ` and stderr's first line when stderr is not empty, or the `CliIncompatibleError` text when stderr names an
`unknown option '…'`); otherwise `chat()` throws `ChatTurnError` with the CLI turn
id as reference. Stages: idle or total timeout and `error_max_turns` are `limit`, another `is_error` result `model`,
else `internal`; apart from that line (also shown by `GET /api/v1/admin/last-turn`), stderr and CLI text only reach the
log. A `v4_render_answer` already rendered stays the answer with the degraded fields. A degraded turn of a CLI helper
reaches the calling model as a tool result saying it did not finish and what already ran, not an `Error:` result.
*Source: ADR 0404.*

## Canvas answers and the fast lane as the agent's

<a id="trn-34"></a>**TRN-34** — Only the kernel records turns: a turn enters the session log, graph and chat
mirror only from the agent runtime's turn paths and the fast-lane wrapper; the session logger stays on the
kernel's bundle and no plugin service offers recording. A model-free canvas answer (fast-lane hit, row
details, recipe variant, learned in-place plan) is a view, not a turn: nothing is written to the session
log, graph or capture; its reads still run in the agent's envelope through `ctx.tools.invoke` in the handed-
out turn; a canvas turn passed on to the agent is recorded as any turn. Recording such answers later is a
kernel change with its own ADR in the shape of option B: the kernel writes the record for the turn it handed
out, with its own scope, agent and user, and must first settle how helper-written prose passes the checks an
agent's answer passes (identity guard, discretion labels) before it becomes recall material. Accepted: later canvas turns do not find them in their recall tail.
*Source: ADR 0414.*

<a id="trn-35"></a>**TRN-35** — The fast lane is the agent's: the agent is fixed first; planner,
learned plans and answer cache are its helpers keyed by the agent; the answer goes out under its identity
with its AI disclosure; a per-agent switch (`fast_lane`, audited `agent.fast_lane_change`); a moderator or
a blueprint omitting `fast_lane` has none; no planner or router model runs before the agent. A refused
fast-lane tool call is a miss, and the wrapper's `offeredToolNames()` check stays as a second line. The
triage does not consider `chatContextHint` (routine deliveries) and never sees it; a turn handed on
keeps it. The replayed chat tail skips routine deliveries without resetting the pending user message.
*Source: ADR 0012 item 7; ADR 0016; ADR 0021; ADR 0393; ADR 0244; ADR 0278.*

## Fact-check re-reads of scoped data

<a id="trn-36"></a>**TRN-36** — The fact check's re-read for a pass of a turn is for whom that pass's own tool
calls were for (the readers, enumerated again at the read, or the unattended run's originator) and runs only
when every reader holds the scope then; without a checked pass on record nobody can be named and the tool
never runs. Each pass keeps a verification context (call audience, label state, turn id, agent, clock),
handed out once; a correction retry is its own pass. The context is kernel state: no plugin reads or states it.
Only the scoped read runs in it; model requests and
graph reads run outside. HR records are read only through `odoo_hr_execute` of `@idaria/agent-odoo-hr`
registered with `hr.records`, via the registry's checking handler, and only when the checked agent holds the
tool; `hr.*` and `resource.*` reach the fact check only that way. A refusal, an error text or a shortened result
is no excerpt (the claim stays unverified). The result's scope label joins the pass's labels and the request
(`verificationLabels`), so later passes start with it. `fact_check_contradictions` rows resting on a scoped read
keep only claim id, type and source with a placeholder text. Graph `hr.employee` and `hr.department` nodes
(name, work e-mail, work phone, position, department) are directory data readable without the scope. The read
runs with the pass's turn id and agent for audit; in an unattended run an unwritable audit row refuses it.
Accepted: in `shadow` mode, and where a request has no re-entry ledger, the pass's turn row is written before
the verification, and a label the verification adds does not reach that row; the kernel
names one plugin's tool and scope; the check trusts what the plugin registered.
*Source: ADR 0439.*

<a id="trn-37"></a>**TRN-37** — On the CLI runtime a colleague contribution is kept only where the turn's row
is written inside its own context. The context tail counts contribution characters like the rest; the newest
tail turn is reserved, except that a chunk larger than the whole budget is excluded. For CRM writes the kernel
contributes only the typed write declaration, the grant check, the call facts and the turn id and unattended
mark, and inserts no confirmation step until a kernel gate is decided; a second write integration inherits none
of the plugin's rules (accepted).
*Source: ADR 0390; ADR 0421 rule 9.*
