# 0443 — A finished run's content leaves after the workflow's retention period

## Status

Proposed

- **Date:** 2026-12-09
- **Deciders:** Owner (Marcel Wege), decision of 2026-12-09 on issue #2641 (option B)
- **Supersedes (in part):** ADR-0417, ADR-0438. Two statements end with this record:
  - [ADR-0417](0417-a-workflow-shows-its-steps-phases-and-typed-action-results.md): the run
    context "has no retention period", and that what its sweep leaves of a typed action
    result (mode, summary, statuses, message metadata) stays for good: with this record
    the whole `result` goes with the run's content. Its retention of person fields in
    typed action results stands unchanged and still runs first.
  - [ADR-0438](0438-a-conductor-run-carries-a-discretion-label-set.md): "a context without a
    retention period" (section 4) and the residual risk "`pass` values in a context without
    a retention period". The rest of ADR-0438 stands.

## Context and Problem Statement

A finished conductor run keeps its whole content without end:

- `conductor_runs.context`: the start payload, `steps.<id>.text` / `data`, agent answers;
- the run's `error_message`;
- each step's `result` (what is left of it after the person fields went, ADR-0417),
  `error_message` and `error_detail`;
- human-step texts (`conductor_awaits.message`) and answers
  (`conductor_await_responses.response`);
- the label sets (`discretion_labels` on run and step rows). Their reader lists are person
  data (ADR-0438).

ADR-0417 removes only the person fields of typed action results, and both ADR-0417 and
ADR-0438 accept "no retention period" for the rest. The platform's other stores are bounded:
webhook deliveries ([ADR-0041](0041-conductor-webhook-hardening.md)), resolved incidents
([ADR-0419](0419-action-errors-are-typed-take-the-steps-fallback-and-open-a-workflow-incident.md)),
person fields of results (ADR-0417).

When does the content of a finished run leave, and what of the run remains?

## Decision Drivers

- Consistent with the platform's other retention rules: a period, a start, a job that
  removes.
- Run history stays readable: that a run happened, when, how it ended and with which error
  code is system data.
- Links to a run keep their target: an incident's `last_run_id` / `resolved_by_run_id`
  (ADR-0419) and the chain links of
  [ADR-0435](0435-a-workflow-can-start-when-another-workflows-run-ends.md).
- No new configuration without a need.
- A running or waiting run is never touched.

## Considered Options

- **A — Delete finished runs entirely** (cascade) after a fixed period
- **B — Blank the content, keep the skeleton**, after the workflow's `personalDataDays`
- **C — Like B, with a knob of its own** (`graph.retention.runContextDays` or an ENV)

## Decision Outcome

Chosen option: **B** (owner decision of 2026-12-09). It bounds the content like the person
fields of results, keeps history and links intact, and adds no setting.

### When

- Only a run that has **ended**: `completed`, `failed`, `cancelled`. Never `running` or
  `waiting`.
- At `ended_at + graph.retention.personalDataDays` of the run's own workflow version: an
  integer from 1 to 365, absent or invalid means 90. It is the knob and the default of
  ADR-0417. A version's graph is immutable, so the date is fixed by the version the run ran
  on.

### What goes

| Row | Field | Becomes |
|---|---|---|
| `conductor_runs` | `context` | `{}` |
| `conductor_runs` | `error_message` | `NULL` |
| `conductor_runs` | `discretion_labels` | `NULL` |
| `conductor_run_steps` | `result`, `error_message`, `error_detail`, `discretion_labels` | `NULL` |
| `conductor_awaits` | `message` | empty string |
| `conductor_await_responses` | `response` | JSON `null` |

### What stays

System data:

- the run's id, version, status, trigger kind, start and end times, error code, who
  requested a cancel and when;
- `trigger_source`: ids only (source run and workflow ids, schedule id, event id), no
  payload ([ADR-0020](0020-proactive-agents-with-bounded-triggers.md), ADR-0435). The chain links
  and the reconcile ledger need it;
- the step list: step id, `seq`, actor, outcome, transition, times, error codes;
- an await's status, principal and timestamps; a response's responder id and time.

### The mark

- A new column `conductor_runs.content_removed_at` (Conductor migration `0022`) marks the
  run. A partial index over ended runs that are not yet swept serves the job.
- The run API exposes it as `contentRemovedAt`, so a UI can say "removed after N days"
  instead of showing an emptied run as if it had always been empty.

### The sweep

- The cadence of ADR-0417: an eager pass at start, then every 6 hours, in bounded batches.
  A failed tick is logged and retried at the next one.
- One transaction per batch. It is idempotent: a marked run is never selected again.
- A run whose workflow follow-ups (ADR-0435, `follow_ups_evaluated_at`) are not yet
  evaluated is skipped until they are, or until it ended more than 2 days ago. The reconcile
  thus never reads an emptied source run.

### `NULL` labels after removal

A run with `content_removed_at` set and `NULL` labels is **not** a run from before ADR-0438.
It holds nothing a label would guard. A reader for which the difference matters checks
`content_removed_at`.

### Not covered

These have a retention of their own:

- webhook deliveries with `include_context` (ADR-0041);
- ephemeral run state (its reaper);
- incidents (ADR-0419). An incident that is never resolved keeps its `error_message` (redacted and
  truncated at the source) as long as it stays open: a deliberate residual risk, because an
  open incident is the operator's to act on, and resolving it starts its 90 days;
- the discretion flow audit.

The user purge ([ADR-0186](0186-user-purge-erases-one-person.md),
[ADR-0426](0426-the-user-purge-reaches-plugin-data-through-declared-person-tables.md)) still
runs on top and removes one person earlier.

### Consequences

- 🟢 **Good:** Run content is bounded like the person fields of results: start payloads,
  agent answers, human answers, error texts and reader lists leave after the period.
- 🟢 **Good:** Run history and incidents stay readable; `last_run_id`, `resolved_by_run_id`
  and chain links keep their target.
- 🟢 **Good:** One period per workflow, no new setting.
- 🔴 **Bad:** An operator can no longer inspect the context or the answers of an old run. A
  workflow that needs them longer raises `personalDataDays` (at most 365).
- 🔴 **Bad:** `personalDataDays` now governs more than person fields. The name stays for
  compatibility.
- ⚪ **Neutral:** ADR-0417 and ADR-0438 get a "superseded in part" note with the
  implementation; the run view in `idaria-admin` reads `contentRemovedAt`.

## Pros and Cons of the Options

### A — Delete finished runs entirely

- 🟢 Simplest rule; nothing of the run is left.
- 🔴 Run history is lost.
- 🔴 An incident's `last_run_id` / `resolved_by_run_id` and the chain links of ADR-0435 point
  nowhere.

### B — Blank the content, keep the skeleton

- 🟢 Content leaves, system data and links stay.
- 🟢 Reuses the knob, the default and the job cadence of ADR-0417.
- 🔴 A second meaning for `personalDataDays`.
- 🔴 `NULL` labels have two meanings; a reader has to check `content_removed_at`.

### C — Like B, with a knob of its own

- 🟢 Content and person fields could have different periods.
- 🔴 More configuration without a need: nobody asked for two periods.

## More Information

- Issue: byte5ai/idaria#2641.
- Records: [ADR-0417](0417-a-workflow-shows-its-steps-phases-and-typed-action-results.md)
  (run context, `graph.retention.personalDataDays`, the 6-hour job),
  [ADR-0438](0438-a-conductor-run-carries-a-discretion-label-set.md) (label sets on run and
  step rows),
  [ADR-0435](0435-a-workflow-can-start-when-another-workflows-run-ends.md) (follow-up runs,
  `follow_ups_evaluated_at`),
  [ADR-0419](0419-action-errors-are-typed-take-the-steps-fallback-and-open-a-workflow-incident.md)
  (incidents, deleted 90 days after they were resolved),
  [ADR-0041](0041-conductor-webhook-hardening.md) (webhook delivery retention),
  [ADR-0186](0186-user-purge-erases-one-person.md) and
  [ADR-0426](0426-the-user-purge-reaches-plugin-data-through-declared-person-tables.md)
  (user purge).
- Migration: `middleware/src/conductor/migrations/0022_run_content_retention.sql`.
