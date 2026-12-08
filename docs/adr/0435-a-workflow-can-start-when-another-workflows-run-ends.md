# 0435 — A workflow can start when another workflow's run ends; `channel` and `agent` are no declared trigger kinds

## Status

Proposed

- **Date:** 2026-12-08
- **Amended:** 2026-12-08, version 2 (#2669): exactly once through evaluation marks, a
  reconciliation pass and a unique key (section 1, section 6, residual risks). Planned in
  version 1 as its follow-up; no new record.
- **Deciders:** Owner (Marcel Wege), variant B of issue #2638, and the eight open points
  of the draft decided on 2026-12-08 (at-most-once in version 1, ids/status/scalars only,
  sticky channel origin, the bounds below); idaria maintainers.
- **Supersedes:** — (extends
  [ADR-0028](0028-channel-triggered-workflows-start-only-for-the-addressed-agent.md),
  [ADR-0127](0127-conductor-channel-origin-binds-agent-steps.md) and
  [ADR-0419](0419-action-errors-are-typed-take-the-steps-fallback-and-open-a-workflow-incident.md);
  records a deviation from Spec 005 FR-008)

## Context and Problem Statement

A workflow graph declares how it starts in `graph.triggers[]`. The declared kinds are
`manual`, `cron`, `channel`, `agent`, `webhook`, `workflow` and `event`
(`Trigger.kind`, `middleware/packages/conductor-core/src/types.ts`; the same list in
`src/schema.ts` and `schema/conductor-graph.schema.json`). Three of them start nothing:

| Declared kind | What starts a run today |
|---|---|
| `manual` | `POST /:slug/runs` (`routes.ts`); the route does not read the declared triggers |
| `cron` | `ConductorScheduleWorker`, from the schedules reconciled at publish |
| `event`, `webhook` | `ConductorEventRouter.emit` (`eventRouter.ts`); it matches these two kinds and no other |
| `channel` | nothing |
| `agent` | nothing |
| `workflow` | nothing |

A graph with one of the last three passes `validate` and `validatePublishGraph`, is published,
and never runs. Nobody is told (issue #2638).

Two things must not be confused:

- **The declared trigger kind** is `Trigger.kind` in a graph. This record is about it.
- **The trigger kind of a run** is `conductor_runs.trigger_kind` (`TriggerKind` in
  `middleware/src/conductor/runStore.ts`, today a second copy of the same union). It says how
  one run was started. `'agent'` is written there today by `ephemeralRunService.ts` for a run
  an agent started from a curated pattern
  ([ADR-0129](0129-conductor-ephemeral-workflows-only-from-curated-patterns.md)). `'channel'`
  and `'workflow'` are never written.

What exists and is reused:

- A message to a bot already starts workflows: the channel emits a domain event (`teams.*`),
  a workflow subscribes with an `event` trigger, and ADR-0028 and ADR-0127 bind the run to
  the addressed agent.
- A run's end is already observed in one place: `finalizeIfEnded` (`runExecutor.ts`) calls
  `notifyRunEnded` once for a terminal run. The hook in `conductor/index.ts` sends
  the outbound webhooks `run.completed`, `run.failed` and `run.cancelled`
  (`webhookEvents.ts`), reaps ephemeral workflows and updates the workflow's incident
  (ADR-0419). The hook is fire-and-forget after the terminal status is committed; the webhook
  path has a reconciliation pass for a process that dies in that window.
- A conductor run carries **no discretion labels**. Nothing under `middleware/src/conductor/`
  reads or writes a label set, and `packages/harness-orchestrator/src/discretion` knows no
  run. An agent step is a turn of its agent, and that turn has its label set
  ([ADR-0019](0019-discretion-as-information-flow-control.md)); what the turn returns into
  `run.context.steps.<id>` has none.
- The run context has no retention period
  ([ADR-0417](0417-a-workflow-shows-its-steps-phases-and-typed-action-results.md)): an
  action's `output` "must carry no personal data"; person fields live in the step row and
  leave after `graph.retention.personalDataDays`.

Which of the three dead kinds become real, in which shape, and how is a chain of workflows
kept from looping, from widening an agent's rights and from carrying data past its labels?

## Decision Drivers

- A declared trigger starts a run or is refused at publish. A trigger that is accepted and
  never fires is the defect.
- Spec 005 FR-008 names workflow→workflow as a required start trigger; operators ask for it
  ("when the intake is done, start the reminder process").
- A chain needs a hard bound. A workflow that starts itself through a second one must be
  impossible to publish, and harmless if it gets published anyway.
- A follow-up run must not be a way around ADR-0028/0127 (a message to one agent's bot makes
  another agent act) or around ADR-0019 (data leaves the context it was labelled in).
- The run context is read by later prompts and is kept without a period. What crosses from
  one run into another must be small and chosen.
- Stored graphs are not rewritten. A graph that was published stays readable and its run
  history stays intact.
- An unattended start that does not happen must be visible (ADR-0419).

## Considered Options

- **A — Remove `channel`, `agent` and `workflow` from the declared kinds**
- **B — Wire `workflow`; refuse `channel` and `agent` in new graph versions**
- **C — Wire all three**

## Decision Outcome

Chosen option: **B**. `workflow` covers a need no other mechanism covers. `channel` is
already served by `event` triggers on channel events, with the origin rules in place.
`agent` would let an agent start any published workflow, which is a decision about
delegation ([ADR-0018](0018-consultation-instead-of-delegation.md),
[ADR-0020](0020-proactive-agents-with-bounded-triggers.md)) and not a wiring task.

The examples use the fictional workflows `invoice-intake` and `payment-reminder`.

### 1. The `workflow` trigger

```json
{
  "id": "after-intake",
  "kind": "workflow",
  "sourceWorkflows": ["invoice-intake"],
  "outcomes": ["completed"],
  "filter": { "op": "gt", "path": "ctx.steps.read.data.openCount", "value": 0 },
  "pass": { "batchId": "steps.read.data.batchId" }
}
```

| Field | Rule |
|---|---|
| `sourceWorkflows` | Required. 1 to 10 workflow **slugs**, no pattern, no wildcard. Each must exist at publish and must not carry the ephemeral prefix (`eph-`). The workflow's own slug is refused. Slugs, because every other start path names a workflow by slug (`startRun({ slug })`) and a graph stays portable. |
| `outcomes` | Optional. A non-empty subset of `completed`, `failed`. Absent means `["completed"]`. `cancelled` is not a value (see 5). |
| `filter` | Optional. The existing `Predicate`, evaluated with `evaluatePredicate` against `{ ctx: <final context of the ending run>, stepResult: <the sourceRun object below> }`. Absent means always. An unresolvable path is `false`, as everywhere. |
| `pass` | Optional. At most 10 entries `targetKey → dot-path into the ending run's context`. See 4. |

`sourceWorkflows`, `outcomes` and `pass` are valid only on `kind: 'workflow'`; `eventId`,
`cron` and `timezone` are refused on it. New validation codes: `unknown_workflow_ref`,
`invalid_workflow_trigger`.

**What the follow-up run receives.** Its initial context is exactly:

```json
{
  "sourceRun": {
    "runId": "…",
    "workflowSlug": "invoice-intake",
    "outcome": "completed",
    "errorCode": null,
    "errorCategory": null,
    "endedAt": "2026-12-08T09:14:03.000Z"
  },
  "input": { "batchId": "B-2291" }
}
```

- The ending run's **context is not passed**. This is the same default as the outbound
  webhook (`projectRunEventPayload`, `include_context` off): a context holds what people
  typed into approval steps and what agents answered.
- `errorCode` and the derived `errorCategory` (`runErrorCategory`, ADR-0419) are set for
  `failed`. The **error message is never passed**: ADR-0419 keeps foreign text out of run
  contexts, and that holds across runs.
- `input` holds the `pass` fields and is absent without `pass`.
- The context goes through `sanitizeRunContext` like every start payload.

**Where it fires.** A run that reaches `completed` or `failed` is
evaluated once against the active version of every enabled workflow that declares a
`workflow` trigger naming its slug. This is an internal source of the conductor. It is
**not** an event id on `ConductorEventRouter`: event ids belong to their sender
([ADR-0042](0042-conductor-event-ids-belong-to-the-sender.md)), and an id `run.completed` on
that bus could be emitted by the operator emit route or a plugin and would fake a run's end.
Previews start nothing: they store no run and never reach `notifyRunEnded` (ADR-0043; the
never-set `is_dry_run` column is no longer read, #2640). Runs of
ephemeral workflows start nothing.

**At most one start per ending run and target (version 1).** The evaluation runs once, in
the `notifyRunEnded` hook, in the process that ended the run. Before it starts a follow-up it
takes a transaction-scoped advisory lock on (source run id, target workflow) and looks for a
run of the target whose `triggerSource.sourceRunId` is the source run; if one exists it
starts nothing. That covers the known double call of `notifyRunEnded` in the
expire-versus-cancel race without a schema change (transaction-scoped locks only, as the
pooled database requires). Version 1 needs **no migration**.

In version 1 a run that ended while the process died between the commit and the hook was
**not evaluated**: its follow-up never started, and nothing recorded that it was missed.

**Exactly once (version 2, #2669, conductor migration 0020).** The follow-up named in
version 1 is in place:

- **Evaluation marks on the source run.** Before it evaluates, the router claims the run
  (`follow_ups_claimed_at`); after every target was evaluated it marks the run done
  (`follow_ups_evaluated_at`). A second `notifyRunEnded` call does not get the claim and
  does nothing, so a bound hit is no longer reported twice. A target that fails
  unexpectedly leaves the run unmarked.
- **Reconciliation pass.** Every process looks once a minute for runs that ended
  `completed` or `failed` in the last **24 hours** (the outbound webhooks' window), are not
  marked done, and have no claim or one older than 5 minutes, and evaluates them like the
  hook. It leaves a run alone for 30 seconds after its end, the hook's time.
- **Unique key on the follow-up.** `triggerSource.targetWorkflowId` is written, and a
  unique partial index on (`sourceRunId`, `targetWorkflowId`) of `workflow` runs is the
  second line behind the lookup under the advisory lock. An evaluation that runs again
  after a lost claim starts only the targets still missing.
- Runs that had ended before the migration count as evaluated; nothing is caught up from
  version 1.

A caught-up evaluation reads the target as it is when it runs: its active version, and
whether it is enabled. This is the one case where a target enabled after the source run
ended can still be started (within the 24 hours, and only for an evaluation that was
lost).

### 2. Loop protection

Three bounds, each enforced by the kernel and independent of the others.

| Bound | Value | Publish | Run time |
|---|---|---|---|
| No cycle | a workflow never appears twice in a chain | The publish builds the directed graph of `workflow` triggers over the active versions of all workflows plus the graph being published and refuses a cycle with `workflow_trigger_cycle`, naming the slugs. A self-reference is a cycle. | The follow-up's `triggerSource.chain` lists the workflow ids before it. A target that is already in the chain, or is the ending run's own workflow, is not started. |
| Chain depth | **3** follow-ups after the first run | A chain longer than 3 is a publish **warning** (`workflow_trigger_chain_long`), because the same workflow can also be started alone. | `triggerSource.depth` is 1 for the first follow-up. A run with depth 3 starts no follow-up. |
| Rate | **60 starts per rolling 60 minutes** per (source workflow, target workflow) | — | Counted from the stored runs (`trigger_kind = 'workflow'`), so it survives a restart and needs no counter of its own. The 61st start is not made. |

The rate matches the densest schedule the conductor accepts (one cron slot per minute,
`CONDUCTOR_CRON_MIN_GAP_SECONDS`): a chain behind an every-minute schedule is not cut.

`triggerSource` of a follow-up run:

```json
{
  "sourceRunId": "…",
  "sourceWorkflowId": "…",
  "sourceWorkflowSlug": "invoice-intake",
  "outcome": "completed",
  "triggerId": "after-intake",
  "depth": 1,
  "chain": ["<workflow id of invoice-intake>"],
  "origin": null
}
```

`triggerSource` is written by the kernel only; no payload reaches it.

**When a bound hits**, no run is started, the reason is logged with source run, target and
bound, and an incident is opened on the **target** workflow through the path ADR-0419 has for
a start that failed before a run existed. `ConductorRunErrorCode` gains three codes, all in
category `workflow`:

| Code | When |
|---|---|
| `trigger_cycle` | the target is already in the chain |
| `trigger_chain_too_deep` | the ending run has depth 3 |
| `trigger_rate_limited` | the pair has 60 starts in the last 60 minutes |

No message goes to people and no admin audit row is written: no operator acted (ADR-0419:
who is told through which channel is its own decision). These are not incidents: a filter
that does not match, an outcome that is not listed, and a target that is disabled or has no
active version. The last case is logged as suppressed with `workflow_disabled`, which is
what FR-009 asks for.

### 3. Identity and rights of the follow-up run

- The run's trigger kind is **`'workflow'`**. It is an unattended run in the sense of
  ADR-0419 (`triggerKind !== 'manual'`) and of
  [ADR-0206](0206-unattended-mcp-callers-get-typed-outcomes-and-start-no-interaction.md).
- **Nothing is inherited.** The follow-up runs the active version of its own workflow.
  Agent steps run as their configured agents with those agents' envelopes, human steps
  resolve their own roles and principals, action steps run in the operator trust class
  ([ADR-0125](0125-conductor-action-steps-flat-ids-in-the-operator-trust-class.md)). The
  person who started the first run, the people who answered its human steps and the first
  run's bound conversation are not part of the follow-up. `sourceRun` names no person.
- **The authority is the operator's publish.** Both workflows were published by someone with
  the operator right, and the trigger sits in the target: a workflow decides what may start
  it; no workflow can make another one run by naming it.
- **A channel origin is sticky.** Without a rule, a message to the bot of agent A could
  start a workflow whose agent steps are all A (ADR-0028 allows it), and its end could start
  a second workflow that runs as agent B. With a `pass` field the sender's text would reach
  B. ADR-0127's check would not see it, because the second run's trigger kind is not `event`.
  Therefore:
  - If the ending run was started by a channel event (`isChannelEvent`), or carries an
    `origin` itself, the follow-up's `triggerSource.origin` is
    `{ "eventId": "teams.…", "addressedAgent": "<slug>" }`, resolved once at the first hop
    with `addressedAgentForEvent` and copied unchanged down the chain.
  - A follow-up with an origin is started only if `foreignAgentSteps(graph, addressedAgent)`
    is empty: the rule of ADR-0028, applied at each hop. Otherwise it is skipped and logged
    with workflow, addressed agent and step agents. This is a refused flow, not an incident.
  - If the addressed agent cannot be resolved, a follow-up that has agent steps is not
    started (ADR-0127: an origin that cannot be established is refused, not guessed).
  - The step rule stays the second line: `assertChannelOriginAllows` reads
    `triggerSource.origin` for a `'workflow'` run and refuses an agent step of another agent.
  - A chain that began with `manual`, `cron`, a non-channel `event` or `webhook` has
    `origin: null`, and ADR-0028 does not apply to it, as it does not apply to those runs
    today.

### 4. Discretion: what crosses from one run to the next

The kernel cannot carry labels from one run to another today, because a run has none. Until
it can, the rule of ADR-0019 ("every output carries the whole label set") is kept by not
letting labelled data cross:

- **Default: identifiers and status only.** `sourceRun` holds a run id, a slug, an outcome,
  an error code and a time. That is system data and needs no label.
- **`pass` is an explicit, bounded mapping.** At most 10 fields. A value must be a string of
  at most 1,000 characters, a number, a boolean or `null`. A path that resolves to an object,
  an array, a longer string or nothing leaves its key out of `input`; the omission is
  logged. Nothing is truncated.
- **Agent output does not cross.** A `pass` path under `steps.<id>` of an agent step, and
  the paths `transcript` and `transcriptText`, are refused: at publish against the source
  workflow's active version (`invalid_workflow_trigger`), and at run time against the graph
  version the ending run ran on (the key is left out and logged). An agent's answer was
  produced under a turn label set that the run context does not record. The kernel does not
  check action output that echoes agent output (a webhook or plugin action returning
  `{{steps.<agent>.output}}`): `pass` refuses only agent-step and transcript paths, so
  `steps.<action>.output.x` can carry it. Only an operator can build such a graph.
- **What may cross** is what a run context holds without labels today: the first run's own
  start payload, action step `output` and human step results. A mapped value is
  operator-chosen configuration, like a transition inside one workflow, and the contract of
  ADR-0417 applies to it: it must carry no personal data, because the follow-up's context has
  no retention period. Person fields of typed action results are not in the run context and
  so cannot be mapped; `retention.personalDataDays` of either workflow is unaffected.
- **`filter` reads, it does not copy.** A filter may test any path of the ending run's
  context, agent output included. What crosses is whether the follow-up starts.

Carrying a label set on a run, so that agent output can cross with its labels, needs a
record of its own (its number comes from the coordinator). It would lift the agent-output
restriction; it is not part of this one. Until then `pass` carries ids, status and scalars
only.

### 5. Outcomes: `completed` and `failed`; `cancelled` starts nothing

A cancel is an operator stopping a process (`POST /:slug/runs/:runId/cancel`), or a
discussion being stopped. Starting the next workflow from it would continue what was just
stopped. `cancelled` is therefore not a value of `outcomes`, and a cancelled run is not
evaluated. The outbound webhook `run.cancelled` is unchanged; an outside system that wants
to react to a cancel subscribes there.

`failed` lets a workflow be the error path of another ("when the intake fails, tell
accounting"). It does not touch the source's incident: ADR-0419 opens and closes it as
before.

### 6. Time: no catch-up

- A follow-up starts when the source run ends. It has no slot, no time zone and no schedule
  row; ADR-0250 does not apply.
- In the spirit of ADR-0251 (a missed cron slot expires), an ending that found its target
  disabled, without an active version or not yet published **is not caught up** when the
  target is enabled or published later. An evaluation lost to a process kill is caught up
  within 24 hours (version 2, section 1); it is the evaluation that is caught up, not a
  refused or suppressed start.
- A cron slot that expired produced no run, so nothing follows it.
- Enabling a workflow never starts it for runs that ended before.

### 7. `channel` and `agent` are refused as declared trigger kinds

Refused is exactly this: a `Trigger` with `kind: 'channel'` or `kind: 'agent'` in the
`triggers[]` of a graph that is being stored as a new version.

- **Where.** `validate` (`@idaria/conductor-core`) reports `unsupported_trigger_kind` with the
  trigger's id. Every path that stores a version runs it through `validatePublishGraph`:
  `POST /conductors` (the kernel has no save apart from publish, so the refusal is a publish
  check), template instantiation
  (`templateRoutes.ts`) and the builder (`builderAgent.ts`). The builder's `set_trigger`
  patch refuses the two kinds as well, and the builder prompt gains `workflow` next to
  `manual`, `event`, `cron`. The Designer in `idaria-admin` is to offer `workflow` and neither
  of the two; what it offers today is checked before the kernel change lands, and the kernel
  check holds either way.
- **Stored graphs stay as they are.** No migration rewrites a graph. The JSON schema and
  `Trigger.kind` keep both values, marked deprecated, so a stored version is read, shown and
  run as before; its `channel` or `agent` trigger never fired and still does not. Publishing
  a new version of such a workflow fails until the trigger is removed or replaced; the error
  says which kind to use instead.
- **Not refused: the trigger kind of a run.** `conductor_runs.trigger_kind = 'agent'`
  (ephemeral runs, ADR-0129) stays valid and keeps being written. The two unions are
  separated in code: `DeclaredTriggerKind` for a graph, `RunTriggerKind` for a run
  (`manual`, `cron`, `event`, `webhook`, `agent`, `workflow`; `channel` stays readable and
  is never written).
- **Why not `channel`.** A message to a bot already starts workflows through an `event`
  trigger on the channel's event, under ADR-0028, ADR-0127 and ADR-0042. A second kind would
  be a second path that needs the same rules again.
- **Why not `agent`.** The plan of Spec 005 meant a `start_workflow` tool. No such tool
  exists, and a tool call is not a subscription a graph could declare. An agent starting an
  arbitrary published workflow is delegation with the workflow's rights; today an agent
  starts only curated patterns (ADR-0129). If that is wanted, it gets its own record.

### 8. Spec 005 FR-008

FR-008 (`specs/005-idaria-conductor/spec.md`) reads: "The system MUST support, as start
triggers, at minimum: manual (UI/API), cron (reusing `scheduleWorker`/`agent_schedules`),
inbound channel message, an Agent-invoked `start_workflow` tool, an external webhook, and
workflow→workflow."

| FR-008 item | After this record |
|---|---|
| manual, cron, external webhook | unchanged, met |
| inbound channel message | met through `event` triggers on channel events, not through a kind `channel` |
| workflow→workflow | met by the `workflow` trigger |
| Agent-invoked `start_workflow` tool | **not met, on purpose.** Agents start curated ephemeral patterns only (ADR-0129) |

FR-007 (one `startRun` entry point, the payload becomes the initial context) and FR-009 (a
trigger for a disabled or missing workflow starts nothing and is logged) are kept.

### Consequences

- 🟢 **Good:** Every declared trigger kind that can be published starts runs. The silent dead
  trigger of #2638 is gone.
- 🟢 **Good:** Processes can be composed from small workflows, including an error path in a
  workflow of its own, without an outside system listening to webhooks.
- 🟢 **Good:** A chain is bounded three ways and each bound is checked without trusting the
  others; a hit is an incident an operator sees, not a log line.
- 🟢 **Good:** ADR-0028 holds along a chain; a follow-up is no way to make another agent act
  on a channel message.
- 🟢 **Good:** No stored graph and no run history is rewritten.
- 🔴 **Bad:** An agent's answer cannot be handed to a follow-up workflow until runs carry
  labels. Operators who need that keep the steps in one workflow.
- 🔴 **Bad:** A stored workflow with a `channel` or `agent` trigger cannot be republished
  unchanged. How many exist is not known; they never fired, so no running process breaks.
- 🔴 **Bad:** Spec 005 FR-008 is not fully met (`start_workflow`), and the spec's plan marks
  `channel` and `workflow` as done although nothing wired them.
- 🔴 **Bad (accepted residual risks):**
  - `filter` leaks one bit per ending run about data that is not passed.
  - A `pass` value is as clean as the operator's mapping: the kernel checks shape and size,
    not content. Personal data mapped against the contract stays in a context without a
    retention period; only the user purge
    ([ADR-0186](0186-user-purge-erases-one-person.md)) with its known limits reaches it.
  - The kernel does not check action output that echoes agent output (a webhook or plugin
    action returning `{{steps.<agent>.output}}`); `pass` refuses only agent-step and
    transcript paths, so `steps.<action>.output.x` can carry it. Only an operator can build
    such a graph.
  - The publish-time cycle check sees active versions only. Two publishes at the same time
    can close a cycle; the run-time chain check then stops it at the first repeat.
  - Exactly once only within the 24-hour window (version 2): an evaluation lost while no
    process ran for longer than that is not caught up. An evaluation that runs again after
    a lost claim can report a cycle or depth hit a second time on the target's incident.
    A caught-up evaluation can start a target that was enabled after the source run ended
    (section 1). The marks are per source run, not per target: when one target fails
    unexpectedly, the next evaluation looks at every target again, and a target that was
    rate-limited or disabled the first time can start then.
  - The rate bound is per pair. Many targets behind one busy source multiply the load; the
    depth bound and each workflow's own step budget are the limit then.
- ⚪ **Neutral:** Follow-up runs emit the outbound webhooks like every run, with
  `triggerKind: "workflow"`. Webhook subscriptions are unchanged.
- ⚪ **Neutral:** The run view (ADR-0417) should show the source run of a follow-up and the
  follow-ups of a run; both are read from `triggerSource`.
- ⚪ **Neutral:** Follow-ups: a record for a label set on runs (number from the
  coordinator); the note in Spec 005. The reconciliation pass landed as version 2
  (#2669, conductor migration 0020).

## Pros and Cons of the Options

### A — Remove `channel`, `agent` and `workflow` from the declared kinds

- 🟢 Smallest change; no new mechanism, no loop to guard.
- 🟢 Ends the dead triggers.
- 🔴 Workflow→workflow stays impossible inside the product; operators would build it with an
  outbound webhook into an inbound one, without depth, cycle or origin rules.
- 🔴 Drops the one FR-008 item that nothing else covers.

### B — Wire `workflow`; refuse `channel` and `agent` in new versions

- 🟢 Adds the one start path that is missing, on the hook that already observes a run's end.
- 🟢 Keeps one path for channel starts and one set of origin rules.
- 🟢 Leaves the delegation question of `agent` to a decision of its own.
- 🔴 New surface: trigger fields, three bounds, a sticky origin.
- 🔴 Version 1 was at most once; version 2 (#2669) catches a lost evaluation up within 24
  hours, at the cost of a migration and a periodic pass.
- 🔴 Agent output cannot cross until runs carry labels.

### C — Wire all three

- 🟢 Meets FR-008 literally.
- 🔴 `channel` duplicates the `event` path; ADR-0028/0127 would have to hold in two places.
- 🔴 `agent` gives every agent with the tool the rights of every published workflow, against
  ADR-0018 and the bounded triggers of ADR-0020, with no envelope rule to limit it.
- 🔴 Three mechanisms to bound and test where one is asked for.

## More Information

- Issue #2638. Related records: ADR-0028, ADR-0127 (channel origin), ADR-0042 (event ids),
  ADR-0019 (discretion), ADR-0125 (operator trust class), ADR-0129 (ephemeral workflows),
  [ADR-0128](0128-conductor-durable-runs-lease-fencing-and-reconcile.md) (durable runs),
  [ADR-0131](0131-conductor-pure-engine-decides-the-kernel-performs.md) (the engine stays
  pure; all of this is kernel work), ADR-0250, ADR-0251 (cron), ADR-0417 (run view,
  retention), ADR-0419 (incidents),
  [ADR-0043](0043-draft-previews-run-agent-steps-as-tool-less-turns.md) (previews start
  nothing).
- Spec 005: `specs/005-idaria-conductor/spec.md` FR-007 to FR-009, `plan.md` Phase 3.

### Implementation outline (guidance, not part of the decision)

Files:

- `middleware/packages/conductor-core/src/types.ts`, `src/schema.ts`,
  `schema/conductor-graph.schema.json`: the trigger fields `sourceWorkflows`, `outcomes`,
  `pass`; deprecation note on `channel` and `agent`; `DeclaredTriggerKind`.
- `middleware/packages/conductor-core/src/validate.ts`: `unsupported_trigger_kind`,
  `invalid_workflow_trigger`; `KnownRefs` gains the known workflow slugs for
  `unknown_workflow_ref`.
- `middleware/src/conductor/publishValidation.ts`: the cross-workflow cycle check and the
  chain-length warning (needs the active graphs from `workflowStore`), the agent-step check
  for `pass` paths.
- New `middleware/src/conductor/workflowCompletionRouter.ts`: match, filter, bounds, origin,
  payload, start. Called from `notifyRunEnded` in `conductor/index.ts` for `completed` and
  `failed`; the advisory lock and the existence check (no reconciliation in version 1).
- `middleware/src/conductor/runStore.ts`: `RunTriggerKind`; the rate count; the lookup of a
  follow-up by source run id (no migration in version 1).
- `middleware/src/conductor/runError.ts`: three codes with their category and fixed
  sentences. `incidentRecorder.ts`: the "no run existed" path takes a trigger kind
  `'workflow'`.
- `middleware/src/conductor/realStepEffects.ts`, `runExecutor.ts` (`triggerMetaFor`):
  `triggerSource.origin` for the step rule.
- `middleware/src/conductor/graphPatch.ts`, `builderAgent.ts`: `set_trigger` and the prompt.
- `idaria-admin`: Designer trigger form, run view links, incident wording for the three
  codes; then the pin in `admin-ui.json`.
- Docs: `docs/middleware-agent-handoff.md` (§3), a changelog fragment, a note in Spec 005.

Tests:

- Publish: `channel` and `agent` refused with `unsupported_trigger_kind`; a stored version
  with them is still read and run; `workflow` trigger shape errors; unknown, own and
  ephemeral slug; cycle of two and of three workflows; chain-length warning; `pass` path
  into an agent step refused.
- Router: starts on `completed`; starts on `failed` only when listed; never on `cancelled`,
  preview, ephemeral source; filter true and false; disabled target is suppressed
  and logged, and is not started after it is enabled.
- Payload: exactly `sourceRun` and `input`; no context, no error message; non-scalar and
  over-long values left out; agent-step path left out at run time after the source was
  republished.
- Bounds: depth 3 starts nothing further; a cycle forced past the publish check stops at
  the first repeat; the 61st start in 60 minutes is not made; each opens an incident with
  its code on the target.
- At most once: two concurrent evaluations of one ending run (the double `notifyRunEnded`)
  start one follow-up; an evaluation that never ran starts nothing.
- Origin: a `teams.*`-started chain starts a follow-up whose agent steps are the addressed
  agent and skips one with a foreign agent; unresolved bot with agent steps is not started;
  the step rule refuses a foreign agent step in a `'workflow'` run with an origin; a
  cron-started chain is unaffected.
- pg suite on a fresh database for the advisory lock and the source-run lookup.
