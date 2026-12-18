# Turn pipeline — rules (fact-check configuration, extraction, badges, evidence, withholding)

<!-- Part 4 of the turn-pipeline spec; see turn-pipeline.md for the list of parts. -->

**Code:** `kernel/packages/harness-fact-check/src` (`plugin.ts`, `triggerRouter.ts`, `claimExtractor.ts`,
`extractionRepair.ts`, `citationMarkers.ts`, `verdictBinding.ts`, `evidenceJudge.ts`, `graphEvidenceFetcher.ts`,
`deterministicChecker.ts`, `turnRecords.ts`, `failureReplayDetector.ts`), `…/harness-agent-runtime/src`
(`factCheckService.ts`, `factCheckVerdicts.ts`, `factCheckDelivery.ts`, `factCheckJudge.ts`, `knowledgeGraphTool.ts`,
`knowledgeGraphRefs.ts`),
`kernel/packages/harness-channel-sdk/src/toSemanticAnswer.ts`
**Decisions:** [ADR-0070](../adr/0070-answer-verifier-evidence-bound-verdicts-and-enforce-delivery-gate.md)
the fact check, [ADR-0487](../adr/0487-the-citation-rule-rides-on-the-graph-result-that-carries-the-ids.md)
the citation rule, [ADR-0469](../adr/0469-the-check-of-an-answer-is-the-fact-check-in-code-and-its-plugin-a-new-id.md) fact check in code

## Configuration

<a id="trn-45"></a>**TRN-45** — The fact check is configured by the `fact_check_*` setup fields of `@idaria/fact-check`;
the `FACT_CHECK_*` variables are seeded into them once at first boot (`src/plugins/bootstrap.ts`), then the fields
win. Defaults: `fact_check_enabled` false; `fact_check_mode` `shadow` (any value but `enforce` is `shadow`);
`fact_check_max_claims` 20; `fact_check_amount_tolerance` 0.01, absolute in the field's unit (a cent, 0.01 leave
days), never a percentage; `fact_check_max_retries` 1, clamped to 0–2, `0` switches the retry off and any other value
runs exactly one; `fact_check_resample_on_borderline` on unless `false`.
*Source: ADR 0070.*

## Trigger and extraction

<a id="trn-46"></a>**TRN-46** — `shouldTriggerFactCheck` hands an answer to the claim extractor only when a pattern
matches its text read without `[ref:…]` markers: a euro amount (`€`/`EUR` next to a number), an accounting reference
(`INV`, `SO`, `PO`, `RECH`, `MOVE`, `BILL`, `RG`, `CR` plus at least two digits), a `yyyy-mm-dd` or `dd.mm.yyyy`
date, a percentage with 1–3 integer digits, a number with an hour or day unit (`Stunde(n)`, `Std`, `h`, `Tag(e)`,
`Urlaubstag(e)`, `Arbeitstag(e)`), or an aggregate keyword (`summe`, `gesamt`, `total`, `saldo`, `offen`,
`fällig`/`faellig`, `ausstehend`, `durchschnitt`, `anzahl`, `insgesamt`) together with any number of three or more
digits. Otherwise only the checks that need no extraction run (failure replay, tool postconditions, missing
knowledge-graph citations); any of them blocks, else the verdict is `skipped`/`no_trigger`, which `enforce` releases unchecked.
Accepted: other currencies, English-format dates and small counts go unchecked.
*Source: ADR 0070.*

<a id="trn-47"></a>**TRN-47** — The extractor sends the model the first 6,000 characters (`EXTRACTION_WINDOW_CHARS`)
of the answer without citation markers and asks for at most `max_claims + 1` claims through the strict
`record_claims` tool (`strict: true`, sent only to models on the `supportsStrictTools` list); output budget
`256 + 110 × (max_claims + 1)` tokens, clamped to 1,024–16,000; every `record_claims` call of the response is read.
What it did not cover is a gap in `ClaimExtraction.gaps`: `answer_beyond_window`, `claim_list_full` (the list reached
the request limit), `claims_not_in_answer`, `claims_too_long` (a quoting claim over `MAX_CLAIM_CHARS`, 300),
`claims_not_restored` (behind a Privacy Shield). Each gap becomes one `not_checked` verdict on a synthetic
`coverage_gap` claim, so the answer is at best `approved_with_disclaimer`; nothing checkable in the covered part is
`skipped`/`incomplete_coverage`, never `no_claims`. The verbatim guard compares the whole claim, case-insensitively,
any whitespace run matching any other, and the claim then carries the answer's span; no claim is shortened to fit.
`withCitedRecords` gives a claim without its own record handle the `odoo:`/`confluence:` handles of the markers
citing its sentence; they steer the lookup and are never evidence. Only the citation check reads markers, on the raw
answer. Accepted: a claim the model leaves out of a list below the limit leaves no trace.
*Source: ADR 0070.*

<a id="trn-48"></a>**TRN-48** — `ClaimExtractor.extract` rejects (`unavailable`/`extractor_error`), never returns an
empty or partial list, when the call fails, the response stopped at `max_tokens` or was refused, carries no usable
`record_claims` call (none, or one without a `claims` array) or an entry breaks the schema. Before rejecting it makes
exactly one repair call, except after an API error or an adapter-reported refusal: same model, token budget, tool and
wire view plus a fixed note naming the problem, admitted and counted like the first (`verifierEgress.requests`,
`token_usage`); no third call, no other tool. A repair that lists nothing, or fewer entries than the first response
showed, fails; only array-valued lists count as shown (a failed response's list sent as a string counts 0). A
non-empty `claims` array sent as a JSON string is decoded without a second call; `"[]"` is no list.
Diagnostics (`[claim-extractor] diag …`) log the response's shape only (provider, model, finish reason, counts, schema
field names), never prompt, answer or values.
*Source: ADR 0070.*

## Verdicts, badges, telemetry

<a id="trn-49"></a>**TRN-49** — A claim no checker accepts (an amount, id, date or aggregate whose source is neither
Odoo nor the graph) and every claim beyond `max_claims` stay `unverified` with `cause: 'not_checked'`; a check that
could not run marks `cause: 'check_failed'`. The badge (`badgeFor`, behind `hasVerificationEvidence`) is `verified`
only when every claim is confirmed; `partial` with at least one confirmed and one open claim; `corrected` only when the
retry's own verdict confirmed every claim, else `partial`; `failed` only for a contradiction with basis `evidence`;
without a confirmed claim `unverified`, or `unavailable` when every check that ran failed or the fact check did not
run. The summary counts `uncheckedCount` (within `unverifiedCount`) and `uncoveredCount` (within `uncheckedCount`);
`reason` exists only on `skipped` (`no_trigger`, `no_claims`, `no_checkable_claims`, `incomplete_coverage`,
`system_data`) and `unavailable` (`extractor_error`, `pipeline_error`, `privacy_shield`), a closed set, never an error
message.
*Source: ADR 0070.*

<a id="trn-76"></a>**TRN-76** — A hard claim with source `odoo` in a turn whose trace (`domainToolsCalled`) holds no
`query_odoo_*`, `odoo_execute` or `odoo_query` call is `contradicted` with basis `tool_not_called`, unless it only
repeats a value from the user's message of this turn (`userMessageStates`, on the real message, server-side): its text
as a whole token sequence (case and whitespace runs ignored, never cut out of a longer reference, number or date), an
id value as a token, an amount value as a number the message writes (German or English separators, not inside a
reference), a date value as a `yyyy-mm-dd` or `dd.mm.yyyy` date. Such a claim is re-read against its record like any
hard claim: the record confirms it (source `odoo`) or, carrying another value, refutes it (`contradicted`, basis
`evidence`). Where the record cannot settle it (no anchor, reader or field, a failed read, a record not in Odoo), the
message is its evidence: `verified` with source `user_message`, never `unverified`. That source means the value matches
the message, not the record; the badge and the stored counts treat it as any verified claim, and an anchored soft
claim on its record keeps its existence check. An aggregate is never taken as given. A turn that read Odoo
checks the claim against the record as before; a trace that is not known skips the cross-check.
*Source: ADR 0070.*

<a id="trn-50"></a>**TRN-50** — An injected verdict is held to its claims before anything uses it: `approved`,
`approved_with_disclaimer` or `blocked` over zero claims, an unknown status, entries that are not claim verdicts and a
reason outside the closed codes become `unavailable`/`pipeline_error`, the raw value only in the server log; a
latency that is not a duration is 0; a status is never raised. `toSemanticAnswer` is the one connector badge gate: it
forwards only `verified`, `partial`, `corrected`, `failed`, only when `factCheckSummaryHasEvidence()` holds and the
counts are consistent (nonnegative integers, `uncoveredCount ≤ uncheckedCount ≤ unverifiedCount`,
`contradictionCount + unverifiedCount ≤ claimCount`, a missing optional count is 0, a missing required one fails);
`verified` and `corrected` need every claim confirmed. A turn without evidence carries no connector badge.
*Source: ADR 0070.*

<a id="trn-51"></a>**TRN-51** — The borderline resample (`isBorderlineVerdict`, non-streamed `chat()` only) runs only
for an `approved_with_disclaimer` with at least one verified claim and one `unverified` claim whose cause is not
`not_checked`. With a `graphPool` (best effort: a failed insert is logged), `fact_check_verdicts` stores the bound
verdict: `status` including `skipped`/`unavailable`, its `reason`,
`unverified_count` counted from the claims. `run_id` there and in `fact_check_contradictions` is the turn id of the
request's first pass (the key of `turn_receipts.turn_id`), `agent` the agent runtime's agent id; the fact check's model
calls book `token_usage` with `source = 'fact-check'` under that turn id. `shadow` writes no row for an answer the fact
check may not see and logs per checked answer `[fact-check/service] shadow verdict run=…
enforce=release|release_unconfirmed|withhold status=… cause=… claims=…`. The verdict lines (`shadow verdict`, `answer
withheld`, `answer released unconfirmed`, `retry`) carry the run id (and turn id once known), claim ids and closed codes only, the
withheld and released-unconfirmed lines also latency (`ms=`); a claim id or code outside `[\w.:-]{1,64}` is logged as `invalid`. `pipeline FAIL` and `persist FAIL` log
the error message, a verdict not taken as returned its raw value. No route reads the two tables.
*Source: ADR 0070.*

## Withholding

<a id="trn-52"></a>**TRN-52** — The notice that replaces a withheld answer (`composeFactCheckBlockedText`, locale:
the original user message's detected language, then `ai_disclosure_locale`, then `de`, as in ADR 0332) states
`summary.withheldCause`, derived from the claims
(`withheldCauseOf`); only `unavailable` (e.g. a pipeline that threw, no claims) is derived from status and reason:
`not_checked` for `privacy_shield`, else `check_failed`. Causes: `contradicted` (only a claim a check refuted against
its source, `ContradictionBasis` `evidence`; only these count in `contradictionCount` and earn `failed`), `tool_not_called`,
`citation_missing`, `insufficient_evidence`, `check_failed`, `not_checked` (Privacy Shield). A claimed failed or
missing access needs a failed call in the trace; a self-description ("no access to X") passes when its sentence
names a `KNOWN_SYSTEMS` system (mail, calendar, payroll, computer, internet, phone, bank, ERP/Odoo, HR, wiki, Jira,
CRM) for which the agent offers no tool (`offeredToolNames`) and none it offers. The withheld `done` keeps an
allowlist: `toolCalls`, `iterations`, `runTrace`, `turnId`, `receiptId`, `model`, `provenance`, `aiDisclosure`,
`agentsConsulted`, `answerVerbosity`, `privacyReceipt`, `captureDisclosure`, `contributions`, `correlationId`,
`degraded`, `committedTools`;
attachments, files, follow-ups, masked values, cards, excerpts, `data` and any later field are dropped; a folded
disclosure block rides on `done.answer` only. A withheld answer's row is committed and then loses its answer text, in
the graph turn and the session transcript, and no facts are extracted from it
([TRN-13](turn-pipeline-loop.md#trn-13)); the user's message stays. The correction retry runs only on `blocked`.
*Source: ADR 0070.*

<a id="trn-78"></a>**TRN-78** — The citation check runs on a turn that called `query_knowledge_graph`. When the
results the turn's own model received name a citable source (the value of an `id` or `turnId` key,
`knowledgeGraphRefsIn`), an answer without any `[ref:<id>]` marker is `citation_missing`. A marker naming none of the
turn's citable sources (from its own results and those of its helpers' or consulted agents' runs) is
`citation_unresolved`. With no citable source, or only ones a sub-run's model saw (`knowledgeGraphCitationRequired:
false`), no marker is demanded. The rule reaches the model in the result, never in the system prompt:
`query_knowledge_graph` puts a `citation` field first in every result that names a citable source (same keys,
`withCitationRule`), with the marker format, one of that result's own ids as the example and the demand for at least
one marker (an answer the results do not bear on says so and cites the ids checked); an error line or a result without
one (counts, no hits) carries none. The tool description only says such a field may come. Behind a Privacy Shield the
model gets a digest, so neither ids nor the rule reach it and nothing is demanded. Accepted: a model that ignores the
rule costs one correction retry, or a withheld answer where no retry runs.
*Source: ADR 0487.*
Tested by: `test/knowledgeGraphTool.test.ts` › rides on exactly the results the fact check demands a marker for · comes first and names one of the result's own ids in the marker format the check reads; `test/factCheckHonestWithhold.test.ts` › demands a marker only when the turn model itself got a result naming an id · holds no marker against a model whose graph ids came from a sub-run

## Evidence

<a id="trn-53"></a>**TRN-53** — `EvidenceJudge` sees a soft claim, its sentence as `CONTEXT` and evidence snippets, never the rest of
the answer, and answers through the forced `record_verdict` tool, or first in the decision-model batch (TRN-3), which
picks one option per printed snippet or `none`, resolved server-side to that snippet's node id. A `verified` or `contradicted` verdict must cite (on the tool path in
`evidence_node_id`) a ref its own request printed, matched exactly after trimming (no case-folding, no prefix): the
node ids without a Privacy Shield, the per-request handles `ev-N` behind one. Any other ref, or none, demotes the
verdict to `unverified`; `source` comes from the cited snippet, `truth` from the judge's rationale, else the
snippet, never from the claim. The
contradiction recheck is parsed under the same rule, and a verdict citing a node of a pinned model with another id is
demoted on both calls. No switch turns this off. A demotion on the `record_verdict` path logs `[fact-check/judge] evidence_node_id not in evidence
set, downgrading to unverified claim=<id> cited_len=<n>`, never the cited ref or claim text. Accepted: a real
contradiction with a mistyped citation counts as `contradiction_unconfirmed` (released unconfirmed, no retry); the
check proves a shown snippet was cited, not that it supports the verdict.
*Source: ADR 0070.*
Tested by: `test/factCheckEvidenceJudge.test.ts` › demotes "verified" citing an evidence id the judge was never shown · a recheck that cites an unknown id does not confirm the contradiction · tolerates whitespace around a known id, but not a case difference · accepts exactly the ids printed in the judge prompt

<a id="trn-54"></a>**TRN-54** — `GraphEvidenceFetcher` resolves an id-bearing handle (`odoo:hr.employee:7`,
`hr.employee:7`) with `findEntities({ model, id })` and re-checks `props.model`, `props.id` and, for three parts,
`props.system` on what comes back; a record not in the graph adds nothing and no other record of the model stands in.
A claim that pins records gets only those (no model sample, no name search; all missing means `unverified`). Only
claims without an id get a model sample and the capitalised-name search on `res.partner`/`hr.employee`, labelled
"model sample, not a referenced record" / "name match, not a referenced record". `DeterministicChecker.checkGraph`
looks an `odooRecord.id` up by exact id; a miss is `unverified` (the graph is a synced partial mirror); a claim
without an id is still searched by substring, and a miss there is `contradicted`. `findEntities` returns
`OdooEntity` and `ConfluencePage` nodes only, so a plugin-namespace handle never resolves; the lookup is tenant-wide,
with no per-user, chat or agent scope: an integrity rule, not access control.
*Source: ADR 0070.*

<a id="trn-55"></a>**TRN-55** — The Odoo records a turn's tools read (from its EntityRefBus) reach the
`DeterministicChecker` as `CheckContext.turnRecords`; it uses the first 50 per model and re-reads them from Odoo itself, never the tool output the
model saw. A hit only confirms; a miss stays `unverified`. Re-entries read nothing themselves; the judge keeps the first
pass's records per request. A sum is compared only within its scope: one employee or partner (from the claim, else
unique among the turn records), over that scope's records (one `search_read`, at most 1,000, not paginated) and over
the turn's first 50 among them (a sum over more can be `contradicted`), either match verifies; an `hr.leave` total has three readings (approved `validate`; approved plus
pending; all requests) and is contradicted only when none matches; a total pinned on `hr.employee` is checked as that
employee's `hr.leave` total. Without a unique scope the claim is `unverified`; a period sum without turn records that
matches no unfiltered total is `unverified`, never `contradicted`.
*Source: ADR 0070.*
