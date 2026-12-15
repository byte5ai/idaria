# Privacy — rules (cleared fields, privacy evidence, the evidence chain)

<!-- Part 3 of the privacy spec; see privacy.md for the parts and the "Tested by" form. -->

**Code:** `…/harness-plugin-privacy-shield/src/{nonPersonalFields,fieldObservations}.ts`, `kernel/src/privacy/fieldClassification/`,
`…/plugin-api/src/privacyReceipt.ts`, `…/harness-agent-runtime/src/requestReceipts.ts`, `kernel/src/receipts/`,
`kernel/scripts/verify-audit-export.mjs`

## Cleared fields

<a id="prv-9"></a>**PRV-9** — The Privacy Shield's `non_personal_fields` (empty by default) clears fields only by a scoped
administrator entry, per source and model (`odoo_execute:hr.employee/department_id`, `dataset:<uuid>/Abteilung`,
`some_tool:-/category`); legacy entries (`tool:field`, `*:field`, `field`) clear every model of the source; `*` never
covers `helper`; link keys anywhere in a path are refused. A listed field clears as type `label` only when every value
is text or an Odoo pair. The scope is fixed at intern time: `query_dataset` rows → the dataset uuid; an Odoo tool → its
input `model`, else the envelope's; any other tool → the envelope `model` only; differing input and envelope models →
scope `!`, which nothing matches; else `-`. A derived dataset clears a field only if the rule covers every source of its
rows. Masking wins: a C0 identity hit overrides an entry and a declared `piiFields` column stays masked. Accepted: C0
detects no names, so a listed field holding names sends them to the model (the setting's help says so).
*Source: ADR 0091.*
Tested by: `test/privacyNonPersonalFields1556.test.ts` › reads tool:field, *:field and bare fields; refuses link keys and junk · legacy tool:field and *:field still clear every model · parses scoped entries, CSV headers with inner spaces included · a * rule does not cover a helper narration; link keys anywhere in a path are refused · without the setting nothing changes · a listed field of the listed tool clears as a label; names stay masked · a value that is neither text nor a pair keeps the field masked · scopeOf: Odoo input model, envelope model, dataset id, else - · a generic tool cannot borrow a confirmed scope through its input model · contradicting input and envelope models clear no scoped entry; legacy still applies · a join or union of two scopes clears only when both are covered · a union with a tool the rule does not list masks the field again · a detector hit is no label: not reported as cleared, not cleared by a later filter · another tool, or a value the identity detector flags, keeps the field masked
Tested by: `test/privacyDeclaredPiiFields.test.ts` › a declared column stays masked even where the administrator cleared it

<a id="prv-10"></a>**PRV-10** — idaria suggests, an admin or a narrow auto-approval decides. The shield records masked
fields per tool, scope and field with a bounded in-memory value sample (50 values, 24 h, 200 fields, at most 500
observations; never persisted or logged). The kernel classifies on plugin activation, at boot, every 6 h and on demand,
never per turn: a person-model target is `personal` and never sent to a model; an unknown target goes to the small model
with schema only; verdicts are cached 30 days in `privacy_model_verdicts`; a field is `suggested` only on a clean name
vet and never for scope `-`. Confirm (`POST /api/v1/admin/privacy/field-classification/:id/decision`) appends exactly
the scoped entry under a per-plugin lock with an audit row (`409` on a stale fingerprint, `404` unknown); a personal field
needs an explicit override; the privacy evidence lists cleared fields with scope. Bulk accept re-validates each candidate, at most
500 per call; only the latest batch can be undone (`409 not_latest_batch` / `already_undone`). ADR 0482: a decision
and a legacy conversion write their decision rows and audit rows in one transaction after the
`non_personal_fields` write (plugin registry file, outside it); a failed step answers 500 and takes that write back,
best effort: a take-back that fails is only logged and the entries then stand without decision or audit rows, as they
do when the kernel stops between a single decision's write and its step (accepted: the field shows as confirmed and
can be reverted). A decision reads its field again under the setting's lock and answers `409 stale_decision` before it
changes the setting. A bulk accept holds that lock, commits batch row, decisions and audit rows in one transaction and
writes the entries only after it: a kernel that stops in between leaves the fields masked and open again, never an
entry without its batch; a failed write answers 500 and withdraws the batch (closed, decisions put back, one audit row
per field; best effort). A
conversion runs its step under the setting's lock, so it is taken back whole; undos run one at a time (per kernel
process). An undo removes the entries, then marks the batch undone and writes the reverts and their audit rows as one
step under the setting's lock; a failed step puts the entries back and the batch stays open. Accepted: a kernel that
stops between removal and step leaves the entries out (masked) and the batch open; the retry skips them as
`not_present` and closes it. Auto-approval
`auto_approve_non_personal` is on by default (only unset or an explicit yes counts): eligible when every relation target
is in the built-in non-personal catalog, or the verdict is `non-personal` above max(`auto_approve_confidence`, 0.8)
(default 0.85, clamped 0.8–0.99) with a clean vet of at least 10 values; never for a person-model target, a field of a
person scope (unless every target is allow-listed), conflicting targets, a detector hit or near-miss, scope `-`, or a
field with any decision. At most 1,000 approvals a pass, actor `system:auto-classifier`, audit
`privacy.field_auto_approve`. Every pass re-vets and revokes what is no longer eligible (`privacy.field_auto_revoke`),
also with the switch off; switching off removes nothing. Real-value previews come only from the kernel-only service
`privacyFieldSamples` (at most 10 values here, `Cache-Control: no-store` on every answer, audited
`privacy.field_preview` only when a value is returned; no log or audit row carries a value). Accepted: a verdict-based approval rests on a bounded sample; `provide` is ungated for
`privacyFieldSamples`, so a plugin activating first could show fabricated samples.
*Source: ADR 0091; ADR 0430.*
Tested by: `test/privacyFieldObservations.test.ts` › records masked m2o/text fields per (tool, scope, path), schema only · keeps at most MAX_SAMPLE_VALUES distinct values per field · drops values older than the TTL · is not part of the plugin-facing privacyRedact service · is keyed by scope and bounded: default 10, max 50
Tested by: `test/privacyFieldClassificationEngine.test.ts` › debounces triggers and runs single-flight · classifies Odoo fields, never sends a person model to the schema model, never writes config · a generic source goes to the schema model once per source, schema only · a person target beats a confident non-personal schema verdict · without the name detector (or without a sample) it is never suggested · a model-less source (scope -) is never suggested: no_scope caps it
Tested by: `test/privacyFieldClassificationRoutes.test.ts` › triggers a recompute · confirm appends exactly the scoped entry and writes an audit row with the actor; revert removes it · answers 409 on a stale fingerprint, and 404 on an unknown id · the preview returns real samples plus the stored masked ones, and audits the view without values · no real values returned → no audit row · every response is Cache-Control: no-store, errors included · a personal field can only be kept masked without an override
Tested by: `test/privacyFieldBulk.test.ts` › L5: bulk preview and the page ignore a schema verdict older than 30 days · confirm re-validates every id, writes config once, audits per field with the admin and records a batch · caps a call at 500 fields and reports the rest as remaining · undo removes exactly the entries the latest batch still owns · ADR 0482: a failed audit row rolls the bulk confirm back — no batch, no decision, no entry · ADR 0482: a failed audit row rolls the decision back and takes its setting change back · ADR 0482: a failed undo step puts the entries back and leaves the batch open for a retry · ADR 0482: undo marks the batch only after the setting changed, so a stop or failure before leaves it open · writes the entries only after batch, decisions and audit rows are committed · a setting write that fails after the commit withdraws the batch and its decisions · refuses a revert read before the batch committed and leaves the entry in
Tested by: `test/memoryStepTransactions0482.pg.test.ts` › rolls a batch and its undone mark back with their step
Tested by: `test/privacyNonPersonalFields1556.test.ts` › the receipt names the scope of a cleared field
Tested by: `test/privacyFieldAutoApprove.test.ts` › (a) every target known non-personal: eligible without a name vet, also when never seen · (b) a non-personal schema verdict above the threshold with a clean vet is eligible · M3: basis (b) needs a confidence above max(threshold, 0.8) · M3: the threshold parses leniently and is clamped to 0.8–0.99 · M5: basis (b) needs a clean vet over at least 10 values · L1: the switch is ON only unset or for an explicit yes; anything else is OFF · the safeguards override both bases · any earlier decision or an existing entry blocks it · M4: from a person scope only allow-listed targets are auto-approved · a detector near-miss revokes too · caps the approvals per pass and reports the rest as remaining · switch on (default): writes the scoped entries once, decision + one audit row per field as system:auto-classifier · drift revokes exactly its entry with an audit row, and the field is never auto-approved again · H1: an auto-approved field is re-vetted every pass; a name hit revokes it in that same pass · switch off keeps earlier auto-approvals (no mass revoke) · switch off: nothing is written and the field stays a suggestion

## Privacy evidence

<a id="prv-11"></a>**PRV-11** — The privacy evidence holds types and counts only: tools interned and bypassed; tool errors
(tool, carrier, outcome, byte count, masked span types); `maskedPromptSpans` and `maskedContextSpans` by type and
detector, one per distinct value; `verifierEgress` (request count, span types); `operatorClearedFields` with scope;
`nameDetector: 'failed' | 'unconfigured'`; `identityValuesOnWire` (a notice, never a masking driver). Agent names exempt
under ADR 0036 are not booked. Only a turn in which the shield acted emits evidence; missing evidence never means the turn
did not happen. One row per request: the evidence of all passes (first run, fact-check re-entries, a pass that threw or
was cut off) merges into one `turn_receipts` row, owned by the earliest pass with evidence; on streams it goes out with
`done` after the fact check, with `receiptId`; a subscription-CLI turn's evidence is drained once and rides its `done`. The
store is `PgTurnReceiptStore` behind the service `turnReceiptStore`, Postgres only (the in-memory backend persists
nothing); it is read through the session-gated `/api/v1/admin/receipts`. Best-effort: a failed write is counted
(`persistFailures`) and logged, the turn never fails, nothing is retried. Stored-text masking outside a turn books no
evidence. Accepted: evidence never written leaves no trace in the chain and no endpoint reports `persistFailures` yet.
*Source: ADR 0093; ADR 0195.*
Tested by: `test/privacyV4Bypass.test.ts` › keeps every entry PII-free: metadata keys only, never a value · returns undefined when a turn neither intern nor bypassed
Tested by: `test/privacyReceiptTruthfulness.test.ts` › counts a value of the message once, however many calls carried it · books a recalled / replayed answer as context with mask_user_prompt off · reports unconfigured on a turn that masked free text without C1 · reports a failed C1, also when nothing else was masked · a merged request receipt keeps the worst detector state and the new lists
Tested by: `test/privacyV4Service.test.ts` › counts identity values the requester named in their own message · finalizeTurn returns undefined for a turn that interned nothing
Tested by: `test/privacyRosterAgentNames.test.ts` › a job over an agent's turn books no span for the agent's name, a human stays masked
Tested by: `test/privacyAgentOwnNames.test.ts` › leaves the agent's own name in recalled context unmasked and unbooked
Tested by: `test/agentRuntime/turnReceiptPersistence.test.ts` › a turn whose only shield activity was a withheld tool error persists its receipt · no store wired ⇒ byte-identical pre-#757 behaviour · the streaming done event carries receiptId == the persisted receipt key · a throwing store is loud but never fails the turn
Tested by: `test/factCheckRequestReceiptRow.test.ts` › a first run with a receipt keeps the row, also when the retry closed itself first · MUTATION CHECK: a stream retry abandoned after a live read — done names the row · MUTATION CHECK: a correction retry abandoned after a live read (chat)
Tested by: `test/turnReceipts.test.ts` › inserts one idempotent row per turn and counts the persist · serves a single receipt by turn id and 404s an unknown one · counts a storage failure and rethrows
Tested by: `test/cliBridge/cliPrivacyMasking.test.ts` › masks the prompt before the spawn and restores the stream and the answer
Tested by: `test/agentRuntime/cliTurnPrivacy2239.test.ts` › releases the server-rendered answer and finalizes once
Tested by: none for "stored-text masking books no receipt"

## The evidence chain

<a id="prv-12"></a>**PRV-12** — The chain detects tampering, it does not prevent it: the database admin is the adversary
and nothing in Postgres is the root of trust. Each `turn_receipts` row stores `entry_hash` = sha256(streamId \n seq \n
hex(prevHash) \n canonicalJson(payload)) chained to the previous row, appends serialised through the locked stream head,
`HASH_VERSION` per row, `created_at` outside the hash. A worker signs the stream head with `AUDIT_SIGNING_KEY` (Ed25519,
from env or a secret manager, never stored in Postgres; another key type is refused) every
`AUDIT_CHECKPOINT_INTERVAL_MINUTES` (default 60); without a key the chain builds and boot says so loudly. It signs only a
stored head and refuses while its process witness disagrees with the database (head below the highest it saw, its last
checkpoint missing or changed) or the anchor holds a seq above the newest signature-valid checkpoint. `AUDIT_ANCHOR_PATH`
is an external JSONL file; every anchored checkpoint must still be in `audit_checkpoints` unchanged (else missing,
mismatch, beyond head or bad signature); with signing on, a missing or unreadable anchor is a finding. Verdicts:
`verified` (every entry intact and a signature-valid checkpoint certifies a stored entry), `unsigned` (consistent,
nothing vouches; never `verified` without a key), `broken`. Retention: the reaper (`RECEIPT_RETENTION_DAYS`, default
90, DB clock) deletes chained rows only below the greatest signature-valid checkpoint; keyless or before the first
checkpoint, by age; a reaped row above a checkpoint younger than the window is `premature_deletion`. A wiped or
tail-truncated table is never green (`empty_chain_with_history`, `head_beyond_rows`, and `no_signed_checkpoint` after
two intervals with a key). The same rules hold offline: the session-gated `GET /api/v1/admin/provenance/verify`, the
JSONL export (`idaria-audit-export-v1`) and `scripts/verify-audit-export.mjs` (only `node:crypto` and `node:fs`; exit 0
verified, 1 broken or empty, 3 unsigned; `verified` needs `--pubkey`). Verify and export each read one REPEATABLE READ
snapshot and walk every row. Triggers forbidding UPDATE on `turn_receipts`, UPDATE/DELETE/TRUNCATE on
`audit_checkpoints` and rollback of `audit_stream_heads` are defence in depth only. A product claim like
"cryptographically verifiable audit trail" is allowed only while code backs it. Accepted: without an anchor, deleting
checkpoints lets an admin rewrite rows above the newest one left; a destroyed record cannot be recovered; per-row time is
as fine as the cadence; the export header is unsigned, so the anchor is fetched first.
*Source: ADR 0096.*
Tested by: `test/receiptHashChain.test.ts` › is key-order independent, drops undefined members, keeps array order · three records form a verifiable linear chain from the genesis hash · a replayed turn advances neither rows, nor head, nor the counter · loadCheckpointSigner rejects a non-Ed25519 key loudly · signs the head, is verifiable with the public key, anchors externally, and never duplicates
Tested by: `test/provenanceVerify.test.ts` › an unsupported hash_version is flagged, never a spurious hash_mismatch · a clean chain with a valid checkpoint verifies ok · an export with zero entries refuses to report green · laundering (sound direction): a reaped row ABOVE a recent checkpoint is premature_deletion · WIPE (review H1): zero rows with recorded history is never green · TAIL TRUNCATION: a recorded head beyond the last stored row breaks the verdict · a clean export verifies offline with the out-of-band public key · a tampered export payload fails offline with the exact seq named
Tested by: `test/provenanceTamper.test.ts` › H1: a forged head whose hash is no stored row is refused · H1: rows rewritten above a deleted checkpoint this process signed — refused and reported · the checkpoint worker refuses to re-sign a head below the anchor · the checkpoint worker refuses to re-sign a head below the process high-water mark · server: the external anchor still holds the deleted checkpoints → findings · offline with --anchor: the anchor file proves the truncation, exit 1 · with signing on, a missing anchor file is never green · a checkpoint rewritten in the DB disagrees with the anchor → mismatch · an anchor line that does not verify with the key is a bad_signature finding · checkpoints present but no key: verified 0, all unchecked, verdict unsigned · a reaped checkpoint row without a key is not counted as verified either · offline: no unanchored_prefix failure — UNSIGNED, exit 3 · the reaper keeps the newest checkpointed row and degrades to age-only without checkpoints · M2: a junk checkpoint at a huge seq neither stops signing nor widens the reaper · offline applies the premature-deletion rule like the server · server with a key: no signed checkpoint certifies the chain — never green · offline with the pinned key: no_signed_checkpoint, exit 1 · server and offline: rows younger than two intervals and no checkpoint → unsigned, not broken · without --pubkey the export header key proves nothing: exit 3, never "verified" · offline: the export of the same chain is rejected the same way · offline: an anchor record newer than the export fails
Tested by: `test/receiptChainGuards.pg.test.ts` › the healthy chain verifies, and the anchor matches every checkpoint · deleting checkpoints and rolling the head back are rejected by the guards · with the guards dropped, deleting the newest receipts + checkpoints is still caught
Tested by: `test/turnReceipts.test.ts` › deletes past-retention rows eagerly at start, anchored on the DB clock
Tested by: `test/receiptChainOrder.pg.test.ts` › verifies an intact chain of more than ten receipts as ok · exports entries and checkpoints in numeric seq order
Tested by: none for the `turn_receipts` UPDATE trigger

## Reading the evidence

<a id="prv-48"></a>**PRV-48** — `GET /api/v1/admin/receipts` lists rows newest first (`created_at DESC, id DESC`), filters
`scope`, `from`, `to`, `limit` 1–100 (default 25; out of range `400`, never clamped), and a composite keyset `cursor`
`<created_at>|<id>` (malformed → `400`); `nextCursor` only on a full page. `GET /api/v1/admin/receipts/:turnId` answers
one row (`404 receipt_not_found`, an id over 512 characters `400 invalid_turn_id`); `fallbackUsed` appears only when true;
a query failure is `500 receipts_query_failed` without the error text. `done.receiptId` is the row's `turn_id` (the
per-request UUID), never the knowledge-graph turn id; under a request ledger a pass's own `done` omits it when another pass owns
the row, and the request's final `done` carries the ledger's row id. It is also set when no receipt store is wired or its write fails, so it can name no row. `identityValuesOnWire` counts only
values of PII-classified or tool-declared PII fields shaped like a person identifier (an e-mail address, 7–15 phone
digits, two to five capitalised words with lowercase particles such as `van der` between) that occur in the user's
message as whole words, case-insensitively; one word never counts, a two-word org unit (`Vertrieb Nord`) in such a field
does. `nameDetector` is `failed` when C1 failed in the turn,
`unconfigured` when free text was masked without C1; a merged row keeps the worst state.
*Source: ADR 0093.*
Tested by: `test/turnReceipts.test.ts` › lists receipts newest-first with camelCase mapping and no cursor on a short page · emits a composite keyset nextCursor exactly when the page is full · threads scope + composite cursor filters into the query parameters · rejects a malformed cursor with 400 before the pool is touched · rejects an invalid limit with 400 instead of clamping silently · serves a single receipt by turn id and 404s an unknown one · maps a pool failure to 500 without leaking the error
Tested by: `test/privacyReceiptTruthfulness.test.ts` › only person-shaped values count · matches whole words only, case-insensitively · a department or a column name in the message does not turn the receipt red · a full name the user typed still counts · reports unconfigured on a turn that masked free text without C1 · reports a failed C1, also when nothing else was masked
Tested by: `test/agentRuntime/turnReceiptPersistence.test.ts` › the streaming done event carries receiptId == the persisted receipt key

<a id="prv-49"></a>**PRV-49** — `GET /api/v1/admin/provenance/public-key` (session-gated, always mounted) answers
`{ configured, publicKeyPem?, fingerprint?, checkpointIntervalMinutes, anchorConfigured }`; without `AUDIT_SIGNING_KEY` it
answers `configured: false` and boot logs that the chain builds unsigned (`scripts/generate-audit-signing-key.mjs` makes a
key). `GET /api/v1/admin/provenance/export` streams JSONL: a header (`format`, `streamId`, `exportedAt`, `preChainRows`,
`recordedHeadSeq`, `recordedHeadHashHex`, `retentionDays`, `checkpointIntervalMinutes`, the public key for convenience),
then every entry and checkpoint in seq order. `scripts/verify-audit-export.mjs` re-implements canonicalisation and the
hash independently of `src/receipts/chain.ts`: a change there is a `hash_version` bump plus the same change in the
script, which refuses any version but 1; exit 2 is a usage or parse error. A checkpoint above the newest stored row is
`orphaned`; `checkpoints.verified` counts only signature-checked checkpoints; the process witness is the one server-only
signal. A receipt whose `finalize()` throws is logged and dropped.
*Source: ADR 0096.*
Tested by: `test/provenanceVerify.test.ts` › a clean export verifies offline with the out-of-band public key · a tampered export payload fails offline with the exact seq named
Tested by: `test/receiptChainOrder.pg.test.ts` › exports entries and checkpoints in numeric seq order
Tested by: none for the public-key route, the version refusal and exit 2
