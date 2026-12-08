### Conductor — failed actions are typed, take their fallback, and open a workflow incident (ADR 0419) (2026-12-08)

A scheduled or event-driven run that failed (for example a Pleo MCP sign-in that expired,
`auth_required` from ADR 0206) left a `failed` row in the run history and nothing else: no list
showed it and the step's error path never ran, because a throwing action ended the run before
the engine could route it. Now an action's failure is typed at the source: the MCP action invoker
throws `McpActionError` with the call's status, a plugin action may throw plugin-api's
`ConductorActionError` (read by `name` and `code`), and the executor records `action_auth_required`,
`action_unreachable`, `action_refused`, `action_tool_error` or `action_plugin_error` (redacted
message, `detail.mcpStatus`) instead of `effect_threw`; `runErrorCategory()` derives the class the
UI shows (`auth`, `unreachable`, `refused`, `service`, `plugin`, …). **Behaviour change, also for
existing workflows:** an action step that throws and declares a `fallbackTransitionId` takes it,
like an unmet postcondition; its result is `{ ok: false, error: { code, category, message } }` and
the cause stays on the step row. Agent steps are unchanged. Conductor migration
`0017_workflow_incidents.sql` adds `conductor_workflow_incidents`: a non-manual run of a library
workflow that fails, or completes only through a failed action's fallback, opens or updates one
incident per workflow, naming the failed step and action (`stepId`, `actionId`, `mcpServerId`
for a direct link to reconnect the server; idempotent per run, a new failure clears the acknowledgement); a scheduled
start that fails before a run exists opens one as `start_failed`; the next clean run that started
after the failure closes it. `GET /api/v1/operator/conductors` carries `incident` per workflow, new
are `GET …/conductors/incidents` and `POST …/conductors/:slug/incident/acknowledge` (admin audit
`conductor.incident_acknowledged`); `incidents` is a reserved slug. Migration guide in
`docs/upgrading.md`. No new environment variable.
