### Added — workflow steps carry titles and phases, actions report typed results (ADR 0417) (2026-12-08)

A workflow step can carry a `label`, a `description` and a `phase`, a transition a `label`, and the graph a list of
`phases` and a `retention.personalDataDays` (1–365, default 90). They are display only: the
engine and the executor never read them; `validate()` checks phase references and text limits,
and the chat builder writes German titles through the new `set_phases` and
`update_transition` patches and `update_step`. A plugin action that declares `output_schema: "workflowActionResult@1"` returns
counts, positions (with a closed status list) and messages as `structured`; the kernel checks
the result (at most 256 KiB, unknown keys dropped), puts only the counts and the mode into the
run context and keeps positions and messages in `conductor_run_steps.result` (Conductor
migration 0018). New route `GET /api/v1/conductors/:slug/runs/:runId/items` (cursor paging);
the run trace shows a per-step overview. An invalid typed result fails the step with
`action_result_invalid` (its fallback runs when it has one, ADR 0419). Person fields of these results are removed after the retention by a
6-hour job, and at once for one person by the user purge (ADR 0186, counted as
`workflowPositions` and `workflowMessages`). `@idaria/plugin-api` gains the `WorkflowActionResult` types. No new
environment variable.
