# 0431 — A consultation whose member can write carries only this conversation's labels

## Status

Accepted

- **Date:** 2026-12-08
- **Deciders:** Owner (byte5), issue byte5ai/idaria#2607
- **Supersedes:** none
- **Amends:** [ADR-0019](0019-discretion-as-information-flow-control.md) in "a label is
  lowered only by a named deterministic transformation": one stated exception, for the
  labels a writing team member starts with.
  [ADR-0387](0387-a-team-assignment-lets-the-lead-ask-its-members-with-their-own-rights.md)
  in what a member starts with (next to item 7) and in "Discretion … the request reaches
  the member only when the member may receive what the lead's turn holds" under "What does
  not change": the check stays, the labels the member's run starts with change.
- **Works with:** rule 4 of
  [ADR-0421](0421-crm-writes-go-through-a-preview-draft-bound-to-the-asking-person.md),
  [ADR-0390](0390-a-turn-keeps-what-colleagues-contributed-and-the-tail-shows-it-as-theirs.md),
  [ADR-0005](0005-two-phase-confirmation-for-writes.md).

## Context and Problem Statement

byte5's sales team is a lead that talks to people and one member that holds the Odoo CRM
and writes to it (the CRM agent of `idaria-integration-odoo` 0.9.0, ADR-0421). A person
asks the lead, the lead consults its member (ADR-0387), the member proposes a draft, the
person confirms, the member writes.

The member's run starts with every label the lead's turn read
(`initialLabels = request.labels` in `consultationBroker.ts`). A lead recalls, so its turn
holds `context` labels of other conversations. At the write, `guardIntegrationEgress`
checks every label of the member's turn against the integration (`checkFlow` with
`kind: 'integration'`). For a `context` label of another conversation, `checkContext`
demands `readersWithin(readership.readers, label.readers)`: the integration's declared
readers must lie within the readers of that conversation.

The CRM's readership is the members of the sales chat, sensitivity internal. It does not
lie within, say, a person's earlier one-to-one chat with the lead. The write is
refused (`integration_readership`). Seen in the sales-team E2E on `idaria-dev` (finding
B10, issue #2607): "the person asks the lead, the member writes after the person
confirmed" never works. Writing works only when the person addresses the CRM agent
directly, because that turn holds no recall of the lead.

What does a team member that can write start with, so that a write through the lead is
possible and the flow rule stays a rule?

## Decision Drivers

- A team with a writing member must work through its lead; that is what the team is for
  (ADR-0387, ADR-0421 rule 4).
- Nothing reaches the member that the people in the current room may not know.
- The member needs the lead's request. The person's bare "yes" in the confirm turn does not
  say what to confirm.
- Reads stay as they are. No rule for a member that only reads is loosened.
- Restricted systems and classified fields keep their own checks.
- Deterministic, read fresh per call, fail strict where the kernel cannot tell.
- What is dropped is audited, with label ids, never with content.

## Considered Options

- **A — A writing member starts without the context labels of other conversations; it is
  still asked with the lead's wording** (owner decision)
- **B — A writing member is always asked with the person's own message** (item 7 of
  ADR-0387 for every consultation of a member that can write)
- **C — Keep it as it is:** a person writes by addressing the member directly
- **D — The operator declares a readership wide enough**

## Decision Outcome

Chosen option: **A** (owner decision, 2026-12-08).

**A consultation whose member turn can write through an integration carries only the
labels of the current conversation, not labels from recall.** In detail:

1. **Team consultations only.** The rule applies to a team consultation in the sense of
   ADR-0387 (lead → direct member, `inTeam`). An ordinary consultation under a grant
   (ADR-0018, ADR-0382) is unchanged: there the member uses only systems the lead holds
   itself, so the lead could write itself. **Not decided here.**
2. **"Can write through an integration."** The member holds at least one enabled plugin
   grant whose manifest declares a tool with `side_effects: write`. The question is asked per
   plugin, from the manifest only.
   - Base modules do not count (`baseModuleSystems`), nor does a grant that is switched off.
   - A plugin that declares no tool effects, or that is not in the catalog, does not count.
     Such a member keeps the lead's full labels: the old, stricter behaviour. (The
     integration egress still checks an undeclared tool like a write; this rule only
     decides who is narrowed, and in doubt nobody is.)
   - Writes declared only at runtime (`writeCapabilities`, `ToolRegistrationOptions.sideEffects`)
     are not seen here: the stricter behaviour again.
   - MCP tools of the member's own grants are not offered in a consultation run at all
     (`consultationAllowsTool`), so they play no part.
   - Once a member counts as writing, every integration egress of its run sees the narrowed
     set, not only the tool that made it a writer.
   - The broker reads this fresh per call through a dependency
     (`ConsultationBrokerDeps.pluginMayWrite`, answered by `DiscretionStore.pluginMayWrite`
     from the declared tool effects; `memberMayWrite` in the broker). Without the
     dependency no member counts as writing and nothing changes (fail strict).
3. **What the member starts with.** From the lead's label set, every `context` label whose
   key is not the current conversation (`request.contextKey`) is dropped
   (`currentConversationOnly`, `writingMemberLabels`).
   - `source` labels stay. A restricted system the lead read still needs the integration's
     `acceptsSystems` at the write.
   - `classification` labels stay. A classified field still refuses the consultation at
     the inbound check, unchanged (`classification_not_accepted`).
   - Without a current conversation key (no origin and no owner) nothing is dropped.
4. **The inbound check runs first, on the full set.**
   `checkFlow(request.labels, { kind: 'agent', … })` in `check` still reads everything the
   lead's turn holds, before anything is dropped. Knowledge from another conversation
   passes it only when every reader of this room may know it
   (`readersWithin(request.readers, label.readers)`); otherwise the consultation is refused
   as before (`readers_not_covered`). So nothing goes to the member that the room may not
   know. In the sales group chat, what the lead recalled from a one-to-one chat still
   refuses the consultation.
5. **The member is asked with the lead's wording.** That is the deliberate difference to
   item 7 of ADR-0387, where only the person's message passes. The write needs the lead's
   request: "create the opportunity for …", "the person confirms the draft".
6. **Item 7 of ADR-0387 wins where it applies too.** When the inbound check fails only on a
   source the member does not hold, the member is asked with the person's message and
   starts with the conversation label only, as before. This rule then adds nothing.
7. **Audit.** When labels were dropped, the broker writes one discretion audit row:
   `egress: 'agent'`, `allowed: true`, target = the member's slug, labels = the ids of the
   dropped labels, and the marker `write_member_current_conversation`
   (`WRITE_MEMBER_CURRENT_CONVERSATION`) in `violations`. Label ids only, never content.
8. **Everything else of the member's run is unchanged.**
   - Labels the member reads itself (its own tools, its own recall under a grant with
     `discreet` memory) join its turn as before and are checked at its write as before.
   - Its answer back to the lead goes through the agent egress with the labels its run
     reports.
   - The people egress of the member's own message checks the room as before.
   - A consulted member writes no memory through the kernel's `memory` tool (ADR-0018).
     Whatever its run stores with labels all the same (a process through a plugin's
     `processMemory@1`, a note of the labelled memory store, a memorable, a trigger's seed)
     keeps the dropped labels as well: they travel as `keptLabels` on the consultation scope into the run's
     `DiscretionTurnState`, and every path that stores labels takes `labelsToKeep` (the
     turn's labels plus these). The egress checks of the run do not see them. So a later
     turn that reuses what the member stored is checked as strictly as before.
   - The lead's own turn keeps its full label set. Nothing is dropped there, so the lead's
     answer, its memory writes and what it keeps of its member's contribution (ADR-0390)
     are labelled as before.

**The exception to ADR-0019, stated.** ADR-0019 lets a label be lowered only by a named
deterministic transformation (privacy shield masking, a deterministic aggregate). Here the
lead's wording goes to the member unchanged and the context labels of other conversations
do not go with it. No transformation removed the knowledge. This is an explicit owner
exception for one egress: the labels a writing team member starts with. It does not extend
to any other egress, and it is no precedent for dropping labels elsewhere.

### Consequences

- 🟢 **Good:** "The person asks the lead, the member writes after the person confirmed"
  works. A lead that recalls does not lock its writing member out.
- 🟢 **Good:** Reads are untouched. A member that only reads starts with the lead's full
  labels, and so does every consultation outside a team.
- 🟢 **Good:** One place decides (the broker, per call), from the same declaration the
  integration egress already uses. No setting, no migration.
- 🔴 **Accepted residual risk — recalled knowledge can be written to wider readers.** The
  lead's wording may contain knowledge it recalled from another conversation. With this
  rule the member can write it into an integration whose readers are wider than that
  conversation's readers. Example: a person told the lead something in a one-to-one
  chat; in a later chat of their own with the lead they ask for an opportunity; the lead's
  request to the member repeats it; it lands in a CRM the whole sales team reads. Before
  this ADR the flow rule refused that write. The bounds:
  - (a) the inbound check (item 4): every reader of the current room may know it;
  - (b) `source` and `classification` labels stay (item 3);
  - (c) for CRM writes the person sees the preview word for word and confirms it in a
    later turn (ADR-0421 rules 2 and 3). Other write integrations rely on their own
    confirmation under ADR-0005, which the kernel does not enforce (ADR-0421 rule 9). For
    them bound (c) is as strong as the connector made it.
- 🔴 **Accepted residual risk — the audit names labels, not what was written.** The row of
  item 7 says which context labels were dropped for which member. Whether the lead's
  wording actually carried that knowledge, and whether it reached the integration, is not
  recorded.
- 🔴 **Bad (accepted):** a member whose plugin declares no tool effects, or declares its
  writes only at runtime, is not narrowed: its writes through the lead stay refused once
  the lead recalled. Declaring `side_effects: write` in the manifest ends it.
- ⚪ **Neutral:** the broker's audit row is written under the lead's turn; the member's
  integration-egress row no longer shows the recalled conversations. The two are linked
  through the consultation ledger (`toTurnId`).
- ⚪ **Neutral:** the rule keys on what the member *can* do, not on what this run does. A
  member with a write tool that only reads in a given run starts with the narrower set
  too. Reads are not checked against recalled context labels at the integration egress
  anyway (`guardIntegrationEgress` returns early for `read` and `none`).
- ⚪ **Neutral:** ordinary consultations under a grant with a writing member are not
  decided (item 1). If the same refusal shows there, it needs its own record.

## Pros and Cons of the Options

### A — Drop foreign context labels for a writing member, keep the lead's wording

- 🟢 The write through the lead works, also in the confirm turn.
- 🟢 The inbound check on the full label set still bounds what the member gets.
- 🟢 `source` and `classification` labels keep their checks at the write.
- 🔴 Lowers a label without a transformation: an exception to ADR-0019 that has to be
  carried and explained.
- 🔴 The residual risk above: recalled knowledge in the lead's wording can reach wider
  readers.

### B — Always ask a writing member with the person's own message

- 🟢 Clean: nothing the lead read reaches the member, so the flow rule holds without an
  exception (the reasoning of ADR-0387 item 7).
- 🔴 The confirm turn reaches the member as a bare "yes" without the lead's context. The
  member cannot tell what to confirm.
- 🔴 The lead's work is lost on the way: which partner it resolved, which opportunity the
  note belongs to.

### C — Keep it as it is

- 🟢 No exception to ADR-0019.
- 🔴 Writing through the lead never works once the lead recalled anything from another
  conversation. ADR-0421 rule 4 describes a way that does not exist in practice.
- 🔴 The person has to know the member and be allowed to address it (ADR-0387 item 4).

### D — An operator-declared readership wide enough

- 🟢 Stays inside ADR-0019: the operator's declaration decides.
- 🔴 Does not help. `readersWithin(readership.readers, label.readers)` asks that the
  integration's readers lie within the other conversation's readers. A one-to-one chat's
  readers never cover the sales chat; a wider readership makes it worse, not better.

## More Information

- Issue byte5ai/idaria#2607 (sales-team E2E on `idaria-dev`, finding B10).
- Refines [ADR-0019](0019-discretion-as-information-flow-control.md) (the flow rule at the
  integration egress) and
  [ADR-0387](0387-a-team-assignment-lets-the-lead-ask-its-members-with-their-own-rights.md)
  (what a member starts with; items 2, 3, 5, 7 and 9 are otherwise unchanged).
- Works with rule 4 of
  [ADR-0421](0421-crm-writes-go-through-a-preview-draft-bound-to-the-asking-person.md)
  ("In a team": the draft binds to the person who asked the lead) and with
  [ADR-0390](0390-a-turn-keeps-what-colleagues-contributed-and-the-tail-shows-it-as-theirs.md)
  (what the lead keeps of its member's contribution). Consistent with
  [ADR-0005](0005-two-phase-confirmation-for-writes.md): the human confirmation is bound
  (c), not replaced.
- Unchanged: [ADR-0018](0018-consultation-instead-of-delegation.md) and
  [ADR-0382](0382-consult-offers-only-colleagues-available-to-the-asker.md) for ordinary
  consultations.
- Code: `writingMemberLabels`, `memberMayWrite`, `currentConversationOnly` and
  `WRITE_MEMBER_CURRENT_CONVERSATION` in `middleware/src/consultation/consultationBroker.ts`;
  `keptLabels` on `ConsultationRunScope` and `DiscretionTurnState`, `labelsToKeep` in
  `.../discretion/turnLabels.ts`;
  `pluginMayWrite` in `middleware/src/discretion/discretionStore.ts`, wired in
  `middleware/src/index.ts`. The checks it rests on: `checkContext` in
  `middleware/packages/harness-orchestrator/src/discretion/flowRule.ts`,
  `guardIntegrationEgress` in `.../discretion/toolFlow.ts`.
- Tests: `middleware/test/consultation/consultationBroker.test.ts` ("ADR-0431: a member that can
  write starts with this conversation's labels"), `middleware/test/discretion/toolEffects.test.ts`
  (`pluginMayWrite`), `middleware/test/discretion/keptLabels.test.ts` (what the member stores),
  `middleware/test/consultation/consultationEnvelope.test.ts` ("ADR-0431 …", the scope's kept
  labels reach the member run's state).
