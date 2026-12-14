import type { Pool } from 'pg';

import type { Transaction } from './transaction.js';

/**
 * ADR-0407 — durable administrator grants of kernel capabilities to a plugin.
 *
 * Backs `plugin_kernel_capability_grants` (migration 0137). Sibling of
 * `publicPathGrantStore` (one row per plugin and item) and it follows the same
 * rules for the same reasons:
 *
 *  - Reads fail closed: no pool, a missing table, an unreachable database or a
 *    throwing query all answer "nothing granted". An unread row removes a
 *    permission, never adds one. Loud, because an unreadable table looks like
 *    a plugin that was never granted anything.
 *  - Writes do not swallow: an administrator who grants and gets a silent no-op
 *    would believe the plugin can do what it cannot.
 */

export interface PluginKernelCapabilityGrantRow {
  readonly pluginId: string;
  /** Grant id of the capability, `kernel:<capability>` (ADR-0366). */
  readonly capability: string;
  readonly grantedBy: string;
  readonly grantedAt: Date;
}

export interface PluginKernelCapabilityGrantStore {
  /** Capabilities on record for one plugin, including ones its manifest no
   *  longer declares; the caller decides what is in effect. */
  listForPlugin(pluginId: string, tx?: Transaction): Promise<ReadonlySet<string>>;
  /** Idempotent by primary key; re-granting refreshes who and when. */
  grant(pluginId: string, capability: string, grantedBy: string, tx?: Transaction): Promise<void>;
  /** True when a row was removed. */
  revoke(pluginId: string, capability: string, tx?: Transaction): Promise<boolean>;
  /** Uninstall: drop every row of the plugin. Returns how many went. */
  revokeAllForPlugin(pluginId: string, tx?: Transaction): Promise<number>;
  /**
   * Drop every row of the plugin whose capability is not in `keep`, in one
   * statement, and return the removed capabilities. THROWS on failure: a
   * revoke or a clean-up that silently did nothing would leave a grant in
   * effect that the caller believes gone.
   */
  revokeAllExcept(pluginId: string, keep: readonly string[], tx?: Transaction): Promise<string[]>;
}

/** Used without a database: grants nothing, ever. */
export const NULL_KERNEL_CAPABILITY_GRANT_STORE: PluginKernelCapabilityGrantStore = {
  listForPlugin: () => Promise.resolve(new Set<string>()),
  grant: () =>
    Promise.reject(new Error('kernel-capability grants require a database — none is configured')),
  revoke: () => Promise.resolve(false),
  revokeAllForPlugin: () => Promise.resolve(0),
  revokeAllExcept: () => Promise.resolve([]),
};

export class PostgresPluginKernelCapabilityGrantStore implements PluginKernelCapabilityGrantStore {
  constructor(private readonly pool: Pool) {}

  async listForPlugin(pluginId: string, tx?: Transaction): Promise<ReadonlySet<string>> {
    try {
      const result = await (tx?.db ?? this.pool).query<{ capability: string }>(
        `SELECT capability FROM plugin_kernel_capability_grants WHERE plugin_id = $1`,
        [pluginId],
      );
      return new Set(result.rows.map((row) => row.capability));
    } catch (err) {
      console.warn(
        `[kernel-capabilities] grant lookup failed for '${pluginId}' — treating as no grants:`,
        err instanceof Error ? err.message : String(err),
      );
      return new Set<string>();
    }
  }

  async grant(pluginId: string, capability: string, grantedBy: string, tx?: Transaction): Promise<void> {
    await (tx?.db ?? this.pool).query(
      `INSERT INTO plugin_kernel_capability_grants (plugin_id, capability, granted_by)
       VALUES ($1, $2, $3)
       ON CONFLICT (plugin_id, capability)
       DO UPDATE SET granted_by = EXCLUDED.granted_by, granted_at = now()`,
      [pluginId, capability, grantedBy],
    );
  }

  async revoke(pluginId: string, capability: string, tx?: Transaction): Promise<boolean> {
    const result = await (tx?.db ?? this.pool).query(
      `DELETE FROM plugin_kernel_capability_grants WHERE plugin_id = $1 AND capability = $2`,
      [pluginId, capability],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async revokeAllExcept(pluginId: string, keep: readonly string[], tx?: Transaction): Promise<string[]> {
    const result = await (tx?.db ?? this.pool).query<{ capability: string }>(
      `DELETE FROM plugin_kernel_capability_grants
        WHERE plugin_id = $1 AND NOT (capability = ANY($2::text[]))
        RETURNING capability`,
      [pluginId, [...keep]],
    );
    return result.rows.map((row) => row.capability).sort();
  }

  async revokeAllForPlugin(pluginId: string, tx?: Transaction): Promise<number> {
    const result = await (tx?.db ?? this.pool).query(
      `DELETE FROM plugin_kernel_capability_grants WHERE plugin_id = $1`,
      [pluginId],
    );
    return result.rowCount ?? 0;
  }
}

/**
 * Late-bound: `graphPool` is published after plugins activate, so the store
 * resolves the pool per call (same pattern as `createLazyPublicPathGrantStore`).
 * Without a pool the null store answers: nothing granted.
 */
export function createLazyKernelCapabilityGrantStore(
  getPool: () => Pool | undefined,
): PluginKernelCapabilityGrantStore {
  const resolve = (): PluginKernelCapabilityGrantStore => {
    const pool = getPool();
    return pool ? new PostgresPluginKernelCapabilityGrantStore(pool) : NULL_KERNEL_CAPABILITY_GRANT_STORE;
  };
  return {
    listForPlugin: (pluginId, tx) => resolve().listForPlugin(pluginId, tx),
    grant: (pluginId, capability, grantedBy, tx) => resolve().grant(pluginId, capability, grantedBy, tx),
    revoke: (pluginId, capability, tx) => resolve().revoke(pluginId, capability, tx),
    revokeAllForPlugin: (pluginId, tx) => resolve().revokeAllForPlugin(pluginId, tx),
    revokeAllExcept: (pluginId, keep, tx) => resolve().revokeAllExcept(pluginId, keep, tx),
  };
}
