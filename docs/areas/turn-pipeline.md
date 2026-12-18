# Turn pipeline — rules (fact check, stream, guards, fast lane)

<!-- Part 1 of the turn-pipeline spec. Parts: turn-pipeline.md (write safety, graph read
boundary, fact check, stream events, dispatch guards, fast lane), turn-pipeline-loop.md (tool loop,
plans, tasks, prompt cache, timeouts, answers), turn-pipeline-origin.md (turn origin, unattended
turns, running turns, errors, fact-check re-reads, rules other areas deferred here),
turn-pipeline-fact-check.md (fact-check configuration, extraction, badges, evidence, withholding),
turn-pipeline-steering.md (steering a running turn). Rule ids are unique across the parts. -->

**Code:** `kernel/packages/harness-agent-runtime/src` (`agentRuntime.ts`, `toolDispatchService.ts`,
`factCheckDelivery.ts`, `factCheckService.ts`, `fastLaneAgent.ts`, `audienceFloorGuard.ts`,
`commandPolicyGuard.ts`, `securityScreener.ts`), `kernel/packages/harness-fact-check`,
`kernel/packages/harness-plugin-fast-lane`, `kernel/packages/harness-channel-sdk/src/chatAgent.ts`
**Decisions:** [ADR-0005](../adr/0005-two-phase-confirmation-for-writes.md) two-phase confirmation for
writes, [ADR-0040](../adr/0040-one-graph-read-boundary-per-turn.md) one graph read boundary per turn,
[ADR-0070](../adr/0070-answer-verifier-evidence-bound-verdicts-and-enforce-delivery-gate.md) the fact check,
[ADR-0487](../adr/0487-the-citation-rule-rides-on-the-graph-result-that-carries-the-ids.md) the citation rule,
[ADR-0072](../adr/0072-chat-stream-events-done-is-authoritative.md) chat stream events,
[ADR-0469](../adr/0469-the-check-of-an-answer-is-the-fact-check-in-code-and-its-plugin-a-new-id.md) fact check in code, [ADR-0475](../adr/0475-the-fast-lane-is-spelled-fast-lane-in-code-its-plugin-keeps-its-id.md) fast lane in code

## Writes

<a id="trn-1"></a>**TRN-1** — No agent-initiated write reaches a system of record before a person has seen
a preview of the exact change and confirmed it; where the target has an unpublished state, the write
lands as a draft for review. Integration plugins enforce this; the kernel inserts no confirmation step, and
`writeCapabilities` (a tool without it counts as read-only) adds none. Agent instructions and previews say the result is a proposal or draft. The one exception is a
file the sender hands over for exactly one record of their own ([PLG-79](plugin-platform-io.md#plg-79));
the CRM tools follow [AGT-141](agent-model-access.md#agt-141). Accepted by the maintainers: every write
takes at least two interactions, unsuitable for high-volume autonomous changes; systems without an
unpublished state fall back to the confirm step alone.
*Source: ADR 0005; ADR 0415; ADR 0421.*

## Graph read boundary

<a id="trn-2"></a>**TRN-2** — Once a turn's memory is bound, the kernel derives one graph read boundary
(`GraphReadScope`) for it in every context-memory mode: `user` for `off`/`enforce` (this agent, the turn's
user, and the turn's own chat as `ownScope`), `conversation` for context-bound `enforce-strict`,
`members` for `members`; a turn without a user or one the restriction cannot reach (`nothing`) sees nothing
in the graph. Inside a turn the graph tool fails closed: without isolation and without a `user` boundary
`query_knowledge_graph` sees nothing; the boundary is read from the kernel's record
(`kernelGraphReadView()`). The CLI loopback registration of the graph tool knows no turn and sees nothing.
Nested scopes that rebuild the turn context carry the boundary box by reference. What each read path
returns under the boundary is in the memory spec.
*Source: ADR 0040.*

## Fact check

<a id="trn-3"></a>**TRN-3** — Pipeline: regex trigger router → claim extractor → hard claims to the
`DeterministicChecker` (re-query of the source system), soft claims to the `EvidenceJudge`; with a
`decisionModel@1` provider all soft claims are judged in one batch first, and a contradiction it reports
is confirmed by the model. The pipeline never throws. Contradictions found without extraction (failure
replay, tool postconditions, missing citations) block on every path. `approved` only when the extraction
reported no coverage gap and every extracted claim (at least one) is `verified`; checked in part is
`approved_with_disclaimer`; nothing checkable is `skipped` (reason `incomplete_coverage` when coverage was
partial); a failed extraction is `unavailable`. `FactCheckService` re-derives the status from the claims
(`bindVerdictToClaims`) before storing, retrying or streaming; the badge comes from the claims.
*Source: ADR 0070.*

<a id="trn-4"></a>**TRN-4** — `shadow` is the default: the fact check runs and stores, the answer goes out
unchanged and the verdict follows as a `fact-check` event. In `enforce`, while the verdict is pending only a
closed allowlist passes (`iteration_start`, `turn_routing`, `turn_working_mode`, `tool_progress`,
`heartbeat`, `stream_token_chunk`, `iteration_usage`, `steer_applied`); a later event type is held.
`approved`, `skipped` and `approved_with_disclaimer` release the answer as one `text_delta` plus `done`;
`blocked`, `unavailable`, and an `approved_with_disclaimer` whose every check that ran failed
(`check_failed`) withhold it and deliver a localized notice with `answerSource: 'fact-check-blocked'`. A contradiction buys at most one correction retry (canvas stream turns none);
the non-streaming path may draw a second sample of a borderline answer (`fact_check_resample_on_borderline`,
on unless `false`).
*Source: ADR 0070.*

<a id="trn-5"></a>**TRN-5** — Released without a verdict: choice card, MCP input form, slot picker, OAuth
consent, a degraded turn (not one with `answerSource: 'privacy-render'`), a bare `NO_REPLY`, a stopped turn
([TRN-77](turn-pipeline-origin.md#trn-77); empty under `enforce`, no retry), system notices, the privacy refusal
and the screening quarantine. A card turn that carries files or diagrams
is judged like an answer: the card and its files go out only when the verdict releases it, and are
withheld with it otherwise ([TRN-74](turn-pipeline-loop.md#trn-74)). A privacy-rendered answer is judged by the prose
its model wrote; one with no prose is released as system data. An answer the fact check may not see behind a
Privacy Shield is never sent to it and is withheld. The plugin always registers and publishes `factCheck@1`
only with `fact_check_enabled=true`, a key for its provider, a provider other than `claude-cli`,
`knowledgeGraph`, and a valid model config. `enforce` does not apply to agents on the subscription-CLI
runtime or to routines. Accepted: `enforce` removes live streaming; an answer whose claims could not be
confirmed still goes out with its badge (#1367); a turn without a strong signal is `skipped`; a claim the
model omits from a list below the request limit is beyond any check.
*Source: ADR 0070.*

## Stream events

<a id="trn-6"></a>**TRN-6** — `done.answer` is authoritative; `text_delta` is a preview. `answerSource`
(`'model'`, `'privacy-render'`, `'fact-check-blocked'`) says why they can differ; after `fact-check-blocked`
the stream carried exactly one `text_delta`; `answerIsError` marks an answer that is not a result.
`text_retract { chars }` takes back preview characters without text; `done.answer` restores the text. A
turn ends in `done` or `error`; a turn that throws after at least one committed tool call ends in `done`
with `degraded: true`, `committedTools` (distinct names in first-commit order) and the `correlationId`,
never in `error`, also for non-streamed `chat()`. Every field added to `done` is optional; new information
rides `done` where the terminal is the natural carrier (the AI disclosure does); interactive cards are
fields of `done` (`pendingClarifyingQuestion`, `pendingMcpInput`, `pendingSlotCard`, `pendingOAuthConsent`,
`followUpOptions`). Liveness events carry no model or tool output, and a wrapper that holds content uses a
closed allowlist. Helper traffic is `sub_iteration`, `sub_tool_use`, `sub_tool_result` keyed by
`parentId`; `tool_use` and `tool_result` carry `foreign` for a CLI built-in tool that slipped through.
Accepted: a client that only concatenates deltas or ignores `degraded` shows wrong text; `done` is wide and
documented only in its type.
*Source: ADR 0072; ADR 0404; ADR 0484.*

<a id="trn-56"></a>**TRN-56** — With `factCheck@1` active exactly one `fact-check { summary }` event follows `done`;
none follows a turn released without a verdict or a degraded first pass. In `shadow` deltas stream live; behind a
Privacy Shield `done` waits until the inner stream is drained and the fact check is done (heartbeats continue) and
then carries the full receipt. In `enforce` a released turn's held events go out in order without its `text_delta`
and `text_retract` events: the text goes out as one `text_delta` carrying `done.answer` (without a folded disclosure
block) right before `done`, which carries `factCheck` (the same summary); the verdict is about `done.answer`, never
about a response the turn discarded. A withheld turn sends one `text_delta` (the notice), the rebuilt `done`
([TRN-52](turn-pipeline-fact-check.md#trn-52)), then `fact-check`; a turn ending in `error` releases nothing it held. A
stream retry holds the retry the same way; only its liveness events go out before the verdict. A wrapper that holds
content until a verdict declares `ChatAgent.holdsContentUntilVerdict` (the `FactCheckService` in `enforce`), and a
canvas composer holds its skeleton while it is set. A withheld turn counts as `ok` for the administrator health
signal and the API-key audit unless it is also degraded. Accepted: under `enforce` a turn without tool calls is
silent until the verdict on the public API stream and the canvas.
*Source: ADR 0070; ADR 0072.*

<a id="trn-57"></a>**TRN-57** — An answer that is `NO_REPLY` is a silent turn. On `/api/chat/stream` and the public
API stream `suppressNoReplyStream` holds `text_delta` text while it could still become the sentinel, takes text it
already released back with one `text_retract` (the form "explanation\nNO_REPLY"), and replaces `done` with
`{ answer: '', silent: true }`; non-streamed paths drop a no-reply answer (`isNoReply`, which also accepts the trailing
form). Only a bare `NO_REPLY` is deliberate silence for the fact check ([TRN-5](#trn-5)); an answer that merely ends
with the sentinel is checked like any answer.
*Source: #1896 (no ADR).*

<a id="trn-58"></a>**TRN-58** — Rows `deliver_data` collects during a turn ([AGT-29](agent-model.md#agt-29)) go into
one `TurnDataCollector` per turn, shared by every pass of a fact-check request, at most 5 payloads
(`MAX_DATA_PAYLOADS_PER_TURN`, then `limit_reached`). They ride as `data` on `ChatTurnResult`, `done` and
`SemanticAnswer`; `text` also renders them as markdown (at most 50 rows per table, cells cut at 200 characters) after
the prose and before the folded AI disclosure; `textWithoutData` is the same text without that rendering. The model
gets a status only; the fact check checks the prose only; a fact-check-withheld answer and an answer refused by
discretion carry no `data`. Without `data` the `done` event is unchanged.
*Source: ADR 0021.*

## Dispatch guards and screening

<a id="trn-7"></a>**TRN-7** — An absent provider means off: `guardToolEgress` (audience floor) and the
command-policy guard are no-ops until a provider is installed on the turn context. A present provider with
an undecidable result refuses: a `closed` floor refuses; a throwing provider is a refusal (the floor as
closed); a truncated normalisation is refused; `require_approval` refuses saying approval is required
(there is no approval gate). The audience floor is re-evaluated on every dispatch for outbound effects;
the context guard snapshots. A refusal is a tool result (`Error: …` in the result slot); nothing throws
into the turn. The command guard inspects only top-level strings under `command`, `cmd`, `script`,
`shell`, `shellCommand`; no kernel code installs a command-policy provider (see
[BLD-3](builder.md#bld-3)). The kernel installs the audience-floor provider by default. Accepted: protection
depends on wiring; `require_approval` stays a refusal until an approval surface exists.
*Source: ADR 0073.*

<a id="trn-8"></a>**TRN-8** — Inbound screening has two backends behind one interface: a model judge by
default, an HTTP screening proxy when the administrator sets a URL. `shadow` or `enforce` is the posture's mode,
resolved once per turn by the agent runtime. A screener that throws, rejects or times out yields
`unscreenable`: the turn runs, `UNSCREENED_MARKER` is folded into the wire prompt and the miss is audited
(fail open with evidence); in `enforce` a quarantine short-circuits the turn. Accepted: screening fails
open.
*Source: ADR 0073.*

## Fast lane

<a id="trn-9"></a>**TRN-9** — Only human text turns are triaged: slash commands, attachments (also stored
ones), empty text, structured actions, system and headless turns (schedules, Conductor steps, fact-check
retries) and inputs carrying hints (`routeHint`, `planHint`, `fastLaneCall`, `toolsOff`) never are; the
kernel wrapper never takes a canvas turn (the canvas runs the service through its own composer). Only read
tools the wrapped agent offers its model now, from the configured `fast_lane_tools` and, with
`fast_lane_generic_tools`, generic read tools of other plugins; an unknown tool set means no fast lane;
write tools never. Minus the tools the turn's dispatch guards would refuse: the audience floor the agent's turn
would install is resolved once before the triage, and a tool it refuses leaves the triage's tool set, its
definitions and its grant check, so the turn misses to the agent, whose dispatch refuses it ([TRN-7](#trn-7)); a
floor that cannot be resolved refuses every tool, a check that throws means no fast lane. The agent's boundary check runs on every plan, new or cached, before the fetch, and on
the summary template and column labels. Administrator controls: `fast_lane_channels`, `fast_lane_tools`,
`fast_lane_generic_tools` and the decision-model switches.
*Source: ADR 0074.*

<a id="trn-10"></a>**TRN-10** — One triage: (0) the answer cache, no model call; (1) the user-derived part
masked once through the turn's privacy run, fixed text in system prompts; (2) router and planner start
together on a fast model (sequential with a decision model), and the plan is used only when the router
decides deterministic with enough confidence for the same tool (0.6; 0.8 when only one tool is offered; the
router may answer `agent_no_tool`). With `decisionModel@1` all gate questions go in one request: yes/no
bars `DATA_YES` 0.6 and `DATA_NO` 0.4 (between decides nothing and the model router takes the turn), a slot
value needs 0.85, a learned plan may then run without the planner, any failure falls back.
*Source: ADR 0074; ADR 0221.*

<a id="trn-11"></a>**TRN-11** — Hit (kernel wrapper, every non-canvas channel): the service runs the one
query and renders a templated summary plus a table; the wrapper streams `text_delta` + `done`, records the
turn through the session logger (`logSession`), and the inner agent is never called; under a Privacy Shield
the recorded turn gets an empty masked view and `unprotected: false`. A hit is not verified. Miss before any call (service absent, channel
filtered, privacy refusal, boundary, invalid plan, tool not permitted or refused by the dispatch guards): the inner agent runs byte-for-byte.
Miss after the query ran (`tool-error`, `truncated`, `unmappable`, `empty-result`,
`summary-unresolvable`; a planned column no returned record fills is `unmappable`, booked as a plan failure,
and the cache is not written): the executed call goes to the agent as `ChatTurnInput.fastLaneCall` (output
cut at 12,000 characters) and replays as its first tool round (`prefetchedOutput`), not run again: it passes the
normal dispatch with the handler skipped and its input masked through the turn's prompt map, the run trace lists
the call, so the fact check counts it as an excerpt, and a data-free note tells the agent not to repeat it; the CLI
path gets a data-free hint. An agent-routed turn passes `routeHint` and `planHint`. Learned plans and the
answer cache store no row data (literal-stripped inputs and examples in one memory file); without a Privacy
Shield the cache stores nothing. The cache stores a planned hit unless its question is follow-up-shaped
(opener, anaphor, under two words), also after an earlier query of the session; accepted: the plan may keep a
model or enum filter from that query. Accepted: one quick model check per message on every non-canvas channel; a
confidently wrong route yields a correct table for the wrong question, unverified; thresholds are code
constants.
*Source: ADR 0074; ADR 0265; ADR 0414.*

<a id="trn-59"></a>**TRN-59** — A `decisionModel@1` provider (`DecisionModelService.choose`, optional batch
`decideAll`) is resolved per turn and used only with `fast_lane_decision_model` on (default). It gets the turn message
after the privacy run plus fixed text (tool purposes, stored literal-stripped examples), never rows or tool results,
and never runs a tool: every answer passes `normalizeDecisionChoice` (a known option, a finite confidence). An error,
an invalid answer, the hard 2 s deadline (`DECISION_TIMEOUT_MS`, raced, not only signalled) or a confidence below 0.6
falls back to the model router and planner unchanged. Gate `model_simple`/`model_complex` hands the turn to the agent
with `routeHint` without a model call; in the batch gate `complex` ≥ 0.5 routes complex, `plan` ≥ 0.6 sets
`planHint: 'plan'` and ≤ 0.4 `planHint: 'direct'`. On the canvas the data question adds `CANVAS_GATE_CLAUSE`
(presentation or a one-column comparison needs no model, per-group totals do). Each decision rides as `DecisionTrace`
on `done.fastLaneDecision`, for fast-lane answers and for agent turns the decision model routed.
*Source: ADR 0221.*
Tested by: `test/fastLaneDecisionModel.test.ts` › routes the MASKED message, never the raw question · refuses an unknown choice or a non-finite confidence · a provider that never answers is cut at the deadline → the LLM router

<a id="trn-60"></a>**TRN-60** — A learned plan runs without the planner only with `fast_lane_decision_direct_plans` on
(default) while a Privacy Shield runs, for a question without a digit and a turn without a previous query: a plan
without placeholders needs an active plan without top-N (`isDirectPlan`, at most 8 offered), a message the shield left
unchanged and a pick ≥ 0.85 (`DIRECT_PLAN_MIN_CONFIDENCE`). A plan with placeholders runs without the planner only
with at most 2 `{{text_n}}`/`{{email_n}}` slots (no `id` slot, no top-N); candidates are quoted phrases, e-mail
addresses and runs of up to 4 capitalised words (legal-form suffixes continue them), never question words or the
stored question's vocabulary; a pick needs ≥ 0.85, and the span is restored through the turn's privacy run. Without
a shield there is no direct plan.
*Source: ADR 0221.*
Tested by: `test/fastLaneDecisionModel.test.ts` › plan_new, a weak pick, a number in the question, a masked span or NO shield → the planner

<a id="trn-61"></a>**TRN-61** — `AgentRuntime.offeredToolDefinitions` lists the offered plugin tools without
`writeCapabilities` and the offered MCP tools whose descriptor is `readOnly`, each MCP tool with its own `invoke`;
discovery keeps `annotations.readOnlyHint` and `DomainTool.readOnly` is set only for a name not cut at 64 characters.
The hint is untrusted: `isPlannableReadTool` takes a row tool, or a `readOnly` tool whose own name part starts or ends
with a read verb (`query`, `get`, `list`, `search`, `find`, `fetch`, `read`, `lookup`) and whose name holds no write
verb (camelCase-aware). `invokeFastLaneMcpTool` repeats the dispatch checks (this instance's tool, still offered,
plugin ready and granted) and refuses without `mcpUserKey` in the turn scope (a miss); the MCP policy guard and audit
row apply; rows go to the user, never a model. A helper's own tools (`via` its domain tool) are listed only while the
domain tool is offered, but the agent's fast-lane wrapper passes only definitions without `via`, so
`fast_lane_agent_tools` has no effect there.
*Source: ADR 0221; ADR 0393.*
Tested by: `test/fastLaneDecisionModel.test.ts` › the hint alone never suffices: the own name must read, no write verb anywhere (camelCase-aware); `test/fastLaneGenericToolSpecs.test.ts` › an offered domain tool's own tools come with `via`, `agentId` and a direct invoke
Tested by: none for the MCP read's refusal without `mcpUserKey`

<a id="trn-62"></a>**TRN-62** — The agent's data-plan check (`dataPlanGuard`) runs boundary presets
deterministically, then free-text boundaries by a classifier call on the plan's description without data or input
values (8 s, `DATA_PLAN_JUDGE_TIMEOUT_MS`); anything but a clear pass, an error or a timeout refuses, and an agent
without a check refuses. It guards fast-lane plans (new and cached), `deliver_data` and trigger data actions. The
answer cache is per agent; a fast-lane summary passes the identity guard on `textWithoutData` plus column headers,
never rows. A fast-lane fetch whose `itemsPath` resolves to nothing takes the one unambiguous record array (the root
array or the only array-valued top-level property); a path to a non-array field or several candidate arrays is a
miss (`unmappable`), logged by shape only.
*Source: ADR 0021; ADR 0074.*
Tested by: `test/dataPlanBoundaries.test.ts` › asks the judge only for free-text rules, and fails closed · refuses the same plan as a cache hit, and drops it from the cache · deliver_data refuses a ranking plan before the tool runs; `test/fastLaneIdentityGuard.test.ts` › a customer named like a colleague in the rows does not block the answer

## Tool-less turns

<a id="trn-38"></a>**TRN-38** — `ChatTurnInput.toolsOff?: boolean` gives a turn no tool definitions plus the static
`TOOLS_OFF_DIRECTIVE` in the per-turn hint (the stable system prompt still describes the tools); everything else is the real
turn (prompt, model, personality, Privacy Shield, fact check, verdict rows and privacy evidence); absent or `false` changes nothing. It is
set only by trusted in-process callers (today the Conductor's draft preview), never from channel input. In such a turn both
tool loops send `tools: []`, force no consult obligation, skip the file-build retry and the card-router pass and fire no
`onBeforeTurn`; a tool call the model emits anyway is refused before dispatch (`ToolsOffViolationError`) and fails the turn.
A native tool result's `structured` part is never sent to a model; the model sees `output` (and the limit note) only.
*Source: ADR 0043; ADR 0417.*

<a id="trn-39"></a>**TRN-39** — One bound holds for a tool result on its way to a model, with or without the Privacy Shield.
A result the shield does not intern (an administrator bypass, a helper's bypassed narration, a turn without a Privacy Shield,
intern-exempt and field-exempt kernel tools under a shield, and the standalone `ToolDispatchService` path) is cut to
`MAX_TOOL_RESULT_CHARS` (200 000, the shield's intern cap) with a notice telling the model it was cut
(`capToolResultText`); an interned result keeps the shield's bound. A kernel or plugin tool's `_pending*` directive is left
whole; an MCP server's text is never exempt. A helper's prose answer read masked
([AGT-187](agent-model-runtime-agent.md#agt-187)) is not interned either and is bounded by its 12,000-character limit. Accepted (neutral): native plugin tools on those paths are cut too.
*Source: ADR 0207.*

<a id="trn-40"></a>**TRN-40** — An MCP tool whose server declares it `readOnlyHint` is one of the agent's own read tools
for `deliver_data` ([AGT-29](agent-model.md#agt-29)), never a helper's inner tool. Its rows are the call's
`structuredContent`, captured for that one call (a result without exactly one structured payload stays text); the call
needs an attributable caller, and the MCP manager refuses an identity-less or unattended call.
*Source: ADR 0206.*

## Code names

<a id="trn-41"></a>**TRN-41** — The check of an answer is the fact check in code, in three spellings: `factCheck`
(identifiers, service `factCheck@1`, `ModelRole`, `SemanticAnswer.factCheck`, hook `onFactCheckBlocked`),
`fact-check` (plugin id `@idaria/fact-check`, package `harness-fact-check`, stream event, answer source
`fact-check-blocked`, usage source, egress stage, task `fact-check.evidence-judge`), `fact_check` (setup keys,
tables `fact_check_verdicts` and `fact_check_contradictions`, decoration `fact_check_badge`), `FACT_CHECK_*`
(environment). Never bare `fact`: the knowledge graph has facts. The stream of `/api/public/v1` carries the same
names. Verdict statuses and badge values are unchanged. Stored state follows: `migrateSafetyPluginFiles` moves the
plugin's entry, opt-out mark, vault scope and setup keys before the installed registry loads
([PLG-135](plugin-platform-data.md#plg-135)); core `0157_privacy_shield_fact_check.sql` moves the id and the
per-agent setup keys; knowledge-graph `0043_fact_check_tables.sql` renames the two tables and `token_usage.source`;
memory-postgres `0002_chat_session_fact_check_keys.sql` renames `messages[].factCheck` / `factCheckBlocked` in
stored chat sessions. Refused by name: each of the seven `VERIFIER_*` variables stops `loadConfig`
(`src/retiredSafetyEnv.ts`); a stored `verifier_*` setup key that still reaches the plugin throws
`RetiredConfigKeyError` in `activate()` (activation code `config_key_retired`,
[PLG-134](plugin-platform-services.md#plg-134)). Frozen: the receipt key `verifierEgress` (typed
`FactCheckEgressSummary`): receipts are hash-chained and signed, stored rows are never rewritten, writer and reader
keep the key; the file names of knowledge-graph migrations 0012 and 0034. Other verifiers keep their names (PKCE
`code_verifier`, SCRAM, `teamsSsoVerifier`, credential and scan verifiers, `verifier_version`, the receipt-chain
verifier). A privacy provider that still implements the old projection method gets every excerpt request of the
fact check blocked (fail closed; the method is `projectFactCheckText`). Accepted: no rollback; chat sessions in a
file-based memory store are not rewritten. Tests: `factCheckVocabularyGuard.test.ts` ("the signed receipt keeps its
key for the fact check requests, typed with the new name", "the receipt writer books fact check requests under that
key", "the applied knowledge-graph migrations keep their file names"), `safetyPluginRename.test.ts` ("an enforcing
fact check still enforces: the seeder does not replace it and the plugin publishes enforce"),
`retiredSafetyNames.test.ts`, `shieldFactCheckRenameMigration.pg.test.ts`.
*Source: ADR 0469.*

<a id="trn-43"></a>**TRN-43** — The fast lane is spelled fast lane in code: package directory
`harness-plugin-fast-lane`, service `fastLane@1`, setup keys `fast_lane_*`, blueprint omission `fast_lane`, the
stream field `done.fastLaneDecision` (`FastLaneDecision*` in the channel SDK), decision tasks `fast-lane.*`, privacy
jobs `fast-lane-triage`, `learned-fast-lane-example`, `fast-lane-answer-cache`. The per-agent switch stays `fastLane`
/ `agents.fast_lane`; where both meet, the service getter is `fastLaneService`. Before plugin bootstrap
`rewriteFastLaneStoredConfig` moves `fast_path_*` to `fast_lane_*` in `installed.json` (the current key wins, a
second run changes nothing, [PLG-135](plugin-platform-data.md#plg-135)), so a fast lane switched off (`fast_lane_tools`
empty, `fast_lane_channels` `none`) stays off. Refused by name: a retired setup key that still reaches the plugin
throws `RetiredConfigKeyError` in `activate()` before anything is published (`config_key_retired`); `fast_path` in
`blueprint.omits` or `omission_reasons` is refused as [PLG-132](plugin-platform.md#plg-132). Frozen: the plugin id
and npm name `@idaria/fast-path` (installed record, vault namespace, `plugin_migrations`, grants and `depends_on` of
other plugins key on it; the package takes the breaking version 0.8.0 because its runtime exports changed under the same
id); the memory paths `fastpath/plans.json` and `fastpath/answer-cache.json` (the memory store is itself a plugin,
nothing can move the files before they are read). "Fast path" as plain English for an early return elsewhere is not
the fast lane. Not rewritten: the decision stored with earlier chat sessions. Accepted: no rollback (an older kernel
finds no setup keys and runs the fast lane with its defaults). Tests: `fastLaneStoredConfig.test.ts` ("an instance
that had emptied the tool list and set the channels to none keeps the fast lane off", "the real activate() refuses
first and publishes nothing; the kernel classifies it as config_key_retired", "upload, install and boot get the same
named refusal"), `fastLaneVocabularyGuard.test.ts` ("the plugin keeps its id and package name, in a directory that
carries the new name", "the learned plans and the answer cache stay at their memory paths").
*Source: ADR 0475.*
