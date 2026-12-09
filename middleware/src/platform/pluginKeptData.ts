/**
 * #2650 (ADR 0441) — what an earlier installation of a plugin id left that a
 * new installation would see without anyone being asked: its memory trees,
 * rows in its plugin-owned kernel tables, and the object-store files behind
 * those rows. SQL relations, an archetype schema and roles are not part of
 * this: the first SQL grant asks about them (ADR 0425 D4).
 *
 * Bounded on purpose (ADR 0441 §3): memory is an existence scan (no sizes, no
 * listing below a tree); kernel rows and the file count are exact under a
 * short statement timeout, otherwise the planner estimate for rows and
 * unknown (`null`) for files. The caller puts
 * the whole read under a time budget.
 */

import type { PoolClient } from 'pg';

import { PLUGIN_DATA_COUNT_TIMEOUT_MS } from './pluginDataCatalogReads.js';
import { OBJECT_KEY_COLUMNS } from './pluginDataInventory.js';
import type { PluginMemoryTree } from './pluginDataMemory.js';
import { SHARED_SCHEMA } from './pluginDataMigrationScan.js';
import { quoteIdentifier as q } from './pluginMigrations.js';

/**
 * The whole kept-data read must answer within this budget, or it fails closed.
 * Each count has its own short timeout (`PLUGIN_DATA_COUNT_TIMEOUT_MS`), so the
 * fallbacks (estimate, unknown) apply while the budget lasts; a plugin with
 * many owned tables on a slow database can still overrun it (503).
 */
export const KEPT_DATA_BUDGET_MS = 10_000;

export interface KeptKernelTable {
  readonly name: string;
  readonly rows: number | null;
  readonly estimated: boolean;
}

/** Names, paths and counts only — never contents (ADR 0441 §4). */
export interface KeptDataSummary {
  readonly memory_trees: readonly Pick<PluginMemoryTree, 'path' | 'kind'>[];
  readonly kernel_tables: readonly KeptKernelTable[];
  /** Rows with a storage key in the plugin's file-holding kernel tables;
   *  `null` when the count did not finish in time. */
  readonly object_files: number | null;
}

export const NO_KEPT_DATA: KeptDataSummary = Object.freeze({
  memory_trees: [],
  kernel_tables: [],
  object_files: 0,
});

/** Whether a table may hold rows: an unknown count, or an estimate (a stale
 *  `reltuples` of 0 must not hide rows), counts as rows. */
export function mayHoldRows(table: KeptKernelTable): boolean {
  return table.rows === null || table.rows > 0 || table.estimated;
}

/** Whether a new installation would see anything of the summary. An unknown
 *  or estimated row count and an unknown file count count as data (fail
 *  closed). */
export function hasKeptData(kept: KeptDataSummary): boolean {
  return (
    kept.memory_trees.length > 0 ||
    kept.kernel_tables.some(mayHoldRows) ||
    kept.object_files === null ||
    kept.object_files > 0
  );
}

/** Thrown when the kept-data read does not finish within its budget. */
export class KeptDataTimeoutError extends Error {
  constructor(ms: number) {
    super(`the kept-data check did not finish within ${String(ms)} ms`);
    this.name = 'KeptDataTimeoutError';
  }
}

/** Run `work` under `ms`; a late result is dropped. */
export async function withKeptDataBudget<T>(work: Promise<T>, ms: number = KEPT_DATA_BUDGET_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new KeptDataTimeoutError(ms)), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const QUERY_CANCELED = '57014';

/**
 * Rows with a storage key in the file-holding tables among `tables`, inside
 * the caller's (read-only) transaction. A savepoint keeps a timed-out count
 * from aborting the transaction; the count is then `null`. Any other error is
 * rethrown: a failed read answers 503, not an adoptable 409 (ADR 0441 D3).
 */
export async function countObjectFiles(
  client: PoolClient,
  tables: readonly KeptKernelTable[],
): Promise<number | null> {
  let total = 0;
  for (const table of tables) {
    const column = OBJECT_KEY_COLUMNS[table.name];
    if (!column || !mayHoldRows(table)) continue;
    await client.query('SAVEPOINT kept_data_files');
    try {
      await client.query(`SET LOCAL statement_timeout = '${String(PLUGIN_DATA_COUNT_TIMEOUT_MS)}ms'`);
      const res = await client.query<{ n: string }>(
        `SELECT count(*)::bigint AS n FROM ${q(SHARED_SCHEMA)}.${q(table.name)} WHERE ${q(column)} IS NOT NULL`,
      );
      total += Number(res.rows[0]?.n ?? 0);
      // RELEASE keeps the SET LOCAL; ROLLBACK TO undoes it.
      await client.query('ROLLBACK TO SAVEPOINT kept_data_files');
      await client.query('RELEASE SAVEPOINT kept_data_files');
    } catch (err) {
      await client.query('ROLLBACK TO SAVEPOINT kept_data_files');
      await client.query('RELEASE SAVEPOINT kept_data_files');
      if ((err as { code?: unknown } | null)?.code !== QUERY_CANCELED) throw err;
      return null;
    }
  }
  return total;
}
