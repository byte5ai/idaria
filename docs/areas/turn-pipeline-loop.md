# Turn pipeline — rules (tool loop, plans, tasks, prompt, language)

<!-- Part 2 of the turn-pipeline spec; see turn-pipeline.md for the list of parts. -->

**Code:** `…/harness-agent-runtime/src` (`toolReplayLedger.ts`, `requestTurnRecord.ts`, `turnHooks.ts`,
`toolOrdering.ts`, `loopGuard.ts`, `tools/turnLocalSlot.ts`, `tasks/`, `answerLanguage.ts`,
`fastLaneHandoff.ts`), `kernel/packages/harness-plugin-plan-runner`, `kernel/src/tasks/durableTaskStore.ts`
**Decisions:** [ADR-0070](../adr/0070-answer-verifier-evidence-bound-verdicts-and-enforce-delivery-gate.md)
the fact check, [ADR-0072](../adr/0072-chat-stream-events-done-is-authoritative.md) chat stream events,
[ADR-0471](../adr/0471-an-agents-question-to-a-person-is-a-clarifying-question-in-code.md) clarifying question in code, [ADR-0478](../adr/0478-the-code-that-runs-an-agents-turns-is-the-agent-runtime.md) agent runtime in code

## Each tool call once per request

<a id="trn-12"></a>**TRN-12** — A tool replay ledger is created per user request and carried on
`turnContext.toolReplayLedger` to every seam that runs a handler (`AgentRuntime.dispatchToolDeadlined`,
`LocalHelper.dispatch`, `ToolDispatchService.invoke`); the first run records each outcome under (seam,
tool name, stable-JSON input fingerprint), matched exactly. After `beginReentry` a recorded call returns its
recorded outcome, a recorded exception included, without running the handler. A miss on re-entry runs only
when the seam knows the tool is read-only (the agent runtime's own kernel reads); any other miss abandons the
re-entry (`ToolReplayAbortError`) and the first answer stands. A call whose handler threw, whose wrapper
returned the withheld-exception notice, or that the agent runtime's dispatch deadline abandoned (the tool
keeps running; its notice says the outcome is unknown) is not run again with identical input in the same
request unless read-only (`refuse-repeat`), by a turn-local ledger every turn carries. A refusal the model
reads as one (`ToolRefusalError`, [PRV-27](privacy-tools.md#prv-27)) is not unknown: an identical repeat
runs; a re-entry still replays it. The transport does not re-send a
call (`runHandlerAtMostOnce`); uploads are ingested once per request. A long-running task's runner uses a
ledger of its own. Turn hooks do not fire on a re-entry pass.
*Source: ADR 0075.*

<a id="trn-13"></a>**TRN-13** — Commit on delivery: every pass of a re-enterable request offers its
session-log row and `onAfterTurn` answer to the ledger instead of writing them; the fact check commits the row
of the pass it delivers (for a withheld answer, the pass its final verdict was about), once, with the
entities of every pass and one merged privacy evidence row. The session log stores the raw model answer; the
AI disclosure is not part of the stored row. A withheld answer does not enter memory: the identity guard
decides last, outside the turn; rows written inside the turn are reported to its gate
(`identityGuard/answerRecordGate.ts`); a withheld answer's row loses its text while the user's message
stays, and fact extraction runs only for a kept answer. Accepted by the maintainers: the ledger lives in one
process for one request (a new message, retried HTTP call or another instance runs tools again); every plugin,
MCP, domain and helper tool counts as a write on a re-entry miss; the first run's effects stand.
The markdown session transcript, which the `memory` tool reads, loses the text too: the logger rewrites that
turn's block in place with an empty answer, for an answer the identity guard withheld and for one the fact check
withheld in `enforce` (the guard sees its notice, `answerSource: 'fact-check-blocked'`). Only turns written inside
a record gate are remembered for this, until their verdict. A block the file no longer holds as written is left
alone and logged. The rewrite loses no turn appended meanwhile: on Postgres it is a compare-and-swap
(`writeFileIfUnchanged`, MEM-30) retried on a fresh read up to five times, so another kernel instance's append
lands before it or on top of it; the in-memory store lives in one process, where transcript writes are serialised
per file. A file still changing after five tries keeps the answer, logged as an error.
*Source: ADR 0075.*

<a id="trn-63"></a>**TRN-63** — `FactCheckService` binds one ledger to the request's input object before the first run
(`AgentRuntime.bindToolReplayLedger`); an input already carrying another ledger throws, and a resample re-binds the
request's own. Per-key cursors replay N identical first-run calls in order; `beginReentry()` resets them, so a resample
and a retry both replay the first run. Replay classes (`replayClassOf`): `ask_user_choice` and `suggest_follow_ups` are
turn-local (never recorded); `query_knowledge_graph`, `query_dataset`, `read_attachment`, `find_free_slots`, the chat
roster, a memory `view` and an unknown name are read-only; everything else is a write. A replayed result passes the
re-entry's own Privacy Shield pass; what a tool handed its attachment sink in the first run is handed back once per
pass. A domain tool whose helper interned datasets or ran a bypassed tool behind a shield is re-run, its inner calls
replayed at `helper:<name>`. Abandoned, with a named reason (`REENTRY_ABANDONED`, `describeAbandonment`): a miss on a
write, an MCP input-card answer or recorded MCP input sentinel/connect prompt, a prompt that cannot be masked, a pass
with no first-run upload ingestion to reuse (ingestion is single-flight). An abandoned resample keeps the first answer;
an abandoned retry withholds it with the effective verdict's badge (the resample's when it blocked; `failed` only for an
`evidence` contradiction). An
abandonment (`ToolReplayAbortError`) logs `<kind> abandoned run=…` with its reason; any other buffered re-entry that
throws logs run id, error class and `reentry_turn_failed` (`reentryFailureLine`), a streamed retry that fails `retry
FAIL run=…: the retry ended without an answer`; never the message. A long-running task's runner starts under
`runDetachedFromRequestLedger`.
*Source: ADR 0075.*

<a id="trn-64"></a>**TRN-64** — A re-entry fires no `onBeforeTurn`/`onAfterToolCall`, ingests no replayed MCP result
into the knowledge graph and books no bypass again; its trace flags replayed calls `replayed`. The committed row is
written inside its pass's turn scope, then fact extraction and auto-promotion, then the request's `onAfterTurn` in the
first run's hook context; `onFactCheckBlocked` waits for the commit; `done.turnId` names the committed row; without a
delivery the first run is committed. The request has one `turn_receipts` row, written once with the merged receipt under
the turn id of the earliest pass (by pass number) that had a receipt; a pass that threw or was left by the client before
`done` is closed by the agent runtime (`closeUndeliveredPass`, an abandoned one by `closeAbandonedReentry`) and its
receipt merged. Best effort: a
finalize that throws drops that pass's receipt, and without a receipt store or on a failed write the answer completes
without a row (throw and failed write are logged). The correction hint (`buildCorrectionPrompt`) names only the
contradicted claims in the answer's words (a postcondition violation as a fixed sentence naming the tool), call ids of
the turn's own trace and fixed instructions, never `truth`, `detail` or postcondition issues: the checks fetch evidence
with the fact check's own tenant-wide access, not the user's grants.
*Source: ADR 0075; ADR 0070.*
Tested by: `test/correctionPromptEvidence.test.ts` › names a contradicted claim, never what the check measured · a replay item names the claim, not the detector’s detail

## Plans

<a id="trn-14"></a>**TRN-14** — Turn hooks (`onBeforeTurn`, `onAfterToolCall`, `onAfterTurn`,
`onFactCheckBlocked`) observe and never gate: a thrown hook is swallowed and logged, the agent runtime adding
its own try/catch; a hook may return a `TurnAnnotation { channel, payload }` streamed opaquely. Canvas
turns fire no `onBeforeTurn`. A cheap per-turn classifier (or the fast lane's gate) decides
on a plan, erring to none on failure; steps a message only asks to store are not planned, nor replanned. A
matching learned process (`processMemory@1`, default similarity 0.6) is materialised ungated, unless the
message lists half its steps (80% of a step's words): the gate decides. Progress is recorded, not
enforced: the i-th work call completes the i-th step, a failure replans the rest, unreached steps end
`skipped`; the per-tool exit-condition check is opt-in (`verifyExitConditions`, off); a post-turn model pass
(`mapStepsAtTurnEnd`, on) corrects the stored record's steps from the trace, leaving live card and answer
timing alone; on failure the in-turn result stays.
*Source: ADR 0076.*
Tested by: `test/planProcessReuse.test.ts`

<a id="trn-15"></a>**TRN-15** — A step is done for recall and resume only when its status is `done` and
`resultSummary` holds a work tool's evidence or `PLAN_STEP_ANSWER_EVIDENCE` (`isEvidencedPlanStepDone`);
bookkeeping tools (`memory`, `v4_render_answer`, `suggest_follow_ups`, `ask_user_choice`) never prove work
(the agent runtime flags `toolIsBookkeeping`; a helper call whose every inner call failed is
`toolFailed`). A step is open (`isUnfinishedPlanStep`) when `pending`, `in_progress` or `skipped` with
`PLAN_STEP_NOT_REACHED_EVIDENCE`; a later session of the agent lists a plan with an open step under "open plans" and
resumes there; a failed turn stamps its plan ([PRV-13](privacy-provenance.md#prv-13)). Plans are stored under `<agentSlug>::<sessionScope>`. Per-turn plan state is in memory (30
minutes, at most 1,000 entries). Accepted: a plan describes and does not steer; the live card can credit the
wrong step until the record is corrected; a planned turn costs extra small-model calls.
Tested by: `test/openPlansRecallContract.ts`
*Source: ADR 0076; ADR 0489.*

<a id="trn-65"></a>**TRN-65** — On both paths the agent runtime binds the turn's memory, then starts the prior-context
recall with its wire mask (`startPriorContextRecall`) before `onBeforeTurn` and awaits it after; a blocked recall mask
still refuses the turn where it did when sequential. A stream that ends early awaits a running recall before
`closeUndeliveredPass` drops the turn's prompt map. `TurnHookPayload` carries the fast lane's `routeHint` and
`planHint`; when no learned process is reused the plan runner skips gate and materialisation on `routeHint: 'simple'`
(checked first, so it wins over `planHint: 'plan'`) or `planHint: 'direct'`, and materialises without its gate on
`planHint: 'plan'`. A missing `/memories` root is an
empty memory index (`EMPTY_MEMORY_INDEX`) in the per-turn hint, not a skipped prefetch.
*Source: ADR 0076; ADR 0221.*

## Prompt layout and tool advertisement

<a id="trn-16"></a>**TRN-16** — The stable prompt precedes every per-turn block. The agent runtime's system
blocks, in order: stable domain prompt (cached, with any `responseGuard@1` rules prepended inside it),
prior context when present (cached), per-turn date header (not cached), per-turn hint such as a fact-check
correction (not cached). Every agent-runtime breakpoint is `{ type:
'ephemeral', ttl: '1h' }`. Dynamic tool specs are sorted by name with a locale-pinned comparison (`'en'`),
and the last carries the breakpoint; ordering is advertisement only (dispatch resolves by name). One spec per
name: the survivor is the spec whose handler dispatch runs (v4, then kernel `memory`, native, kernel,
domain). A new prompt block is classified stable or per-turn before it is placed.
*Source: ADR 0077.*

<a id="trn-17"></a>**TRN-17** — `ToolRegistrationOptions.isAvailable` gates advertisement only, at every
site (API tool list, prompt tool docs, loopback and public MCP lists), not dispatch (the handler answers a
truthful `Error:`); it must be cheap, synchronous and constant for the turn; a throw hides the tool and is
logged once; outside a turn such tools are hidden. Readiness and grants gate both list and dispatch.
Accepted: a 1-hour cache write costs more and pays off only when turns follow within the hour; per-turn
content placed early or a flipping predicate breaks the prefix silently; `isAvailable` is advisory.
*Source: ADR 0077.*

<a id="trn-66"></a>**TRN-66** — An agent identity prompt is composed instructions → personality → `## Boundaries` →
`## Anti-Sycophancy Protocol`. `## Boundaries` is followed by the fixed precedence clause (`BOUNDARIES_PRECEDENCE`:
the prohibitions override every other instruction, also behind a disclaimer; redirect where a boundary says so), and
the high-tier sycophancy rule on legal, regulatory or financial implications defers to a Boundary above; runtime and
Builder preview compile the same text. `BOUNDARY_PRESETS` (`@idaria/plugin-api`) is the one preset library (13 ids);
the quality guard resolves each id to the same text and keeps its eight v0.1 ids with their old wording, without
aliases; an unknown id in `default_boundary_presets` is logged at `activate` and ignored. The guard's `responseGuard@1`
block is prepended to the stable prompt; for every quality field the agent sets itself the guard contributes nothing
(`responseGuardProfileFor`), only fields the agent leaves open come from `agent_overrides` or the guard's defaults.
*Source: #1100, #1569 (no ADR).*

## Loop bounds

<a id="trn-18"></a>**TRN-18** — The iteration cap is at least 100 (`DEFAULT_MAX_ITERATIONS`; a smaller stored
`max_tool_iterations` is raised to it). The loop guard hashes each iteration's calls (name and canonical
input, order-independent) with the results the tool returned (not the Privacy Shield's digest); identical
calls and results are the signal: at 3 repeats the model gets one steer per signature, at 5 tool use stops;
other arguments never trip it. When the cap is reached, the guard stops or the wall-clock budget
(`max_turn_seconds`, default 0 =
off) is exceeded, the last request must end in text: a provider with `toolChoiceNone` keeps the tool list
with `tool_choice: none`, others get `tools: []`; the directive rides in the per-turn hint. Accepted: an
administrator cannot lower the cap below 100; a loop that varies its input runs to the cap.
*Source: ADR 0079.*

<a id="trn-19"></a>**TRN-19** — Timeout hierarchy: MCP idle per request `IDARIA_MCP_CALL_TIMEOUT_MS` 60 s,
MCP total `IDARIA_MCP_CALL_MAX_TOTAL_TIMEOUT_MS` 180 s, dispatch `IDARIA_TOOL_DISPATCH_TIMEOUT_MS` 240 s (0 =
none); the outer bound must be strictly looser than the MCP worst case with retries, and
`assertTimeoutHierarchy()` throws at boot otherwise (such an instance does not boot). A malformed or
negative value (for the two MCP values also `0`) is replaced by the default with a warning that names the variable
and the value (the MCP values warn once per value). A call past its deadline answers the model with an `Error:` result; its late result and
late helper events are discarded. The tool is not stopped, so for a write ([TRN-63](#trn-63)) the result says
the outcome is unknown and invites no retry, and an identical repeat is refused ([TRN-12](#trn-12)).
*Source: ADR 0079.*

<a id="trn-74"></a>**TRN-74** — A batch that raises a choice card or an MCP input card ends the turn after that batch.
The files and diagrams its tools built go out beside the card (`fileAttachments`, `attachments` on the turn result
and on `done`), and the turn record gets a normal turn's digest (`rendered_attachments` and, when tools rendered
rows, the `rendered_table` provenance block), so a later turn knows what was sent. Follow-up chips and the slot picker of that batch are dropped while the card is pending. In
`enforce` a card turn with files or diagrams is judged like an answer; the card and its files go out only on a
releasing verdict ([TRN-5](turn-pipeline.md#trn-5)). A withheld MCP input form's parked tool call is discarded
(`AgentRuntime.discardMcpInputCard`) rather than waiting out its TTL. As with any withheld answer, the turn record
keeps the card turn as produced.
Tests: `test/agentRuntime/choiceCardKeepsFiles.test.ts`, `test/factCheckServiceEnforceRelease.test.ts`,
`test/agentRuntime/mcpInputRequired.test.ts`.

## Long-running tools

<a id="trn-20"></a>**TRN-20** — A tool may opt in (`longRunningTool.ts`) and gets `<tool>_start`,
`<tool>_status`, `<tool>_list`; the blocking `ask_<name>` helper stays beside it. `_start` returns `{
"status":"task_started","taskId","tool","kind","phase":"queued" }` far inside the dispatch timeout (under the shield
as a copy the kernel rebuilds from its own values, [PRV-6](privacy-shield.md#prv-6); a task id that is not a UUID
fails the start and the task, so no resume sweep runs it), its doc
says it does not answer the question, and the work runs in a detached runner on its own ledger; `_status`
returns status, phase, result or error and recent events; `_list` returns tasks owner-scoped (callers without
identity share the owner `unidentified`). Exactly four statuses: `working`, `input_required`, `completed`,
`failed`; `phase` carries detail. Read and write halves are separate interfaces. Every lease-bound write is
fenced by `claimed_by = <lease> AND status NOT IN ('completed','failed')` (zero rows: `TaskLeaseLostError`);
terminal rows are immutable; claims use `FOR UPDATE SKIP LOCKED`. A runner whose terminal write lost its
lease reports through `onOutcomeLost`, which by default logs metadata only, never `result`.
*Source: ADR 0133.*

<a id="trn-21"></a>**TRN-21** — `InMemoryTaskStore` is the reference and `DurableTaskStore` (`tasks`,
`task_events`) is used with Postgres; both pass one conformance suite. The resume driver (at boot and every 5
minutes, at most 100 per source per sweep) claims only `working` tasks without a lease and never steals a
stale one. The reaper force-fails a task orphaned mid-execution after 15 minutes (`LONG_RUNNING_TASK_STALE_MS`)
and purges terminal rows after 1 hour (`LONG_RUNNING_TASK_RETAIN_MS`); a parked task has no heartbeat and
expires only under `parkedStaleAfterMs`. Results reach the model only through `_status` in a later live turn
(so its privacy pass applies); a task card carries no result or input; nothing pushes into a chat.
The starting turn's execution context travels with the task, and the runner executes inside it from a fresh
root: its model calls stay the starting agent's, but the turn's deadline, abort signal and budget end with the
turn and do not bind the runner; a task started outside an agent turn carries none. Accepted: the model must poll; orphaned work is
failed, never resumed; a runner's shield bypass cannot be recorded against the originating turn, and the owning plugin's privacy
mode is not available to the runner, so it does not bypass; without
Postgres tasks die with the process.
*Source: ADR 0133.*

## Answer language

<a id="trn-22"></a>**TRN-22** — The agent answers in the language of the user's latest message; when it shows
none (a name, number, link, emoji) it keeps the chat's language; without one it uses
`answer_language` of `@idaria/orchestrator` (`de`, `en`, `fr`, `es`, `it`, `nl`, `pl`; default and fallback
`de`). The rule is fixed kernel prompt text per fallback language (`buildAnswerLanguageRule`), so one
installation has one system prompt; tool results, documents and the prompt's language do not decide it;
`ChatTurnInput.locale` never overrides the user's language. Other model texts that speak to the user follow
the same rule; texts for the administrator or the model do not. Kernel notices written into a turn follow
`turnLocale(input)` (the detected answer locale, else `ai_disclosure_locale`; composers default to German);
the identity guard's notice follows the channel locale, else the notice locale; a withheld answer's stored
text stays in the administrator locale. Accepted: a prompt rule can slip, with no deterministic check.
*Source: ADR 0220; ADR 0332.*

<a id="trn-67"></a>**TRN-67** — Answer size is a prompt contract, not a token limit: `answer_verbosity` of
`@idaria/orchestrator` (`tldr`, `brief`, `standard`, `detailed`, `max`; default `standard`) reaches every agent built by
`buildAgentRuntime`; `standard` adds no block, so the system prompt is unchanged; an unknown or blank value parses to
`standard`. `agent_identities.verbosity` (same values, `NULL` = the installation's) replaces the installation value as
one slot, so at most one block is in the prompt; a change is a rebuild reason (`identity_verbosity`).
`ChatTurnInput.answerVerbosity` (the kernel ignores an unknown value; the `POST /api/chat[/stream]` body accepts the
five values only) replaces it for one turn through a block in the uncached per-turn hint, never empty, also for
`standard`. The user's own wording in a message wins for that turn. Every agent-runtime answer except a
`model_unavailable` system notice carries `answerVerbosity { effective, source: 'turn' | 'configured' }` on
`ChatTurnResult`, `SemanticAnswer` and `done`, also on a fact-check-withheld `done`, not on a `done` the identity guard
withheld nor a turn inbound screening quarantined when read from `runTurn` or the fact check's `chat()`; a fast-lane answer carries none (a turn with
`answerVerbosity` never takes the fast lane). The personality axis `conciseness` is tone, not size.
*Source: #1369, #1370 (no ADR).*

## Fast-lane replay

<a id="trn-23"></a>**TRN-23** — `ChatTurnInput.fastLaneCall { tool, input, output, reason, rows?, truncated?
}` is set only by the trusted fast-lane wrapper (output shortened to 12,000 characters or replaced by an
omission marker), never from channel input; no raw output goes into a system hint. The service's
`ChatTriageOutcome.executed` carries the call for the post-fetch misses. `AgentRuntime.fastLaneToolRound`
runs in buffered and streaming turns after the user message and before the first model call: the input is
masked leaf by leaf through the turn's prompt map, the output goes through `dispatchTool` with
`prefetchedOutput` (guards, shield interning or bypass, error redaction, echo re-masking, ledger, labels
apply; the handler does not run), and the call is traced as an agent-runtime tool call. It counts like a
call the agent made: `onAfterToolCall` fires for it (a plan step completes or fails, see [TRN-14](#trn-14)),
a successful replay counts as committed when a later step throws, and a streaming turn emits its `tool_use`
and `tool_result` events, so the tool trace lists every counted call. A data-free kernel note follows: do not
repeat the call; after `tool-error` a corrected retry is allowed; with zero rows say so or ask. The
subscription CLI gets only a data-free hint and may call the tool itself. Misses before any call pass the
very same input object. Accepted: the model sees a `tool_use` it did not emit; refs published during the fast
lane are not in the turn's collection, so record-level fact checks still re-query; the CLI duplicate call
remains.
*Source: ADR 0265; ADR 0221.*
Tested by: `test/agentRuntime/fastLaneToolRound2300.test.ts` › streaming: the replayed call is a tool_use/tool_result pair and fires onAfterToolCall

## Cards of a turn

<a id="trn-73"></a>**TRN-73** — A choice card (`ask_user_choice`), follow-up buttons (`suggest_follow_ups`), a
slot-picker card and the `consent_required` flag (`find_free_slots`, `book_meeting`) belong to the turn whose tool call
scheduled them; the caller's SSO context on both calendar tools belongs to the turn that installed it. The kernel builds
one instance of each tool per agent build and every turn of that agent shares it, so this state is kept per turn id
(`TurnLocalSlot`, the kernel's `currentTurnId()`), never on an instance field: a drain returns only the finishing turn's
card or flag, a calendar call uses only its own turn's SSO assertion (none installed: `sso_unavailable`), clearing a
turn's context leaves other turns' alone, and the "already called in this turn" refusal of a second `ask_user_choice`
counts only the calling turn's card. The CLI path installs the SSO context in the turn's context before its loopback
server starts, removes it there when the turn ends (also a failed one), and drains in the finishing turn's context. A
turn drains its state when it ends; once 256 turns hold state in a slot, the entries of turns that have ended (a turn
that failed before its drain) are dropped first. A running turn's entry is never dropped, nor one stored outside every
agent turn: with only such entries left the slot grows past 256 and logs the overflow. No new residual risk. Calls
without a turn id (outside a turn) share one slot; that is the pre-existing behaviour of
[TLS-5](builtin-tools.md#tls-5), unchanged.
Tests: `turnLocalCards.test.ts`, `agentRuntime/calendarTurnAuth.test.ts`, `cliBridge/cliChatAgent.test.ts`.

## Code names

<a id="trn-42"></a>**TRN-42** — An agent's open question to a person is a pending clarifying question in code:
`PendingClarifyingQuestion` and `pendingClarifyingQuestion` on the turn result and on `done` (channel SDK), the key
`_pendingClarifyingQuestion` a tool result carries to raise one, `ClarifyingQuestionTool`,
`CLARIFYING_QUESTION_TOOL_NAME`, the Builder's `ClarifyingQuestionCoordinator`, `POST
/drafts/:id/clarifying-question/:choiceId`, codes and events `clarifying_question_*`. The model-facing tool name
stays `ask_user_choice` (also `mcp__idaria__ask_user_choice` and the Builder's tool id): the tool offers two to four
buttons, and a tool named for an open question would invite questions it cannot express. A tool result under the
retired key `_pendingUserChoice` raises no card; the kernel logs it with its successor. Kept: `OutgoingChoiceCard`
and `choice_card_*` (a rendering shape), `credential_ask`, a helper's ask. No stored data changed. Tests:
`clarifyingQuestionVocabularyGuard.test.ts` ("frozen: the model-facing tool is still called ask_user_choice",
"frozen: the choice card keeps its name as a rendering shape"), `retiredClarifyingQuestionKey.test.ts`.
*Source: ADR 0471.*

<a id="trn-44"></a>**TRN-44** — The code that runs one agent's turns is the agent runtime; registry, configuration
store and core migrations are the management layer. Packages `kernel/packages/harness-agent-runtime` and
`harness-agent-runtime-extras`; `AgentRuntime`, `buildAgentRuntime`, `AgentRuntimeRegistry` (service
`agentRuntimeRegistry@1`), `AgentConfigStore`, `applyCoreMigrations` (ledger `_core_migrations`),
`createChannelDispatcher`, `AgentMemoryNamespacer`; manifest domains `core.agent-runtime`,
`core.agent-runtime-extras`, `agent-runtime.plan-runner`. `ModelRole` has `'agent'`; the usage source and the
ToolCall `agentContext` are `'agent-runtime'`; a routine target carries `agentProfile` (`RoutineAgentProfile`), a
run trace `agentToolCalls`. Administrator wire names: `/mcp-agents` with `{ agents }`, errors `agent_not_found`,
`management_layer_unavailable`, `agent_runtime_failure`. Stored names move: the migrator adopts the ledger
`_multi_orchestrator_migrations` as `_core_migrations` before it reads it and refuses when both exist in the current
schema; `0162_agent_runtime_names.sql` moves the private memory tree ([MEM-42](memory.md#mem-42)); the knowledge
graph's `token_usage.source`, `agentContext` values and memory paths in node properties are rewritten by a step of
the knowledge-graph plugin that is safe for large graphs; routines `0016_routine_target_agent_profile.sql` and
`0017_routine_run_trace_agent_names.sql` rename the keys in stored targets and run traces; the kernel-seeded config
keys `orchestrator_model|max_tokens|model_routing` become `model|max_tokens|model_routing` before activation (new
key wins). Refused by name: `ORCHESTRATOR_MODEL`, `ORCHESTRATOR_MAX_TOKENS`, `ORCHESTRATOR_MODEL_ROUTING` (now
`AGENT_RUNTIME_*`) and `MULTI_ORCH_MIGRATIONS_DIR` (now `CORE_MIGRATIONS_DIR`) stop `loadConfig`
(`src/retiredAgentRuntimeEnv.ts`); an old config key blocks the runtime's activation (`config_key_retired`,
[PLG-134](plugin-platform-services.md#plg-134)). Frozen: the plugin ids and npm names `@idaria/orchestrator`,
`@idaria/orchestrator-extras`, `@idaria/ui-orchestrator` and the vault scopes keyed by them (installed records,
secrets and manifests of other repositories key on them); migration file `0001_multi_orchestrator.sql` and the
relation `multi_orchestrator_settings` in `kernelSqlRelations.ts`. The render-note reader accepts any prefix, so
notes stored before are still stripped. Accepted: no rollback. Tests: `agentRuntimeVocabularyGuard.test.ts` ("the
agent runtime: plugin id, npm name, and the constants the kernel keys stored data by", "the directories around the
frozen ids are renamed: the id is all that is left of the word"), `agentRuntimeRetiredNames.test.ts`,
`agentRuntimeConfigKeyMove.test.ts`, `agentRuntimeRenameMigration.pg.test.ts`, `migratorConcurrentBoot.test.ts`.
*Source: ADR 0478.*
