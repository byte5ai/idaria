# 0417 — A workflow shows its steps by title and phase, and an action step returns typed results the run view reads

## Status

Accepted — superseded in part by [ADR-0443](0443-a-finished-runs-content-leaves-after-the-workflows-retention.md) (the run context's retention)

- **Date:** 2026-12-08
- **Deciders:** Marcel Wege (owner decisions of 2026-12-08 on the UX concept for the first
  production workflow, "request missing Pleo receipts": options O1, native register, 90 days)
- **Supersedes:** none
- **Extends:** [ADR-0125](0125-conductor-action-steps-flat-ids-in-the-operator-trust-class.md),
  [ADR-0132](0132-conductor-workflow-templates-are-slot-parameterized-data.md) with
  [ADR-0252](0252-conductor-templates-map-people.md),
  [ADR-0238](0238-agent-canvas-writes-configuration-explicitly.md),
  [ADR-0186](0186-user-purge-erases-one-person.md) (one more layer of the user purge)

## Context and Problem Statement

The first workflow that runs in production without anyone watching reads open expenses from
an external system, decides per expense what is due, writes to people, escalates, and
reports. On today's canvas this would be unreadable. A node shows the raw tool id. Steps
have neither a title nor a grouping. A run is a table above the canvas, and what an action
returned exists only as raw JSON in `run.context`. A plugin handler's `structured` result is
dropped on the way to the step (`invokePluginTool` returns the text only), so the kernel
cannot tell a count from a sentence, and whatever the action returns goes into the run
context that later prompts are built from. An operator who asks "which expense was reminded,
who got a message, what is still open" has to read JSON or trust the plugin. Step results
that name people are kept for as long as the run row exists; no rule removes them, and the
user purge of ADR-0186 does not reach them.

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
| `transition.label` | `LocalizedText` | the edge's caption in plain words (for example "only on Mondays"); without it the canvas shows the guard expression as today, so an operator never has to read `ctx.weekday = 1` to follow a branch |

- **Display only.** `nextStep()`, guards, postconditions, the executor and the run store never
  read these fields. No run token, guard path or slot grammar reaches them, and they are not
  interpolated. Removing all of them changes no run.
- **Checked for shape and references.** The JSON schema and `validate()` check types and
  bounds: at most 20 phases, a phase id of at most 64 characters, a label (step, phase or
  transition) of at most 120 and
  a description of at most 500 characters per language, none of them empty
  (`invalid_display_text`). Two phases with one id (`duplicate_phase_id`) and a `step.phase`
  that names no phase (`unknown_phase_ref`) are validation errors, so a published graph never
  has a step outside its bands by accident.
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
  `structured` value is ignored, as today. `webhook.post` and `mcp:<serverId>:<toolName>`
  actions are unchanged.
- **A declared action with a missing or invalid result fails its step.** Until ADR-0419 is in
  effect this is a throw in the sense of ADR-0125: the run ends `failed`, no fallback
  transition fires, and the recorded cause carries the provisional code
  `action_result_invalid`. With ADR-0419 the same failure becomes a typed action failure
  that can take the step's fallback path and raise a workflow incident; that record names
  the final code. Nothing of an invalid result is stored.
- **Unknown keys are dropped,** at every level of the result, before it is stored. A key the
  kernel does not know could carry a name past the removal below.
- **The types are the kernel's** (`@idaria/plugin-api`: `WorkflowActionResult`,
  `WorkflowResultItem`, `WorkflowResultMessage`, `WORKFLOW_ITEM_STATUSES`,
  `WORKFLOW_ACTION_RESULT_KIND`).

| Part | Shape | Bounds and rules |
|---|---|---|
| `mode` | `'report' \| 'live'`, optional | in `report` nothing is sent; messages carry `would_deliver` |
| `summary` | `{ key, label, value: number, tone? }[]` | at most 20; `key` in lower snake case; `tone` one of `success`, `warning`, `danger`, `neutral` |
| `items` | positions, below | at most 2000 |
| `messages` | what was sent or would be sent, below | optional, at most 2000 |
| the whole result | serialized as JSON | at most 256 KiB |

String bounds: `id` 200, `subject` 300, every `label` 120, `fields[].value` 500,
`history[].text` 1000, `messages[].text` 8000, `person.name` and `person.email` 320,
`link.url` 2000 and `http(s)` only, keys, `reason` and `code` 64. `summary` keys are unique
and values are not negative. A result over any bound is invalid; the kernel never truncates
one.

One position (`WorkflowResultItem`); **P** marks a person field:

| Field | Type | P | Notes |
|---|---|---|---|
| `id` | string | P | stable across runs for the same business object |
| `subject` | string | P | what the position is, in one line |
| `status` | closed list, below | | |
| `statusAt` | ISO-8601, optional | | |
| `reason` | lower snake case, optional | | required for `unreachable` (`user_not_found`, `app_not_installed`, `blocked`, `no_email`, …) |
| `person` | `{ name?, email? }`, optional | P | |
| `fields` | `{ key, label, value: string, kind? }[]`, at most 20 | P | `kind` one of `date`, `money`, `text` |
| `history` | `{ at, status?, text? }[]`, at most 50 | `text` | the course of the position, supplied by the plugin from its own register |
| `link` | `{ label, url }`, optional | P | |

One message (`WorkflowResultMessage`): `id?` (P), `to` (P), `channel`, `agent?`, `at`,
`outcome`, `code?`, `notBefore?`, `text?` (P), `itemIds?` (P). `outcome` is one of
`delivered`, `would_deliver`, `deferred`, `refused`, `unreachable`, and `code` uses the
vocabulary of ADR-0420's direct send. The message text is carried here because ADR-0420's
send log stores no text.

`status` is one of `open`, `reminded`, `second_reminder`, `escalated`, `resolved`,
`unreachable`, `no_receipt`. The values are identifiers, not display text; the UI owns
their wording in every language, following the precedent of
[ADR-0230](0230-builder-build-status-one-emitter-stable-codes.md). Both lists are closed: an
unknown `status` or `outcome` makes the result invalid, and a further value needs a record
that amends this one. `code` is checked for its form only.

`structured` is never sent to a model (spec 2042 §5.10, `nativeToolResult.ts`). A report
mode is the plugin's: an action takes `mode` as ordinary input (a template supplies it
through a choice value slot, ADR-0416). Such a run is a real run that reads and does not
send, not a preview in the sense of
[ADR-0043](0043-draft-previews-run-agent-steps-as-tool-less-turns.md).

### Positions live in the step log, not in the run context

| Place | Holds |
|---|---|
| `run.context.steps.<id>` | `{ text, data }` as today, plus `mode` and `counts: { <summary.key>: value }`. Guards and tokens read the numbers there (`ctx.steps.read.counts.open`). Never `items` or `messages` |
| `conductor_run_steps.result` (Conductor migration 0018) | the whole `WorkflowActionResult` of each execution of the step (per `seq` in a loop), with `personal_data_until` and `personal_data_removed_at` |
| `GET /api/v1/conductors/:slug/runs/:runId` | per step an optional `result` with `kind`, `mode`, `summary`, `itemCount`, `messageCount`, `personalDataUntil`, `personalDataRemovedAt`; no positions |
| `GET /api/v1/conductors/:slug/runs/:runId/items` | per step and `seq` the summary with positions and messages, paged; filters `stepId` and `status`; 404 for an unknown run or a run of another workflow |

The items route is paged: `limit` (default 200, at most 500) and an opaque `cursor`; the
answer carries `nextCursor`, or `null` at the end. The order is stable (step, `seq`, then the
order the action returned), positions before messages within a step. A run with several
thousand positions is never returned in one answer.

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

- **Period.** `graph.retention.personalDataDays`, an integer from 1 to 365; absent means 90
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

### The user purge reaches the step log

ADR-0186 erases one resolved person from memory, datasets, processes, turns and identity
nodes. This record adds one layer to that purge and changes nothing else of it:
`conductor_run_steps.result`.

- **Match.** A position belongs to the person when its `person.email` is one of the
  addresses of the resolved person (account e-mail, directory mail and UPN), compared
  without case. A message belongs to the person when its `to` is such an address or it
  bundles a matched position (`itemIds`). A plugin therefore states `person.email` wherever
  it knows it.
- **Removal.** The matched positions and messages lose their **P** fields by the same
  routine as at the end of the period, at once and whatever `personal_data_until` says. The
  other positions of the step are untouched, and the numbers stay.
- **Preview and audit.** The purge preview counts the positions and messages it would
  reduce, and the purge's audit row stores the count, like every other layer of ADR-0186.
- **Only for a resolved person,** like the other layers beyond memory. A selector that stays
  a context key reaches no step log.

### Consequences

- 🟢 **Good:** A multi-phase process is readable on the canvas and per position in the run
  view, with no page of the plugin and no register in the kernel.
- 🟢 **Good:** Each phase is a recorded step, so a restart repeats at most one phase
  (ADR-0128), and the plugin's register makes that repetition harmless.
- 🟢 **Good:** The engine is unchanged; a graph without the new fields runs and renders as
  before.
- 🟢 **Good:** A purge of a person also clears what the step log says about them.
- 🟢 **Good:** Names never enter the run context through a typed result, and a run stops
  naming people after the period while it still shows what happened and how often.
- 🔴 **Bad:** The cut into phases is the plugin author's work, and the hand-over between
  steps (an id such as `batchId` in the plugin's store) is a convention the kernel cannot
  check.
- 🔴 **Bad:** The status list is closed and came from one process; `no_receipt` names that
  process's business case. A process whose states do not fit maps them or waits for an
  amending record.
- 🔴 **Bad:** "No personal data in `output`" is a rule for the plugin the kernel cannot
  check. Results of agent steps, human steps, MCP actions and `webhook.post` in the run
  context are not reduced at all.
- 🔴 **Bad:** The purge finds a person by e-mail address only. A position that names someone
  without an address, or under an address the instance does not know for them, stays until
  the period ends (at most 365 days). Free text of other positions that mentions the person
  is not searched.
- 🔴 **Bad:** Until ADR-0419 is in effect an invalid result ends the run without a fallback
  path.
- 🔴 **Bad:** After removal a position can no longer be matched across runs (its `id` is
  gone), and `summary[].label`, `fields[].label` and `reason` stay as the plugin wrote them.
- 🔴 **Bad:** Until the period ends names, merchants, amounts and message texts lie in the
  step log, readable by every operator (one operator tier). A workflow may set the period
  up to one year.
- 🔴 **Bad:** "The register is the latest run" holds only while the reading step lists every
  open position. A failed or partial run shows an older or incomplete state; the view names
  the run it shows.
- ⚪ **Neutral:** Follow-up work: fields, schema and validation in `conductor-core`, the
  result path through the action invoker, the types in `@idaria/plugin-api`, the removal
  job, the purge layer, the two routes, and canvas and run view in `idaria-admin`. Reserved
  migration: Conductor 0018 (step display and typed results).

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
  (checkpoint per step, at-least-once for one step),
  [ADR-0131](0131-conductor-pure-engine-decides-the-kernel-performs.md) (the engine reads
  none of the new fields) and
  [ADR-0129](0129-conductor-ephemeral-workflows-only-from-curated-patterns.md) (untouched).
- Not part of this record: an entry step per trigger, which would hang the "receipt arrived
  in chat" path into the same canvas. It belongs to a later stage and gets its own record.
- Spec: `specs/2042-agents-as-virtual-employees/spec.md` §5.10 (agents and plugins: the
  boundary).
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
