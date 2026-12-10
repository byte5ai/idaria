# Turn pipeline — rules (tool loop, plans, tasks, prompt, language)

<!-- Part 2 of the turn-pipeline spec; see turn-pipeline.md for the list of parts. -->

**Code:** `…/harness-orchestrator/src` (`toolReplayLedger.ts`, `requestTurnRecord.ts`, `turnHooks.ts`,
`toolOrdering.ts`, `loopGuard.ts`, `steeringBus.ts`, `tasks/`, `answerLanguage.ts`, `fastLaneHandoff.ts`),
`middleware/packages/harness-plugin-plan-runner`, `middleware/src/tasks/durableTaskStore.ts`
**Decisions:** [ADR-0070](../adr/0070-answer-verifier-evidence-bound-verdicts-and-enforce-delivery-gate.md)
the answer verifier, [ADR-0072](../adr/0072-chat-stream-events-done-is-authoritative.md) chat stream events

## Each tool call once per request

<a id="trn-12"></a>**TRN-12** — A tool replay ledger is created per user request and carried on
`turnContext.toolReplayLedger` to every seam that runs a handler (`Orchestrator.dispatchToolDeadlined`,
`LocalSubAgent.dispatch`, `ToolDispatchService.invoke`); the first run records each outcome under (seam,
tool name, stable-JSON input fingerprint), matched exactly. After `beginReentry` a recorded call returns its
recorded outcome, a recorded exception included, without running the handler. A miss on re-entry runs only
when the seam knows the tool is read-only (the orchestrator's own kernel reads); any other miss abandons the
re-entry (`ToolReplayAbortError`) and the first answer stands. A call whose handler threw, or whose wrapper
returned the withheld-exception notice, is not run again with identical input in the same request unless
read-only (`refuse-repeat`), by a turn-local ledger every turn carries. The transport does not re-send a
call (`runHandlerAtMostOnce`); uploads are ingested once per request. A long-running task's runner uses a
ledger of its own. Turn hooks do not fire on a re-entry pass.
*Source: ADR 0075.*

<a id="trn-13"></a>**TRN-13** — Commit on delivery: every pass of a re-enterable request offers its
session-log row and `onAfterTurn` answer to the ledger instead of writing them; the verifier commits the row
of the pass it delivers (for a withheld answer, the pass its final verdict was about), once, with the
entities of every pass and one merged privacy receipt row. The session log stores the raw model answer; the
AI disclosure is not part of the stored row. A withheld answer does not enter memory: the identity guard
decides last, outside the turn; rows written inside the turn are reported to its gate
(`identityGuard/answerRecordGate.ts`); a withheld answer's row loses its text while the user's message
stays, and fact extraction runs only for a kept answer. Accepted by the maintainers: the ledger lives in one process for
one request (a new message, retried HTTP call or another instance runs tools again); every plugin, MCP,
domain and sub-agent tool counts as a write on a re-entry miss; the first run's effects stand.
*Source: ADR 0075.*

## Plans

<a id="trn-14"></a>**TRN-14** — Turn hooks (`onBeforeTurn`, `onAfterToolCall`, `onAfterTurn`,
`onVerifierBlocked`) observe and never gate: a thrown hook is swallowed and logged, and the orchestrator
defends with its own try/catch; a hook may return a `TurnAnnotation { channel, payload }` forwarded opaquely
on the stream. Canvas turns do not fire `onBeforeTurn`. A cheap classifier decides per turn whether a plan
is warranted and errs to no plan on failure (the fast lane's gate may supply the verdict); a matching learned
process (`processMemory@1`, similarity 0.6 by default) is materialised without the gate. Progress is recorded,
not enforced: the i-th work call completes the i-th step, a failure replans the rest, unreached steps end
`skipped`; the exit-condition check after each tool is opt-in (`verifyExitConditions`, off); one model pass
after the turn maps the trace to the steps and corrects the stored record (`mapStepsAtTurnEnd`, on) without
changing the live card or delaying the answer; when that pass fails, the in-turn result stays.
*Source: ADR 0076.*

<a id="trn-15"></a>**TRN-15** — A step is done for recall and resume only when its status is `done` and
`resultSummary` holds a work tool's evidence or `PLAN_STEP_ANSWER_EVIDENCE` (`isEvidencedPlanStepDone`);
bookkeeping tools (`memory`, `v4_render_answer`, `suggest_follow_ups`, `ask_user_choice`) never prove work
(the orchestrator flags `toolIsBookkeeping`; a sub-agent call whose every inner call failed is
`toolFailed`). Plans are stored under `<agentSlug>::<sessionScope>`. Per-turn plan state is in memory (30
minutes, at most 1,000 entries). Accepted: a plan describes and does not steer; the live card can credit the
wrong step until the record is corrected; a planned turn costs extra small-model calls.
*Source: ADR 0076.*

## Prompt layout and tool advertisement

<a id="trn-16"></a>**TRN-16** — The stable prompt precedes every per-turn block. The orchestrator's system
blocks, in order: stable domain prompt (cached, with any `responseGuard@1` rules prepended inside it),
prior context when present (cached), per-turn date header (not cached), per-turn hint such as a verifier
correction (not cached). Known deviation: see [#2826](https://github.com/byte5ai/idaria/issues/2826). Every orchestrator breakpoint is `{ type:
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

## Loop bounds

<a id="trn-18"></a>**TRN-18** — The iteration cap is at least 100 (`DEFAULT_MAX_ITERATIONS`; a smaller stored
`max_tool_iterations` is raised to it). The loop guard hashes each iteration's batch of calls (name and
canonical input, order-independent) with its results; an identical batch with identical results is the
signal: at 3 repeats the model gets one steer per signature, at 5 tool use stops; different arguments never
trip it. When the cap is reached, the guard stops or the wall-clock budget (`max_turn_seconds`, default 0 =
off) is exceeded, the last request must end in text: a provider with `toolChoiceNone` keeps the tool list
with `tool_choice: none`, others get `tools: []`; the directive rides in the per-turn hint. Accepted: an
operator cannot lower the cap below 100; a loop that varies its input runs to the cap.
*Source: ADR 0079.*

<a id="trn-19"></a>**TRN-19** — Timeout hierarchy: MCP idle per request `IDARIA_MCP_CALL_TIMEOUT_MS` 60 s,
MCP total `IDARIA_MCP_CALL_MAX_TOTAL_TIMEOUT_MS` 180 s, dispatch `IDARIA_TOOL_DISPATCH_TIMEOUT_MS` 240 s (0 =
none); the outer bound must be strictly looser than the MCP worst case with retries, and
`assertTimeoutHierarchy()` throws at boot otherwise (such a deployment does not boot). A malformed or
negative value is replaced by the default (with a warning only for the dispatch timeout). Known deviation:
see [#2827](https://github.com/byte5ai/idaria/issues/2827). A call past its deadline answers the model with an `Error:` result; its late result and
late sub-agent events are discarded. `POST /chat/steer` buffers up to 8 messages of at most 4,000
characters (longer ones cut, the ninth drops the oldest) for a live streaming turn, drained at the top of
each iteration; the bus is per process (multi-instance needs sticky sessions).
*Source: ADR 0079.*

## Long-running tools

<a id="trn-20"></a>**TRN-20** — A tool may opt in (`longRunningTool.ts`) and gets `<tool>_start`,
`<tool>_status`, `<tool>_list`; the blocking `ask_<name>` helper stays beside it. `_start` returns `{
"status":"task_started","taskId","tool","kind","phase":"queued" }` far inside the dispatch timeout, its doc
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
(so its privacy pass applies); a task card carries no result or input; nothing pushes into a conversation.
The starting turn's execution context travels with the task, and the runner executes inside it from a fresh
root: its model calls stay the starting agent's, but the turn's deadline, abort signal and budget end with the
turn and do not bind the runner; a task started outside an agent turn carries none. Accepted: the model must poll; orphaned work is
failed, never resumed; a runner's shield bypass cannot be recorded against the originating turn, and the owning plugin's privacy
mode is not available to the runner, so it does not bypass; without
Postgres tasks die with the process.
*Source: ADR 0133.*

## Answer language

<a id="trn-22"></a>**TRN-22** — The agent answers in the language of the user's latest message; when it shows
none (a name, number, link, emoji) it keeps the conversation's language; without one it uses
`answer_language` of `@idaria/orchestrator` (`de`, `en`, `fr`, `es`, `it`, `nl`, `pl`; default and fallback
`de`). The rule is fixed kernel prompt text per fallback language (`buildAnswerLanguageRule`), so one
installation has one system prompt; tool results, documents and the prompt's language do not decide it;
`ChatTurnInput.locale` never overrides the user's language. Other model texts that speak to the user follow
the same rule; texts for the operator or the model do not. Kernel notices written into a turn follow
`turnLocale(input)` (the detected answer locale, else `ai_disclosure_locale`; composers default to German);
the identity guard's notice follows the channel locale, else the notice locale; a withheld answer's stored
text stays in the operator locale. Accepted: a prompt rule can slip, with no deterministic check.
*Source: ADR 0220; ADR 0332.*

## Fast-lane replay

<a id="trn-23"></a>**TRN-23** — `ChatTurnInput.fastLaneCall { tool, input, output, reason, rows?, truncated?
}` is set only by the trusted fast-path wrapper (output shortened to 12,000 characters or replaced by an
omission marker), never from channel input; no raw output goes into a system hint. The service's
`ChatTriageOutcome.executed` carries the call for the post-fetch misses. `Orchestrator.fastLaneToolRound`
runs in buffered and streaming turns after the user message and before the first model call: the input is
masked leaf by leaf through the turn's prompt map, the output goes through `dispatchTool` with
`prefetchedOutput` (guards, shield interning or bypass, error redaction, echo re-masking, ledger, labels
apply; the handler does not run), and the call is traced as an orchestrator tool call. A data-free kernel
note follows: do not repeat the call; after `tool-error` a corrected retry is allowed; with zero rows say so
or ask. The subscription CLI gets only a data-free hint and may call the tool itself. Misses before any call
pass the very same input object. Accepted: the model sees a `tool_use` it did not emit; refs published during
the fast lane are not in the turn's collection, so record-level verifier checks still re-query; the CLI duplicate call remains.
*Source: ADR 0265; ADR 0221.*
