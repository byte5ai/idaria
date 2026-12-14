# Privacy — rules (unprotected provenance, encrypted dataset cells, fact check egress)

<!-- Part 4 of the privacy spec; see privacy.md for the parts and the "Tested by" form. -->

**Code:** `…/harness-agent-runtime/src/{agentMemoryNamespacer,datasetCellCrypto,datasetLinkKey,privacyEgress,factCheckPrivacyGate}.ts`,
`…/harness-agent-runtime-extras/src/noteProvenance.ts`, `kernel/src/platform/shieldedNeighbors.ts`,
`kernel/scripts/backfill-unprotected-provenance.ts`, `…/harness-fact-check/src/`

## Unprotected content

<a id="prv-13"></a>**PRV-13** — Content stored without a shield is stamped `unprotected` and kept out of shielded turns;
unknown provenance (no turn context) counts as unprotected. The session log stores a turn `unprotected` when it had no
privacy handle or a tool bypassed the shield; a subscription-CLI turn is stamped only when it ran without a handle or wire
view (ADR-0195: under its own handle with a wire view it is stored protected, with the masked view). Every turn search under a shield passes `excludeUnprotected`; the same chat's
session tail keeps unprotected turns. Derived memory: a `MemorableKnowledge` stamped unprotected or `DERIVED_FROM` an
unprotected turn is skipped by the memory, excerpt and durable recall legs; a plan whose turn is unknown or unprotected is
dropped; a memory derived from an unprotected turn is stamped at write time, so the mark survives the turn's deletion. A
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
history from cross-session recall; one unshielded edit hides a shared note; the residuals of
`docs/security-architecture.md` §6f (the same chat's tail and briefing; typed text with `mask_user_prompt` off; names in
legacy content the detector misses; directory listings show file names).
*Source: ADR 0097; ADR 0195; ADR 0315.*
Tested by: `test/agentRuntime/cliTurnStamping2857.test.ts` › a CLI turn under its own handle with a wire view is stored protected, with the masked view · a CLI turn without a handle is stored unprotected, without a masked view · a CLI turn with a handle but no wire view is stored unprotected, without a masked view
Tested by: `test/recallDerivedUnprotected1536.test.ts` › no turn context at all: stamped (fail closed) · plan, memory, excerpt and durable legs get excludeUnprotected under a shield
Tested by: `test/recallDerivedUnprotected1536Contract.ts` (in `recallDerivedUnprotected1536.test.ts` and `.pg.test.ts`) › memory search under a shield skips MK derived from or stamped unprotected · excerpt search follows its parent MK · a memory derived from an unprotected turn stays skipped after the turn is purged · plan recall under a shield keeps only plans of a known, protected turn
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
