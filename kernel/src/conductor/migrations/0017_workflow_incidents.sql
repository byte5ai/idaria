-- ADR 0419 — a workflow that failed without anyone watching opens an INCIDENT.
--
-- Until now a scheduled or event-driven run that failed (a Pleo sign-in that
-- expired, a service that did not answer) left a `failed` row in the run
-- history and nothing else: no list showed it and nobody was told. One row
-- here per OPEN incident of a workflow is what the operator UI highlights.
--
-- LIFECYCLE
-- ---------
-- * Opened (or updated) when a real, non-manual run of a library workflow ends
--   with a cause: `failed`, or `completed` after a failed action took its
--   fallback. Also when a scheduled start fails before any run exists
--   (`last_run_id` NULL, `error_code = 'start_failed'`).
-- * One open incident per workflow (partial unique index). A repeat failure
--   bumps `failure_count`, replaces the cause and clears the acknowledgement:
--   a new failure after "seen" must be highlighted again. The same run reported
--   twice (run-ended is at-least-once, ADR 0128) does not count twice.
-- * Resolved by the next clean run of the workflow that STARTED after the last
--   failure (a run already under way proves nothing about the fix). A resolved
--   row stays as history; the next failure opens a new one.
--
-- WHAT IS STORED
-- --------------
-- The cause as the run records it (#1699): `error_code` from the closed
-- vocabulary in `runError.ts`, `error_message` already redacted and truncated.
-- The category is derived from the code when read, never stored. No run
-- context, no step results.
CREATE TABLE IF NOT EXISTS conductor_workflow_incidents (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id        UUID NOT NULL REFERENCES conductor_workflows(id) ON DELETE CASCADE,
  opened_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_failed_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  failure_count      INTEGER NOT NULL DEFAULT 1 CHECK (failure_count >= 1),
  -- No FK: run history may be pruned independently of the incident.
  last_run_id        UUID,
  trigger_kind       TEXT NOT NULL,
  -- The step that failed and the action it ran (`mcp:<serverId>:<tool>`,
  -- a plugin action id), so the UI can mark the step and offer the remedy
  -- (reconnect that MCP server). NULL for a failed start.
  step_id            TEXT,
  action_id          TEXT,
  error_code         TEXT NOT NULL,
  error_message      TEXT,
  acknowledged_at    TIMESTAMPTZ,
  -- users.id of the operator, like the admin audit's actor (ADR 0100); NULL
  -- when the session carries no user id (the acknowledgement still counts).
  acknowledged_by    UUID,
  resolved_at        TIMESTAMPTZ,
  resolved_by_run_id UUID
);

CREATE UNIQUE INDEX IF NOT EXISTS conductor_workflow_incidents_open_uq
  ON conductor_workflow_incidents(workflow_id) WHERE resolved_at IS NULL;

CREATE INDEX IF NOT EXISTS conductor_workflow_incidents_workflow_idx
  ON conductor_workflow_incidents(workflow_id, opened_at DESC);

-- The 90-day retention sweep reads only resolved rows.
CREATE INDEX IF NOT EXISTS conductor_workflow_incidents_resolved_idx
  ON conductor_workflow_incidents(resolved_at) WHERE resolved_at IS NOT NULL;
