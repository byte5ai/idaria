# 0429 — A CRM write names the person or a neutral phrase, never a principal; note texts of opportunities reach the model only on one scoped operator entry

## Status

Proposed

- **Date:** 2026-12-08
- **Deciders:** Owner (byte5), decision of 2026-12-08: note texts may reach the model. The
  caller line (after end-to-end finding B2) and the narrowing of the read to internal log
  notes ("as narrow as possible") were decided by the idaria orchestrator on the owner's
  mandate (2026-12-08).
- **Supersedes:** [ADR-0421](0421-crm-writes-go-through-a-preview-draft-bound-to-the-asking-person.md)
  **in part**: the caller line without a name (rule 1, "the display name the channel
  stated, else the principal"). Every other rule of ADR-0421 stays as written.
- **Applies:** [ADR-0091](0091-non-personal-fields-scoped-entries-and-classification.md) to
  one field, with a stated residual risk (rule 2).

## Context and Problem Statement

The end-to-end test of the sales team (ADR-0421, `idaria-integration-odoo` 0.9.0 on the
local test instance) left two questions that the records do not answer.

**The caller line.** ADR-0421 rule 1 has every write name the person it was made for:
"recorded for …, the display name the channel stated, else the principal". In the web chat
the kernel states no name: a turn of a web account has no channel user, so
`NativeToolCallContext.callerUserRef` is absent and only `callerPrincipalId` is there
(`user:<account id>`). The preview, the log note of a created opportunity and the last line
of a note then read "recorded for user:dadee598-…". The note is stored in Odoo and read by
the sales staff.

**Reading notes.** The agent could add a note and not read one. The plugin now reads
`mail.message` in its CRM scope, pinned to opportunities. The privacy shield masks the text
(`body`) twice over: it is free text
([ADR-0094](0094-privacy-shield-data-plane-boundary.md)), and `mail.message` is a person
model in the kernel's catalogue, so the field classification calls it `personal`, never
suggests it and refuses a confirm on its page
([ADR-0091](0091-non-personal-fields-scoped-entries-and-classification.md)). The person can
have notes rendered word for word. The model sees `[masked]` and cannot say what a note is
about, pick the relevant one or summarise ten of them, which is what the CRM agent is for.

What does the caller line say when the channel states no name, and may note texts reach the
model, and if so how narrowly?

## Decision Drivers

- What an agent writes into a business system must be readable by the people who work
  there. An account id of idaria means nothing to a sales person in Odoo.
- A principal is an identifier of a person. It belongs in idaria's key and log, not in a
  record of another system that every CRM user can read.
- A write must stay attributable to the person it was made for (ADR-0421).
- No name is guessed. Only a fact the kernel stated to the tool call is written.
- The owner wants the CRM agent to work with the content of notes.
- Sending free text of a person model to a model weakens the shield. It must be explicit,
  as narrow as the mechanism allows, decided by the operator of the instance, visible and
  reversible (ADR-0091).
- No kernel change is a precondition (ADR-0421).

## Considered Options

The caller line without a name:

- **R1 — The principal** (ADR-0421 as written)
- **R2 — A neutral phrase that names the channel; the principal stays in the log**
- **R3 — No write without a name**
- **R4 — The plugin looks the name up itself**

Note texts:

- **N1 — Keep `body` masked;** the person reads notes rendered, the model does not
- **N2 — The plugin does not declare `body`; the operator clears exactly one scoped field**
- **N3 — A privacy bypass for the CRM read tool**
  ([ADR-0092](0092-privacy-postures-bypass-and-org-clamp.md), mode `per_tool`)
- **N4 — The plugin declares `body` as not personal**

Which messages of an opportunity the read covers:

- **M1 — The whole chatter:** log notes, messages to followers, filed e-mail
- **M2 — Internal log notes only**

## Decision Outcome

Chosen: **R2**, and **N2** with **M2** (owner decision on N2, 2026-12-08). The rules bind
`idaria-integration-odoo` and every plugin that offers its CRM tools to an agent.

### 1. The caller line: a name or a neutral phrase

This replaces "else the principal" in ADR-0421 rule 1. It covers every place the line
appears: the preview, the log note posted with a created opportunity, the last line of a
note, and the answer after the write.

- **With a name.** The line names `callerUserRef.displayName` of the tool call, as the
  kernel stated it for the turn. Today Teams states one. The plugin folds it to one line
  (control and format characters and runs of white space become one space) and cuts it at
  120 characters, because it is text of a channel that ends up in Odoo.
- **Without a name.** The line carries a fixed phrase that names the channel and no person:
  "eine Person im Web-Chat von idaria" for the web chat (`http`), "eine Person in Microsoft
  Teams" for a Teams turn without a name, "eine Person über idaria" for every other channel
  and for a call without a channel type. The wording is a constant of the plugin, German
  like its other fixed texts ("erfasst für").
- **Never a principal.** No principal, account id, channel user id or other raw identifier
  of the caller is written to Odoo or shown in a preview or an answer, in any channel. The
  same holds for an empty or white-space-only name: it counts as no name.
- **Where the principal stays.** The draft key (ADR-0421 rule 2) and the plugin's log line
  per executed, refused and expired write (ADR-0421 rule 6: agent, principal, operation,
  record id, host). A write made under a neutral phrase is attributed by joining the Odoo
  record id with that log line.
- **No lookup.** The plugin does not resolve a name from the principal: not from the
  directory, not from Odoo, not from an earlier turn. A name appears when the kernel states
  it, and only then.
- **Unchanged:** a turn without a caller principal still gets no draft (ADR-0421 rule 2).
  The neutral phrase stands for a missing name, never for a missing person.
- **Follow-up in the kernel:** state the account's display name for a web-chat turn, in
  `callerUserRef` or a field of the same standing. The plugin then names the person in the
  web chat without a change; until then the web chat writes the phrase.

The contract comment on `callerUserRef.displayName` in `plugin-api` advises to "fall back
to the id" when the name is absent. That fits a key or a view inside idaria. It does not fit
text stored in another system, and this record decides that case for CRM writes.

### 2. Texts of internal log notes on opportunities may reach the model, on one scoped operator entry

- **What is cleared.** One field: `body` of `mail.message`, read through the CRM toolkit's
  read tool. Nothing else changes its classification.
- **Internal log notes only (M2).** The read of `mail.message` covers one kind of message:
  subtype `mail.mt_note` with `message_type = 'comment'`, the kind the agent itself writes
  (ADR-0421 rule 1, W2). Messages to followers (`mail.mt_comment`), e-mail filed on the
  opportunity and Odoo's automatic entries are not readable: not their text, not their
  author, not for the person either. The plugin enforces this on every call, whatever
  domain the model wrote; it is not a request in the tool description. Reading another
  kind of message needs a record of its own.
- **How.** Two parts, and both are needed.
  - The plugin does **not** declare `body` in the tool's `piiFields`. A declared field is
    masked whatever an operator entry says (ADR-0091), so a declaration would take the
    decision away from the operator.
  - The operator adds one **scoped** entry to `non_personal_fields` of the privacy guard:
    source = the name the read tool is registered under, scope = `mail.message`, field =
    `body`. Working form while the sales team is being set up:
    `odoo_crm_execute:mail.message/body`. The exact spelling is the one the plugin's
    `INTEGRATION.md` names for its release.
- **Default: masked.** Without the entry nothing changes: the shield masks `body` as free
  text, and the person can still have notes rendered. Installing or updating the plugin
  sends no note text to a model.
- **Only the scoped entry.** A legacy entry (`body`, `*:body`, `odoo_crm_execute:body`)
  would clear a field of that name in other models or tools. It is not used for this, and
  the plugin's documentation names the scoped form only.
- **Entered in the setting, not on the page.** The kernel's catalogue lists `mail.message`
  as a person model, so the classification shows the field as `personal`: it is never
  suggested, never auto-approved, and a confirm on the page is refused (409). The operator
  writes the entry into the setting, and the page then shows the field as a conflict
  (`confirmed_conflict`: cleared by the setting against the catalogue). That is deliberate:
  the catalogue's verdict is right (a message is about people), and this entry is an
  operator's override for one use, not a correction of the catalogue. The catalogue and
  the page stay as they are; the automatic classification revokes only its own approvals
  and leaves the entry alone.
- **What bounds the read** (plugin, `mail.message` in the CRM scope):
  - only over the second connection of ADR-0421 rule 6, with the technical user's Odoo
    rights, and only for an agent that holds the CRM grant (ADR-0393);
  - only `search`, `search_read`, `search_count` and `fields_get`; no `read`, no
    `read_group`, no dotted paths;
  - every domain is a plain conjunction that pins `model = 'crm.lead'` and `res_id` to one
    id or a list of ids; rows of another model are dropped;
  - only internal log notes, as stated above;
  - eight fields: `id`, `date`, `body`, `subtype_id`, `message_type`, `author_id`, `model`,
    `res_id`;
  - `author_id` stays declared as personal and is masked whatever the operator lists; no
    entity references are emitted for these rows.
- **What still masks a cleared `body`** (privacy guard): the identity detector runs over
  every note text of a result. One hit (e-mail address, phone number, IBAN, postal address,
  id number) in any of them masks the whole `body` column of that result. The detector
  finds no names.
- **Off switch.** Removing the entry masks `body` again from the next turn. No release and
  no restart of the plugin is needed.
- **Trace.** The receipt of every turn in which the rule applied lists it
  (`operatorClearedFields`: tool and field, never a value). Saving the entry is recorded in
  the admin audit log as a configuration change of the privacy guard
  (`plugin.config_change`); that row states that a setting changed, not the entry.
- **This is the operator's decision per instance.** On byte5's instance the owner made it.
  Another instance that installs the plugin decides for itself: the plugin ships no entry
  and writes none.

### 3. Why the operator, and what issue #2588 changes

Plugins cannot declare a column as not personal today: `ToolRegistrationOptions` knows
`piiFields` only, and a declaration only adds masking. Finding B4 of the same test (the
structural columns of the write results, such as `status`, `operation` or a refusal code,
are masked) is open as
[byte5ai/idaria#2588](https://github.com/byte5ai/idaria/issues/2588).

- Until #2588 is decided, the operator's `non_personal_fields` is the only way to clear a
  field, for B4's columns and for `body` alike.
- A plugin-side declaration, when it exists, is meant for structural columns: values the
  plugin itself wrote and knows. `body` is not one. Whether what people wrote into notes
  may reach a model is a fact about the operator's data and stays the operator's entry
  (N4 is rejected, not postponed).

### Consequences

- 🟢 **Good:** A note in Odoo ends with "erfasst für Dana Okafor" or "erfasst für eine
  Person im Web-Chat von idaria". A reader in Odoo is never shown an id they cannot use.
- 🟢 **Good:** No identifier of an idaria account or a channel user is stored in the CRM.
- 🟢 **Good:** The CRM agent can say what the notes of an opportunity contain and summarise
  them, which closes the gap between "add a note" and "work with notes".
- 🟢 **Good:** The clearing is one line in one setting, scoped to one tool, one model and
  one field, shown in the receipt of every turn that used it and undone by deleting the
  line.
- 🔴 **Bad:** In the web chat, Odoo alone no longer tells who a write was made for. The
  answer needs the plugin's log, and it is only as old as the log is kept. This ends with
  the kernel follow-up of rule 1.
- 🔴 **Bad:** One note with a phone number or an e-mail address masks the note texts of the
  whole result. The agent then cannot summarise the other notes of that read either, and
  cannot see why.
- 🔴 **Bad:** The agent does not see the correspondence of an opportunity. What a customer
  wrote in an e-mail is known to it only where somebody put it into a note.
- 🔴 **Bad:** The entry is typed by hand, past the suggestion page. It gets no audit row
  that names the field (the page writes one, a configuration change does not), a typing
  error clears nothing or, as a legacy entry, too much, and the page lists the field as a
  conflict for as long as the entry stands.
- 🔴 **Accepted residual risk — personal data in note texts reaches the model.** With the
  entry, everything people wrote into the internal log notes of an opportunity goes to the
  model in clear text unless the identity detector hits: names of contacts and colleagues,
  what a contact said, circumstances of a person, and contact data in a form the detector
  misses. A note the agent wrote ends with the caller line of rule 1, so the display name
  of the person it was recorded for is part of that text. The model provider of the agent
  receives all of it. Bounds: only internal log notes, no e-mail and no message to
  followers; only opportunities the technical user may read, addressed by id; only one
  agent; only after the operator's entry; the detector bound above; the entry can be
  removed at any time. The owner accepted this for byte5's instance on 2026-12-08.
- 🔴 **Accepted residual risk — a summary is the model's own text.** Once the model has
  read a note, what it writes about it is prose, not a rendered value. It reaches the
  person and everybody else in that conversation, the conversation history, and in a team
  the lead's model, after the lead's shield ran its free-text detectors over it
  ([ADR-0387](0387-a-team-assignment-lets-the-lead-ask-its-members-with-their-own-rights.md)
  item 5; without a name detector a name passes). The agent's instructions tell it to
  repeat contact data from notes only when the question needs it. That is a request to a
  model, not a bound.
- 🔴 **Accepted residual risk — memory.** ADR-0421 rule 8 lets agent memory hold references
  at most. The kernel's memory extractor is not bound by an agent's instructions and kept
  note content in the test (finding B6). With note texts readable it has more to keep. A
  consulted member writes nothing to its memory (ADR-0018); a direct chat with the CRM
  agent does. Open as a kernel follow-up; this record does not close it.
- ⚪ **Neutral:** Follow-ups: the display name for web-chat turns (kernel, rule 1); #2588
  for structural columns (kernel, rule 3); the memory extractor and rule 8 of ADR-0421
  (kernel, finding B6).
- ⚪ **Neutral:** No code change in this repository and no migration. The implementation is
  in `byte5ai/idaria-integration-odoo` (0.9.0).

## Pros and Cons of the Options

### R1 — The principal

- 🟢 Unambiguous, and Odoo alone attributes the write.
- 🔴 Unreadable for the people who read the note; stores an identifier of a person from
  another system in the CRM, for every CRM user to see.

### R2 — A neutral phrase that names the channel

- 🟢 Readable, says truthfully what is known (the channel), stores no identifier.
- 🔴 Attribution of such a write needs the plugin's log until the kernel states the name.

### R3 — No write without a name

- 🟢 Every write in Odoo names a person.
- 🔴 Nobody could write from the web chat until a kernel change lands, and ADR-0421 made no
  kernel change a precondition. The draft is bound to the person by the principal either
  way; the name is a label, not the binding.

### R4 — The plugin looks the name up itself

- 🟢 A name in every channel without a kernel change.
- 🔴 The plugin holds no service that maps a principal to a person's name, and a match by
  another route (an e-mail address, an Odoo user) is a guess that can name the wrong
  person in a system of record.

### N1 — Keep `body` masked

- 🟢 No note text reaches a model; the person still reads the notes rendered.
- 🔴 The agent cannot tell what a note says. It can list notes and cannot summarise, compare
  or answer a question from them, which the owner asked for.

### N2 — No declaration in the plugin, one scoped operator entry

- 🟢 One field of one model through one tool; default masked; the operator decides, sees it
  in the receipt and can undo it; the identity detector stays above it.
- 🔴 Names and what people wrote about people reach the model (accepted residual risk).
- 🔴 The entry is typed into a setting by hand, past the page that would validate and
  audit it.

### N3 — A privacy bypass for the CRM read tool

- 🟢 An existing switch, no hand-written entry; recorded on the receipt.
- 🔴 Far wider than asked: every result of the tool would reach the model as returned,
  also the contact data of `crm.lead` and `res.partner` (names, e-mail, phone) and the
  author of a note, which stay masked under N2. The turn is stored as unprotected.

### M1 — The whole chatter

- 🟢 The agent could summarise the whole history of an opportunity, correspondence included.
- 🔴 Filed e-mail is text of people outside the company, with signatures and quoted
  threads; the owner's decision was about notes. Signatures would also mask most results
  through the identity detector.

### M2 — Internal log notes only

- 🟢 The narrowest read that serves the decision: what the staff and the agent logged about
  an opportunity, the same kind of message the agent writes.
- 🔴 No view of the correspondence; a second kind of message needs a new decision.

### N4 — The plugin declares `body` as not personal

- 🟢 Works without an operator step.
- 🔴 The declaration does not exist (#2588), and it would be untrue: a note is free text
  about people. It would also clear the field on every instance that installs the plugin,
  with no decision of its operator and no way to switch it off.

## More Information

- Verified against `main` at `a7abe963f`: `callerUserRef` in
  `middleware/packages/plugin-api/src/pluginContext.ts`; `classifyField` in
  `middleware/packages/harness-plugin-privacy-guard/src/v4/shapeClassifier.ts` (an operator
  rule clears a field as `label` only without a detector hit); `scopeOf` in
  `v4/datasetStore.ts` (for a tool named `odoo_*` the scope is the call's input `model`);
  entry grammar and `entryCovers` in `src/nonPersonalFields.ts`; `PERSON_MODEL_LIST` in
  `middleware/src/privacy/fieldClassification/modelCatalog.ts` and the `personal` verdict
  for a field of a person scope in `engine.ts`; the refused confirm in `routes.ts`;
  `plugin.config_change` in `middleware/src/routes/runtime.ts`; `operatorClearedFields` in
  `plugin-api/src/privacyReceipt.ts`.
- Implementation: `byte5ai/idaria-integration-odoo` pull request 24 (`recordedForOf` in
  `src/crm/crmCallContext.ts`; the `mail.message` pin in `src/odooCore.ts`, to which the
  restriction to internal log notes is added in the same pull request;
  `PII_FIELDS_BY_SCOPE.crm` in `src/odooToolkit.ts`; the entry and its bounds in
  `INTEGRATION.md`), and the instructions in `byte5ai/idaria-agent-odoo-crm`.
- Findings B2, B3, B4 and B6 come from the end-to-end test of the sales team on the local
  test instance, 2026-12-08, with kernel v0.277.3.
- Related: ADR-0421 (CRM writes; this record supersedes its caller line without a name),
  ADR-0005 (two-phase confirmation: the preview shows the caller line as it will be
  written), ADR-0032 (caller principal), ADR-0091 and ADR-0094 (privacy shield), ADR-0092
  (bypass modes), ADR-0387 (what a lead reads of a member's answer), ADR-0393 (grants),
  ADR-0116 (memory), ADR-0019 (discretion).
