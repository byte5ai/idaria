# Privacy — rules (unprotected provenance, encrypted dataset cells, fact check egress)

<!-- Part 4 of the privacy spec; see privacy.md for the parts and the "Tested by" form. -->

**Code:** `…/harness-agent-runtime/src/{agentMemoryNamespacer,datasetCellCrypto,datasetLinkKey,privacyEgress,factCheckPrivacyGate}.ts`,
`…/harness-agent-runtime-extras/src/noteProvenance.ts`, `kernel/src/platform/shieldedNeighbors.ts`,
`kernel/scripts/backfill-unprotected-provenance.ts`, `…/harness-fact-check/src/`
**Decisions:** [ADR-0489](../adr/0489-a-failed-turn-keeps-its-plans-readers-on-the-plan.md) a failed turn's plan readers

## Unprotected content

<a id="prv-13"></a>**PRV-13** — Content stored without a shield is stamped `unprotected` and kept out of shielded turns;
unknown provenance (no turn context) counts as unprotected. The session log stores a turn `unprotected` when it had no
privacy handle or a tool bypassed the shield; a subscription-CLI turn is stamped only when it ran without a handle or wire
view (ADR-0195: under its own handle with a wire view it is stored protected, with the masked view). Every turn search under a shield passes `excludeUnprotected`; the same chat's
session tail keeps unprotected turns. Derived memory: a `MemorableKnowledge` stamped unprotected or `DERIVED_FROM` an
unprotected turn is skipped by the memory, excerpt and durable recall legs; a plan whose turn is unknown or unprotected is
dropped, except a plan with no Turn that its failed turn stamped shielded (`isPlanProtectedByFailedTurn`, ADR 0489); a turn without `onAfterTurn` or a written Turn keeps its labels under subject kind `turn` and stamps its plan (`PlanIngest.failedTurn`: `failedTurnId`, `unprotected`), and recall reads `failedTurnId` as the writing turn under discretion, skipping a plan with neither id where one is required; a plan stamped `unprotected` stays out even once linked to a Turn; a memory derived from an unprotected turn is stamped at write time, so the mark survives the turn's deletion. A
note the `memory` tool writes in an unprotected turn carries `<!-- idaria:unprotected -->`, and the namespacers refuse
it (`MemoryPathDenied`, `unprotected-note`) to a turn with a handle; delete, rename and overwrite still work.
`processes.unprotected` is set by `write_process`/`edit_process` from an unprotected turn and never cleared; shielded
turns skip or refuse such a process. Under a shield, or with the org clamp on, the namespacers refuse
`/memories/sessions/` and a plugin's `ctx.memory` tree for every operation. A plugin's `getNeighbors` under a handle keeps
reference nodes and provably protected nodes and drops every other derived node; the bounded plan reads follow the same
plan rule, plus the current turn's own plan. `scripts/backfill-unprotected-provenance.ts` marks only detector-flagged
legacy items (C0 shapes; a C1 span of two or more capitalised words at confidence ≥ 0.9), needs `--before <ISO>`, is a
dry run unless `--apply`, refuses `--apply` without a C1 URL unless `--c0-only`, and aborts on a detector failure. Every
new store a model can read back needs the stamp and the reader check. Accepted: installing a shield drops earlier
history from cross-session recall; one unshielded edit hides a shared note; the shield's residuals
(the same chat's tail and briefing; typed text with `mask_user_prompt` off; names in
legacy content the detector misses; directory listings show file names).
*Source: ADR 0097; ADR 0195; ADR 0315; ADR 0489.*
Tested by: `test/agentRuntime/cliTurnStamping2857.test.ts` › a CLI turn under its own handle with a wire view is stored protected, with the masked view · a CLI turn without a handle is stored unprotected, without a masked view · a CLI turn with a handle but no wire view is stored unprotected, without a masked view
Tested by: `test/recallDerivedUnprotected1536.test.ts` › no turn context at all: stamped (fail closed) · plan, memory, excerpt and durable legs get excludeUnprotected under a shield
Tested by: `test/recallDerivedUnprotected1536Contract.ts` (in `recallDerivedUnprotected1536.test.ts` and `.pg.test.ts`) › memory search under a shield skips MK derived from or stamped unprotected · excerpt search follows its parent MK · a memory derived from an unprotected turn stays skipped after the turn is purged · plan recall under a shield keeps only plans of a known, protected turn
Tested by: `test/failedTurnPlanShield.test.ts` › is readable only when its failed turn ran shielded
Tested by: `test/discretion/failedTurnPlanReaders.test.ts`
Tested by: `test/openPlansRecallContract.ts` › a plan stamped unprotected stays out under a shield, also once linked to a protected Turn
Tested by: `test/recallUnprotectedTurns1507.test.ts` › is true after a recorded bypass · ingest writes the flag only when set · full-text recall under a shield skips unprotected turns · hybrid recall under a shield skips unprotected turns · entity recall under a shield skips unprotected turns · searchTurns (excludeUnprotected=…) · drops unprotected turns from the related-turns legs, keeps the tail · adds excludeUnprotected only under a shield · keeps unprotected turns in the session tail
Tested by: `test/privacyPreexistingLeaksN16.test.ts` › a write after a tool bypassed the shield is marked; no turn context counts as unprotected · marks once, detects the marker anywhere as a line, strips it · a note written without a shield is marked, and refused to a shielded turn · a note written in a protected turn is stored as written and readable under the shield · the context namespacer applies the same rule · without injected provenance a marked note is still refused under the shield · write and edit stamp the provenance of the writing turn · under a shield query, run and duplicate never show an unprotected process · passes excludeUnprotected inside a shielded turn · blocks /memories/plugins and ~agent/plugins while the shield is active · drops unprotected turns and what was derived from them
Tested by: `test/processProvenance1540.pg.test.ts` › stores, keeps and filters the unprotected flag
Tested by: `test/privacyResidualLeaksN15.test.ts` › refuses /memories/sessions while a shield is active, for every command · the context namespacer refuses the transcripts too · every binding the MemoryBinder hands out carries the predicate
Tested by: `test/provenanceBackfill1540.pg.test.ts` › marks only flagged legacy items, dry run first · aborts on a detector failure instead of guessing
Tested by: none for CLI turn stamping, the clamp-without-guard branch and the backfill's `--apply` refusal

## Dataset cells and link keys

<a id="prv-14"></a>**PRV-14** — A flagged uploaded cell is stored as `enc1:<base64url(iv ‖ tag ‖ ciphertext)>`, AES-256-GCM
under an HKDF of the dataset secret with its own label, owner id and column name as AAD, a fresh IV per cell. Cleartext
is read only by `query_dataset` in a turn with a privacy handle (the result is interned; `query_rows` is never
intern-exempt; failed interning withholds the rows) and by the owner's `GET /api/v1/datasets/:id/rows`; without a shield
cells are re-masked on read (one pseudonym map per page); a reader without the key gets `[verschlüsselt — Schlüssel nicht
verfügbar]`, never garbage or a throw. Every string column gets a link key `__k_<column>` = HMAC-SHA256(secret, owner
‖ "\n" ‖ normalize(raw)) (NFKC, trimmed, whitespace collapsed, lower-cased), 16 hex characters with a digit, seen in
clear by the model; it is only a join or distinct key: filters on `__k_*` are refused by `query_dataset` and `v4_filter`,
renaming one to a plain name in `v4_union` is refused, and it cannot be listed as non-personal. A column holding an
`enc1:` cell is refused for every filter op (`encrypted_column`). The secret is `DATASET_LINK_KEY_SECRET` (verbatim,
refused if too short), else HKDF-SHA256 from `VAULT_KEY`; the kernel hands its boot vault key to the dataset
resolvers; no key material is written to a dataset. Accepted: the link key is a deliberate stable handle a filter oracle
on clear columns can associate; rotating the secret or `VAULT_KEY` makes old ciphertexts unreadable and de-links old
uploads; names stay clear at rest (masked downstream); rows imported before hold irreversible surrogates.
*Source: ADR 0098; ADR 0197; ADR 0267.*
Tested by: `test/datasetCellCrypto.test.ts` › round-trips and marks the token · uses a fresh IV per cell · is bound to owner and column (AAD) and detects tampering · derives the cell key from the same secret as link keys, under its own label · stores flagged cells encrypted, others in clear, sample stays a surrogate · query_dataset behind a privacy handle returns REAL values · query_dataset WITHOUT a privacy handle re-masks on read · the owner's REST row preview is decrypted · end to end: interned real values classify masked, digest is value-free, render shows the real e-mail · decryptRows: decrypts, passes non-encrypted cells through, marks unreadable ones, never mutates · without a cell key masks irreversibly, exactly as before
Tested by: `test/privacyInternPolicy.test.ts` › exempts query_dataset metadata operations, never query_rows
Tested by: `test/agentRuntime/internExemptionsDispatch1866.test.ts` › query_rows stays interned
Tested by: `test/datasetLinkKey.test.ts` › is stable: the same value keys identically every time · is tolerant: case, surrounding and inner whitespace, NFKC forms · separates different values and different users · every key is a fixed-length hex token carrying a digit · adds a __k_ column right after every string column, none for number columns · a query_dataset page interns with the key column safe-cleartext, and distinct de-duplicates across files · uses the explicit secret verbatim · rejects a too-short explicit secret · derives from VAULT_KEY via HKDF with a fixed label when no explicit secret is set · explicit secret wins over VAULT_KEY
Tested by: `test/queryDatasetTool.test.ts` › refuses a filter on a __k_ link-key column before touching the graph · refuses a filter on an encrypted column with a precise error and no ciphertext
Tested by: `test/privacyV4Verbs.test.ts` › refuses eq/in on a `__k_*` column, like query_dataset does · refuses renaming a link key to a plain name in v4_union
Tested by: `test/datasetImportNoSecret1546.test.ts` › derives the dataset keys from the dev master key the kernel loaded
Tested by: none for "no key material in a dataset"

## Fact check egress

<a id="prv-15"></a>**PRV-15** — The fact check's model requests run under the turn's privacy view. Before each pass
the wrapper holds finalize (`markPrivacyFinalizeHeld`); the pass returns without privacy evidence and hands over a
`PrivacyEgressContinuation`; every handed-over pass is finalized exactly once after the fact check's requests, also on
errors and abandoned re-entries; a pass that throws or is cut off finalizes itself and keeps its evidence; a streaming
`done` waits for the fact check when a continuation exists. The extractor sees the wire view (prompt and answer as the
model had them), admitted without masking again; claims come back with placeholders and are restored server-side.
`projectFactCheckText` masks claim, context and excerpts through the turn's map regardless of `mask_user_prompt`. Node
ids never leave the process (snippets are `ev-1`, `ev-2`, …); behind the shield excerpts are capped at 3 snippets ×
1,200 characters. A server-rendered answer's rows (`privacy-render`) and the privacy refusal are never verified; the
rendered answer's prose is. A contradiction judged on a masked request is `unverified` (`contradiction_unconfirmed`):
no correction retry, it cannot stop an answer. Fail closed: a blocked mask or projection sends nothing; a shield without
a handed-back continuation means no verification and `enforce` withholds the answer; a provider without
`projectFactCheckText` blocks every judge request. The correction hint carries no excerpts; if the policy would alter it
the retry is withheld; a second answer with unresolved placeholders never replaces the first. Fact-check spans are booked
in `verifierEgress`, one evidence row for the turn and its checks. Contradictions stored server-side
(`fact_check_contradictions`) hold restored real values, in the session log's trust zone. Accepted: the judge is weaker on
masked requests; spelled-out numbers and dates without a year are not compared by value.
*Source: ADR 0099.*
Tested by: `test/factCheckServicePrivacyEgress.test.ts` › verifies through the turn's privacy view, then finalizes once and attaches that receipt · finalizes every turn exactly once across first sample, re-sample and retry · still finalizes once when the fact check pipeline throws · still finalizes every turn when the retry run throws · verifies a server-rendered answer by its prose only — never the rendered rows · releases a system-data-only rendered answer unverified, as system data · skips a turn whose continuation has no view (privacy refusal) and still attaches its receipt · fails closed: a shield without a handed-over view means no verification · withholds a rendered answer it has no view of and that is not system data · sends a correction without truth values or value-bearing details · withholds the retry when the turn's masking would alter the hint · never returns a still-blocked retry answer that carries unresolved placeholders · is not shown when the retry is withheld — the first answer is
Tested by: `test/agentRuntimePrivacyEgress.test.ts` › a held turn keeps its privacy state until the continuation finalizes it, then persists once · a turn that throws drops its privacy state and keeps its receipt · a stream abandoned before done drops its privacy state and keeps its receipt · a server-rendered answer with prose hands over the prose as the view — never the rows, on both paths · a blocked hint mask refuses the turn instead of sending the raw hint
Tested by: `test/factCheckServiceStreamPrivacyEgress.test.ts` › a client that stops right after done still gets the turn finalized exactly once · a client that leaves during the retry finalizes the first pass once and writes one row with both passes · fails closed on the stream: an active shield without a continuation is not verified · the stream retry is verified through its own view; one merged receipt, one row
Tested by: `test/privacyFactCheckProjection.test.ts` › admits a wire-view request (empty text): one request, the map untouched, no C1 call · masks identity values and identity shapes even with prompt masking off · reuses the surrogate the turn minted for its own prompt · books fact check spans apart from the turn prompt spans · counts a fact check request even when prompt masking is off
Tested by: `test/factCheckPrivacyEgressEndToEnd.test.ts` › chat(): extractor and judge requests carry placeholders only; one receipt books them apart · prompt masking off (the default): the prompt follows the policy, the evidence is still projected
Tested by: `test/factCheckClaimExtractor.test.ts` › re-derives an amount parsed from a placeholder from the real literal · re-derives a date parsed from a placeholder, as ISO
Tested by: `test/factCheckEvidenceHandles.test.ts` › a string record key never reaches the judge · a raw node id is not citable behind the shield, though its snippet was sent
Tested by: `test/factCheckEvidenceJudge.test.ts` › names a snippet by its handle, never by a node id that embeds an identity value · never confirms a contradiction judged on placeholders · blocked projection yields unverified without any model request
Tested by: `test/factCheckEvidenceDecisionModel.test.ts` › behind the shield: sends placeholders only, and never confirms a contradiction
Tested by: `test/factCheckServiceEnforceChat.test.ts` › releases an unconfirmed answer — not refuted — unchanged, the state on the badge
Tested by: none for the evidence cap and for a provider without `projectFactCheckText`

## Tabular uploads, transcripts and processes

<a id="prv-59"></a>**PRV-59** — A table upload (CSV or XLSX by `detectTabularFormat`) becomes a dataset or is refused with an
`[attachment-not-ingested]` block; it is never inlined as `[attachment-content]` text, with prompt masking on or off,
also when no graph or no resolved owner is available. `read_attachment` refuses a table with an `Error:` pointing to
`query_dataset`. The import masks with one surrogate map per table. The `[dataset-imported]` block promises real values
in render and export only when every table is encrypted and the turn has a privacy handle; otherwise it says exports show
surrogates; it states whether link keys exist. The HKDF labels are `omadia/dataset-link-key/v1` and
`omadia/dataset-cell-encryption/v1`; changing either de-links or makes stored cells unreadable. Only a caller passing no
secret (the kernel always passes its vault key) masks irreversibly.
*Source: ADR 0098.*
Tested by: `test/agentRuntime/tabularUploadPrivacy.test.ts` › no cell reaches the model, through the ingest or through read_attachment
Tested by: `test/readAttachmentTabular.test.ts` › refuses ${label} and points to query_dataset · still returns the text of a document
Tested by: `test/agentRuntimeCsvDatasetIdentity.test.ts` › states the privacy facts of a successful import in the prompt · refuses the file WITHOUT leaking its rows as plain text when the uploading user cannot be resolved

<a id="prv-60"></a>**PRV-60** — Memory jobs mask stored text whatever `mask_user_prompt` says
(`…/harness-agent-runtime-extras/src/jobPrivacy.ts`; the jobs: `recallRelevanceJudge.ts`, `sessionSummaryGenerator.ts`,
`topicClustering.ts`, `inconsistencyDetector.ts`, `topicDetector.ts`). Inside a turn with a privacy handle the recall
relevance judge and the session briefing mask through the turn's `maskReplayedAnswer`, booked as `maskedContextSpans`;
the briefing restores its summary before storing it; without a handle they take the outside-turn route. Outside a turn
(topic naming per owner set, the inconsistency detector, the topic detector, the significance
scorer) a run opens one stored-text scope; with no shield installed it sends the stored text as stored unless
`IDARIA_PRIVACY_FORCE_SHIELDED` is `true`. Otherwise anything but `masked` skips the job's model call: the judge keeps every
candidate, the briefing writes no summary, a cluster gets its numbered fallback name, the inconsistency pass leaves the
memory unchecked, the topic detector asks the user, and the scorer throws (the turn is stored with the default
classification, bulk promotion counts it failed, the reaper leaves the note). A provider without `openStoredTextScope`,
or a handle without `maskReplayedAnswer`, skips the same way. The live scorer gets the turn's masked view
(`TurnIngest.maskedView`), never the restored answer, stripped before storage; an empty view skips the scorer.
*Source: ADR 0095.*
Tested by: `test/privacyStoredTextJobs.test.ts` › skips the run without a provider call when the scope blocks, and leaves the memory unchecked · falls back to a numbered name without a provider call when the scope blocks · skips the naming call when the installed guard predates the member · asks the user without a provider call when the scope blocks · the recall judge masks its request through a stored-text scope · the session briefing masks the transcript and restores real values in the summary
Tested by: `test/privacyPreexistingLeaksN16.test.ts` › scores the masked text through the stored-text scope · throws without a model call when the run cannot mask (a failed score, not a zero)
Tested by: `test/captureFilter.test.ts` › WP-09: the scorer gets the masked view, the inner graph stores the turn without it · an empty masked view skips the scorer and persists with the default classification
Tested by: none for the judge keeping every candidate and the briefing writing no summary

<a id="prv-61"></a>**PRV-61** — Stamped `unprotected` besides turns: a session-briefing summary of an unprotected turn; a raw
MCP result ingested while its bypass is in force; a memory the durable-rule promotion or the scratch reaper derives from
a note carrying the unprotected marker (the marker line is stripped); every turn `transcribe_recording` writes. A transcript chunk (spoken text at most 1,300 characters, the marker line before it) opens with
`[recording-transcript]` or `[recording-transcript speaker="…"]`, and every replay of stored turns (context tail and recall, session resume and
summary, subscription-CLI history) renders it as quoted recording content, never as the user's message; the session log
labels it `**Recording:**`.
*Source: ADR 0097; ADR 0087.*
Tested by: `test/recordingTranscriptRender.test.ts` › writer and reader agree on the marker · renders a marked turn as recording content · session resume and summary lines · subscription-CLI history replay · splits at whitespace, keeps every word, stays below the cap with the marker
Tested by: `test/privacyPreexistingLeaksN16.test.ts` › the durable-rule promotion strips the marker and stamps the memory · the scratch reaper scores without the marker and stamps the memory
Tested by: none for the briefing and transcript stamps

<a id="prv-62"></a>**PRV-62** — Under a shield `write_process` answers a duplicate of an unprotected process without its id,
title or similarity, and `edit_process` of one returns only the version; process ids are opaque `process:<uuid>`.
*Source: ADR 0097.*
Tested by: `test/privacyPreexistingLeaksN16.test.ts` › under a shield query, run and duplicate never show an unprotected process

## Fact check placeholders

<a id="prv-63"></a>**PRV-63** — The extractor's one repair request is admitted and counted again and is not sent if the wire
view does not admit it. A claim that does not map back onto the shown answer (cut through a placeholder, an amount or
date no single real literal can be tied to) reaches no checker and is the coverage gap `claims_not_restored`, so the answer
is never `approved`. A real value in the judge's evidence equal to a surrogate minted earlier in the turn blocks the
request. Unresolved placeholders are counted verbatim, case-changed, with regrouped digits, and for dates and amounts by
value (`valueLiterals.ts`: ISO, dotted, slashed, unpadded, written months in six locales; groupings and scale words such as
`Tsd.`, `k`, `T€`, `Mio.`); a literal whose value cannot be read counts as a placeholder of its kind. A provider without
`countUnresolvedSurrogates` reports none. `bundle.agent` callers go through the fact-check wrapper when `factCheck@1` is
published at the agent runtime's activation (else the bare runtime; reactivating only the fact check adds no wrapper); the subscription-CLI chat runtime is never wrapped.
*Source: ADR 0099.*
Tested by: `test/privacyFactCheckProjection.test.ts` › blocks a real value that collides with a surrogate minted this turn · finds surrogates verbatim, case-changed, or with regrouped digits · finds a date placeholder the model wrote back in another format · finds an amount placeholder the model wrote back with a scale word · a value it cannot read counts as a placeholder of its kind (fail closed)
Tested by: `test/factCheckClaimExtractor.test.ts` › keeps a claim whose span only partially covers a surrogate from the checkers, as a coverage gap
Tested by: none for the repair request's admission
