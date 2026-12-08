# 0429 — A CRM write names the person or a neutral phrase, never a principal; note texts on leads and opportunities reach the model only on one scoped operator entry

## Status

Accepted

- **Date:** 2026-12-08
- **Deciders:** Owner (byte5), decision of 2026-12-08: note texts may reach the model. The
  caller line (after end-to-end finding B2) and the narrowing of the read to internal log
  notes ("as narrow as possible") were decided by the idaria orchestrator on the owner's
  mandate (2026-12-08).
- **Supersedes:** [ADR-0421](0421-crm-writes-go-through-a-preview-draft-bound-to-the-asking-person.md)
  **in part**: the caller line without a name (rule 1, "the display name the channel
  stated, else the principal"). Every other rule of ADR-0421 stays as written.
- **Deviates from:** [ADR-0091](0091-non-personal-fields-scoped-entries-and-classification.md)
  and [ADR-0094](0094-privacy-shield-data-plane-boundary.md) in the purpose of
  `non_personal_fields`, for one field. The setting is for fields that hold no personal
  data, and free text of a result does not reach a model. Rule 2 lists one free-text
  field that holds personal data. The mechanism of ADR-0091 (entry grammar, scope, what
  still masks) applies unchanged; rule 2 states why the exception is taken.
  [ADR-0430](0430-plugins-propose-non-personal-columns-the-operator-decides.md) does not
  end the deviation: it gives the release of a field rated `personal`, a field of a
  person model included, an explicit and audited step on the page, which rule 2 uses, and
  leaves the purpose of the setting and the free-text rule of ADR-0094 as they are.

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
`mail.message` in its CRM scope, pinned to `crm.lead` records. The privacy shield masks the
text (`body`) twice over: it is free text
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
- **Follow-up in the kernel**
  ([byte5ai/idaria#2593](https://github.com/byte5ai/idaria/issues/2593)): state the
  account's display name for a web-chat turn, in `callerUserRef` or a field of the same
  standing. The plugin then names the person in the web chat without a change; until then
  the web chat writes the phrase.

The contract comment on `callerUserRef.displayName` in `plugin-api` advises to "fall back
to the id" when the name is absent. That fits a key or a view inside idaria. It does not fit
text stored in another system, and this record decides that case for CRM writes. Issue
#2593 covers the wording of that comment as well.

### 2. Texts of internal log notes on leads and opportunities may reach the model, on one scoped operator entry

- **What is cleared.** One field: `body` of `mail.message`, read through the CRM toolkit's
  read tool. Nothing else changes its classification.
- **Notes on `crm.lead` records, opportunities and leads.** The read is pinned to the
  model `crm.lead`, not to a type of record: it covers the notes of opportunities and of
  leads (`type = 'lead'`) alike. Where this record says "opportunity" for the read of
  notes, a lead is meant as well.
- **Internal log notes only (M2).** The read of `mail.message` covers one kind of message:
  subtype `mail.mt_note` with `message_type = 'comment'`, the kind the agent itself writes
  (ADR-0421 rule 1, W2). Messages to followers (`mail.mt_comment`), e-mail filed on the
  opportunity and Odoo's automatic entries are not readable: not their text, not their
  author, not for the person either. The plugin enforces this on every call, whatever
  domain the model wrote: it appends both conditions to the domain it sends to Odoo and
  drops every returned row that is not such a note. It is not a request in the tool
  description. Reading another kind of message needs a record of its own.
- **A deviation, and why it is taken.** `non_personal_fields` exists for fields that hold
  no personal data (ADR-0091); the help text of the setting says never to list a field
  that can hold a person, and ADR-0094 keeps free text of a result away from the model.
  `body` is free text about people. The entry is used all the same, because it is the
  only mechanism today that clears one field of one model through one tool, by the
  operator, off by default, listed in the receipt and switched off without a release. The
  alternatives are wider (N3) or do not exist (N4). The entry does not state that `body`
  is not personal. It states that this operator lets this text reach a model. The
  exception covers this one field and is no precedent: listing another field that can
  hold a person needs a record of its own.
- **"The model" is every model of the turn.** The cleared text is part of the tool result,
  which goes to the agent's model and to a fallback model that takes the turn over. What
  the model writes from it goes on with the answer: to the kernel's memory extraction
  (user message and answer) and, where the answer verifier is on, to its models
  ([ADR-0099](0099-verifier-requests-run-under-the-turn-privacy-view.md)). Each of them
  can be a model of another provider.
- **How.** Two parts, and both are needed.
  - The plugin does **not** declare `body` in the tool's `piiFields`. A declared field is
    masked whatever an operator entry says (ADR-0091), so a declaration would take the
    decision away from the operator.
  - One **scoped** entry stands in `non_personal_fields` of the privacy guard, on the
    operator's decision: source = the name the read tool is registered under, scope =
    `mail.message`, field = `body`. Working form while the sales team is being set up:
    `odoo_crm_execute:mail.message/body`. The exact spelling is the one the plugin's
    `INTEGRATION.md` names for its release. The release on the page writes it; only on a
    kernel without ADR-0430 the operator types it (both below).
- **Default: masked.** Without the entry nothing changes: the shield masks `body` as free
  text, and the person can still have notes rendered. Installing or updating the plugin
  sends no note text to a model.
- **Only the scoped entry.** A legacy entry (`body`, `*:body`, `odoo_crm_execute:body`)
  would clear a field of that name in other models or tools. It is not used for this, and
  the plugin's documentation names the scoped form only.
- **Released on the page with "release anyway"** (a kernel with
  [ADR-0430](0430-plugins-propose-non-personal-columns-the-operator-decides.md), v0.289.0
  and later). The kernel's catalogue lists `mail.message` as a person model, so the
  classification shows the field as `personal`: it is never suggested, never
  auto-approved and never part of a take-over of a plugin's declaration, and a plain
  confirm is refused (409 `action_not_allowed`, `overridable: true`). The operator
  releases the field on Privacy → Fields with "release anyway" (`confirm` with
  `override: true`), which the page asks to confirm under a warning. That one step
  writes exactly the scoped entry above, records the decision with the basis
  `operator_override` and writes the audit row `privacy.field_override`, which names
  tool, model and field and the reason codes that were overridden. The page shows the
  field as `confirmed` from then on. When the field's fingerprint changes, it shows a
  conflict (`confirmed_conflict`), which is confirmed again.

  The field has to be listed on the page first: after a turn has read a note through the
  tool **while `body` was still masked** and the classification has run (on plugin
  activation, every six hours, or on demand). On such a kernel the entry is not typed
  into the setting. A read under an entry that already clears the field adds no row to
  the page, so a field cleared by hand before the page ever listed it stays off the
  page, with no release and no audit row that names it.

  The catalogue's verdict is right (a message is about people), and the release is an
  operator's override for one use, not a correction of the catalogue. The catalogue
  stays as it is; the automatic classification revokes only its own approvals and leaves
  the entry alone.
- **Transition: a kernel without ADR-0430** (before v0.289.0; the end-to-end test ran on
  v0.277.3). There the page offers "keep masked" only on a `personal` field, refuses a
  confirm and cannot write the entry. The operator takes two steps, in this order:
  1. Write the scoped entry into the setting. A page that already lists the field shows
     it as a conflict (`confirmed_conflict`: cleared by the setting against the
     catalogue).
  2. Confirm the field on the page. On a field the setting already covers, a confirm
     changes no setting: it records the operator's decision and writes the audit row
     `privacy.field_classification`, which names tool, model and field.

  Step 2 exists only for a field the page listed before step 1 (a read of a note while
  `body` was masked, then a classification run). For a field it never listed, the entry
  is in force on the audit row of the configuration change alone (see "Trace"). The
  path ends with the update to a kernel with ADR-0430; an entry written this way stays
  in force there.
- **What bounds the read** (plugin, `mail.message` in the CRM scope):
  - only over the second connection of ADR-0421 rule 6, and only for an agent that holds
    the CRM grant (ADR-0393). The Odoo rights of the technical user are the bound, not
    rights of the asking person: that person needs no Odoo account and no Odoo rights of
    their own. Whoever may talk to the agent reads, through it, the notes of every
    lead and opportunity the technical user may read, so who may talk to the agent is
    part of the access decision;
  - only `search`, `search_read`, `search_count` and `fields_get`; no `read`, no
    `read_group`, no dotted paths;
  - every domain is a plain conjunction that pins `model = 'crm.lead'` and `res_id` to one
    id or a list of ids; rows of another model are dropped;
  - a domain and an `order` name only `id`, `date`, `model`, `res_id` and `message_type`.
    There is no filter and no sort on `body` or `author_id`: a count over `body ilike …`
    would answer questions about a text or an author without reading either, also while
    they are masked;
  - only internal log notes, as stated above;
  - eight fields: `id`, `date`, `body`, `subtype_id`, `message_type`, `author_id`, `model`,
    `res_id`;
  - `author_id` stays declared as personal and is masked whatever the operator lists; no
    entity references are emitted for these rows.
- **What still masks a cleared `body`** (privacy guard): the identity detector runs over
  every note text of a result. One hit (e-mail address, phone number, IBAN, postal address,
  id number) in any of them masks the whole `body` column of that result. The detector
  finds no names.
- **Off switch.** Removing the entry masks `body` again from the next turn: `revert` on
  the page, which removes the entry and is audited, or deleting the line in the setting.
  No new plugin version and no restart of the plugin is needed. Removing the entry stops
  new reads; what earlier turns read stays in history, answers and memory. The model was
  given the note texts themselves, not a summary: a result of up to 25 rows reaches it
  with its cleared values row by row.
- **Trace.** The receipt of every turn in which the rule applied lists it
  (`operatorClearedFields`: tool and field, never a value). The release on the page is
  recorded in the admin audit log as `privacy.field_override`: the field, the reason
  codes overridden, and the setting before and after. On a kernel without ADR-0430,
  saving the typed entry is recorded as a configuration change of the privacy guard
  (`plugin.config_change`); that row states that a setting changed, not the entry, and
  the row that names the field is the one of the confirm on the page
  (`privacy.field_classification`, step 2 of the transition).
- **This is the operator's decision per instance.** On byte5's instance the owner made it.
  Another instance that installs the plugin decides for itself: the plugin ships no entry
  and writes none.

### 3. Why the operator, and what issue #2588 changes

When the owner decided on note texts, a plugin could not declare a column as not
personal: `ToolRegistrationOptions` knew `piiFields` only, and a declaration only adds
masking. Finding B4 of the same test (the structural columns of the write results, such
as `status`, `operation` or a refusal code, are masked) was open as
[byte5ai/idaria#2588](https://github.com/byte5ai/idaria/issues/2588). It was decided as
ADR-0430: a plugin declares such columns, the declaration is a proposal and has no
effect of its own, and the operator takes it over on the page.

- B4's columns are for the plugin to declare and for the operator to take over.
- The declaration is meant for structural columns: values the plugin itself wrote and
  knows. `body` is not one, the plugin does not declare it, and a take-over skips a
  field rated `personal`. Whether what people wrote into notes may reach a model is a
  fact about the operator's data and stays the operator's release of rule 2 (N4 is
  rejected, not postponed).

### Consequences

- 🟢 **Good:** A note in Odoo ends with "erfasst für Dana Okafor" or "erfasst für eine
  Person im Web-Chat von idaria". A reader in Odoo is never shown an id they cannot use.
- 🟢 **Good:** No identifier of an idaria account or a channel user is stored in the CRM.
- 🟢 **Good:** The CRM agent can say what the notes of an opportunity contain and summarise
  them, which closes the gap between "add a note" and "work with notes".
- 🟢 **Good:** The clearing is one line in one setting, scoped to one tool, one model and
  one field, shown in the receipt of every turn that used it and switched off for new
  reads by deleting the line.
- 🔴 **Bad:** In the web chat, Odoo alone no longer tells who a write was made for. The
  answer needs the plugin's log, and it is only as old as the log is kept. This ends with
  the kernel follow-up of rule 1.
- 🔴 **Bad:** One note with a phone number or an e-mail address masks the note texts of the
  whole result. The agent then cannot summarise the other notes of that read either, and
  cannot see why.
- 🔴 **Bad:** The agent does not see the correspondence of an opportunity. What a customer
  wrote in an e-mail is known to it only where somebody put it into a note.
- 🔴 **Bad:** The release needs the field on the page, and that needs a first read of a
  note while `body` is masked. On a kernel without ADR-0430 the entry is typed by hand:
  a typing error clears nothing or, as a legacy entry, too much, and the audit row that
  names the field exists only after the confirm on the page.
- 🔴 **Bad:** The off switch does not reach back. What was read while the entry stood stays
  in conversation history, in answers and in memory.
- 🔴 **Accepted residual risk — personal data in note texts reaches the model.** With the
  entry, everything people wrote into the internal log notes of an opportunity goes to the
  model in clear text unless the identity detector hits: names of contacts and colleagues,
  what a contact said, circumstances of a person, and contact data in a form the detector
  misses. A note the agent wrote ends with the caller line of rule 1, so the display name
  of the person it was recorded for is part of that text. Not only the agent's model and
  its provider receive it (rule 2): a fallback model receives the same tool result, and
  the memory extraction and, where it is on, the answer verifier receive what the answer
  says of it. Bounds: only internal log notes, no e-mail and no message to followers; only
  leads and opportunities the technical user may read, addressed by id, whatever the
  asking person could read in Odoo; only one agent; only after the operator's entry; the
  detector bound above; the entry can be removed at any time, for new reads. The owner
  accepted this for byte5's instance on 2026-12-08.
- 🔴 **Accepted residual risk — a summary is the model's own text.** Once the model has
  read a note, what it writes about it is prose, not a rendered value. It reaches the
  person and everybody else in that conversation, the conversation history, and in a team
  the lead's model, after the lead's shield ran its free-text detectors over it
  ([ADR-0387](0387-a-team-assignment-lets-the-lead-ask-its-members-with-their-own-rights.md)
  item 5; without a name detector a name passes). The agent's instructions tell it to
  repeat contact data from notes only when the question needs it. That is a request to a
  model, not a bound.
- 🔴 **Accepted residual risk — a note is text of other people that the model reads.**
  Whoever can write an internal note on an opportunity in Odoo can write text that is
  meant as an instruction to the agent (prompt injection): to add a note, to create an
  opportunity, to repeat what it read. The shield does not look for that. Bounds: the
  agent's only writes are a new opportunity and an internal note, and each one is shown
  as a preview and needs the asking person's confirmation before it happens (ADR-0421,
  ADR-0005); the read is bounded as in rule 2; filed e-mail and other text of people
  outside the company is not read (M2), so only somebody with write access to the CRM can
  place such text. Not bounded: the answer itself can be steered, towards a wrong summary
  or towards content of another note of the same read.
- 🔴 **Accepted residual risk — memory.** ADR-0421 rule 8 lets agent memory hold references
  at most. The kernel's memory extractor is not bound by an agent's instructions and kept
  note content in the test (finding B6). With note texts readable it has more to keep. A
  consulted member writes nothing to its memory (ADR-0018); a direct chat with the CRM
  agent does. This record does not close it. The follow-up is a kernel switch per agent
  for automatic remembering, ADR-0428 (proposed, not merged when this record was
  accepted).
- ⚪ **Neutral:** Follow-ups:
  - the display name for web-chat turns and the contract comment on
    `callerUserRef.displayName` (kernel, rule 1):
    [byte5ai/idaria#2593](https://github.com/byte5ai/idaria/issues/2593);
  - a plugin-side declaration for structural columns (kernel, rule 3):
    [byte5ai/idaria#2588](https://github.com/byte5ai/idaria/issues/2588), decided as
    ADR-0430;
  - automatic remembering per agent, for finding B6 and rule 8 of ADR-0421 (kernel):
    ADR-0428 (proposed);
  - the help text of `non_personal_fields` in the privacy guard's manifest ("never list a
    field that can hold a person") names the exception of this record:
    [byte5ai/idaria#2597](https://github.com/byte5ai/idaria/issues/2597).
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
- 🔴 On a kernel without ADR-0430 the entry is typed into a setting by hand. The page
  validates nothing at that point and audits the field only with the later confirm.
- 🔴 It uses a setting for non-personal fields for a field that is personal (the deviation
  from ADR-0091 and ADR-0094 stated in rule 2).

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
- 🔴 A declaration that takes effect by itself does not exist (ADR-0430 makes it a
  proposal, and a take-over skips a field rated `personal`), and it would be untrue: a
  note is free text about people. It would also clear the field on every instance that
  installs the plugin, with no decision of its operator and no way to switch it off.

## More Information

- Verified against `main` at `bdf531e31`: `callerUserRef` in
  `middleware/packages/plugin-api/src/pluginContext.ts`; `classifyField` in
  `middleware/packages/harness-plugin-privacy-guard/src/v4/shapeClassifier.ts` (an operator
  rule clears a field as `label` only without a detector hit); `scopeOf` in
  `v4/datasetStore.ts` (for a tool named `odoo_*` the scope is the call's input `model`);
  entry grammar and `entryCovers` in `src/nonPersonalFields.ts`; `PERSON_MODEL_LIST` in
  `middleware/src/privacy/fieldClassification/modelCatalog.ts` and the `personal` verdict
  for a field of a person scope in `engine.ts`; in `routes.ts` of the same directory
  `ALLOWED_ACTIONS` (`personal`: keep masked only; `confirmed_conflict`: confirm or
  revert), the confirm on a covered field that writes no setting, and the audit row
  `privacy.field_classification` with the field as its target; `resolveStatus` in
  `engine.ts` (a confirm on the current fingerprint turns the conflict into `confirmed`);
  the field observations the classification is fed from in `recompute.ts`;
  `buildFieldDigest` in `harness-plugin-privacy-guard/src/v4/digest.ts` (values inline up
  to `INLINE_VALUES_MAX_ROWS` = 25 rows); the help text of `non_personal_fields` in
  `harness-plugin-privacy-guard/manifest.yaml`; `plugin.config_change` in
  `middleware/src/routes/runtime.ts`; `operatorClearedFields` in
  `plugin-api/src/privacyReceipt.ts`.
- The release path of rule 2, verified against `main` at `70e45eb08` (ADR-0430,
  byte5ai/idaria#2604): in `routes.ts` the `confirm` with `override: true` on a field
  rated `personal` (it appends the scoped entry, records the basis `operator_override`
  and audits as `privacy.field_override`) and the `revert` that removes the entry;
  `observationsToStore` in `recompute.ts` (a `cleared` observation counts only for a
  field the page already lists and creates no row of its own).
- Implementation: `byte5ai/idaria-integration-odoo` pull request 24, head `0c7d9ca`
  (`recordedForOf` in `src/crm/crmCallContext.ts`; the pin of a `mail.message` read to
  `crm.lead` records in `checkMailMessageRequest` in `src/odooCore.ts`; the restriction to
  internal log notes in `pinToNotes` in `src/crm/crmNotes.ts`; the fields a domain or an
  `order` may name in `MAIL_MESSAGE_QUERY_FIELDS`; `PII_FIELDS_BY_SCOPE.crm`
  in `src/odooToolkit.ts`; the entry and its bounds in `INTEGRATION.md`), and the
  instructions in `byte5ai/idaria-agent-odoo-crm`.
- Findings B2, B3, B4 and B6 come from the end-to-end test of the sales team on the local
  test instance, 2026-12-08, with kernel v0.277.3.
- Related: ADR-0421 (CRM writes; this record supersedes its caller line without a name),
  ADR-0005 (two-phase confirmation: the preview shows the caller line as it will be
  written), ADR-0032 (caller principal), ADR-0091 and ADR-0094 (privacy shield; this
  record deviates from the purpose of `non_personal_fields` for one field), ADR-0430
  (the release of a field rated `personal` on the page, which rule 2 uses), ADR-0092
  (bypass modes), ADR-0099 (the verifier under the turn's privacy view), ADR-0387 (what a
  lead reads of a member's answer), ADR-0393 (grants), ADR-0116 (memory), ADR-0019
  (discretion), ADR-0428 (proposed: automatic remembering per agent).
