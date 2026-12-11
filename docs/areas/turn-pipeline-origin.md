# Turn pipeline — rules (turn identity, clock, origin, failure, fact-check re-reads)

<!-- Part 3 of the turn-pipeline spec; see turn-pipeline.md for the list of parts. -->

**Code:** `…/harness-orchestrator/src` (`toolCallContext.ts`, `conversationPrincipal.ts`, `toolsOffTurn.ts`,
`turnContext.ts`, `liveTurns.ts`, `turnFailure.ts`, `kernelTurnIdentity.ts`, `unattendedWork.ts`,
`fastPathAgent.ts`, `verifierJudge.ts`, `verifierScope.ts`), `middleware/packages/harness-channel-sdk/src/chatTurnError.ts`,
`middleware/src/routes/operatorTurns.ts`
**Decisions:** [ADR-0072](../adr/0072-chat-stream-events-done-is-authoritative.md) chat stream events,
[ADR-0409](../adr/0409-a-turns-identity-is-the-kernels.md) a turn's identity is the kernel's

## Who is calling

<a id="trn-24"></a>**TRN-24** — `NativeToolCallContext.callerPrincipalId` comes from the turn's channel
user, in order: the speaker the channel named (`origin.speaker.id`), the channel identity
(`channelIdentity.channelUserId`), the stated `TurnOrigin.principal` only for a turn without a channel user
(web chat), then the turn's user id; an engine turn's stated caller wins over all. The value is the
chat form `user:<channel user id>`, trimmed and lower-cased, never the routing form of spec 2042
§5.3. One helper, `conversationPrincipal`, makes it for the tool caller and for stored message authors and
roster participants. Accepted: a plugin needing the routing form derives it with `channelUserPrincipal`
from `callerUserRef`.
*Source: ADR 0032.*

<a id="trn-25"></a>**TRN-25** — The kernel opens the agent turn where a turn starts (`Orchestrator.chat` and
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
else `TURN_TIME_ZONE` (`Europe/Berlin`); one zone per turn, the triggering person's; the value is the sender's own
clock and grants nothing; turn-less fallbacks use
`today()` in `TURN_TIME_ZONE`; routine and trigger turns name no zone. Accepted: a long turn names its start
time; group members read an answer grounded in the speaker's clock; the zone is coarse location data in the
uncached block.
*Source: ADR 0340; ADR 0350.*

<a id="trn-29"></a>**TRN-29** — Every notice the agent runtime writes into a turn instead of or next to the
answer (model refusal, withheld answer, degraded turn, turn failed, the CLI refusal under
`IDARIA_PRIVACY_FORCE_GUARDED`) is in `Orchestrator.turnLocale(input)` = `detectAnswerLocale(userMessage)
?? ai_disclosure_locale`, deterministic; the CLI runtime gets it as `noticeLocale(input)`; composers
default to German. A withheld answer's stored transcript text stays in the administrator locale. Accepted: a
message without a clear language signal gets the administrator locale.
*Source: ADR 0332.*

## Running turns

<a id="trn-30"></a>**TRN-30** — One module-private list of running turns per process (`liveTurns()`),
filled by the outermost wrapper `withAgentTurnExecution`: a turn enters at its first step and leaves when
its call settles or its stream ends or closes. A routine on an in-process runtime calls the agent runtime's `runTurn`
past that wrapper, so the routine wiring (`routineOrchestratorOf`) lists the `runTurn` call itself. Metadata only: agent slug, channel type (`http` listed as
`web`), the channel's chat id, the asking agent of a consultation (as the broker states it, only
when the consultation's agent is this turn's), start and end, tool names waiting or called (the route adds
the registering plugin); never message text, tool input or output, a user id or a principal. Tool calls
come from the stream, and a non-streamed loop (`chat()`, `runTurn()`, the CLI `chat()`) reports its own
dispatches; a held-back result keeps its call open until the turn ends; reporting never fails or changes a
turn. `GET /api/v1/operator/turns` (session, `Cache-Control: no-store`) answers `running`, `recent` (ended
within `linger_ms` = 15 s, at most 200), `linger_ms`, `generated_at`; an entry older than 60 minutes is
dropped and not listed again. The list is a view: no limit, kill switch, routing or rights decision reads
it. Accepted: an administrator sees one process's turns; a turn over 60 minutes disappears; a direct chat keyed by
the person names it; the two paths can list a refused call differently.
*Source: ADR 0368; ADR 0371; ADR 0442; ADR 0376 item 6.*

<a id="trn-31"></a>**TRN-31** — Each listed turn carries `origin { kind, ref }` (`channel`, `web`,
`consultation`, `routine`, `trigger`, `workflow`, `discussion`; `ref` = routine, trigger or workflow id, or
the engine process id; `null` for channel, web and consultation, and for a Conductor step without a workflow
id) and `asked_by_turn`. Precedence: a consultation run of this agent; then the stated origin
(`runWithLiveTurnOrigin`, kernel start paths only, cleared inside a listed turn); then the channel. Each
listed turn's id is held for the whole turn (`currentLiveTurnId()`), and the broker passes it as
`askedByTurn`. The route adds both fields additively; no decision reads them. Accepted: a new start path
must state its origin (with a test) or shows `null`; `asked_by_turn` names a turn of this process only; a
wrong statement grants nothing.
*Source: ADR 0376.*

## Failed and degraded turns

<a id="trn-32"></a>**TRN-32** — A turn through `chat()` ends like the stream: an answer; a degraded answer
(a tool call committed and a later step threw: `degraded: true`, `committedTools`, `correlationId`); or a
rejection with `ChatTurnError` (`@idaria/channel-sdk`: `code` `'idaria.chat_turn_error'`, `correlationId` =
the turn id of the kernel's `turn failed` log line, absent only when the turn had no id yet, `stage` ∈
`model`, `limit`, `internal` from the place and class of the failure, never message text; stages may be
added in a minor version and unknown ones read as `internal`; the stream's `error` carries the
same `stage`). The message is a fixed sentence with stage and reference; the original is `cause`, logged once.
`ChatTurnError` means nothing committed. It is thrown in `Orchestrator.runTurn`; errors the kernel catches to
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
a blueprint omitting `fast_path` has none; no planner or router model runs before the agent. A refused
fast-lane tool call is a miss, and the wrapper's `offeredToolNames()` check stays as a second line. The
triage does not consider `conversationContextHint` (routine deliveries) and never sees it; a turn handed on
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
is no evidence (the claim stays unverified). The result's scope label joins the pass's labels and the request
(`verificationLabels`), so later passes start with it. `verifier_contradictions` rows resting on a scoped read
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
