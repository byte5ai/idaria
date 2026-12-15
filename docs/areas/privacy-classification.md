# Privacy — rules (field classification: candidates, decisions, legacy entries, bulk, auto-approval)

<!-- Part 10 of the privacy spec; see privacy.md for the parts and the "Tested by" form. -->

**Code:** `…/harness-plugin-privacy-shield/src/{fieldObservations,fieldVetting,valueLikeFieldName,nonPersonalFields}.ts`,
`kernel/src/privacy/fieldClassification/` (`engine`, `routes`, `bulk`, `live`, `autoApprove`, `autoApprovePass`,
`configEditor`, `odooRelationResolver`, `recompute`, `modelCatalog`), `kernel/src/plugins/privacyPosture.ts`
**Decisions:** [ADR-0094](../adr/0094-privacy-shield-data-plane-boundary.md) the Privacy Shield

The base rules are [PRV-9](privacy-receipts.md#prv-9), [PRV-10](privacy-receipts.md#prv-10) and
[PRV-30](privacy-tools.md#prv-30); this part holds the routes and the classification details.

## Candidates

<a id="prv-50"></a>**PRV-50** — Candidates come from every interned tool except `helper`, canvas producers and `v4_*`
verbs; never the `key`, `value` or `groups` fields of a grouped `query_dataset` result, never link keys, never a path that
is itself a value (a C0 identity hit or a person-name shape such as "Anna Müller", `valueLikeFieldName.ts`; a CSV header
of two capitalised words counts as a name and stays masked); the kernel applies the same filter before any schema-model
request. Only names that form exactly one scoped entry are recorded (tool names `^[a-z0-9_.-]+$`, never a tool named
`dataset`; no `\p{Cf}`; a model outside the scope grammar becomes scope `-`); `configEntryOf` refuses anything else
(`409 invalid_field`). The guard also samples fields an administrator rule cleared, reported as `cleared` observations,
under the same caps. What leaves the plugin for classification is the verdict and an allowlist preview: only whitespace
and `& - . , / ( ) ' : +` survive, every other code point becomes one `•`.
*Source: ADR 0091.*
Tested by: `test/privacyFieldObservations.test.ts` › ignores helper narration, canvas producers and v4_* verbs · skips key / value / groups of a grouped query_dataset result · drops keys that are values: e-mail-keyed maps and person-name headers · refuses invisible format characters and a tool literally named dataset · records only scoped-field names — never a key that could become several entries · a model outside the scope grammar becomes scope - · ignores tools whose name is outside the tool grammar · H1: keeps sampling a field an administrator rule cleared — observed as `cleared`, values buffered for a re-vet · is an allowlist: only whitespace and & - . , / ( ) \' : + survive, one • per code point
Tested by: `test/privacyFieldClassificationEngine.test.ts` › value-like paths are no candidates and never reach the schema model · configEntryOf refuses a tool literally named dataset · configEntryOf refuses invisible format characters in a field

<a id="prv-51"></a>**PRV-51** — For an Odoo scope the kernel resolves a relation only with `fields_get` on the scope model
(the one method it calls through `odoo.client`), or through `odoo.schema@1` for a model that service lists;
`odoo.schema`/`odoo.client` from any plugin but the Odoo integration are ignored. Each pass seeds the `many2one` fields of
every model `odoo.schema` lists, per reading tool, as candidates seen 0 times (insert only, no record read); unvetted,
such a field is at most `needs_clarification` (`not_seen_yet`). Classification: a person-model target, or a field without
relation information whose scope is a person model, is `personal` and never sent to a model; one person target among
several makes the field personal; an identity, deny-list or C1 hit in the vetted sample is `personal`, a near-miss or
mixed targets `needs_clarification`; an unreadable scope model keeps the last resolved relation. A field without relation
information is judged per source: one schema-only request per `<tool>:<scope>`, asked again when the field set changes
(an old verdict is not kept); non-personal at ≥ 0.8 is suggested; uncertain or no model → `needs_clarification`. A
listed field whose base status is now `personal` with no confirm on its current fingerprint, or whose fingerprint (scope,
relation models, shape) changed since the confirm, is `confirmed_conflict` (per tool, scope and field) until removed or
confirmed again; a confirmed field that turns personal with an unchanged fingerprint stays `confirmed`.
*Source: ADR 0091.*
Tested by: `test/privacyFieldClassificationEngine.test.ts` › resolves the relation with fields_get on the scope model only · an unreadable scope model keeps the last relation; without one the field needs clarification · seeds the many2one fields of every model odoo.schema lists, with no chat, per reading tool · ignores odoo.schema / odoo.client registered by any plugin but the Odoo integration · one person target among several makes the field personal · the detectors veto: identity hit and C1 hit are personal, a near-miss needs clarification · M2: a field without relation info read from a person model is personal · a source whose field set changed and gets no fresh answer does not keep its old verdict · a covered field whose base status is personal is a conflict · a covered field whose fingerprint changed since the confirm is a conflict
Tested by: `test/privacyFieldClassificationRoutes.test.ts` › a field seeded from the Odoo schema lists as not_seen_yet, and can be confirmed

## Decisions and the legacy list

<a id="prv-52"></a>**PRV-52** — `POST /api/v1/admin/privacy/field-classification/:id/decision { action, fingerprint, override? }`
allows per status: `suggested`, `needs_clarification` → confirm, reject, keep_masked; `personal` → keep_masked (confirm
only with the override, [PRV-30](privacy-tools.md#prv-30)); `confirmed`, `rejected`, `kept_masked` → revert;
`confirmed_conflict` → confirm (acknowledges, no write), revert; `auto_approved` → confirm (takes ownership, no write),
revert (removes the entry; never auto-approved again); `auto_revoked` → confirm (writes the entry; while personal only
with the override), reject, keep_masked. Anything else is `409 action_not_allowed`; `override` without `confirm` is `400`; a malformed id
`400 invalid_id`. Reject and keep_masked never touch the setting. A field covered only by a legacy entry shows
`confirmed` with reason `legacy_entry` (`confirmed_conflict` when personal without a matching confirm, `auto_revoked` after
a revoked auto-approval, which has no revert), and revert answers `409 covered_by_legacy`. Every decision write is
compare-and-set over the decision and fingerprint read (`409 stale_decision`); on a lost or failed write the request
removes only an entry it added, and a revert never adds one back (fail closed).
*Source: ADR 0091; ADR 0430.*
Tested by: `test/privacyFieldClassificationRoutes.test.ts` › reject and keep_masked never touch config; revert clears them · a legacy entry confirms with legacy_entry; revert refuses (409 covered_by_legacy) · a listed field that points to a person is confirmed_conflict; confirm acknowledges without writing · revert on confirmed_conflict removes the entry
Tested by: `test/privacyFieldBulk.test.ts` › confirm takes ownership without a write · revert removes the entry and records revert · an auto-revoked field takes confirm unless it is personal now; keep_masked always · M1: the decision route answers 409 stale_decision and undoes its write when a decision landed meanwhile · re-review C1: a revert that loses to an auto-revoke never re-adds the entry (fail closed)
Tested by: `test/privacyFieldAutoApprove.test.ts` › an admin revert is final: the field is never auto-approved again

<a id="prv-53"></a>**PRV-53** — `GET …/legacy` lists legacy entries with the fields they cover. `POST …/legacy/convert { entry }`
replaces exactly that line by scoped entries for the fields seen so far, under the plugin lock; fields it covered that were
never seen, and fields whose base status is `personal` (returned as `skippedPersonal`), lose the clearance unless another
entry (e.g. `*:<field>`) still covers them; the shield's shape rules then decide, so a column of only numbers stays cleartext unless
the tool declares it PII or a detector hits (a mixed column is `unknown` and masked); one audit row holds the setting before and after; an unknown line is
`409 legacy_entry_not_found`. Every answer of the router is `Cache-Control: no-store`. Mutation audit rows of this router and of
the auto-approval pass are best effort: none without an audit log; a failed write is logged and the change stands. The
preview's audit row is fail closed: a failed write answers `500 field_classification_preview_failed` without samples.
*Source: ADR 0091.*
Tested by: `test/privacyFieldClassificationRoutes.test.ts` › lists legacy entries with the fields they cover, and converts one (audit, decisions)
Tested by: `test/privacyFieldClassificationEngine.test.ts` › lists legacy entries and replaces one by scoped entries, in place

<a id="prv-54"></a>**PRV-54** — The privacy posture carries the field-classification counts: `fields_needing_clarification`
(`needs_clarification`, `confirmed_conflict` and `auto_revoked`), `fields_suggested_open`, `fields_confirmed_conflict`,
`fields_auto_revoked` and `fields_auto_approved_new` (auto-approvals since the requesting admin's last visit of the page;
0 without a recorded visit or session). All are 0 without Postgres or when the count fails.
*Source: ADR 0091.*
Tested by: `test/runtimePrivacyPostureRoute.test.ts` › reports the open field-classification counts (#1556 follow-up) · reports zero open fields when the count fails (table not migrated) · reports auto-revoked fields (also as needing clarification) and auto-approvals since the visit · asks without a visitor when there is no session

<a id="prv-55"></a>**PRV-55** — `GET …/:id/preview` answers `{ samples, maskedSamples, samplesWithheld }`: real values (at most
10) from `privacyFieldSamples` plus the masked fallback. Real values go out only with an audit log, and each such answer
writes `privacy.field_preview` with target `privacy-field:<tool>:<scope>/<path>` and only `{ count }`. An uploaded
dataset (`query_dataset`) shows masked samples only, `samplesWithheld: "owner_scoped_dataset"`, no audit row.
`privacyFieldSamples` never returns values for `query_dataset`.
*Source: ADR 0091.*
Tested by: `test/privacyFieldClassificationRoutes.test.ts` › the preview returns real samples plus the stored masked ones, and audits the view without values · an uploaded dataset shows masked samples only — no real value, no audit row · no real values returned → no audit row
Tested by: none for "no audit log, no real value"

## Bulk accept

<a id="prv-56"></a>**PRV-56** — `GET …/bulk/preview?status=suggested&tool=&scope=&ids=` answers `{ count, limit, byReason:
{ known_non_personal, haiku }, byTool, items }`. `POST …/bulk/confirm` takes `{ ids }` (1–5,000 uuids), `{ filter: {
status?, tool?, scope? } }` or `{}` (every open suggestion); both together are `400`. It re-validates each against the live
status (exactly `suggested`), applies at most 500 in one config write (rest as `remaining`), and skips with `not_suggested`,
`person_model`, `detector_hit`, `conflict`, `no_scope`, `invalid_field`, `already_covered` or `stale`; no field to add
means `batchId: null` and no write. Each applied field gets decision `confirm` with the batch id and one audit row
([PRV-53](#prv-53)); a field whose decision write loses is `stale` and gets no entry (the entries are written after the commit,
[PRV-10](privacy-receipts.md#prv-10)), so when all lose the answer has a `batchId` and no `applied`. The installed registry shows an entry only once its file holds it, so a failed config write leaves no clearance in memory beside the withdrawn batch. The batch is a `privacy_field_bulk_batches` row. `GET …/bulk/latest` names the newest batch. `POST …/bulk/:batchId/undo`
undoes only the latest open batch (`409 not_latest_batch` / `already_undone`, `404 not_found`), removes only entries the
batch still owns (skips `not_present`, `not_owned`, `stale`) and records `revert` with the batch id.
*Source: ADR 0091.*
Tested by: `test/privacyFieldBulk.test.ts` › preview lists exactly the open suggestions with reason and tool breakdown · a filter (or nothing) takes every open suggestion of the selection; ids and filter together are refused · confirm re-validates every id, writes config once, audits per field with the admin and records a batch · caps a call at 500 fields and reports the rest as remaining · undo removes exactly the entries the latest batch still owns · M1: bulk confirm skips a field decided meanwhile as stale and rolls its entry back
Tested by: `test/installedRegistry.test.ts` › a config update whose file write fails keeps the stored config and leaves a later update intact

## Auto-approval

<a id="prv-57"></a>**PRV-57** — Beyond [PRV-10](privacy-receipts.md#prv-10): basis (b) needs resolved targets for a
`many2one` field, and on an Odoo model scope a schema read once (`relation_info_known`, else `no_relation_info`). A person
scope (`isPersonScope`) is a person model, any `hr.*`, `res.partner*` or `res.users*` model, and a `*.report` model naming
`employee`, `leave`, `attendance`, `payslip`, `applicant` or `expense`; from it only targets in `hr.department`, `hr.job`,
`res.company`, `hr.work.location`, `res.country`, `res.country.state`, `res.currency` are approved. The entry is always
`configEntryOf`, never a wildcard. Inside the plugin lock the pass re-reads each decision and skips one that changed; a
decision row that cannot be written takes its entry out again (a failed rollback is logged and the entry stays); one failing field never stops the pass; `decided_at` is
the time of the write. Re-vet: an identity hit, C1 hit or near-miss revokes at any sample size; a clean re-vet under 10
values or a C1 outage is inconclusive and keeps a stored clean vet of at least 10 (else basis (b) fails). A field that is
no longer eligible for any reason, or whose fingerprint changed without a fresh clean vet for (b), loses exactly its entry
(`auto_revoke`; status `auto_revoked`, or `confirmed_conflict` when personal and a legacy entry still clears it;
best-effort audit `privacy.field_auto_revoke`, with `legacyStillCovers` when such an entry clears it in the config the
pass wrote; if the `auto_revoke` decision write fails or loses, the entry stays removed, the stored decision and status
stay, and no revoke audit row is written).
`POST …/recompute?dryRun=1` writes nothing and reports eligible fields by basis, tool and source plus
`wouldRevoke` from the stored vets (never `no_fresh_vet`). Progress log lines carry counts only; a failure logs its error
message.
*Source: ADR 0091.*
Tested by: `test/privacyFieldAutoApprove.test.ts` › H2: a many2one field without resolved targets is never approved on the source verdict · P4: basis (b) on an Odoo model scope needs its schema read; datasets keep the source verdict · P3: the person-scope allow-list covers hr.*, res.partner*, res.users* and HR reports · M1: a decision made before the pass takes the lock is re-read there and never overwritten · M1: a decision made after the lock check wins the compare-and-set; the entry is rolled back · L2: one failing field neither stops the pass nor leaves its entry without a decision row · L4: an auto-approval is decided at the time of the write, not at the start of the pass · P1: an auto-approval survives a small clean re-vet and a C1 outage; a hit at any size revokes · P1: without a full stored clean vet an inconclusive re-vet fails basis (b) · M2: a threshold raised above the approval revokes it (not only the safeguards do) · L3: a revoked field a legacy entry still clears says so in the audit row and the status reasons · minor: the dry run does not count no_fresh_vet (it vets nothing) as a revoke
Tested by: `test/privacyFieldBulk.test.ts` › reports what would be auto-approved, without running or writing anything
