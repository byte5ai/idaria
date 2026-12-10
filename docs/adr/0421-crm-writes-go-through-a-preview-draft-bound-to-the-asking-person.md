# 0421 — CRM writes go through a preview draft bound to the asking person: create and internal notes only, no delete, off by default

## Status

Accepted — superseded in part by [ADR-0429](0429-a-crm-write-names-a-person-or-a-neutral-phrase-and-note-texts-reach-the-model-on-an-operator-entry.md) (the caller line without a name: a neutral phrase that names the channel, never the principal)

- **Date:** 2026-12-08
- **Deciders:** Owner (byte5); the write-target guard was decided by the idaria orchestrator
  on the owner's mandate (2026-12-08)
- **Supersedes:** none
- **Refines:** [ADR-0005](0005-two-phase-confirmation-for-writes.md) for the CRM tools of
  `idaria-integration-odoo`, with two stated deviations: the confirmation is enforced per
  connector until a kernel gate exists (rule 9), and the draft of "draft-by-default" is the
  preview draft in the plugin, not a lead in Odoo (rule 1).

## Context and Problem Statement

byte5's second agent team is a sales team: a lead that talks to people and holds no business
system, and one member that holds the Odoo CRM. Unlike the members of the first team, this
member has to write: create an opportunity and add a note to one.

`idaria-integration-odoo` is read-only by construction. Its method list holds six read
methods, and everything else "must never reach Odoo" (`odooCore.ts`). CRM models are in no
scope. The one credential belongs to a person.

ADR-0005 demands that a human sees the exact change before an agent's write reaches a live
system, that the write lands as a draft where the target system has one, and that the
platform enforces this uniformly across connectors. The platform does not do that yet. Read
and write are typed in the contract (`writeCapabilities`, `side_effects`), but the kernel
adds no confirmation step, and every connector builds its own.
The only write tool in the plugin family, `dynamics_write` in `idaria-dynamics-crm`, asks
the model in its description to "confirm intent with the user before calling". That is a
request to a model. Nothing checks that a preview was shown, that the confirmed change is
the one that is sent, or who said yes.

A team makes "who said yes" harder. The member runs in the lead's conversation, often a
group chat, and is asked by an agent, not by the person
([ADR-0387](0387-a-team-assignment-lets-the-lead-ask-its-members-with-their-own-rights.md)).

How does an agent write to the CRM so that the person who asked sees the exact change and is
the only one who can release it, and what bounds the write if that fails?

## Decision Drivers

- ADR-0005 holds without an exception: no CRM write without a preview and a human yes.
- The yes must come from the person the change is made for, also in a group chat and
  through a consultation.
- Nothing that selects or changes the write may pass through a model between preview and
  execution.
- The damage of a wrong write must be small and visible: no mail to a customer, nothing
  deleted, nothing moved in the pipeline.
- An instance writes only after its operator switched writing on and named the target.
  A test instance must not be able to write into the productive Odoo.
- What is written must be attributable in Odoo: to the agent as author, to the person it
  was written for.
- No kernel change is a precondition for the first release. The binding rests on facts the
  kernel states to a tool in its call context
  ([ADR-0032](0032-tool-caller-principal-is-the-conversation-form.md)). Where a rule needs
  more than the call context, the dependency is named and fails closed (rule 3).

## Considered Options

The confirmation:

- **A — A preview draft in the plugin, bound to agent, conversation and person**
- **B — A kernel gate:** the kernel holds every declared write tool call until the person
  confirmed
- **C — A request in the tool description**, as `dynamics_write` does
- **D — No confirmation,** an audit trail afterwards

The identity towards Odoo:

- **I1 — A technical Odoo user of its own, on a second connection for the CRM**
- **I2 — The existing connection** (a person's login and key)
- **I3 — A personal credential of the asking person through the credential broker**
  ([ADR-0394](0394-a-personal-credential-is-used-through-the-broker-under-its-owners-grant-for-one-agent.md))

## Decision Outcome

Chosen: **A** with **I1** (owner decision, 2026-12-08). The rules bind
`idaria-integration-odoo` and every plugin that offers its CRM tools to an agent.

### 1. What may be written

Two operations, and no other. The plugin composes the call itself; the model supplies
values, never a method, a model name or a keyword argument.

| | Operation | Fixed by the plugin | From the proposal |
|---|---|---|---|
| W1 | `crm.lead` `create` | `type = opportunity`; the tag `idaria` (`tag_ids`); no `stage_id` (Odoo's default applies, the first stage); `user_id = false` (unassigned) | the field allowlist: `name`, `partner_id` (an existing partner the plugin read in the CRM scope), `expected_revenue`, `date_deadline`, `description` |
| W2 | `message_post` on one existing `crm.lead` | `subtype_xmlid = mail.mt_note` (an internal log note), `message_type = comment`, no `partner_ids`, no attachments | the note text, sent as plain text |

- Never offered and never sent: `mail.mt_comment` (it mails the followers), `write`,
  `unlink`, `action_*` methods, `message_post` on any other model, a create on any other
  model (no new partner), an x2many command the model wrote.
- **An opportunity, not a lead.** ADR-0005 prefers an unpublished draft where the target
  system has one. Odoo's candidates are `type = lead` and `active = false`. W1 creates an
  opportunity all the same. The owner's mandate is that the agent creates opportunities
  ("Chancen anlegen"); a lead is a working step only where the instance has switched on
  Odoo's lead qualification; an archived record is not in the pipeline the person asked to
  fill. What stands in for the native draft: the preview draft before the write, and after
  it a record that is unassigned, in the first stage and tagged `idaria`. Creating a lead
  that a person qualifies stays an option for an instance that works with leads; it is
  added like the later stage.
- The field allowlist is a constant next to the connection, not a setting. A release may add
  a descriptive scalar field of `crm.lead` and says so in its changelog. `stage_id`,
  `probability`, `active`, `user_id`, `team_id` and any other method stay out until a
  record of their own (see "Later stage").
- Every write names the person it was made for ("recorded for …", the display name the
  channel stated, else the principal): as the last line of a note, and as a log note posted
  together with a created opportunity. That second call is part of the same draft and is
  shown in its preview. When it fails, the answer says so and names the created record.
- The allowlists, the draft store and the write call live in one package, with the
  connection (`idaria-integration-odoo`). No service it publishes writes to Odoo except by
  executing a confirmed draft. A plugin that offers the tools to an agent
  (`odoo.agentToolkit.crm@1`) registers them and brings the instructions; it cannot widen
  what they do.

### 2. Propose: the draft and its preview

`odoo_crm_propose_opportunity` and `odoo_crm_propose_note` write nothing to Odoo. They
validate the input against rule 1, look for duplicates (W1: open opportunities of the same
partner or with a similar name, at most five), store a **draft** and return its **preview**.

- **The key** of a draft is `agentSlug`, `channelType`, `conversationId` and
  `callerPrincipalId` of the tool call (`NativeToolCallContext`). The kernel states them
  from the turn; none is read from tool input. `callerPrincipalId` is the conversation form
  of ADR-0032.
- **Fail closed.** Without an agent or a caller principal there is no draft. A turn without
  a conversation id (the web chat) is keyed by agent, channel type and person.
- **One open draft per key.** A new proposal replaces the open one, and its preview says so.
- **A draft lives 15 minutes** and is used once. It is kept in the plugin's process or its
  own store and nowhere else: not in agent memory, not in the knowledge graph, not in a log.
  A draft lost in a restart is an expired draft.
- **The preview** is composed by the plugin from the stored draft, not retold from the
  model's input: the target (Odoo database), the operation, every field with the value that
  will be sent (a partner as id and name), the fixed parts of rule 1, the note text word for
  word, the "recorded for" line, the duplicates found, and until when it can be confirmed.
  The agent passes it on unchanged and says that nothing has been written yet (ADR-0005).

### 3. Confirm and discard

`odoo_crm_confirm` and `odoo_crm_discard` take no argument that selects or changes a draft.
Draft ids never pass through a model.

- `odoo_crm_confirm` executes the open draft **of the same key**: the same agent, in the
  same conversation, called in a turn of the same person. A turn of anybody else in a group
  chat finds no draft under its key and gets a refusal that says so. Nothing is written.
  The key states whose turn calls confirm, not who wrote the yes (residual risk "whose
  yes").
- **Not in the turn that proposed.** The draft records the turn id it was created in. A
  confirm in that turn, or in a turn without a turn id, is refused: the person cannot have
  seen the preview yet.
- **Not unattended.** In a turn the kernel marked unattended (routine, trigger firing)
  propose and confirm are refused. The tools declare no `deterministic_action`.
- **Where the turn id and the unattended mark come from.** Not from the call context:
  `NativeToolCallContext` carries neither. The plugin reads them from the `turnContext`
  service. That service is the kernel's turn scope handed out as it is, a bridge without an
  SDK contract (`middleware/src/index.ts`, "Pre-S+8 bridge"), published for one reader of
  the turn id.
  [ADR-0408](0408-plugin-facing-kernel-services-are-contract-facades.md) wants such a
  service to be a facade with exactly the members of its contract, and the kernel's own
  answer to "is this turn unattended" is `kernelTurnIdentity()`, which
  [ADR-0409](0409-a-turns-identity-is-the-kernels.md) keeps to kernel code. Neither record
  gives a plugin these two facts, so this rule rests on the bridge, not on them.
  - **Follow-up in the kernel:** a `turnContext@1` facade with three read-only members: the
    turn id, the unattended mark as `kernelTurnIdentity()` states it, and the tool call the
    turn is running.
  - **Until then, fail closed.** The plugin only reads. A missing service, a missing
    member, a value of another type or a reader that throws is a refusal of propose and
    confirm, never a default. Where the scope states the running tool call, the plugin
    compares it with the call context it was handed and refuses on a difference.
  - **When ADR-0408 reaches the bridge** before the facade carries these members, CRM
    writing stops with a refusal that says why. It does not go on unchecked.
- **Used once.** The draft is taken out of the store before the request is sent. A failed
  request, or one whose outcome is unknown (timeout), does not reopen it. The answer says
  what is known and tells the person to look in Odoo; a new proposal shows a record that
  was created after all as a duplicate.
- **The answer states what was written**, from the executed draft: operation, the Odoo id
  and link, the fields. A preview the model changed on its way to the person shows here.
- `odoo_crm_discard` drops the open draft of the key. An expired, used or missing draft is
  a refusal with its reason, never a write.
- Plain text is enough to confirm in every channel (ADR-0021, channel parity). The model
  decides that a message is a yes; the plugin decides which draft that yes can release.

### 4. In a team

A team consultation runs the member with the asker's origin (`consultationBroker.ts`,
`runColleague`), so the member's tool call carries the conversation of the lead's turn and
the person who wrote there.

- **The draft binds to the person who asked the lead**, not to the lead. The lead holds no
  CRM tool and cannot confirm. The person confirms through the lead (which asks its member
  again) or by addressing the member in the same conversation; both reach the same key.
  Addressing the member needs the member's own availability for that person, except in a
  room it came into with its lead (ADR-0387 item 4). Without it the way through the lead is
  the only one.
- **"The same conversation" is the kernel's conversation id.** In a Teams channel every
  thread is a conversation of its own (`;messageid=<root>` in the id). A confirm in another
  thread finds no draft and is refused. That is expected behaviour.
- **One consultation per turn for a pair whose member can write.** A lead may consult a
  member twice in one of its own turns (the team default, ADR-0387 item 2). The member's
  two runs are two turns, so the rule "not in the turn that proposed" does not see a lead
  that has a draft proposed and confirmed without a new message of the person. The operator
  therefore gives such a pair a consultation grant with `max_calls_per_turn = 1`
  (`PUT /api/v1/operator/agents/<lead>/consultation/grants/<member>` with
  `maxCallsPerTurn: 1`). A stored grant row replaces the team default, and the limit is
  compared with every `consult` call the lead made in that turn, so its second call to this
  member is refused. The count covers calls to other members too: with a limit of 1, a
  consultation of another member earlier in the turn closes this member for that turn. A
  lead with several members asks the CRM member first or in a turn of its own. The sales
  team is set up this way, and the dev scenario writes the row. The plugin cannot check
  this.
- **Web chat.** A consulted turn on a channel without a channel user carries no caller
  principal, because the broker passes the account's user id on only when the pair's grant
  gives `discreet` memory. Propose and confirm are refused there. In the web chat a person
  writes by talking to the CRM agent itself; through the lead it works on channels that
  state the speaker (Teams). With a `discreet` grant the member's call does carry the
  person (`user:<id>`), and writing through the lead works in the web chat too, without a
  conversation id in the key (residual risk "a web chat without a conversation id"). The
  sales team's grant sets the call limit only and gives no memory.
- Discretion and masking are unchanged: the lead's model reads the member's answer masked
  (ADR-0387 item 5), the person reads the member's own message with the preview.

### 5. Off by default, declared as a write

- `odoo_crm_writes_enabled`, default **off**. While it is off the write tools are not
  offered. The setting is read again when a draft is executed, so switching it off stops
  open drafts.
- The tool that ends in a write declares `writeCapabilities` and the manifest capability
  `side_effects: write`, so reach, the broad-reach confirmation of a grant (ADR-0388,
  ADR-0401) and the write contract of ADR-0005 see it. The tools run only for an agent that
  holds the grant ([ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md)).

### 6. Identity towards Odoo (I1)

- The CRM scope, reads and writes, runs over a **second, optional connection** of
  `idaria-integration-odoo` with its own URL, database, login and API key. Without it there
  are no CRM tools. A write never falls back to the main connection, and the main
  connection keeps its read-only method list.
- The login is a technical Odoo user with sales rights only (no administration, accounting
  or HR). Its Odoo rights are a second bound beneath rule 1.
- In Odoo the author of a record or note is that user; the "recorded for" line names the
  person. The plugin logs one line per executed, refused and expired write (agent,
  principal, operation, record id, host) without field values or note text.

### 7. The write-target guard

Decided by the orchestrator on 2026-12-08, after the local test instance turned out to read
from the productive Odoo.

- **Allowlist.** `odoo_crm_write_hosts` lists the hosts a write may go to: exact host
  names or IP literals, optionally with `:port`, compared case-insensitively, no wildcards.
  Default **empty = no write**, whatever `odoo_crm_writes_enabled` says.
- **Checked before every write call**, against the host of the CRM connection as it is
  configured at that moment, not as it was at activation or when the draft was made. The
  request goes to that URL and follows no redirect. `ctx.http` follows a redirect by
  itself, hop by hop, so the plugin sends every write call with `redirect: 'error'` (or
  `'manual'`, and treats a redirect status as a failure). A redirect answer is a failed
  write, also when it points to a listed host.
- **Test mode and the same-host block.** An entry is *local* when it is `localhost`, a
  loopback address (`127.0.0.0/8`, `::1`), `host.docker.internal` or a host name without a
  dot (a container on a Docker network). A list whose entries are all local means test
  mode. In test mode a write is refused when the host of the CRM connection equals the host
  of the main connection (`odoo_url`), port ignored.
- **What the block covers, and what not.** In test mode the CRM host is a local name, so
  the block only fires when the main connection uses the same local name: a proxy, tunnel
  or port forward on the machine through which the instance reads its main Odoo. It does
  not see a local name that leads to the productive Odoo by another route: a host name
  without a dot that a DNS search domain completes, an `extra_hosts` entry, a second tunnel
  under another name. "Local" is a statement about the name, not about where it resolves
  (residual risk "the host list is names").
- **Production is a deliberate entry.** On byte5's instance the operator enters the
  productive host. The list then holds a host that is not local, test mode ends, and the
  same-host block does not apply: there the CRM and the main connection are the same Odoo.
- `idaria-dev` lists local hosts only. Its CRM connection points to a local demo database
  and its main connection keeps reading the productive Odoo under its public name. A write
  there needs the productive host entered by hand, or a local name that was made to lead
  there (above).

### 8. Odoo is the record, memory holds references

- What an agent created is found in Odoo by the tag `idaria`; what it noted is a log note
  on the record. Tagging an existing record is a `write` and belongs to the later stage.
- Agent memory holds references at most (Odoo id, title, next step), no contact data
  ([ADR-0116](0116-context-memory-modes-and-tiers.md)). A consulted member writes nothing
  to its memory (ADR-0018); what the lead keeps of its team's data lives as long as its
  basis (ADR-0387 item 9). Entity references stay in the declared `odoo` system
  ([ADR-0167](0167-plugin-entity-writes-stay-in-declared-entity-systems.md)).
- `crm.lead` is a person model in the kernel's catalogue. Results pass the privacy shield
  as before (ADR-0091, ADR-0094); a preview is a tool result like any other.

### 9. Enforcement

All of this is enforced by the plugin. That deviates from ADR-0005, which wants one safety
model that the platform enforces across connectors and that is not rebuilt per connector.
The kernel contributes the typed write declaration, the grant check and the facts of the
call (agent, conversation, caller), and over the bridge of rule 3 the turn id and the
unattended mark. It inserts no confirmation step.

This record refines ADR-0005 for one connector and holds until a kernel gate (option B) is
decided in a record of its own. Such a gate can execute the same drafts. The other half of
ADR-0005, draft-by-default, is answered in rule 1.

### Later stage

Changing a stage, planning an activity and tagging an existing record need `write` or
`mail.activity`. They follow the same draft pattern and are added by a record of their own
or an addition to this one; until then rule 1 excludes them.

### Consequences

- 🟢 **Good:** The change that is executed is the stored draft the preview was built from.
  A model can ask for a confirmation; it cannot choose or alter what is confirmed.
- 🟢 **Good:** In a group chat only a turn of the person who asked can release the write,
  also when the request went through the lead. A turn of anybody else is refused by the
  plugin, whatever the model concluded.
- 🟢 **Good:** The worst confirmed mistake is one extra unassigned opportunity in the first
  stage, tagged `idaria`, or one internal note. No customer gets mail, nothing is deleted or
  moved.
- 🟢 **Good:** Two switches and a host list stand between an install and the first write.
  A test instance whose list is local does not write to the Odoo it reads from under the
  same host name. Names that lead elsewhere stay a residual risk (below).
- 🔴 **Bad:** Every write takes two messages and at most 15 minutes. Bulk entry is not
  possible, by design (ADR-0005).
- 🔴 **Bad:** Through the lead, writing does not work in the web chat, unless the pair's
  grant gives discreet memory (rule 4).
- 🔴 **Bad:** A confirm in another Teams thread than the one that showed the preview is
  refused (rule 4).
- 🔴 **Bad:** A created opportunity has no salesperson and its Odoo author is the technical
  user. Mapping the asking person to an Odoo user is not decided here.
- 🔴 **Accepted residual risk — the model relays the preview.** The person reads the
  preview in a message a model wrote. A model can shorten or misstate it, and the privacy
  shield decides which values that model sees. Bounds: the executed change is the stored
  draft, the answer after the write states it, rule 1 limits what it can be.
- 🔴 **Accepted residual risk — the model reads the yes.** Whether a message means consent
  is a model's judgement. A model can call confirm on "looks fine, but change the amount".
  The plugin guarantees whose turn and which draft, not that the words meant yes.
- 🔴 **Accepted residual risk — whose yes.** The key binds a confirm to a turn of the
  person who asked, not to the author of the words the model took for consent. The kernel
  does not state a turn's inbound message to a tool. In a group chat B can write "yes,
  confirm": B's turn is refused, the message stays in the conversation, and in A's next
  turn, about anything, the model may call confirm on it. Text the agent read in the CRM (a
  web form, a mail on a record) can ask for the same in a later turn of A. Bounds: A was
  shown the preview, it takes a turn of A within 15 minutes, the answer in A's turn states
  what was written, rule 1 limits what it can be. Closed by the kernel follow-up "the
  person's inbound message for every turn" (below).
- 🔴 **Accepted residual risk — turn id and unattended mark come over a bridge.**
  `turnContext` has no SDK contract (rule 3). Its shape can change without a version; the
  plugin answers that with a refusal. The bridge also hands out the scope's `run`, so code
  in the kernel's process can open a scope with another turn id, without the unattended
  mark or with another tool call, and the plugin's comparison then compares two values
  that code controls. That is the trust model of ADR-0411 (a plugin is trusted code in the
  kernel's process), which this record does not try to hold against. The `turnContext@1`
  facade removes the bridge, not that trust model.
- 🔴 **Accepted residual risk — a lead with two consultations per turn.** Where the operator
  did not set the pair to one call per turn, a careless or prompt-injected lead can have its
  member propose and confirm within one turn of the person. The person asked for something
  in that turn and the member's message still shows the preview, but nobody released it.
  Rule 1 bounds the result.
- 🔴 **Accepted residual risk — the plugin enforces, the kernel does not.** A second
  write-capable connector does not inherit any of this. Plugins run in the kernel's process
  ([ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md));
  a plugin that offers the tools hands the call context on and could hand on another.
- 🔴 **Accepted residual risk — a web chat without a conversation id.** A person's yes in
  one web chat releases the draft they were shown in another chat with the same agent.
  Same person, same agent, one open draft.
- 🔴 **Accepted residual risk — the host list is names.** It does not pin an address or a
  certificate. Whoever controls name resolution or the operator's settings controls the
  target; both are the operator's.
- ⚪ **Neutral:** `idaria-dynamics-crm` does not meet this record: `dynamics_write` asks the
  model to confirm and shows no preview. It is opt-in and has no delete; bringing it to the
  draft pattern is a follow-up in its repository.
- ⚪ **Neutral:** Follow-ups in the kernel, none a precondition for the first release: the
  `turnContext@1` facade of rule 3, which becomes a precondition the day ADR-0408 is
  applied to the bridge; state the caller of a consulted turn on channels without a channel
  user; state the person's inbound message for every turn, consulted ones included, so that
  a confirm can require a later message of the same person (closes "whose yes"); a
  deterministic preview and a confirm button as an optional enhancement (ADR-0021).
- ⚪ **Neutral:** A release of `idaria-integration-odoo` with these tools builds against
  the published SDK and carries its lower bound
  ([ADR-0405](0405-sdk-packages-are-published-to-npm-plugins-run-against-the-hosts-copy.md)).

## Pros and Cons of the Options

### A — A preview draft in the plugin, bound to agent, conversation and person

- 🟢 Needs no kernel change for a first release and gives ADR-0005's preview and human yes
  now.
- 🟢 The confirmed change is stored data, the person of the confirming turn a kernel fact.
- 🔴 One connector's mechanism, where ADR-0005 wants a uniform one. The next write-capable
  connector builds it again or shares the code.
- 🔴 Turn id and unattended mark come over a bridge without a contract (rule 3).
- 🔴 Preview and yes still pass through a model (residual risks above).

### B — A kernel gate

- 🟢 One mechanism for every connector; the kernel could show the preview and take the yes
  without a model.
- 🔴 The kernel does not know what a tool call will change. It would need a preview
  contract every write tool implements, a pending-call store, and an answer path in every
  channel. That is a design of its own and a plugin-api change.
- 🔴 It is what ADR-0005 aims at (the platform enforces, uniformly), but it is a kernel
  design with a record of its own, not a step of this rollout. A is compatible with it: a
  later gate can execute the same drafts.

### C — A request in the tool description

- 🟢 No code beyond the write call.
- 🔴 Nothing is enforced: no preview is guaranteed, the model sends its own arguments after
  the "yes", anybody's message can count as consent. Does not meet ADR-0005.

### D — No confirmation, audit afterwards

- 🟢 Fast, one message per write.
- 🔴 ADR-0005 rejected it (its option B); it would need a record that supersedes 0005. The
  owner decided for a confirmation of every create and every note.

### I1 — A technical Odoo user on a second connection

- 🟢 Sales rights only; accounting and HR keep their connection unchanged; the test
  instance can point the CRM at a demo database while it reads elsewhere.
- 🔴 A second set of connection settings, and Odoo's own history shows the technical user.

### I2 — The existing connection

- 🟢 Nothing to set up.
- 🔴 Every write appears in Odoo as one named person, whoever asked, and with that
  person's full rights. A read-only credential becomes a write credential for every scope.

### I3 — A personal credential through the broker

- 🟢 Odoo shows the real author.
- 🔴 The broker serves a personal credential only in turns that speak for its owner and
  under a grant for one agent (ADR-0394). Every sales person would need an Odoo key, an
  ask and a grant, and a group chat has several people. Open for a later stage.

## More Information

- Verified against `main` at `a57211e97`: `buildToolCallContext`
  (`middleware/packages/harness-orchestrator/src/toolCallContext.ts`), `runColleague`
  (`middleware/src/consultation/consultationBroker.ts`), `webAccountOrigin`, redirect
  handling of `ctx.http` (`middleware/src/platform/httpRedirect.ts`), `mcpUnattended` in
  `routineRunner.ts` and `triggers/kernelExecutors.ts`. In the review of 2026-12-08,
  against `8b46493c2`: the `turnContext` bridge (`middleware/src/index.ts`), the count of
  `consult` calls per turn
  (`middleware/packages/harness-orchestrator/src/consultation/consultTool.ts`), the grant
  route (`middleware/src/routes/operatorConsultation.ts`), thread conversation ids
  (`middleware/packages/harness-orchestrator/src/channelConversationId.ts`).
- Precedent: `idaria-dynamics-crm` `src/writeTool.ts` (`enable_writes` default off, no
  delete, confirmation by description only).
- Read-only state before this record: `idaria-integration-odoo` 0.8.0, `ALLOWED_METHODS`
  and `ALLOWED_MODELS` in `src/odooCore.ts`.
- Related: ADR-0005 (two-phase confirmation), ADR-0012 to ADR-0022 (agent model), ADR-0032
  (caller principal), ADR-0384, ADR-0387 and ADR-0390 (teams), ADR-0393 (grants), ADR-0394
  (personal credentials), ADR-0408 (service facades), ADR-0409 (turn identity, kernel
  code only), ADR-0411 (plugins run in the kernel's process), ADR-0091 and ADR-0094
  (privacy shield),
  ADR-0116 and ADR-0167 (memory, entity writes).
- Implementation: `byte5ai/idaria-integration-odoo` (CRM scope, second connection, drafts,
  write path, guard) and `byte5ai/idaria-agent-odoo-crm` (tools for the agent,
  instructions); the dev scenario in `scripts/dev-env/scenario.mjs`.
