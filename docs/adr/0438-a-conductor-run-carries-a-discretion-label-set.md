# 0438 — A conductor run carries a discretion label set

## Status

Accepted — superseded in part by [ADR-0443](0443-a-finished-runs-content-leaves-after-the-workflows-retention.md) (the run context's retention)

- **Date:** 2026-12-08
- **Deciders:** Owner (Marcel Wege): labels for runs get a record of their own (decided with
  ADR-0435); the owner decisions of 2026-12-09 at the end of this record are his.
- **Supersedes:** none. When accepted it extends
  [ADR-0019](0019-discretion-as-information-flow-control.md) to conductor runs, lifts the
  agent-output restriction of section 4 of
  [ADR-0435](0435-a-workflow-can-start-when-another-workflows-run-ends.md), and meets the
  condition point 10 of
  [ADR-0424](0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md) names
  for scoped tools in workflow steps.

## Context and Problem Statement

A turn carries a label set (ADR-0019): what it read, from which system, from which
conversation, with which classification and which access scope. Every egress of the turn is
checked against the whole set.

Conductor runs have no label set of their own yet. Two rules hold by restriction instead of
by mechanism: `pass` in ADR-0435 carries no agent output, and point 10 of ADR-0424 keeps
scoped tools closed in workflows.

This record gives a run a label set, so the same flow rule applies across its steps,
actions, chat posts and follow-up runs.

How does a run acquire labels, how do they travel through steps and into follow-up runs,
where are they stored, and what happens at each egress?

## Decision Drivers

- One rule. A run is checked the way a turn is (ADR-0019): the set only grows, every egress
  sees the whole set, a refused flow is refused as a whole and never redacted.
- Fail closed. A run whose labels cannot be read or stored does not hand data on.
- Sound against echoes. The default agent prompt renders the whole context
  (`Run context: …`), `{{steps.*}}` is free text in prompts and action inputs, and an action
  can return what it was given. A rule that follows single values through that is not
  enforceable.
- Stored runs keep working. A run that waits on a human step during the upgrade resumes.
- A run is durable (ADR-0128): labels survive a restart with the checkpoint they belong to.
- Deterministic and audited with label ids, never with content.
- No second flavour of the flow rule for workflows that an operator has to learn.

## Considered Options

- **A — No labels on runs** (status quo): keep the two prohibitions.
- **B — Labels on agent steps only**: each agent step result keeps its turn's labels; a
  check runs where a `steps.<agent step>` path is read.
- **C — One label set on the whole run**: the run is the unit, like a turn.
- **D — Labels per value**: follow every context field through interpolation.

## Decision Outcome

Chosen option: **C** (owner decision 1), with the labels each step added recorded on the step
row. B is unsound against action echoes and against the default prompt, D cannot be
enforced, A keeps the two restrictions and gives the flow rule no mechanism in runs.

The examples use the fictional workflows `invoice-intake` and `payment-reminder`.

### 1. The run label set

A run has one label set (`LabelSet`, the shape and serialisation of ADR-0019,
`serializeLabelSet`/`parseLabelSet`). It only grows. Everything the run hands on carries
the whole set, whichever step produced it.

### 2. How a run acquires labels

| Source | What joins the run's set | When |
|---|---|---|
| Agent step | What the step's turn would keep: `labelsToKeep` of its discretion state, so the turn's labels plus labels its egress checks were spared (`keptLabels`, ADR-0431). | When the step result is written, in the same transaction. A step that fails writes an error code and no text (ADR-0419) and adds nothing. |
| Action step: plugin tool, MCP tool | The label a tool result gets inside a turn: `source` of the declaring plugin or `mcp:<serverId>`, `restricted` when the operator declared the integration so; the `access_scope` label when the tool is registered with a scope (ADR-0424 point 10). | When the step result is written. |
| Action step: kernel action (`webhook.post`) | Nothing. | — |
| Human step | Nothing. The person answers the workflow, not a room (owner decision 5). | — |
| Trigger: a channel event (`isChannelEvent`) | The conversation's `context` label, key and readers, as a person's message carries it. | At start. |
| Trigger: an agent (`trigger_kind = 'agent'`, ADR-0129, discussions included) | `labelsToKeep` of the starting turn: the payload was written by a labelled turn. | At start. |
| Trigger: another workflow's run | See section 4. | At start. |
| Trigger: `manual`, `cron`, a non-channel `event`, inbound `webhook` | Nothing (owner decision 4). | — |

A typed action result's person fields are not in the run context (ADR-0417) and add no
`classification` label.

### 3. How labels travel inside a run

- **An agent step's turn starts with the run's set.** The kernel seeds the turn
  (the mechanism of `runWithSeededDiscretion`, as for a trigger firing and for a
  consultation's `initialLabels`). Every egress check inside that turn then sees what the
  run carries: a tool that writes to an integration, a consultation, a memory write. What
  the turn stores keeps the labels (`labelsToKeep`), as in a turn.
- **The step's turn is not checked against people when it ends.** Its answer goes into the
  run, not to a room. The check moves to where the answer leaves (section 5). This is the
  arrangement a consultation run has: its labels go to the broker, not to
  `guardAnswerEgress`.
- **An agent step of an agent is an agent egress.** Before the turn starts, the kernel runs
  `checkFlow(runLabels, { kind: 'agent', … })` with the step agent's granted systems: its
  grants must cover every `source` label, and a `classification` label refuses, as for a
  consultation. Refused: the step fails with a typed error and takes its fallback; the
  agent is not run. A run whose set is empty passes. (Owner decision 2c.) **The first
  release runs this check audit-only:** it evaluates the rule, writes the would-be refusal
  to `discretion_flow_audit` and lets the step run; the next release enforces it. Operators
  see in the audit which workflows the rule would stop. The agent egress is the only check
  with this phase; every other check of sections 3 and 5 is enforced from the start.
- **An action step is an integration egress.** For an action whose effect is `write` or
  undeclared, the kernel runs `checkFlow(runLabels, { kind: 'integration', … })` with the
  declaring plugin (or `mcp:<serverId>`) as the system and the operator's declared
  readership, before the tool is invoked. `read` and `none` are not checked, as in a turn.
  Refused: a typed action error in the sense of ADR-0419 (the step's fallback, the
  workflow's incident). `webhook.post` leaves the instance and is checked like a write to
  an integration nobody declared.
- **Action echoes need no rule.** An action that returns `{{steps.<agent>.output}}` returns
  it into a context that already carries the agent step's labels.
- **Guards and filters read, they do not copy.** A transition guard or a trigger `filter`
  may test any path. What leaves is one branch decision.
- **Nothing lowers a label.** ADR-0019 names the deterministic transformations that may;
  none is defined for a run. No exception is made here.
- **A preview** (ADR-0043) keeps its set in memory with the same rules. It stores no run
  and performs no egress.

### 4. Follow-up runs: what `pass` may carry and when labels are inherited

- **A follow-up run starts with the ending run's whole label set when its trigger maps at
  least one `pass` value that resolved.** With no `pass`, or with none that resolved, it
  starts with an empty set: `sourceRun` holds ids, an outcome, an error code and a time,
  which is system data.
- **The agent-output restriction of ADR-0435 section 4 ends.** A `pass` path may point at
  an agent step's result. The paths `transcript` and `transcriptText` stay refused (they
  are executor state, `runContext.ts`).
- **The shape bounds stay.** At most 10 entries; a string of at most 1,000 characters, a
  number, a boolean or `null`. They are bounds on what a context without a retention
  period holds (ADR-0417), not discretion bounds (owner decision 3).
- **Inheritance is transitive.** A run that inherited a set hands it on under the same
  rule. The chain bounds and the sticky channel origin of ADR-0435 are unchanged.
- **A source run without a label record** (section 6) is handled by ADR-0435 as written:
  no agent-step path, nothing inherited.

### 5. Egress of a run

| Egress | Check | When refused |
|---|---|---|
| `say` into a conversation | People egress against the run's set. The readers are the destination conversation's, enumerated at the post, with their field rights and access scopes. | Nothing of the step's text is posted. In a run a person's channel message started, the withheld line of ADR-0019 goes out (`answerWithheldText`: it says that something is withheld and nothing of what). In any other run nothing goes out: nobody asked. The step records `said: false` with the reason `discretion`, and the refusal also opens an incident on the workflow (ADR-0419; owner decision 8b). |
| Human step prompt, open notice (ADR-0422), reminder | People egress; the readers are the holders the step resolved. | The holders get the step without rendered run content, and the notice names the workflow and the step only. The step still opens: a person can decide to look at the run. |
| Plugin or MCP action with effect `write` or undeclared; `webhook.post` | Integration egress (section 3). | Typed action error, fallback, incident (ADR-0419). |
| Agent step | Agent egress (section 3). | Typed step error, fallback. |
| Outbound webhook with `include_context` | Integration egress against the subscription's target. | The delivery goes out in the default projection, without context. |
| Follow-up run | None; the labels go along (section 4). | — |
| Memory, processes, memorables, a trigger's seed written by a step's turn | The turn's own checks, on the seeded set. | As in a turn. |

Every refusal, and every allowed flow that crosses a context, writes a row to
`discretion_flow_audit` with the label ids, the reasons, the run id and the step id. No
content.

This is the withholding of ADR-0019. ADR-0431 adds one thing to it, and the run follows it:
what a step's turn was spared at its own checks (`keptLabels`) still joins the run's set, so
the run never carries less than the turn was handed.

### 6. Where the labels are stored

- `conductor_runs` gains a column for the run's label set. `conductor_run_steps` gains a
  column for the labels the step added. Both hold the serialised form of ADR-0019.
- **This needs conductor migration 0021** (series `src/conductor/migrations/`). It holds both columns and, if chosen, the audit column below.
- The run's set is written in the transaction that writes the step result (the checkpoint
  of ADR-0128). A step whose labels cannot be stored fails; its result is not written.
- A stored set that cannot be parsed is a label nobody may read (fail closed, as for a
  turn).
- **Runs from before the migration have no label record** (`NULL`, distinct from an empty
  set). They run by the rules in force before the migration: no seeding, no checks of sections 3 and 5,
  `pass` as in ADR-0435, scoped tools closed. A waiting run resumes unchanged. No run is
  labelled after the fact.
- `context` labels name readers by user id. The stored sets are person data: the user
  purge (ADR-0186, ADR-0426) has to reach both columns.
- `discretion_flow_audit` needs a way to name a run and a step where it names a turn
  today. Whether that is a column or the existing target field is an implementation
  question; a column would be part of the same migration.

### 7. Scoped tools in workflow steps

With the run's set stored and checked, the reason `audienceOf` gives for `closed` no longer
holds: a scoped tool's result adds its `access_scope` label to the run, and section 5 asks
every recipient for the scope. Turning `scopedToolsInWorkflows` on is the step ADR-0424
describes. The switch is not part of this implementation (owner decision 6b): it follows in a separate step after the labels ran in production.

### Consequences

- 🟢 **Good:** The flows inside a run are checked: agent to agent, run to integration, run
  to chat, run to an outside webhook.
- 🟢 **Good:** Echoes of agent output through actions are covered by construction, not by a
  path filter.
- 🟢 **Good:** Agent output can be handed to a follow-up workflow. Processes can be split
  into small workflows without losing the labels.
- 🟢 **Good:** One rule for turns and runs, one serialisation, one audit table. The step
  row says which step made a run strict.
- 🟢 **Good:** The condition for scoped tools in workflows is met.
- 🔴 **Bad (behaviour change):** A published workflow can start to fail. An agent step
  whose agent has no grant for a system an earlier step read is refused. A write action or
  a `webhook.post` after a step that read a restricted system, a classified field or
  another conversation is refused until the operator declares a readership. An
  `include_context` webhook can lose its context.
- 🔴 **Bad:** Conservative by design, as ADR-0019 is: a long run becomes strict and cannot
  shed a label. One step that recalls a one-to-one chat keeps every later post of that run
  out of a group chat.
- 🔴 **Bad:** A step's answer enters the run with its labels instead of being checked
  against people when the step's turn ends. It is held at every egress, but the run view
  shows it to operators, who read run contexts already.
- 🔴 **Accepted residual risks:**
  - **Labels are per run, not per value.** A run is refused for a label whose data the
    egress does not contain. The step row helps to find the cause; it does not narrow the
    check.
  - **An action's output is labelled by its system only.** What a plugin returns from its
    own process memory or from files it read outside a turn (the residuals of ADR-0436)
    carries no label of the room it came from.
  - **Unlabelled inputs.** Start payloads of `manual`, `cron`, non-channel events and
    inbound webhooks, human step answers and the graph's own texts carry no label. An
    operator or an outside system can put a room's content there.
  - **One bit per guard and filter** about data that is not passed on (as in ADR-0435).
  - **Runs without a label record** run without these checks until they end.
  - **Turn residuals carry over.** A step that runs on the subscription-CLI path, and
    inner calls of sub-agents, carry no discretion state yet
    (`docs/security-architecture.md`); such a step adds an incomplete set.
  - **Stored reader lists age.** A `context` label keeps the readers the room had when it
    was written. The destination's readers are enumerated at each egress; the label's are
    not.
  - **Stored outbound deliveries.** A delivery that passed the check stays in
    `conductor_webhook_deliveries` for its retention period (ADR-0041) without labels.
  - **`pass` values in a context without a retention period.** An agent's answer can hold
    personal data; a mapped value lives in the follow-up's context like the agent step's
    result lives in the first run's.
- ⚪ **Neutral:** `docs/security-architecture.md` (discretion section, residual list) and
  `docs/middleware-agent-handoff.md` are updated with the implementation, and ADR-0435
  gets an amendment note when this record is accepted.
- ⚪ **Neutral:** The run view in `idaria-admin` should show a step's added labels and a
  refused egress by reason.

## Pros and Cons of the Options

### A — No labels on runs

- 🟢 No migration, no behaviour change.
- 🔴 The flow rule has no mechanism inside a run: agent to agent, run to integration and run
  to chat rest on restrictions.
- 🔴 Agent output cannot cross into a follow-up run; scoped tools stay closed in
  workflows.
- 🔴 The echo residual of ADR-0435 stays, held only by "only an operator can build it".

### B — Labels on agent steps only

- 🟢 Precise where it works: a post that reads no agent step is not refused.
- 🟢 Smaller change: one column on the step row.
- 🔴 Unsound. The default agent prompt renders the whole context, and an action that
  echoes an agent's output returns it without labels. Closing that needs every reader of
  the context to be parsed for `steps.*` paths, which is option D.
- 🔴 Action outputs and trigger payloads have no place for their labels, so scoped tools
  in action steps stay closed.

### C — One label set on the whole run

- 🟢 The rule of a turn, applied to a run: sound against echoes and free-text
  interpolation without tracing either.
- 🟢 Every source of labels has one place to put them; follow-up runs inherit one set.
- 🔴 Coarse: one labelled step makes the rest of the run strict.
- 🔴 Existing workflows can start to fail (see the consequences).

### D — Labels per value

- 🟢 The most precise: only what is actually rendered is checked.
- 🔴 Not enforceable. Model output cannot be traced token by token (ADR-0019), a prompt
  is free text, and an action is a black box between its input and its output.
- 🔴 A taint engine over JSON paths, templates and predicates for every step kind.

## Owner decisions (2026-12-09)

Decided by Marcel Wege on 2026-12-09.

| # | Question | Chosen option |
|---|---|---|
| 1 | Which option? | **C**, whole run, with the added labels per step row |
| 2 | An agent step after a step that read a system the step's agent holds no grant for | **(c)** the agent egress rule of ADR-0019, one release audit-only, then enforced: one rule in the end, and operators see in the audit which workflows would stop |
| 3 | The shape bounds of `pass` once labels are inherited | **(a)** keep 10 scalars of at most 1,000 characters: the bound is about retention (ADR-0417) |
| 4 | Labels for start payloads of plugin events and inbound webhooks | **(a)** none: a `source` label needs the emitter known for every event, which ADR-0042 does not give |
| 5 | Labels for a human step's answer | **(a)** none: an answer is addressed to the workflow |
| 6 | Scoped tools in workflow steps (ADR-0424 point 10) | **(b)** a separate step after the labels ran in production |
| 7 | When a follow-up run inherits | **(a)** only when a `pass` value resolved: without `pass` only system data crosses |
| 8 | A refused `say` in an unattended run | **(b)** recorded on the step, audited, and an incident on the workflow (ADR-0419): nobody watches the chat of an unattended run |

## More Information

- Records: [ADR-0019](0019-discretion-as-information-flow-control.md) (labels and the flow
  rule), [ADR-0431](0431-a-consultation-whose-member-can-write-carries-only-this-conversations-labels.md)
  (`keptLabels`), [ADR-0435](0435-a-workflow-can-start-when-another-workflows-run-ends.md)
  (section 4 and its residual risks),
  [ADR-0436](0436-plugin-memory-files-keep-turn-labels-outside-a-turn-only-bundled-modules-read-them.md)
  (labels outside a turn),
  [ADR-0424](0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md)
  (points 8 to 10),
  [ADR-0043](0043-draft-previews-run-agent-steps-as-tool-less-turns.md) (previews),
  [ADR-0419](0419-action-errors-are-typed-take-the-steps-fallback-and-open-a-workflow-incident.md)
  (typed errors and incidents),
  [ADR-0417](0417-a-workflow-shows-its-steps-phases-and-typed-action-results.md) (run
  context and retention),
  [ADR-0128](0128-conductor-durable-runs-lease-fencing-and-reconcile.md) (checkpoints),
  [ADR-0125](0125-conductor-action-steps-flat-ids-in-the-operator-trust-class.md) (action
  steps), [ADR-0127](0127-conductor-channel-origin-binds-agent-steps.md) and
  [ADR-0028](0028-channel-triggered-workflows-start-only-for-the-addressed-agent.md)
  (channel origin, unchanged),
  [ADR-0022](0022-native-facilitators-as-an-archetype-plugin.md) (a facilitator is never a
  workflow step, unchanged).
- Code read for this record: `middleware/src/conductor/realStepEffects.ts` (`runAgentStep`,
  `runActionStep`, `audienceOf`, `publish`), `runStore.ts`, `runContext.ts`,
  `webhookPayload.ts`, `workflowCompletionRouter.ts`;
  `middleware/packages/harness-orchestrator/src/discretion/` (`labels.ts`, `flowRule.ts`,
  `turnLabels.ts`, `seededTurn.ts`); `discretionTurnFields` and `guardAnswerEgress` in
  `orchestrator.ts`; `middleware/src/consultation/consultationBroker.ts`.
- `docs/security-architecture.md`: "Discretion: labels at entry, flow rule at every
  egress" and the residual list below it.
- No code changes with this record. The implementation is its own issue, per the owner
  decisions above.
