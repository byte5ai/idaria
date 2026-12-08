### Changed — conductor catches up lost workflow follow-ups; `is_dry_run` dropped (#2669) (2026-12-08)

A `workflow` trigger (ADR 0435) now starts its follow-up exactly once. In version 1 an
evaluation was lost when the process died between a run's terminal commit and the
`notifyRunEnded` hook. Now the router claims the source run before it evaluates and marks it
done afterwards. `startWorkflowTriggerReconcile` evaluates every minute what is owed: runs that
ended `completed`/`failed` in the last 24 hours, not marked done, with no claim or one older
than 5 minutes. A follow-up's `triggerSource` carries `targetWorkflowId`. A unique index on
(`sourceRunId`, `targetWorkflowId`) backs the lookup under the advisory lock, so an evaluation
that runs again starts only the missing targets. Each run end now reads its targets in one
query (`workflowStore.listWorkflowTriggerTargets`) instead of `list()` plus one `getVersion`
per workflow.

**Conductor migration `0020_workflow_trigger_reconcile`:** columns
`conductor_runs.follow_ups_claimed_at` and `follow_ups_evaluated_at`. Runs that had already
ended are backfilled as evaluated, so the first pass after deploy re-evaluates nothing. Indexes:
`conductor_runs_follow_ups_owed_idx`, the unique `conductor_runs_workflow_follow_up_uniq`, and
`conductor_runs_workflow_rate_idx` on (`sourceWorkflowId`, `started_at`), all partial. The
migration drops the never-set `conductor_runs.is_dry_run` (#2640) and rebuilds the partial
indexes of 0004, 0007 and 0014 without the predicate; `runStore.ts` and
`webhookSubscriptionStore.ts` no longer name it. `scripts/migration-reapply-skips.mjs` learns
the declaration `-- drops-column: <table>.<column>`, so the schema CI's re-apply pass skips the
older files that name a dropped column. ADR 0435 is amended (version 2). No new environment
variable, no plugin-api change.
