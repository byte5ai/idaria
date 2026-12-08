import type { Response } from 'express';

import { messageOf } from '../platform/pluginDataErrors.js';
import { existingSqlData, sqlDataSummary } from '../platform/pluginDataInventory.js';
import { bundledSqlRampCapabilities } from '../platform/pluginSqlGrants.js';
import type { GrantRequest, GrantRouteDeps, GrantSnapshot } from './runtimeGrants.js';

/**
 * #2574 (ADR 0425, D4) — a SQL grant for a plugin with no grant on record,
 * over data an earlier installation left (tables, an archetype schema or
 * roles, rows in its kernel tables), would attach that data without anyone
 * being asked: the old ledger reads "applied". Refused with a summary (names
 * and counts, never row data) unless the body says `adopt_existing_data: true`.
 *
 * Not counted (S14): contested relations, and unattributed or outside-prefix
 * ones that also sit under an installed plugin's prefix. Not asked at all: a
 * bundled plugin on the dated ramp (`LEGACY_SQL_GRANTS_2026_08_20`), which
 * has no grant step (ADR 0425, accepted residual risk).
 *
 * Answers the response itself and returns null when it refuses.
 */
export async function checkExistingSqlData(
  deps: GrantRouteDeps,
  id: string,
  request: GrantRequest,
  before: GrantSnapshot | undefined,
  res: Response,
): Promise<{ adopted: boolean } | null> {
  if (request.sql !== true || !deps.pluginData?.available()) return { adopted: false };
  if (deps.catalog && bundledSqlRampCapabilities(id, deps.catalog).length > 0) return { adopted: false };
  const unreadable = (err: unknown): null => {
    console.error(`[grants] could not check leftover data of ${JSON.stringify(id)} before a SQL grant: ${messageOf(err)}`);
    res.status(503).json({
      code: 'runtime.sql_existing_data_unreadable',
      message: 'whether an earlier installation left data could not be checked — try again',
    });
    return null;
  };

  // S12 — the snapshot read failed: ask the grant store directly.
  let granted: boolean;
  if (before !== undefined) {
    granted = before.sql !== null;
  } else {
    try {
      granted = (await deps.sqlGrantStore?.get(id)) !== undefined;
    } catch (err) {
      return unreadable(err);
    }
  }
  if (granted) return { adopted: false };

  const isInstalled = (other: string): boolean => other !== id && deps.installedRegistry.has(other);
  let summary: Record<string, unknown>;
  let any: boolean;
  try {
    const inventory = await deps.pluginData.inventory(id, [], { sqlOnly: true });
    any = existingSqlData(inventory, isInstalled).any;
    summary = sqlDataSummary(inventory, isInstalled);
  } catch (err) {
    return unreadable(err);
  }
  if (!any) return { adopted: false };
  if (request.adoptExistingData === true) return { adopted: true };
  res.status(409).json({
    code: 'runtime.sql_existing_data',
    message:
      `an earlier installation of '${id}' left data in the database; grant again with ` +
      '`adopt_existing_data: true` to let the plugin use it, or delete it first under plugin data',
    existing_data: summary,
  });
  return null;
}
