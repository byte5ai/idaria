### Changed — conductor no longer reads `is_dry_run` (#2640) (2026-12-08)

`conductor_runs.is_dry_run` was never set: no path creates a dry run, and a workflow preview
(`previewRun`) stores no run at all and runs agent steps as tool-less turns (ADR 0043). The
kernel's TypeScript drops the field (`ConductorRun.isDryRun`, `startRun`/`runStore.create`
input, the `notifyRunEnded`, incident and `say`-authority branches that tested it). The column
and its partial indexes stay; the SQL predicates `is_dry_run = false` stay so the planner keeps
using those indexes. **Note for the next conductor migration:** drop the column and rebuild the
indexes `0004_conductor_run_claim`, `0007_webhooks` and `0014_webhook_cancelled_event` without
the predicate, then remove the predicates in `runStore.ts` and `webhookSubscriptionStore.ts`.
No migration, no new environment variable, no plugin-api change.
