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
64; per item `fields` ≤ 20 (`kind` `date|money|text`) and `history` ≤ 50; `reason` required for `unreachable`. Known
deviation: see [#2884](https://github.com/byte5ai/idaria/issues/2884). Every result `label` is a plain string or a locale map with a non-empty `en` (≤ 16 language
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
positions before messages). Known deviation: see [#2885](https://github.com/byte5ai/idaria/issues/2885). Positions are readable only through these session-gated
routes until removal. The kernel keeps no register of its own (a process's register is its reading step's positions in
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
