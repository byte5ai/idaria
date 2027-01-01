# Conductor — rules (display fields, typed action results, person-field retention, action errors, incidents)

<!-- Part 3 of the conductor spec; see conductor.md for the parts. -->

**Code:** `packages/conductor-core/src/{display,schema,validate}.ts`, `src/conductor/{typedActionResult,typedResultPage,typedResultRetention,runContentRetention,runError,incidentStore,incidentRecorder,graphPatch}.ts`,
`packages/plugin-api/src/workflowActionResult.ts`

## Display fields

<a id="con-17"></a>**CON-17** — A workflow shows its steps by title and phase through optional display fields: `step.label`,
`step.description` (`LocalizedText`), `step.phase` (an id in `graph.phases`), `graph.phases` (`{ id, label, description? }[]`,
list order = band order), `transition.label`. Without `step.label` a node shows the action id, without `transition.label`
the guard. They are display only: no engine, guard, postcondition, executor or run store reads them, no token or slot
grammar applies, nothing is interpolated, and removing them changes no run. Validation: at most 20 phases, phase id ≤ 64,
any label ≤ 120 and any description ≤ 500 characters per language, none empty (`invalid_display_text`; over-long fails as
`shape`), duplicate phase ids `duplicate_phase_id`, a `step.phase` naming no phase `unknown_phase_ref`. Designer, chat
builder (`add_step`, `update_step`, patch `set_phases`, plain strings in the administrator's language) and templates write
them into the graph and version them with it; nothing is derived at render time; every route returns them unchanged.
*Source: ADR 0417.*

## Typed action results

<a id="con-18"></a>**CON-18** — An action's `output` stays the hand-over (`text`/`data` in `run.context.steps.<id>`) and
carries no personal data (the plugin's duty). `structured` is kept only for an action whose capability declares
`output_schema: "workflowActionResult@1"`; `webhook.post` and MCP actions are unchanged. A declared action with a missing,
other-kind or invalid result fails its step as `action_result_invalid` (category `plugin`), which takes the step's
fallback and opens an incident; nothing of an invalid result is stored; unknown keys are dropped at every level. Bounds
(over any is invalid, never truncated): `mode` `report|live`; `summary` ≤ 20 `{ key, label, value ≥ 0, tone? }` (keys lower
snake case, unique; `tone` `success|warning|danger|neutral`); `items` ≤ 2,000; `messages` ≤ 2,000 (each `itemIds` ≤ 200);
whole result ≤ 256 KiB as JSON; strings `id` 200, `subject` 300, every `label` 120, `fields[].value` 500, `history[].text`
1,000, `messages[].text` 8,000, `person.name`/`person.email` 320, `link.url` 2,000 and http(s) only, keys, `reason`, `code`
64; per item `fields` ≤ 20 (`kind` `date|money|text`) and `history` ≤ 50; `reason` required for `unreachable`. Every result `label` is a plain string or a locale map with a non-empty `en` (≤ 16 language
keys, each text ≤ 120), stored and returned unresolved. A locale key matches
`/^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?$/` (at most 12 characters): summary labels outlive the
retention, so a key must not carry data. A problem text never repeats a locale key, a label text or a summary key (it
names an entry by its position), because the problem is stored with the run and no retention or purge reaches it. `status` is one of `open|reminded|second_reminder|escalated|resolved|
unreachable|no_receipt` and message `outcome` one of `delivered|would_deliver|deferred|refused|unreachable`; both lists are
closed (another value is invalid and a new one needs a record); `code` is checked for form. The run context holds `{ text,
data }`, `mode` and `counts: { <summary.key>: value }`, never items or messages. `conductor_run_steps.result` keeps each
execution's whole result with `personal_data_until` and `personal_data_removed_at`. `GET
/api/v1/admin/conductors/:slug/runs/:runId` returns per step an optional `result` (`kind`, `mode`, `summary`,
`itemCount`, `messageCount`, `personalDataUntil`, `personalDataRemovedAt`); `GET …/runs/:runId/items` pages positions and
messages per step and `seq` (filters `stepId`, `status`; `limit` default 200, max 500; opaque `cursor` and `nextCursor`;
`404` for an unknown or foreign run; `400 conductor.invalid_status` / `conductor.invalid_page`; order step, `seq`, then
positions before messages). Positions are readable only through these session-gated
routes; after personal-data removal they stay as stripped positions (number, status, reason, history) until the run's
content is removed. The kernel keeps no register of its own (a process's register is its reading step's positions in
the latest run). A report-mode run is a real run that reads and does not send; `mode` is ordinary input.
*Source: ADR 0417; ADR 0434.*

## Person-field retention

<a id="con-19"></a>**CON-19** — `graph.retention.personalDataDays` (integer 1–365, absent or invalid = 90; read by the kernel,
never the engine) sets `personal_data_until = step end + personalDataDays` of the run's version. A removal job every 6
hours (plus an eager pass at start), bounded and repeatable, strips every personal field (`id`, `subject`, `person`,
`fields`, `history[].text`, `link`; message `id`, `to`, `text`, `itemIds`; `subject` and `to` blanked), replaces each item id
by its running number and sets `personalDataRemovedAt`; it keeps `mode`, `summary`, per position `status`, `statusAt`,
`reason`, `history[].at/status`, per message `channel`, `agent`, `at`, `outcome`, `code`, `notBefore`, and the run with its
steps, causes and times. Once a run has ended, its content goes at `ended_at + personalDataDays` (see
[CON-29](conductor-workflows.md#con-29)). The user purge (for a resolved person) matches a position whose `person.email` is
one of the person's addresses (account e-mail, directory mail, UPN, linked `email` identities; case-insensitive) and a
message whose `to` is one or whose `itemIds` bundle a matched position; those lose their personal fields at once; the
preview and audit count positions and messages. Accepted by the owner: "no personal data in `output`" is unchecked; the
purge finds a person by e-mail only; until the period ends names, amounts and texts are readable by every administrator;
after removal positions cannot be matched across runs, and labels and reasons stay as written.
*Source: ADR 0417; ADR 0443.*

## Action errors

<a id="con-20"></a>**CON-20** — Action errors are typed at the source and read by `name` and status, never `instanceof` or
the message: `action_auth_required` (auth; MCP `auth_required`), `action_unreachable` (MCP `failed`, a throw without
status), `action_outcome_unknown` (MCP `outcome_unknown`), `action_refused` (MCP `blocked`, `input_required`, `refused`, a
server missing, disabled, not in sign-in mode `service` or denied by scan, no action registered: `ActionUnavailableError`),
`action_tool_error` (MCP `tool_error`), `action_plugin_error` (a plugin throw without a `ConductorActionError` code),
`action_result_invalid`, `start_failed` (a scheduled start that failed before a run existed). A plugin's
`ConductorActionError` code (`auth_required`, `unreachable`, `refused`, `tool_error`) maps to the `action_*` code; reading a
thrown value never fails the executor. `step_timeout` and `webhook.post`'s `effect_threw` stay; agent steps are unchanged.
`runErrorCategory(code)` maps every code to `auth`, `unreachable`, `refused`, `service`, `plugin`, `timeout`, `human`,
`workflow`, `step_failed` or `internal`, derived, never stored. The run context's `steps.<id>.error.message` is the
kernel's fixed sentence; error paths branch on `code` and `category`. The step row and incident carry the administrator
message, redacted for secrets, one line, ≤ 300 characters, replaced by the kernel's sentence when exception-shaped or
carrying a URL, a secret or an HTML page; the original goes only to the log; `mcpStatus` is stored only for a mapped
MCP status. A throwing action step with a fallback continues along it like an unmet postcondition (step result `{ ok:
false, error: { code, category, message } }`, cause recorded, postcondition `unmet`), as does an action's `step_timeout`
and a `discretion_refused` agent step; without a fallback the run ends `failed`. `ctx.stepFailures` counts throws per
action step, and the third ends the run `failed` even with a fallback. A fallback that calls the action again is safe only
behind an idempotent action; others should report instead of retrying. An error path that ends normally ends the run
`completed` and the incident still records the failure.
*Source: ADR 0419; ADR 0438.*

## Incidents

<a id="con-21"></a>**CON-21** — `conductor_workflow_incidents` holds at most one open incident per workflow (opened at, last
failure, count, last run, trigger kind, cause with redacted message, failed step and its action id, acknowledged at/by,
resolved at/by run; no context, no step results); `mcpServerId` is derived on read; a failed scheduled start has no step,
action or run. An incident opens or updates for a real run of a library workflow not started by hand that ends `failed`,
or `completed` after a failed action took its fallback, and for a scheduled start failing before a run; never for a manual
run, a dry run, a cancel or a missed cron slot. Repeats raise the count, replace the cause and clear the acknowledgement; a
run reported twice counts once. The next clean completion of a run started after the last failure (a manual run counts)
resolves it; resolved incidents stay as history and are deleted 90 days after resolution. Acknowledging marks it seen,
leaves it open, records the administrator's `users.id` and is audited `conductor.incident_acknowledged`. Writes are best effort
after the run's terminal row is committed, with a log line and no push to a person; the `run.failed` webhook is unchanged.
`GET /conductors` carries `incident` (or `null`) per workflow; `GET /conductors/incidents` lists open incidents, newest
failure first (`incidents` is a reserved slug); `POST /conductors/:slug/incident/acknowledge` is `404
conductor.incident_not_found` without one; without Postgres there is no store and every `incident` is `null`. Accepted by
the owner: a failure can go unrecorded if the process dies between commits; workflows with an action fallback may now end
`completed` and webhook consumers see fewer failures; one transition serves "unmet" and "threw"; an incident is seen only
in the UI; administrator messages may name a person until the purge follow-up (open work: run errors, incident messages and
`acknowledged_by` join the user purge).
*Source: ADR 0419; ADR 0443.*

<a id="con-39"></a>**CON-39** — A Conductor MCP action step calls `callToolResult` with `unattended: true`
([MCP-8](mcp.md#mcp-8)): an auth failure starts no OAuth flow and an `input_required` answer parks nothing. Only a
delivered result (`status` `ok`) is a step result; every other status throws `McpActionError` with that status
([CON-20](#con-20)), read from the status, never from the text.
*Source: ADR 0206.*

## Run failure causes

<a id="con-67"></a>**CON-67** — `ConductorRunErrorCode` (`runError.ts`) is the vocabulary: the executor codes
(`step_not_in_graph`, `timer_misconfigured`, `no_group_member`, `await_timed_out`, `effect_threw`, `step_timeout`,
`resume_no_current_step`, `max_steps_exceeded`), the engine's `StuckCode` values unchanged, and the action and trigger
codes ([CON-20](#con-20), [CON-25](conductor-workflows.md#con-25)). A code is set where the failure happens, never parsed
from text. `conductor_run_steps` holds `error_code`, `error_message`, `error_detail`; `conductor_runs` holds `error_code`,
`error_message`, copied from the terminal step in the write that sets `failed`; no CHECK on the code, no backfill (`NULL`
= not recorded). A stored code outside the vocabulary reads as `null`, its message kept. A message is
`redactRunErrorMessage`: `redactSecrets`, `redactProviderInternals`, whitespace flattened, at most 2,000 characters; it
removes credentials, not personal data. A human step that takes its fallback for want of a holder or after its deadline
records its code although the run may complete; a timer tick and a cancel record none. A step's `started_at` is taken
before its effect (a human step's is the await's `created_at`). A drive or preview that exhausts `MAX_STEPS` fails
`max_steps_exceeded`; a preview answers `{ status: 'completed' }` or `{ status: 'failed', error }`.
*Source: ADR 0128.*

<a id="con-68"></a>**CON-68** — The executor-owned keys `steps`, `stepAttempts`, `stepFailures`, `transcript`, `transcriptText` are listed
once (`runContext.ts`); `sanitizeRunContext` strips them at the top level in `ConductorRunExecutor.startRun` and
`previewRun` (every trigger kind), and `ConductorEventRouter.emit` strips them before a trigger `filter` is evaluated.
`bumpStepAttempt` counts on only from a non-negative integer and restarts at 0 on anything else. The resume paths
(`resumeRun`, `expireAwait`) never strip. Accepted: a run seeded before the stripping keeps its keys until it ends.
Tested by: `test/conductorReservedContextKeys.test.ts`
*Source: ADR 0128.*

## Workflow and run routes

<a id="con-69"></a>**CON-69** — Under `/api/v1/admin/conductors/:slug`: `POST /status` `{ status: 'enabled'|'disabled' }` →
204 (another value `400 conductor.invalid_input`; an unknown or removed slug changes nothing and answers `404 conductor.not_found`);
`POST /runs` → `202 { run, steps }`, driven in the background (`404 conductor.not_found`, `409 conductor.disabled`, `409
conductor.not_published`); `POST /preview` (`404`, `409 conductor.not_published`); `POST /runs/:runId/cancel` → `{ run }`
(`404`, `409 conductor.run_already_ended`; a waiting run closes its awaits `cancelled` with a synthetic `admin_cancel`
step). `status`, `runs` and `DELETE` refuse `eph-` slugs (`400 conductor.reserved_slug_prefix`). `GET /runs` lists the runs
of every version with `workflowVersion` (the number), running and waiting first, then newest, at most 50; it is `404` only
for an unknown slug; the active predicate (`ACTIVE_RUN_STATUSES`) is shared with `hasActiveRuns`. `GET /runs/:runId` and
`/items` answer `404` for a run of another workflow. `/items` `status` takes comma-separated values and filters each step's
entry by its status in that step; a cursor holds only for the same filters. `GET /conductors/actions` reports
`outputSchemas`.
*Source: ADR 0128; ADR 0417.*

<a id="con-70"></a>**CON-70** — `DELETE /conductors/:slug` removes a manual workflow: `404 conductor.not_found` for an
unknown, non-manual or removed one (`eph-` slugs: [CON-69](#con-69)); `409 conductor.has_active_runs` while a run of any version is running or waiting; hard
(physical delete; versions, drafts and schedules cascade) when no run references a version, else soft (`status =
'disabled'`, `reaped_at`, schedules deleted in the same statement), a FK race (`23503`) falling back to soft; answers `{
deleted: true, mode: 'hard'|'soft' }`. A soft-removed workflow is hidden: `list()` (library and event router)
filters `reaped_at`, `GET /:slug` is 404, `setStatus` skips it, and publishing its slug is `409 conductor.slug_exists`.
Its runs and versions stay and `GET /:slug/runs` and `/runs/:runId` still return them. A hard-deleted slug is free again.
*Source: ADR 0128.*

## Purge of typed results

<a id="con-71"></a>**CON-71** — The user purge of typed results makes up to 3 passes and writes a row back only while it is
unchanged and not yet stripped, so it never restores what retention removed; rows that keep changing are skipped and
reported as the warning `workflow_results_skipped`. Addresses are trimmed and lower-cased; directory mail and UPN come from
`DirectoryStore.addressesByObjectIds` behind the person's Teams identities, deprovisioned ones too. Accepted: a directory
mail with no identity behind it is not matched.
Tested by: `test/conductorTypedResultStore.pg.test.ts`, `test/conductorTypedActionResult.test.ts`
*Source: ADR 0417; ADR 0186.*
