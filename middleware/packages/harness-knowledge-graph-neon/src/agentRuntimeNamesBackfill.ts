/**
 * The agent runtime's names in stored knowledge-graph data (hard cut,
 * `docs/upgrading.md`).
 *
 * Three stored values said the former word for the agent runtime:
 *
 *   1. `token_usage.source` of the agent's own loop. It is `agent-runtime`
 *      now, so the usage page shows the history of one source under one name.
 *   2. The `agentContext` property of a top-level `ToolCall` node. It names
 *      who called the tool: a helper, or the runtime itself.
 *   3. A node property whose whole value is a file of the per-agent private
 *      memory tree. The tree moved to `/memories/private/<slug>/…` (core
 *      migration 0162 moves the files). Text that only quotes such a path, a
 *      stored answer for example, is left as written.
 *
 * Why this is not a migration file: the migrator runs inside the plugin's
 * `activate()`, which the kernel caps at 10 seconds, and it runs each file in
 * one transaction. All three rewrites grow with the instance (one row per
 * model call, one node per tool call). On a graph of a few hundred thousand
 * tool-call nodes a single statement runs longer than the cap; activation
 * would time out, the transaction would roll back, and every later boot would
 * repeat the same work and fail the same way.
 *
 * So the values are moved here, after activation, in the background:
 *
 *   - in batches, each batch its own short transaction, so nothing holds a
 *     long lock and a stopped process loses at most one batch;
 *   - idempotent: a batch only touches rows that still carry an old value, so
 *     a run that was interrupted simply continues on the next boot;
 *   - never in the way of a start: a failure is logged and tried again on the
 *     next boot; activation neither waits for it nor fails with it;
 *   - once: when a run reaches the end it records {@link BACKFILL_LEDGER_ID}
 *     in the migration ledger, and later boots do one primary-key lookup.
 *
 * Until the run is through, history is partly under the old value: the usage
 * page lists the former source next to the new one, and an old run shows its
 * own tool calls as those of a helper. New rows are written with the new
 * value from the first moment. No reader understands both values.
 *
 * This is the single place the knowledge-graph package spells the old values.
 */
import type { Pool } from 'pg';

/** Recorded in `_graph_migrations` when a run has reached the end. */
export const BACKFILL_LEDGER_ID = 'backfill:agent_runtime_names';

const FORMER_SOURCE = 'orchestrator';
const SOURCE = 'agent-runtime';
const FORMER_TREE = '/memories/orchestrators/';
const TREE = '/memories/private/';

export interface AgentRuntimeNamesBackfillOptions {
  /** Rows per transaction. */
  readonly batchSize?: number;
  /** Pause between two batches, so the backfill never crowds out turns. */
  readonly pauseMs?: number;
  readonly log?: (message: string) => void;
  /** Asked before every batch; `true` ends the run without recording it. */
  readonly stopped?: () => boolean;
}

export interface AgentRuntimeNamesBackfillResult {
  /** `done`: the ledger says an earlier run finished. `stopped`: ended early, continues next boot. */
  readonly outcome: 'done' | 'completed' | 'stopped';
  readonly usageRows: number;
  readonly nodes: number;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One pass over `graph_nodes` in primary-key order. A window is read by key,
 * not by "rows that still match": a node whose text merely quotes the old
 * tree matches the cheap pre-filter and is not changed, and a loop over
 * remaining matches would never end on it.
 */
const NODE_BATCH_SQL = `
WITH win AS (
  SELECT id FROM graph_nodes
   WHERE ($1::uuid IS NULL OR id > $1::uuid)
   ORDER BY id
   LIMIT $2
), changed AS (
  UPDATE graph_nodes g
     SET properties = (
           SELECT COALESCE(jsonb_object_agg(
                    p.key,
                    CASE
                      WHEN p.key = 'agentContext' AND g.type = 'ToolCall' AND p.value = to_jsonb($3::text)
                        THEN to_jsonb($4::text)
                      WHEN jsonb_typeof(p.value) = 'string' AND starts_with(p.value #>> '{}', $5::text)
                        THEN to_jsonb($6::text || substr(p.value #>> '{}', length($5::text) + 1))
                      ELSE p.value
                    END), '{}'::jsonb)
             FROM jsonb_each(g.properties) AS p
         )
    FROM win
   WHERE g.id = win.id
     AND jsonb_typeof(g.properties) = 'object'
     AND (
       (g.type = 'ToolCall' AND g.properties->>'agentContext' = $3::text)
       OR EXISTS (
         SELECT 1 FROM jsonb_each(g.properties) AS q
          WHERE jsonb_typeof(q.value) = 'string' AND starts_with(q.value #>> '{}', $5::text)
       )
     )
  RETURNING 1
)
SELECT (SELECT id FROM win ORDER BY id DESC LIMIT 1) AS last,
       (SELECT count(*) FROM win)::int AS seen,
       (SELECT count(*) FROM changed)::int AS changed`;

interface NodeBatchRow {
  last: string | null;
  seen: number;
  changed: number;
}

const USAGE_BATCH_SQL = `
UPDATE token_usage
   SET source = $2
 WHERE id IN (SELECT id FROM token_usage WHERE source = $1 ORDER BY id LIMIT $3)`;

/**
 * Move the stored values. Resolves when the run is through or was stopped;
 * rejects when a statement fails (the caller logs it; the next boot continues).
 */
export async function runAgentRuntimeNamesBackfill(
  pool: Pool,
  options: AgentRuntimeNamesBackfillOptions = {},
): Promise<AgentRuntimeNamesBackfillResult> {
  const batchSize = options.batchSize ?? 2000;
  const pauseMs = options.pauseMs ?? 50;
  const log = options.log ?? (() => undefined);
  const stopped = options.stopped ?? (() => false);

  const recorded = await pool.query('SELECT 1 FROM _graph_migrations WHERE id = $1', [BACKFILL_LEDGER_ID]);
  if (recorded.rows.length > 0) return { outcome: 'done', usageRows: 0, nodes: 0 };

  let usageRows = 0;
  for (;;) {
    if (stopped()) return { outcome: 'stopped', usageRows, nodes: 0 };
    const result = await pool.query(USAGE_BATCH_SQL, [FORMER_SOURCE, SOURCE, batchSize]);
    const moved = result.rowCount ?? 0;
    usageRows += moved;
    if (moved < batchSize) break;
    await sleep(pauseMs);
  }

  let nodes = 0;
  let last: string | null = null;
  for (;;) {
    if (stopped()) return { outcome: 'stopped', usageRows, nodes };
    const result: { rows: NodeBatchRow[] } = await pool.query<NodeBatchRow>(NODE_BATCH_SQL, [
      last,
      batchSize,
      FORMER_SOURCE,
      SOURCE,
      FORMER_TREE,
      TREE,
    ]);
    const row: NodeBatchRow | undefined = result.rows[0];
    if (!row || row.seen === 0 || row.last === null) break;
    nodes += row.changed;
    last = row.last;
    if (row.seen < batchSize) break;
    await sleep(pauseMs);
  }

  await pool.query('INSERT INTO _graph_migrations (id) VALUES ($1) ON CONFLICT (id) DO NOTHING', [BACKFILL_LEDGER_ID]);
  if (usageRows > 0 || nodes > 0) {
    log(`[graph] stored names of the agent runtime moved: ${String(usageRows)} usage row(s), ${String(nodes)} graph node(s)`);
  }
  return { outcome: 'completed', usageRows, nodes };
}

/**
 * Start the backfill without waiting for it. The returned function stops it
 * before its next batch. Nothing here can reject into the caller.
 */
export function startAgentRuntimeNamesBackfill(
  pool: Pool,
  options: Omit<AgentRuntimeNamesBackfillOptions, 'stopped'> = {},
): () => void {
  let stop = false;
  const log = options.log ?? (() => undefined);
  void runAgentRuntimeNamesBackfill(pool, { ...options, stopped: () => stop }).catch((err: unknown) => {
    log(
      `[graph] moving the stored names of the agent runtime did not finish (${err instanceof Error ? err.message : String(err)}); it continues on the next start`,
    );
  });
  return () => {
    stop = true;
  };
}
