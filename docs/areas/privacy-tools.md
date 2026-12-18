# Privacy — rules (tool errors, automatic memory, CRM note text, plugin-declared columns)

<!-- Part 7 of the privacy spec; see privacy.md for the parts and the "Tested by" form. -->

**Code:** `…/harness-agent-runtime/src/{toolErrorRedaction,autoMemoryGate,turnRecordWriter}.ts`, `…/plugin-api/src/toolErrorNotice.ts`,
`…/harness-plugin-privacy-shield/src/toolErrorRedact.ts`, `kernel/src/privacy/fieldClassification/{declared,declaredRoutes}.ts`,
`kernel/src/routes/adminAgents.ts`; CRM notes in `byte5ai/idaria-integration-odoo`
**Decisions:** [ADR-0428](../adr/0428-automatic-memory-is-a-per-agent-switch-read-live-before-every-write.md) automatic memory switch

## Tool errors

<a id="prv-27"></a>**PRV-27** — One helper (`toolErrorRedaction.ts`) handles every tool error at every seam (agent runtime
loops, `LocalHelper`, `ToolDispatchService`), by provenance, never by the text's shape. A thrown message is never
forwarded: the model gets `Error: tool \`<name>\` failed with <ErrorClass> (code <code>) [ref <ref>]` (plain-token class
and code only), plus that the outcome is unknown and a changing call must not be repeated; the full error goes to the log
under the ref (the turn's correlation id); this holds for a bypassed tool too. A thrown `ToolRefusalError` (recognised by
`name`) becomes `Error: tool \`<name>\` refused the call: <message>` (one line, control characters stripped, at most 600
characters; a message with line breaks is withheld) and takes the returned-error policy; a kernel `ctx.http` block the
tool did not catch is shown readable as "was stopped by idaria" with the outcome-unknown tail. Returned `Error:` text goes through the provider's `redactToolErrorText` (irreversible `[masked:<type>]`,
prefix kept: C0 identity types, the administrator's terms and C1; dates and amounts stay; independent of `mask_user_prompt`;
never extends the turn's map; `withheld` when a span survives or detection fails); it is withheld whole when
exception-shaped (record echo, stack trace, driver detail line), longer than 4,096 characters, or when the provider cannot
redact (pre-1.20.0 contract, throws, `withheld`, malformed). Control-flow text is trusted only by provenance: the MCP
connect prompt passes byte-identical only when minted in the same dispatch; the MCP input sentinel has its own mint; a
kernel refusal is keyed on a per-dispatch box; anything else prompt-shaped is interned. At each seam the guard runs after
the administrator bypass and before interning, and before an exemption (an exempt tool's error gets no pass). Wrappers that
catch an exception return the same notice through `toolErrorFromException`. Both loops set `is_error` from the `Error:`
prefix (`TOOL_ERROR_PREFIX`; the helper loop also on a failed postcondition); a policy refusal (audience floor,
dispatch deadline, replay miss) is such a result, not an exception. Every handled error writes a PII-free
`toolErrors` entry in the privacy evidence; a failing write never fails the dispatch. With no privacy provider a thrown message flows
raw. The subscription-CLI loopback dispatch runs under the CLI turn's handle, and the MCP-to-graph ingest
stores no failed or control-flow result. Accepted: the model explains thrown errors vaguer; long or
record-shaped hints are withheld; without a provider the raw behaviour remains; without C1 a name in prose
survives redaction; a bypassed tool's returned error and the routine template capture
(`captureRawToolResult`) read the raw result; a successful result whose data begins with `Error:` is
treated as an error.
*Source: ADR 0078.*
Tested by: `test/agentRuntime/exemptToolErrorRedaction.test.ts` › redacts a returned `Error:` text of an exempt tool · withholds a thrown message of an exempt tool · control — the normal result of an exempt tool still passes raw
Tested by: `test/agentRuntime/toolErrorRedaction.test.ts` › never contains the message, keeps the prefix, class name, code and ref · withholds under a privacy handle, logs the full error, records the entry · uses the turn id as the ref inside a turn · drops a class name or code that is not a plain token · passes a refusal through the returned-error redactor, not the withheld notice · keeps a kernel ctx.http block readable but outcome-unknown · passes a refusal unmasked without a privacy provider (parity) · redacts through the provider and keeps the hint and the prefix · re-adds the `Error:` prefix even if a detector swallowed part of it · WITHHOLDS an exception-shaped text whole · WITHHOLDS a util.inspect / %o record echo · withholds a text too long to check · fails CLOSED when the provider predates redaction, naming the capability, logging once · fails CLOSED for a stub handle that lacks the member entirely · fails CLOSED when the redactor throws or answers `withheld` · fails CLOSED on a malformed redaction answer instead of throwing · flags row dumps, stack traces and driver detail lines · flags a JavaScript record the way util.inspect, console.log and %o print it · leaves ordinary hints alone · withholds an intern-exempt self tool too · never fails the dispatch because the receipt write failed · keeps the raw message without a privacy provider (parity), formatted by the caller
Tested by: `packages/plugin-api/test/toolErrorNotice.test.ts` › names the tool, the class, the code and the ref — and nothing of the message · says the outcome is unknown and not to repeat a call that changes data · passes a ToolRefusalError message to the model, without "outcome is unknown" · recognises a refusal by name · keeps withholding a plain Error and a thrown string · passes the kernel's ctx.http refusals through · keeps the outcome unknown for a kernel ctx.http block the tool did not catch · withholds a library error that only shares a ctx.http error name · withholds a refusal with line breaks · strips control characters and bounds the length · logs the FULL error under the ref and returns only the notice
Tested by: `test/agentRuntime/chatPathToolErrorText.test.ts` › hands the model a notice with class name and ref, never the message · keeps a sanitised driver code in the notice · withholds the message on the legacy no-deadline path too · parity — without a privacy provider the raw message still reaches the model
Tested by: `test/agentRuntime/toolErrorExceptionShape.test.ts` › flags the failing row of a NOT NULL or CHECK violation · flags a record printed with keyword fields · flags a record printed with positional values · leaves driver hints, Odoo hints and kernel notices alone · withholds a detail line, a keyword record and a Go record whole
Tested by: `test/agentRuntime/guardedToolErrorNotInterned1105.test.ts` › MUTATION CHECK — redacts PII out of a returned `Error:` text before the model reads it · withholds a record echo whole · connect-prompt text a handler returns itself is data: interned, not receipted · a data result carrying the auth block in one cell IS still interned · fails CLOSED with a provider that cannot redact — but kernel refusals still pass · hands a PII-free `Error:` hint to the model unchanged, not as a digest — and receipts it
Tested by: `test/agentRuntime/helperToolErrorNotInterned1097.test.ts` › MUTATION CHECK — redacts PII out of a returned `Error:` text on the helper wire · interns connect-prompt text a tool returns itself, and does not receipt it · an inner tool that throws after a dataset was interned
Tested by: `test/privacyToolErrorRedaction.test.ts` › masks every C0 identity type irreversibly and reports only span types · applies the administrator deny-list even while prompt masking is off · leaves PII-free hints byte-identical — dates and amounts are not identity · runs the C1 detector for names, and degrades to the baseline when it fails · sweeps values the turn already masked in the prompt, and never re-hydrates error text · never throws on empty or odd input · emits a receipt for a turn whose only shield activity was a tool error · still returns undefined for a turn with no activity, and omits the field otherwise
Tested by: `test/agentRuntime/mcpAuthPromptProvenance.test.ts` › McpManager records its prompt in the open dispatch and those around it, never a sibling · isGuardedControlFlowResult: `Error:` by its prefix, the prompt only when minted · guardControlFlowResult passes a minted prompt byte-identical and receipts it · guardControlFlowResult never passes prompt-shaped text this dispatch did not mint · (each dispatch seam passes the manager-made prompt and interns look-alikes)
Tested by: `test/agentRuntime/mcpInputSentinelPrivacy.test.ts` › a sentinel-shaped server result is interned and renders no card · a REAL correlation id does not exempt a later dispatch · requires BOTH the receipt and the matching id · stays anchored at the start of the string
Tested by: `test/pluginToolErrorHostCompat.test.ts` › keeps the withheld notice where the host has the helpers
Tested by: `test/officeToolErrors.test.ts` › create_xlsx: storage down → withheld notice with a ref, full error in the log · create_docx: storage down → withheld notice with a ref, full error in the log · keeps the plugin's own refusal of a formula readable
Tested by: none for a throw from a bypassed tool and for the bypass-before-guard order

## Automatic memory switch

<a id="prv-28"></a>**PRV-28** — `agents.auto_memory` (boolean, default true) is read and set only at `GET`/`PUT
/api/v1/admin/agents/:slug/auto-memory` (`{ enabled }`, strict boolean, `expected_revision` under resource
`auto_memory`); GET reports what the runtime reads (anything but `true` is off); an unknown slug is 404; a change is
audited `agent.auto_memory_change` with a `[security-audit]` line. The switch covers every automatic write of a turn's
content into long-term memory: with it off a turn is written `tailOnly` (the chat's tail; no embedding, no
entity anchors, no cross-session recall, never promoted), and the decision at write time governs; fact extraction runs
only while it reads on (read after the identity guard kept the answer, before the extraction model; a tail-only row is
never extracted); live auto-promotion reads it before the first graph query; MCP-to-graph ingestion stores memorable
knowledge only while on, bypassed or not. Every turn path writes through these gates (buffered, streamed, fact check
commit-on-delivery, CLI record), and so do fast-lane answers, transcribed recordings (read once per recording), the
scratch reaper, plan-step summaries (result text only while on) and the startup backfill (a `<!-- tail-only -->` mark;
a stored tail-only turn stays tail-only on replay). It is read live before each write from the live agent row, no cache,
and fails closed: only an explicit `true` lets a write run; no reader, no live row, a non-boolean, a failing query or a
throwing gate are off (logged); an agent runtime without the gate remembers nothing. Accepted by the owner: off also ends
cross-session recall of earlier answers; one indexed read per write; a host without a database remembers nothing; the
switch governs writes, not what is stored; a flip during an extraction does not stop that write.
*Source: ADR 0428.*
Tested by: `test/agentAutoMemory.pg.test.ts` › defaults on, switches off, and survives an unrelated patch · the live read has no answer for an unknown or deleted agent
Tested by: `test/adminAgentsRouter.test.ts` › ADR-0428: the automatic memory switch reads as the runtime does and writes the column · the other config writes carry the same check
Tested by: `test/autoMemoryGate.test.ts` › off: the extractor is never called — the turn row is still written, tail-only · a tail-only row carries the flag and no entity anchors · on: unchanged — the extractor runs over the written turn · a row written tail-only is not extracted, even if the switch is on by then · an unreadable switch skips the extraction · asRemembered (fast lane rows): off or unwired → tail-only, on → unchanged · asks the reader for this agent, on every call (no caching) · the closed default lets nothing through · settledGate: absent, rejecting, throwing or non-true gates read as off · no gate wired: fail closed
Tested by: `test/agentRuntime/autoMemorySwitch.test.ts` › <path>: off → no fact extraction, no auto-promotion · <path>: on → unchanged · without a switch wired the agent runtime remembers nothing (fail closed)
Tested by: `test/agentRuntime/mcpKgIngestPrivacyClamp.test.ts` › ADR-0428 — with the agent's automatic memory off nothing is stored, bypassed or not
Tested by: `test/transcribeRecordingTool.test.ts` › ADR-0428 — transcript turns are knowledge only while the agent's switch reads on
Tested by: `test/agentAutoMemoryGateExtras.test.ts` › true only for an explicit true · calls the reader on the store · resolves the store at every read · an empty slug is off without a read
Tested by: `test/planStepAutoMemory2611.test.ts` › off: the step keeps the tool name and status, no result text · on: unchanged, the step keeps the summary with result text
Tested by: `test/graphBackfill.test.ts` › the transcript carries the mark only on the tail-only turns · a replay of an unmarked transcript keeps a stored tail-only turn tail-only
Tested by: none for the `agent.auto_memory_change` audit row and log line

## CRM note text

<a id="prv-29"></a>**PRV-29** — Exactly one field may be cleared for CRM note text, and only by the administrator: `body` of
`mail.message` read through the CRM toolkit's read tool; listing another field that can hold a person needs its own
record. The plugin pins the read to `crm.lead` and to internal log notes (`mail.mt_note`, `message_type = 'comment'`) on
every call and drops other rows; it reads only over the second CRM connection, for an agent holding the CRM grant, with
`search`, `search_read`, `search_count`, `fields_get`, a plain conjunction pinning `model` and `res_id`, filters and
order only on `id`, `date`, `model`, `res_id`, `message_type`, eight fields (`id`, `date`, `body`, `subtype_id`,
`message_type`, `author_id`, `model`, `res_id`), `author_id` declared personal, no entity references. The plugin does not
declare `body` in `piiFields` and ships no entry; the administrator's one scoped entry (`<read tool>:mail.message/body`) in
`non_personal_fields` releases it, never a legacy entry. Without it `body` stays masked. `mail.message` is a person model,
so the field is `personal`: never suggested or auto-approved or taken over; release is `confirm` with `override: true`
([PRV-30](#prv-30)), basis `admin_override`, audit `privacy.field_override`. The field must be listed first (a read
while still masked, then a classification run). One C0 identity hit in any note masks the whole column of that result.
Removing the entry (revert, or deleting the line) masks `body` from the next turn; what was read stays. Up to 25 rows
reach the model with their cleared values. Every turn where it applied lists it in `operatorClearedFields`. "The model" is
every model of the turn (fallback, memory extraction, fact check). Accepted by the owner for byte5's instance: note texts
with names and circumstances reach those models; the technical user's Odoo rights are the bound, not the asking
person's (who needs no Odoo account), so whoever may talk to the agent reads through it the notes of every lead or
opportunity the technical user may read, and who may talk to the agent is part of the access decision; summaries are
the model's prose; note text can carry prompt injection
(bounded by preview-and-confirm writes); one contact detail masks all notes of a read; correspondence is not readable;
the off switch does not reach back.
*Source: ADR 0429 (rules 2, 3).*
Tested by: `test/privacyDeclaredPiiFields.test.ts` › a declared column stays masked even where the administrator cleared it
Tested by: `test/privacyNonPersonalFields1556.test.ts` › scopeOf: Odoo input model, envelope model, dataset id, else - · a model-scoped entry clears the field only for rows of that model · a generic tool cannot borrow a confirmed scope through its input model · without the setting nothing changes · without a rule a many2one label stays masked (deny-by-default) · legacy tool:field and *:field still clear every model · another tool, or a value the identity detector flags, keeps the field masked · a detector hit is no label: not reported as cleared, not cleared by a later filter · reads the setting, shows the label to the model and records it on the receipt · the receipt names the scope of a cleared field
Tested by: `test/privacyFieldClassificationEngine.test.ts` › lists the person models generously and keeps tags out of them · M2: a field without relation info read from a person model is personal · a covered field whose fingerprint changed since the confirm is a conflict
Tested by: `test/privacyFieldAutoApprove.test.ts` › M4: from a person scope only allow-listed targets are auto-approved
Tested by: `test/privacyFieldClassificationRoutes.test.ts` › a personal field can only be kept masked without an override · triggers a recompute · a listed field that points to a person is confirmed_conflict; confirm acknowledges without writing · confirm appends exactly the scoped entry and writes an audit row with the actor; revert removes it
Tested by: `test/privacyPluginDeclaredNonPersonal.test.ts` › a confirm on a personal field needs override: true; with it the field is released and audited · applies the open declared fields as one batch, skips personal ones, and the shield then reads them
Tested by: none in this repo for the plugin's read bounds (`byte5ai/idaria-integration-odoo`), the 25-row bound, the listed-first filter and the technical user's rights as the bound

## Plugin-declared non-personal columns

<a id="prv-30"></a>**PRV-30** — `ToolRegistrationOptions.nonPersonalFields` names result columns a plugin proposes as
non-personal; entries with `[ ] , ; : /`, control or format characters, over 200 characters, past the first 200, or also
in the tool's `piiFields` do not count; the kernel copies and freezes the list at registration; only plugin tools
declare. It is a proposal, never an effect: the shield never reads it and a declared column stays masked until the
administrator acts; the page shows `declaredBy` (reason `plugin_declared`). `GET
/api/v1/admin/privacy/field-classification/declared` lists declaring plugins with `openFields`, `needsOverride`,
`needsReview`, `notSeenYet` (names and counts only). `POST …/declared/:pluginId/accept { ids }` (1–5,000 uuids; at most
500 applied per call) takes over exactly the listed fields the plugin still declares whose status is still `suggested` or
`needs_clarification` (scope `-` included) as one bulk batch (basis `plugin_declared`, one audit row per field naming the
plugin, undoable while latest); it skips `personal`, `detector_hit`, `already_covered`, `admin_decided`, `auto_revoked`,
`not_declared` and `invalid_field`; undoing records `revert`. A confirm with `override: true` releases a `personal`
field (or a revoked auto-approval now personal); without it the confirm is `409 action_not_allowed` with `overridable:
true`; the flag on another field is `409 override_not_applicable`; audit `privacy.field_override` lists the overridden
reason codes. The override never beats the C0 booster or `piiFields`. A plugin update changes the proposal, not the
approval: a column no longer declared shows `confirmed_conflict` with `declaration_withdrawn` until acknowledged or
reverted (a live overlay, not in the badge); `decision_basis` is stored per field. Auto-approval ignores declarations.
Accepted by the owner: a take-over trusts column names; the override clears a personal field, explicitly and audited; a
take-over applies fields the name detector could not vet. Only a registered (active) plugin's tool declares: an
inactive plugin says nothing about its columns (no `plugin_declared`, no `declaration_withdrawn`).
*Source: ADR 0430.*
Tested by: `test/privacyPluginDeclaredNonPersonal.test.ts` › reads only plain column names, at most the limit, and never a column the tool lists as PII · ctx.tools.register and registerHandler carry nonPersonalFields to the registry, under the plugin · a kernel tool (no plugin) and a deactivated plugin declare nothing · the declaration alone changes nothing: the setting stays empty and the shield masks · applies the open declared fields as one batch, skips personal ones, and the shield then reads them · skips a name near-miss and a field an admin reverted; the page lists the near-miss for review · applies only the fields the admin saw, and nothing the plugin declares after · leaves an admin's reject standing and takes nothing of another plugin · a confirm on a personal field needs override: true; with it the field is released and audited · a revoked auto-approval that is personal now takes the override too, and is listed for it · refuses override on a field that is not rated personal, and with another action · flags the approval for review instead of keeping or dropping it silently · flags it also when the new version declares nothing at all · a newly declared column shows up as a new proposal
Tested by: `test/privacyFieldClassificationRoutes.test.ts` › a personal field can only be kept masked without an override
Tested by: none for `already_covered`, `auto_revoked`, the overlay outside the badge and auto-approval ignoring declarations

<a id="prv-64"></a>**PRV-64** — A withheld tool error's `ref` is the turn's correlation id inside a turn, else the
dispatcher caller's request id when sent, else `err_` plus 12 hex digits; the full error (message, stack, cause) is logged
once at error level under it and nowhere else. A privacy provider without `redactToolErrorText` makes every returned
`Error:` text withheld and logs `does not implement redactToolErrorText` once per process; the public MCP gate answers
`withheld` and its nested handle gives a domain tool's helper the same answer. The kernel's `ctx.http` refusals
(`HttpForbiddenError`, `HttpBlockedAddressError`, `HttpRateLimitError`) count as refusals only by name and the message
shape idaria writes (`plugin '<id>' is not permitted to reach…` / `exceeded its…`). A `ToolRefusalError` notice carries no
outcome-unknown clause and sets no outcome-unknown marker. `isGuardedControlFlowResult` is anchored (the `Error:` prefix,
or a whole result equal to a connect prompt minted in that dispatch), never a substring; the shape classifier has no
control-flow exemption.
*Source: ADR 0078.*
Tested by: `test/agentRuntime/toolErrorRedaction.test.ts` › never contains the message, keeps the prefix, class name, code and ref · uses the turn id as the ref inside a turn · fails CLOSED when the provider predates redaction, naming the capability, logging once · keeps a kernel ctx.http block readable but outcome-unknown · passes a refusal through the returned-error redactor, not the withheld notice (#1343)
Tested by: none for the request-id ref and the anchored predicate
