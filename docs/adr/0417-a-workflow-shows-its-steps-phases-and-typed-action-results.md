# 0417 — A workflow shows its steps by title and phase, and an action step returns typed results the run view reads

## Status

Proposed

- **Date:** 2026-12-08
- **Deciders:** Marcel Wege (owner decisions of 2026-12-08 on the UX concept for the first
  production workflow, "request missing Pleo receipts": options O1, native register, 90 days)
- **Extends:** [ADR-0125](0125-conductor-action-steps-flat-ids-in-the-operator-trust-class.md),
  [ADR-0131](0131-conductor-pure-engine-decides-the-kernel-performs.md),
  [ADR-0132](0132-conductor-workflow-templates-are-slot-parameterized-data.md) with
  [ADR-0252](0252-conductor-templates-map-people.md),
  [ADR-0238](0238-agent-canvas-writes-configuration-explicitly.md)

## Context and Problem Statement

The first workflow that runs in production without anyone watching reads open expenses from
an external system, decides per expense what is due, writes to people, escalates, and
reports. On today's canvas this would be unreadable. A node shows the raw tool id. Steps
have neither a title nor a grouping. A run is a table above the canvas, and what an action
returned exists only as raw JSON in `run.context`. A plugin handler's `structured` result is
dropped on the way to the step (`invokePluginTool` returns the text only), so the kernel
cannot tell a count from a sentence, and whatever the action returns goes into the run
context that later prompts are built from. An operator who asks "which expense was reminded, who
got a message, what is still open" has to read JSON or trust the plugin. Step results that
name people are kept for as long as the run row exists; no rule removes them.

How does a workflow show what it does and what a run did, per position, without the engine
learning about any business case, and how long may a run keep the people it names?

## Decision Drivers

- No opaque node: an operator must see each phase of an unattended process and its outcome.
- The engine stays pure and ignorant of plugins (ADR-0131); display must never change how a
  run proceeds.
- One contract between plugin, kernel and UI that the next workflow can reuse, instead of a
  page per plugin.
- Restart safety per phase with what exists (the step checkpoint of ADR-0128).
- A run is evidence, and it holds names. Evidence of what happened should outlive the names.

## Considered Options

- **O1 — Chained plugin actions, display fields on the graph, typed action results**
- **O2 — One action that reports its phases** (the plugin API gains a run context and a
  progress callback; the node unfolds)
- **O3 — A loop or group step kind in the engine** ("for each expense")

## Decision Outcome

Chosen option: **O1**. A process is cut into several action steps of one plugin, one per
phase. Each step carries a title and a phase for display and returns a typed result. The
canvas and the run view render both natively.

### Display fields on the graph

`@idaria/conductor-core` gains optional fields:

| Field | Type | Meaning |
|---|---|---|
| `step.label` | `LocalizedText` (ADR-0132: a string or `{ en, de?, … }`) | the node's title; without it the node shows the action id as today |
| `step.description` | `LocalizedText` | one sentence on what the step does |
| `step.phase` | `string` | the `id` of an entry in `graph.phases` |
| `graph.phases` | `{ id: string; label: LocalizedText; description?: LocalizedText }[]` | the phases of the workflow; the order of the list is the order of the bands |

- **Display only.** `nextStep()`, guards, postconditions, the executor and the run store never
  read these fields. No run token, guard path or slot grammar reaches them, and they are not
  interpolated. Removing all of them changes no run.
- **Checked for shape and references.** The JSON schema and `validate()` check types and
  bounds. Two phases with one id (`duplicate_phase_id`) and a `step.phase` that names no
  phase (`unknown_phase_ref`) are validation errors, so a published graph never has a step
  outside its bands by accident.
- **Written like every other field.** The designer, the chat builder and a template write
  them into the graph, and they are versioned with it. The builder sets `label`,
  `description` and `phase` through `add_step` / `update_step` and the phase list through the
  new patch `set_phases`; it writes plain strings in the operator's language. Nothing is
  derived at render time and stored nowhere, which is the rule of ADR-0238 applied to the
  workflow canvas: what the canvas shows is what is saved. Every route that returns a graph
  returns the fields unchanged.
- **Templates carry them as they are.** A template's graph holds its labels and phases as
  `LocalizedText` (a shipped template may carry `{ en, de }`); none of the slot grammars of
  ADR-0132, ADR-0252 or the value slots of ADR-0416 applies to them.

### An action declares a typed result: `workflowActionResult@1`

A plugin capability with `deterministic_action: true` opts in by declaring
`output_schema: "workflowActionResult@1"`. Its handler then returns

```ts
{ output: string, structured: { kind: 'workflowActionResult@1', data: WorkflowActionResult } }
```

- **`output` stays the hand-over.** It lands as `text` / `data` in
  `run.context.steps.<id>` as today (for example `{"batchId":"…"}`, read by the next step as
  `{{steps.read.data.batchId}}`). It must carry no personal data: the run context reaches
  later prompts and has no retention period.
- **`structured` is kept only for a declared action.** Without the declaration a
  `structured` value is ignored, as today. With the declaration, a missing or invalid one
  fails the step; how that failure is typed and reaches the fallback path is ADR-0419's
  subject. `webhook.post` and `mcp:<serverId>:<toolName>` actions are unchanged.
- **The types are the kernel's** (`@idaria/plugin-api`: `WorkflowActionResult`,
  `WorkflowResultItem`, `WorkflowResultMessage`, `WORKFLOW_ITEM_STATUSES`,
  `WORKFLOW_ACTION_RESULT_KIND`).

| Part | Shape | Bounds and rules |
|---|---|---|
| `mode` | `'report' \| 'live'`, optional | in `report` nothing is sent; messages carry `would_deliver` |
| `summary` | `{ key, label, value: number, tone? }[]` | at most 20; `key` in lower snake case; `tone` one of `success`, `warning`, `danger`, `neutral` |
| `items` | positions, below | at most 2000 |
| `messages` | what was sent or would be sent, below | optional, at most 2000 |

One position (`WorkflowResultItem`); **P** marks a person field:

| Field | Type | P | Notes |
|---|---|---|---|
| `id` | string | P | stable across runs for the same business object |
| `subject` | string | P | what the position is, in one line |
| `status` | closed list, below | | |
| `statusAt` | ISO-8601, optional | | |
| `reason` | lower snake case, optional | | required for `nicht_erreichbar` (`user_not_found`, `app_not_installed`, `blocked`, `no_email`, …) |
| `person` | `{ name?, email? }`, optional | P | |
| `fields` | `{ key, label, value: string, kind? }[]`, at most 20 | P | `kind` one of `date`, `money`, `text` |
| `history` | `{ at, status?, text? }[]`, at most 50 | `text` | the course of the position, supplied by the plugin from its own register |
| `link` | `{ label, url }`, optional | P | |

One message (`WorkflowResultMessage`): `id?` (P), `to` (P), `channel`, `agent?`, `at`,
`outcome`, `code?`, `notBefore?`, `text?` (P), `itemIds?` (P). `outcome` is one of
`delivered`, `would_deliver`, `deferred`, `refused`, `unreachable`, and `code` uses the
vocabulary of ADR-0420's direct send. The message text is carried here because ADR-0420's
send log stores no text.

`status` is one of `offen`, `erinnert`, `zweite_erinnerung`, `eskaliert`, `erledigt`,
`nicht_erreichbar`, `kein_beleg`. The values are identifiers, not display text; the UI owns
their wording in every language, following the precedent of
[ADR-0230](0230-builder-build-status-one-emitter-stable-codes.md). Both lists are closed: an
unknown `status` or `outcome` makes the result invalid, and a further value needs a record
that amends this one. `code` is checked for its form only.

`structured` is never sent to a model (plugin-api, §5.10). A report mode is the plugin's: an
action takes `mode` as ordinary input (a template supplies it through a choice value slot,
ADR-0416). Such a run is a real run that reads and does not send, not a preview in the sense
of [ADR-0043](0043-draft-previews-run-agent-steps-as-tool-less-turns.md).

### Positions live in the step log, not in the run context

| Place | Holds |
|---|---|
| `run.context.steps.<id>` | `{ text, data }` as today, plus `mode` and `counts: { <summary.key>: value }`. Guards and tokens read the numbers there (`ctx.steps.read.counts.offen`). Never `items` or `messages` |
| `conductor_run_steps.result` (Conductor migration 0018) | the whole `WorkflowActionResult` of each execution of the step (per `seq` in a loop), with `personal_data_until` and `personal_data_removed_at` |
| `GET /api/v1/conductors/:slug/runs/:runId` | per step an optional `result` with `kind`, `mode`, `summary`, `itemCount`, `messageCount`, `personalDataUntil`, `personalDataRemovedAt`; no positions |
| `GET /api/v1/conductors/:slug/runs/:runId/items` | per step and `seq` the summary, positions and messages; filters `stepId` and `status`; 404 for an unknown run or a run of another workflow |

The run context feeds later steps' prompts and guards. Keeping names, merchants and message
texts out of it means they reach a model only where a plugin puts them into `output`, which
the contract forbids, and it lets them be removed without rewriting a context later steps
were computed from.

### Where a run is shown

- **On the canvas.** The designer marks each node with its step status and the `summary`
  numbers of the latest run, or of a run the operator picks. No status is stored on the
  graph.
- **In the run view.** The phase chain, and per step the positions with status, person,
  fields and history, the messages, the step list and the raw context.
- **The register is the latest run.** A process that needs a register (every open case and
  its state) gets it from the positions of its reading step in the latest run: that step
  lists every open position and those resolved since the run before. The kernel keeps no
  register of its own, and a plugin ships no page for it. The plugin's own store remains the
  source of `history` and what makes a repeated step harmless.

### Person fields leave a run after 90 days

- **Period.** `graph.retention.personalDataDays`, an integer from 1 to 3650; absent means 90
  (owner decision; it matches the retention of the plugin's own register). It is the second
  graph field of this record the engine never reads; the kernel does.
- **Start.** The end of the step: `personal_data_until = ended_at + personalDataDays` of the
  graph version the run started on.
- **Removal.** A kernel job runs every 6 hours in bounded batches and is safe to repeat. It
  removes every field marked **P** above and replaces each `items[].id` by its running
  number. It sets `personalDataRemovedAt`, and the UI then says that personal data was
  removed after the period.
- **What stays.** `mode`, `summary`; per position `status`, `statusAt`, `reason` and the
  `at` / `status` of `history`; per message `channel`, `agent`, `at`, `outcome`, `code`,
  `notBefore`; and the run itself with its steps, causes and times.

Until then the positions are readable only through the operator routes behind the admin gate.

### A trigger may name its entry step

`trigger.entryStepId` is optional. A run started by that trigger begins at the named step;
without it at `graph.entryStepId`, as today. `validate()` requires the named step to exist
and computes reachability from the graph's entry and every trigger's entry together.
`ConductorRunExecutor.startRun` stays the one entry point. This is the only change that
touches how a run proceeds, and `nextStep()` is not part of it. The rule of
[ADR-0028](0028-channel-triggered-workflows-start-only-for-the-addressed-agent.md) is
unchanged: a channel trigger is checked against all agent steps of the workflow, whichever
step it enters at.

### Consequences

- 🟢 **Good:** A multi-phase process is readable on the canvas and per position in the run
  view, with no page of the plugin and no register in the kernel.
- 🟢 **Good:** Each phase is a recorded step, so a restart repeats at most one phase
  (ADR-0128), and the plugin's register makes that repetition harmless.
- 🟢 **Good:** The engine is unchanged apart from the per-trigger entry; a graph without the
  new fields runs and renders as before.
- 🟢 **Good:** Names never enter the run context through a typed result, and a run stops
  naming people after the period while it still shows what happened and how often.
- 🔴 **Bad:** The cut into phases is the plugin author's work, and the hand-over between
  steps (an id such as `batchId` in the plugin's store) is a convention the kernel cannot
  check.
- 🔴 **Bad:** The status list is closed, came from one process and uses German identifiers in
  an otherwise English contract. A process whose states do not fit maps them or waits for an
  amending record; renaming the values later is a breaking change of `workflowActionResult`.
- 🔴 **Bad:** "No personal data in `output`" is a rule for the plugin the kernel cannot
  check. Results of agent steps, human steps, MCP actions and `webhook.post` in the run
  context are not reduced at all.
- 🔴 **Bad:** After removal a position can no longer be matched across runs (its `id` is
  gone), and `summary[].label`, `fields[].label` and `reason` stay as the plugin wrote them.
- 🔴 **Bad:** Until the period ends names, merchants, amounts and message texts lie in the
  step log, readable by every operator (one operator tier). A workflow may set the period
  up to ten years.
- 🔴 **Bad:** "The register is the latest run" holds only while the reading step lists every
  open position. A failed or partial run shows an older or incomplete state; the view names
  the run it shows.
- ⚪ **Neutral:** Follow-up work: fields, schema and validation in `conductor-core`, the
  result path through the action invoker, the types in `@idaria/plugin-api`, Conductor
  migration 0018, the removal job, the two routes, and canvas and run view in
  `idaria-admin`. The per-trigger entry is needed first by the "receipt arrived in chat"
  path of a later stage.

## Pros and Cons of the Options

### O1 — Chained actions, display fields, typed results

- 🟢 Every phase is visible and separately restartable; the engine is not extended.
- 🟢 Small, additive kernel changes; the same contract serves the next workflow.
- 🔴 More steps per workflow and a hand-over convention between them.

### O2 — One action reports its phases

- 🟢 The plugin keeps its process in one handler.
- 🔴 The canvas shows one node with a progress bar: the phases are not part of the graph, so
  they cannot be branched on, reordered or given a fallback.
- 🔴 A restart repeats the whole action (up to the 10-minute step timeout), not one phase.
- 🔴 It needs a run context in the plugin API, a progress channel, new run storage, routes
  and UI. Useful in general, too much for what this process needs. Rejected.

### O3 — A loop or group step kind in the engine

- 🟢 Per-item results come from the engine, with a checkpoint per iteration.
- 🔴 The largest change: types, schema, `validate()`, `nextStep()`, executor, templates,
  builder and canvas all learn a new step kind, against ADR-0131's small engine.
- 🔴 A loop over expenses does not bundle per person: one message per person about several
  expenses is the requirement, so the plugin would aggregate anyway. Rejected.

## More Information

- Conforms to [ADR-0128](0128-conductor-durable-runs-lease-fencing-and-reconcile.md)
  (checkpoint per step, at-least-once for one step) and
  [ADR-0129](0129-conductor-ephemeral-workflows-only-from-curated-patterns.md) (untouched).
- In work, referenced only: ADR-0419 (typed action failures, fallback path and the workflow
  incident shown on canvas and list; it replaces the throw boundary of ADR-0125; on the
  branch of the failure-alert change), and ADR-0415, ADR-0416 (value slots, which carry an
  action's `mode`) and ADR-0420 (direct send, whose outcome and code vocabulary `messages`
  use) in #2567.
- Code today: `middleware/packages/conductor-core/src/types.ts` (`Step`, `Trigger`,
  `WorkflowGraph`), `middleware/src/conductor/realStepEffects.ts` (`runActionStep`),
  `middleware/src/platform/pluginToolInvoker.ts`,
  `middleware/packages/plugin-api/src/nativeToolResult.ts`,
  `middleware/src/platform/deterministicActionRegistry.ts`,
  `middleware/src/conductor/graphPatch.ts`.
- UI: repo `byte5ai/idaria-admin` (canvas bands, run marking, run view).
