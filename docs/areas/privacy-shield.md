# Privacy — rules (the shield, free-text masking, the name detector)

<!-- Part 2 of the privacy spec; see privacy.md for the parts and the "Tested by" form. -->

**Code:** `…/harness-plugin-privacy-shield/src/{service,promptMask,promptSurrogates,storedTextScope,c1Detector}.ts`,
`…/harness-plugin-privacy-shield/src/v4/`, `…/harness-agent-runtime/src/{privacyInternPolicy,v4RenderSideChannel,promptSurrogateToolInput}.ts`,
`kernel/src/platform/pluginLlmPrivacy.ts`, `kernel/sidecars/pii-detector/`
**Decisions:** [ADR-0094](../adr/0094-privacy-shield-data-plane-boundary.md) the Privacy Shield,
[ADR-0485](../adr/0485-a-helpers-prose-answer-is-read-masked.md) a helper's answer read masked,
[ADR-0468](../adr/0468-the-privacy-shield-has-one-name-in-code-and-its-plugin-a-new-id.md) Privacy Shield names in code

## The data-plane boundary

<a id="prv-5"></a>**PRV-5** — The provider publishes `privacy.redact@1`; the agent runtime's dispatch seams
(agent runtime, `LocalHelper`, `ToolDispatchService`) hand it every tool result of a turn unless exempt (a helper's
prose answer is read masked instead, [AGT-187](agent-model-runtime-agent.md#agt-187)). It stores the
raw rows in a per-turn dataset store, dropped at `finalizeTurn`, and gives the model a digest: each field is
`safe-cleartext` or `sensitive-masked`; only the types `number`, `boolean`, `date`, `enum`, `id` and `label` may be
clear; free `string` and unknown types (arrays, objects, mixed, empty) are masked. The C0 identity types (e-mail, IBAN,
phone, address, id number; one definition with [PRV-7](#prv-7)) are a one-way booster: a hit forces masking, a miss
never promotes. The verbs `v4_filter`, `v4_sort`, `v4_top_n`, `v4_select`, `v4_distinct`, `v4_group`, `v4_aggregate`,
`v4_count`, `v4_join`, `v4_union` run on the real rows server-side and refuse a predicate or grouping over a masked
field; a derived dataset is classified again, with no control-flow exemption. `v4_render_answer` materializes the
answer from ground truth; a `format: table` render returns the model a shape acknowledgement only, and the real cells go
to the kernel canvas sink as `canvasSentinel`, never into a `tool_result` (a shield predating the field has its sentinel
moved by the kernel). There is no second path (no on-wire token map, no Presidio) and no setting turns interning off.
Fail closed: a result whose interning throws never reaches the model; every seam hands out `internFailedNotice` instead,
and the public MCP endpoint fails the call. Tool annotations (`piiFields`) only add masking.
*Source: ADR 0094.*
Tested by: `test/privacyV4Acceptance.test.ts` › produces a real, correct answer with zero identity values on the wire
Tested by: `test/privacyV4DatasetStore.test.ts` › holds the real rows server-side, retrievable by datasetId · drops every dataset at finalizeTurn
Tested by: `test/privacyV4ShapeClassifier.test.ts` › S1 — numeric fields are safe-cleartext · S4 — low-cardinality single-token enums are safe-cleartext · masks free text · masks a nested object/array field as unknown · masks a mixed-type field as unknown · masks an all-null / empty column as unknown · a detector hit forces masking of an otherwise-safe enum · a detector miss never promotes a masked field
Tested by: `test/datasetCellCrypto.test.ts` › the identity booster leaves date and amount columns safe, masks phones
Tested by: `test/privacyV4Verbs.test.ts` › aggregate → sort → top_n equals a trusted reference ranking · rejects a predicate over a masked field · rejects grouping on a masked field
Tested by: `test/privacyNonPersonalFields1556.test.ts` › a union with a tool the rule does not list masks the field again · union renameRight onto a listed path keeps the field masked
Tested by: `test/privacyV4Service.test.ts` › hands the canvas-table snapshot to the side channel, not the tool_result
Tested by: `test/agentRuntime/v4RenderNoRealValuesOnWire1402.test.ts` › sends no real cell value to the model, still feeds the canvas and the user answer
Tested by: `test/agentRuntime/v4RenderSideChannel.test.ts` › routes a current guard's canvasSentinel to the side channel · moves a legacy guard's embedded snapshot off the wire
Tested by: `test/agentRuntime/internFailureFailsClosed.test.ts` › MUTATION CHECK: the model reads the withheld notice, never the raw result · MUTATION CHECK: a re-entry whose interning fails does not replay the raw result · MUTATION CHECK: its own model reads the withheld notice, flagged as an error
Tested by: `test/privacyDeclaredPiiFields.test.ts` › never clears a field, and leaves an undeclared schema untouched · a declared column stays masked even where the administrator cleared it
Tested by: none for "no second path" and "no setting turns interning off"

<a id="prv-6"></a>**PRV-6** — The agent's own infrastructure tools are exempt by the fixed list `INTERN_EXEMPT_TOOLS`:
`memory`, `query_processes`, `run_stored_process`, `write_process`, `edit_process`, `suggest_follow_ups`,
`ask_user_choice`, `read_attachment`, `render_diagram`, `create_xlsx`, `create_docx`; per-operation exemptions
(`INTERN_EXEMPT_OPERATIONS`: `query_dataset` `list_datasets` and `get_schema`) and field-level exemptions
(`INTERN_FIELD_EXEMPT_TOOLS`) are separate lists; the match is exact and case-sensitive. The `<tool>_start` receipt of a
long-running tool ([TRN-20](turn-pipeline-loop.md#trn-20)) is not exempt: the model gets a copy the kernel rebuilds
from its own values (`status` `task_started`, the tool name and kind it registered the handler with, `phase` `queued`)
plus the task id, which passes only as a UUID (a store that returns another id fails the start and the task); the copy
is not remasked; an `Error:` text takes the error guard like any tool's (redacted or withheld), any other result that
is not exactly that receipt is interned, nothing the handler returned goes out as returned, and the
copy follows the kernel handler, not the name, so a same-named tool another registration serves stays interned;
`<tool>_status` and `<tool>_list` stay interned. Accepted: the model cannot read
free text in a result (document-shaped sources need the administrator bypass); each exempt tool is a place where a result
reaches the model as returned (the docs name them); a plugin's `ctx.llm` request outside a turn goes out as built.
*Source: ADR 0094; ADR 0197; ADR 0241; ADR 0297.*
Tested by: `test/privacyInternPolicy.test.ts` › exempts exactly the agent self/infra tools · allowlist contents are exactly the documented set (no drift) · keeps external/data-source tools guarded (interned) · is case-sensitive and does not exempt unknown tools
Tested by: `test/docsClaimsGuard.test.ts` › the docs name the results that reach the model without a digest
Tested by: `test/privacyInternPolicy.test.ts` › rebuilds a long-running start receipt from kernel values, bound to the handler, never the name · interns a start result that is not exactly the kernel receipt · records the start handler of a long-running tool, not its status or list
Tested by: `test/agentRuntime/taskStartReceiptInClear.test.ts` › hands the model status, tool, kind and phase of the receipt · keeps the status of a finished task, which carries the answer, interned · interns a tool of the same name that another registration serves
Tested by: `test/agentRuntime/taskStartReceiptInClear.test.ts` › passes the receipt in clear through the tool dispatch service too
Tested by: `test/tasks/longRunningToolErrors.test.ts` › refuses to start when the store returns a malformed task id

## Free-text masking

<a id="prv-7"></a>**PRV-7** — Always, whatever `mask_user_prompt` and the other settings say, the shield masks assistant answers a channel
replays in `priorTurns` (`maskReplayedAnswer`), recalled context (graph recall, session tail), memory jobs' stored text and the fact check's
excerpts: C0 identity shapes (e-mail, IBAN, phone, address, id number), the administrator's terms and patterns, and names when
the name detector is wired; dates and amounts stay. A replayed rendered answer first becomes its model view ([PRV-69](privacy-runtime.md#prv-69)). A job outside a turn opens its own stored-text scope (surrogates
stable within a run, separate between runs; each call logs `storedTextMask job=… spans=…`). Only with
`mask_user_prompt` on (default `off`, then byte-identical to before) are the user's message, inlined document text,
replayed user messages, steering text and a fact-check correction hint masked in every model-bound copy. The per-turn map
is inverted over the final answer, card content and what is persisted. Tools get real values: whole surrogates in a data
tool's input are restored before the handler runs (never name parts, dates or amounts), and every tool result text the
model gets, errors included, is masked again with the turn's known values. Fail closed: a failing name detector degrades
to C0 for the rest of the turn (`promptMaskDegraded`); a C0 or term failure, or a detected span that survives
substitution, is `blocked`: the turn ends with a privacy notice (`PromptMaskBlockedError`, bilingual) and a job skips its
model call. The user-message mask runs before the `onBeforeTurn` hooks; a later block does not claim the message stayed
unsent. Spans are booked by type and detector only (`maskedPromptSpans`, `maskedContextSpans`). Shield-minted shapes
(pool addresses at `example.net`, `PLATZHALTER-(CUSTOM|NAME|IDNUM)-<n>`) are not masked again; surrogates are unique
case-insensitively. A plugin's `ctx.llm` request inside a shielded turn is masked (turn values always, detectors only with
`mask_user_prompt`; `blocked` fails it) and its answer restored. Accepted: by default typed text reaches the model as
typed; names need the detector, whose outage narrows masking silently; restore is best-effort (an address cut to its
street and number is restored when unique; an unmappable rewrite gets `PSEUDONYM_UNRESOLVED_NOTICE`); a value a tool echoes in another form than given is not masked again (case and
space, `-` or `_` variants are; a shorter spelling such as a first name alone is not); embeddings, images and `ctx.llm`
outside a turn are not covered.
*Source: ADR 0095.*
Tested by: `test/privacyReplayedAnswerMask.test.ts` › masks identity values with mask_user_prompt off · masks names through C1 and terms on the administrator deny-list, with the flag off · degrades to the baseline when C1 fails, instead of blocking the replay
Tested by: `test/agentRuntime/promptMaskPipeline.test.ts` › turn N+2: a recalled answer with restored values is masked with mask_user_prompt off · turn N+1: a replayed answer is masked with mask_user_prompt off, the replayed user message is not · mid-turn steering (/chat/steer) is masked before it crosses the wire · masks main + fact-extraction LLM params, persists real values · turn N+1: a blocked replayed answer fails the turn closed before the model is called
Tested by: `test/privacyFactCheckProjection.test.ts` › masks identity values and identity shapes even with prompt masking off
Tested by: `test/privacySurrogateShapes.test.ts` › remaskKnownValues reverses every value the restore can put in, slugs included
Tested by: `test/privacyRoleNounNotAName.test.ts` › re-mask: a case variant only as a whole word, the exact value anywhere
Tested by: none for a shorter spelling of an echoed value staying unmasked
Tested by: `test/privacyStoredTextJobs.test.ts` › masks identity values with mask_user_prompt off and restores them in the output · keeps surrogates stable within a run and separate between runs · blocks when detection fails — never a pass-through · skips the run without a provider call when the scope blocks, and leaves the memory unchecked
Tested by: `test/privacyPromptMask.test.ts` › reports disabled when the flag is off/unset · reports disabled without a readConfig · masks when the flag is on; wire text carries zero detected real values · restores surrogates in the answer and surfaces spans in the receipt · degrades to C0 (audited, masked) when the C1 detector throws · propagates the failure-closed blocked outcome
Tested by: `test/agentRuntimePrivacyEgress.test.ts` › a correction hint reaches the model only as surrogates
Tested by: `test/agentRuntime/promptMaskToolInputRestore1544.test.ts` › restores the placeholder in a native tool input, never on the LLM wire · remaskPromptValues turns an echoed user value back into its placeholder
Tested by: `test/privacySurrogateShapes.test.ts` › restores whole surrogates only, never dates, amounts or name parts · is restored when it names one address, and counted unresolved when it names two
Tested by: `test/privacyMaskingEdges.test.ts` › still blocks a real value that survives outside a placeholder · recognizes the reserved surrogate shapes, never a realistic name · a deny-list match inside an old placeholder is not masked again
Tested by: `test/agentRuntime/promptMaskBlockedBeforeHooks.test.ts` › runTurn: no onBeforeTurn, no model request, the refusal is delivered · chatStream: no onBeforeTurn, no model request, the refusal is delivered · a mask that blocks after the hook fired does not claim the message stayed unsent
Tested by: `test/privacyReceiptTruthfulness.test.ts` › books a recalled / replayed answer as context with mask_user_prompt off · a replayed user message (origin context) books as context
Tested by: `test/agentRuntime/promptMaskRewrittenSurrogate.test.ts` › an upper-cased stand-in comes back as the real address in upper case · a name read out of the stand-in that restore cannot map gets the notice
Tested by: `test/pluginLlmPrivacy.test.ts` › shielded turn: system and messages are masked, answer and tool inputs restored · prompt masking off: turn values are still re-masked · blocked mask fails the call closed · no privacy handle: request and answer pass byte-identical
Tested by: none for the `storedTextMask` log line

## The name detector

<a id="prv-8"></a>**PRV-8** — Detectors implement `PromptPiiDetector`; C0 always runs; the name detector C1 runs only when
a URL resolves, live per call (the shield's `c1_detector_url`, else `PRIVACY_C1_DETECTOR_URL`; empty is unset). The
sidecar `kernel/sidecars/pii-detector` is an HTTP shim around GLiNER `gliner_multi_pii-v1` (Apache-2.0), ONNX on
CPU, the image defaulting to the FP32 export; the model is baked in at build, pinned to an exact revision, run with
`HF_HUB_OFFLINE=1`; the compose overlay publishes no ports; it is stateless and logs lengths, counts and durations, never
text; its default ONNX file is `onnx/model.onnx`, as the image ships. The kernel always asks for the labels
`person,address`; the sidecar accepts only a subset of its configured `DETECTOR_LABELS` (default `person,address`) and
answers 400 to any other label; a `DETECTOR_LABELS` without both kernel labels refuses to start (no `/health`). `POST /detect`
answers scored spans or a non-200 (`{ok:false}`), never a half-result; any non-200, `ok:false`, malformed or non-JSON
answer is a detector failure. Offsets are code points, converted to UTF-16, and a slice that does not equal the returned
text is a failure. Inference is single-flight; `X-PII-Priority: interactive|background` picks the queue (a turn's
masking interactive, stored-text jobs and field vetting background; absent or unknown header background); a background
request older than `BACKGROUND_AGING_S` (default 5 s) is served next. A detector that is down or failing degrades to C0
with an audit log; it never blocks a turn. The posture reports `name_detector` as `unconfigured`, `active` or
`unreachable`. A locale may enable `mask_user_prompt` only after a green run of the committed harness (identifier recall
≥ 0.97, person recall ≥ 0.90 on `c0+c1`, precision proxy ≥ 0.85, p95 added latency ≤ 400 ms), and a model bump re-runs
the six-locale harness; the switch itself is instance-wide, so the locale gate is a release rule, not a kernel
check, and the setting's help text names the validated locales (de, en, it, recorded with the
quantized C1 export; the shipped FP32 export was not re-run). Per-locale CI floors for
C0 live in `src/validation/ci-baseline.json` (nl below 0.97 by design). Accepted: without the sidecar no names are masked
in free text, replays, tool errors or fact-check excerpts; the sidecar is a second place handling raw data and costs CPU
seconds; the NL BSN is deliberately unpatterned.
*Source: ADR 0090.*
Tested by: `test/privacyPromptC1Detector.test.ts` › returns [] without fetching when no URL resolves · POSTs {text, labels, threshold} to <url>/detect · throws on non-200, ok:false, malformed spans, and non-JSON bodies · converts code-point offsets to UTF-16 exactly · throws when the span text does not match its offsets · turn masking (service.maskUserPrompt) goes out as interactive · stored-text masking (memory jobs, skeleton) goes out as background · degrades to C0 (masked, degraded:true) when the sidecar is unreachable
Tested by: `kernel/sidecars/pii-detector/test_server.py` › SelfTestTests.test_rejects_the_noise_signature · SelfTestTests.test_detail_never_leaks_request_text · ChunkTextTests.test_offsets_are_code_points_with_multibyte_and_astral_chars · ParsePriorityTests.test_absent_header_is_background_for_backward_compat · ParsePriorityTests.test_unknown_value_falls_back_to_background · PriorityGateTests.test_interactive_waiters_go_before_background_fifo_within_class · PriorityGateTests.test_background_waiting_past_aging_is_served_next
Tested by: `test/privacyPromptMask.test.ts` › degrades to C0 (audited, masked) when the C1 detector throws · ${locale}: C0 flags zero PII-free negatives
Tested by: `test/runtimePrivacyPostureRoute.test.ts` › reports the name detector state of the running shield · reports no name detector while the shield is off
Tested by: none for the pinned offline model, the closed overlay ports and the locale gate

## Code names

<a id="prv-37"></a>**PRV-37** — The Privacy Shield has one name in code: package
`kernel/packages/harness-plugin-privacy-shield`, plugin id `@idaria/plugin-privacy-shield`,
`PrivacyShieldService`, codes `install.privacy_shield_required`, `privacy_shield_not_installed` and
`builder.privacy_shield_required`. The default of `_privacy_mode` is `shielded`, the clamp is
`IDARIA_PRIVACY_FORCE_SHIELDED` (posture field `force_shielded`); bypass and clamp keep their meaning
([PRV-3](privacy.md#prv-3), [PRV-4](privacy.md#prv-4)). The former id and the former mode value are never read.
Stored state follows the id: before the installed registry loads, `migrateSafetyPluginFiles`
(`src/plugins/safetyPluginRename.ts`) moves the entry in `installed.json`, the built-in opt-out mark and the vault
scope to the new id and rewrites every stored `_privacy_mode` ([PLG-135](plugin-platform-data.md#plg-135)); core
migration `0157_privacy_shield_fact_check.sql` moves the id in every core table that holds one and the mode value in
`agent_plugins.config`. An unreadable `installed.json` stops the boot instead of starting with fresh installs.
Refused by name: a set `IDARIA_PRIVACY_FORCE_GUARDED` stops `loadConfig` with the new variable's name
(`src/retiredSafetyEnv.ts`); a write of the mode `guarded` is refused with the value to send. Not rewritten:
`turn_receipts` (hash-chained and signed), `admin_audit`, `discretion_flow_audit`, signed profile snapshots. Guards
that are not the shield keep their names (identity guard, quality guard, loop guard, outbound host guard). Accepted:
no rollback (an older kernel finds neither binding nor grant under the former id); a snapshot or exported bundle
that lists the former id installs nothing for that entry; plugin scratch directories keyed by the former id are not
moved.
Tested by: `test/safetyPluginRename.test.ts` › the shield keeps its deny-list, cleared fields and mask switch under the new id · a stored privacy mode keeps its meaning for every plugin · the vault scopes follow the ids, values intact, other scopes untouched · a second boot changes nothing · an unreadable registry stops the boot instead of starting with fresh installs
Tested by: `test/retiredSafetyNames.test.ts` › the kernel config does not load while one is set, and loads with the new names · is no mode any more, and a write of it is refused with the value to send
Tested by: `test/shieldFactCheckRenameMigration.pg.test.ts` › the agent keeps both bindings under the new ids, with the shield settings untouched · the stored default privacy mode is renamed, the other modes are not touched · no core table holds a former id in an id column
Tested by: `test/privacyShieldVocabularyGuard.test.ts` › no file outside the allow-list spells a former word
*Source: ADR 0468.*

<a id="prv-44"></a>**PRV-44** — When `installed.json` holds an entry under both the former and the new shield or fact-check id,
`renameInstalledAgents` keeps the new entry's bookkeeping and lays the former entry's config over it (the former is the
one the administrator configured); the former entry is dropped.
*Source: ADR 0468.*
Tested by: `test/safetyPluginRename.test.ts` › when both ids are stored, the entry under the new id takes the configured values

## The deny-list and the miss queue

<a id="prv-38"></a>**PRV-38** — The administrator deny-list is two shield setup fields: `custom_terms` (literals separated by
`;` or line breaks, matched case-insensitively on Unicode word boundaries, on the main thread) and `custom_patterns` (one
regex per line, `multiline`). Patterns are vetted when the config changes: invalid syntax, or a pattern over the 50 ms
probe budget on both of two runs, is not active and logs `customPatternRejected`; a nested unbounded quantifier logs
`customPatternNestedQuantifier` and stays active if it passes the probes. Patterns run in a worker thread; a call's worker stops after 100 ms × the
pattern count (a call picked up while queued gets a full window from then, so up to nearly twice that), and a pattern whose own time exceeded 100 ms is caught after the call returns; either overrun blocks the request instead of sending it unmasked
(`customPatternRuntimeExceeded`); the pattern stays active and runs again on the next turn in a fresh worker; queued
requests are not failed with it. Spans are type `custom`, detector `custom-terms`, on the C0 fail-closed path. Independent of
`mask_user_prompt` the list applies to tool-error text, replayed answers and every fact-check judge request. C0 `idnum`
covers DE, ES, IT, UK and FR ids. `promptDetectorEval.ts --check` fails below a locale floor of `ci-baseline.json` and on
a run that evaluated no locale.
*Source: ADR 0095.*
Tested by: `test/privacyCustomTermsAndIdnum.test.ts` › matches literal terms case-insensitively on unicode word boundaries · rejects invalid regex syntax loudly instead of dropping it silently · rejects a catastrophic-backtracking pattern via the probe budget · runtime backstop: a pattern over its per-turn budget throws (fail-closed), never passes unmasked · flags nested unbounded quantifiers statically and keeps the pattern active · a request queued behind a runaway match is not failed with it · masks a configured custom term and reports it as a custom span · does not fire idnum on short plain numbers · promptDetectorEval --check exits 0 against the committed baselines
Tested by: none for the empty-run failure of `--check`

<a id="prv-39"></a>**PRV-39** — `/api/v1/admin/privacy/miss-reports` (session-gated, table `privacy_miss_reports`) collects values
the detectors missed: `POST` `{ term (1–200 chars), description? (≤ 2,000), turnId? (≤ 512) }` with the session actor as
reporter (`201`; `400 invalid_input`; a database failure `500 miss_report_create_failed`); `GET` lists by `status` (`open` default, `resolved`, `all`), `limit` 1–200
(default 50); `POST /:id/resolve` resolves an open report once (`409 miss_report_not_open`, `400 invalid_id`). An
administrator turns a report into a `custom_terms` entry by hand. Accepted: the term is stored as typed.
*Source: ADR 0095.*
Tested by: `test/privacyMissReports.test.ts` › files a report with the session actor and camelCase response shape · rejects an empty or oversized term with 400 before touching the pool · lists open reports by default and threads the status filter · resolves an open report once and answers 409 on a second attempt · rejects a malformed id with 400 before touching the pool

## The name detector client

<a id="prv-40"></a>**PRV-40** — The C1 client (`createC1HttpDetector`, detector id `c1-gliner`, score threshold 0.5)
validates the sidecar answer positively and has a hard cap per call of 15 s (`DEFAULT_TIMEOUT_MS`), overridable by
`PRIVACY_C1_TIMEOUT_MS` (a blank, non-numeric or non-positive value is ignored with a warning); the cap holds when the
transport ignores the abort signal, and a timeout is a detector failure ([PRV-8](#prv-8)). Its own error messages
carry no prompt text or span values; the `error` text of a sidecar answer `{ ok: false }` is copied into the message and
logged. The posture's `name_detector` comes from a probe of the sidecar's `GET /health`
(healthy only on `200` with `{ ok: true }`, 2 s timeout, cached 30 s; a turn never waits on it) and reports `state`,
`source` (`setup` | `env` | null), `last_failure_at` and `prompt_masking`.
*Source: ADR 0090.*
Tested by: `test/privacyPromptC1Detector.test.ts` › defaults well above the measured cost of a realistic prompt · honours a valid PRIVACY_C1_TIMEOUT_MS override · ignores a malformed override rather than degrading every turn · throws on timeout even when the transport ignores the abort signal · has the stable receipt id c1-gliner
Tested by: `test/privacyReceiptTruthfulness.test.ts` › is healthy only on 200 with ok: true · times out instead of hanging · nameDetectorStatus follows the probe
Tested by: none for the probe cache and for error messages free of prompt text

## Replayed answers, digests and declared PII

<a id="prv-41"></a>**PRV-41** — When a replayed answer or the recalled chat context crossed the wire with masked spans, the
turn gets a data-free kernel note (`withReplayedAnswerNote`, also on the CLI path) that placeholders in earlier answers
are the shield's and no reason to correct them; with nothing masked there is no note.
*Source: ADR 0095.*
Tested by: `test/agentRuntime/replayedAnswerNote2341.test.ts` › buffered: the note is in the system hint, the name is not on the wire · streaming: the same note · a replayed answer with nothing masked gets no note

<a id="prv-42"></a>**PRV-42** — A digest has an audience: `chat` keeps the verb-tool header; `public-api` (the public MCP
endpoint) names no tool the caller lacks, drops the `datasetId`, withholds every `sensitive-masked` value and returns `safe-cleartext` values (row-aligned
up to 25 rows, above that min/max for numbers and dates, distinct values for enums and labels (labels: the first 50, then `… N more`), and an empty
summary for other types such as boolean and id). `v4_render_answer` returns a
value-free table provenance (source tool, steps with fields, operators, directions and `n`, row count, columns; never a
value or a filter literal), and the persisted answer carries it as `<!-- agent-runtime:rendered_table … -->` so later
turns can say how a table was built without its rows.
*Source: ADR 0094.*
Tested by: `test/privacyV4Digest.test.ts` › names no tool the caller lacks, drops the datasetId, keeps every value masked · the chat audience keeps the verb-tool header
Tested by: `test/privacyV4RenderProvenance.test.ts` › hides every predicate literal, keeps fields and ops · describes the other verbs by fields, directions and n
Tested by: `test/agentRuntime/v4RenderProvenanceAndExport.test.ts` › names source tool, steps, row count and columns — never a value or a filter literal

<a id="prv-43"></a>**PRV-43** — A tool's declared `piiFields` apply only where a path names one column of the result rows:
`field` or `a.b` (object result or every row), `[].field` (top-level array), `<items>[].field` (rows under the envelope's
items key), each with an optional trailing `[N]` that masks the whole column; a deeper path names no column and is
ignored. Declarations ride `ctx.tools.register` and `registerHandler` and reach the shield with every interned result of
the tool.
*Source: ADR 0094.*
Tested by: `test/privacyDeclaredPiiFields.test.ts` › map the paths that name a row column, and ignore the rest · ride the native tool registration, for register and registerHandler
