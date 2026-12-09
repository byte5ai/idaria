### Conductor — failed actions are typed, take their fallback, and open a workflow incident (ADR 0419) (2026-12-08)

A scheduled or event-driven run that failed (for example a Pleo MCP sign-in that expired,
`auth_required` from ADR 0206) left a `failed` row in the run history and nothing else: no list
showed it, and the step's error path never ran because a throwing action ended the run before the
engine could route it. Now an action's failure is typed at the source: the MCP action invoker
throws `McpActionError` with the call's status, a plugin action may throw `ConductorActionError`
(new in `@idaria/plugin-api` 1.123.0, read by `conductorActionErrorCode`), and the executor
records `action_auth_required`, `action_unreachable`, `action_outcome_unknown`, `action_refused`,
`action_tool_error`, `action_plugin_error` or `action_result_invalid` (ADR 0417) instead of
`effect_threw`; `detail.mcpStatus` is kept only for an MCP action and a known status.
`runErrorCategory()` derives the class the UI shows (`auth`, `unreachable`, `refused`, `service`,
`plugin`, …). Every action failure message on the step row and the incident is bounded like a
channel plugin's (ADR 0406: one line, 300 characters, the kernel's sentence in place of anything
exception-shaped or carrying a URL or credential); the original is in the server log only.
**Behaviour change, also for existing workflows:** an action step that throws and declares a
`fallbackTransitionId` takes it, like an unmet postcondition; its result is
`{ ok: false, error: { code, category, message } }` where `message` is the kernel's fixed
sentence for the code (`runErrorSentence`), never the service's or plugin's text. The third throw
of a step ends the run even with a fallback (`ctx.stepFailures`, executor-owned). Agent steps are
unchanged. Conductor migration `0017_workflow_incidents.sql` adds `conductor_workflow_incidents`:
a non-manual run of a library workflow that fails, or completes only through a failed action's
fallback, opens or updates one incident per workflow, naming the failed step and action
(`stepId`, `actionId`, `mcpServerId`); repeat reports of a run, and late ones, do not count again;
a new failure clears the acknowledgement; a scheduled start that fails before a run exists opens
one as `start_failed`; the next clean run that started after the failure closes it; a resolved
incident is deleted 90 days later (6-hourly sweep). `GET /api/v1/operator/conductors` carries
`incident` per workflow, new are `GET …/conductors/incidents` and
`POST …/conductors/:slug/incident/acknowledge` (admin audit `conductor.incident_acknowledged`,
`acknowledged_by` = the operator's `users.id`); `incidents` is a reserved slug. Run and incident
error messages join the user purge (ADR 0186) in a follow-up. Migration guide in
`docs/upgrading.md`. No new environment variable.
