// ADR-0416 (security review of #2567, finding 9) — `directoryPeople@1` is an
// oracle: whoever may ask can test guessed addresses (`first.last@`) for an
// active colleague. A plugin may therefore ask about a bounded number of
// DISTINCT addresses per UTC day; asking again about one it already asked
// about costs nothing, so a workflow that polls the same people every hour is
// never limited by it.
//
// The count lives in Postgres (`directory_resolve_quota`, migration 0142) and
// survives a restart. The bound is the instance setting
// `directory_resolve_daily_limit` in `platform_settings` (default 2000; no
// route or UI sets it yet, only SQL). Addresses are stored only as SHA-256
// over plugin, day and address; a plugin's rows of earlier days are deleted on
// its next call.

import { createHash } from 'node:crypto';

import type { Pool } from 'pg';

/** Default bound of distinct addresses per plugin and UTC day (ADR-0416). */
export const DIRECTORY_RESOLVE_DAILY_LIMIT_DEFAULT = 2000;

/** `platform_settings` key of the bound (ADR-0416 names it so). */
export const SETTING_DIRECTORY_RESOLVE_DAILY_LIMIT = 'directory_resolve_daily_limit';

export type QuotaDecision =
  | {
      readonly admitted: true;
      readonly used: number;
      readonly limit: number;
      /** Takes this call's new addresses back out of the day's count (a read that failed). */
      readonly undo: () => Promise<void>;
    }
  | { readonly admitted: false; readonly requested: number; readonly used: number; readonly limit: number };

export interface DirectoryResolveQuota {
  /**
   * Admit a call about `addresses` (normalised) for `pluginId`, or refuse it
   * whole when its new addresses would pass `limit` on the UTC day of `at`.
   * An admitted call's new addresses count from now on.
   */
  admit(pluginId: string, addresses: readonly string[], limit: number, at: Date): Promise<QuotaDecision>;
}

export const utcDay = (at: Date): string => at.toISOString().slice(0, 10);

/** One address as stored: bound to plugin and day, so rows cannot be joined across either. */
export function quotaAddressHash(pluginId: string, day: string, address: string): string {
  return createHash('sha256').update(`${pluginId}\n${day}\n${address}`).digest('hex');
}

/** The bound in effect: the instance setting when it is a positive integer, else the default. */
export async function readDailyLimit(
  settings: { get<T>(key: string): Promise<T | null> } | undefined,
  log: (message: string) => void,
): Promise<number> {
  if (!settings) return DIRECTORY_RESOLVE_DAILY_LIMIT_DEFAULT;
  const value = await settings.get<unknown>(SETTING_DIRECTORY_RESOLVE_DAILY_LIMIT);
  if (value === null || value === undefined) return DIRECTORY_RESOLVE_DAILY_LIMIT_DEFAULT;
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value;
  log(
    `[directory] platform setting ${SETTING_DIRECTORY_RESOLVE_DAILY_LIMIT} is not a positive integer — default ${String(DIRECTORY_RESOLVE_DAILY_LIMIT_DEFAULT)} applies`,
  );
  return DIRECTORY_RESOLVE_DAILY_LIMIT_DEFAULT;
}

/**
 * The count in `directory_resolve_quota`. One transaction per call under a
 * transaction-scoped advisory lock per plugin (pooled Postgres keeps no
 * session state), so two concurrent calls of one plugin cannot both pass the
 * bound.
 */
export class PgDirectoryResolveQuota implements DirectoryResolveQuota {
  constructor(private readonly pool: Pool) {}

  async admit(pluginId: string, addresses: readonly string[], limit: number, at: Date): Promise<QuotaDecision> {
    const day = utcDay(at);
    const hashes = [...new Set(addresses.map((a) => quotaAddressHash(pluginId, day, a)))];
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('directory_resolve_quota'), hashtext($1))`, [pluginId]);
      await client.query(`DELETE FROM directory_resolve_quota WHERE plugin_id = $1 AND day < $2::date`, [pluginId, day]);
      const counted = await client.query<{ used: string; known: string[] | null }>(
        `SELECT COUNT(*)::text AS used,
                array_agg(address_hash) FILTER (WHERE address_hash = ANY($3::text[])) AS known
           FROM directory_resolve_quota WHERE plugin_id = $1 AND day = $2::date`,
        [pluginId, day, hashes],
      );
      const used = Number(counted.rows[0]?.used ?? 0);
      const known = new Set(counted.rows[0]?.known ?? []);
      const fresh = hashes.filter((h) => !known.has(h));
      if (used + fresh.length > limit) {
        await client.query('COMMIT');
        return { admitted: false, requested: fresh.length, used, limit };
      }
      if (fresh.length > 0) {
        await client.query(
          `INSERT INTO directory_resolve_quota (plugin_id, day, address_hash)
           SELECT $1, $2::date, unnest($3::text[]) ON CONFLICT DO NOTHING`,
          [pluginId, day, fresh],
        );
      }
      await client.query('COMMIT');
      const undo = async (): Promise<void> => {
        if (fresh.length === 0) return;
        await this.pool.query(
          `DELETE FROM directory_resolve_quota WHERE plugin_id = $1 AND day = $2::date AND address_hash = ANY($3::text[])`,
          [pluginId, day, fresh],
        );
      };
      return { admitted: true, used: used + fresh.length, limit, undo };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}

/** The same rules in memory, for unit tests. */
export class InMemoryDirectoryResolveQuota implements DirectoryResolveQuota {
  private readonly seen = new Map<string, Set<string>>();

  admit(pluginId: string, addresses: readonly string[], limit: number, at: Date): Promise<QuotaDecision> {
    const day = utcDay(at);
    const key = `${pluginId}\n${day}`;
    const entry = this.seen.get(key) ?? new Set<string>();
    this.seen.set(key, entry);
    const fresh = [...new Set(addresses.map((a) => quotaAddressHash(pluginId, day, a)))].filter((h) => !entry.has(h));
    if (entry.size + fresh.length > limit) {
      return Promise.resolve({ admitted: false, requested: fresh.length, used: entry.size, limit });
    }
    for (const h of fresh) entry.add(h);
    const undo = (): Promise<void> => {
      for (const h of fresh) entry.delete(h);
      return Promise.resolve();
    };
    return Promise.resolve({ admitted: true, used: entry.size, limit, undo });
  }
}
