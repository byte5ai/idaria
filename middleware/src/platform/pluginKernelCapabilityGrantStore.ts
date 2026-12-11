import type { Pool } from 'pg';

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
  listForPlugin(pluginId: string): Promise<ReadonlySet<string>>;
  /** Idempotent by primary key; re-granting refreshes who and when. */
  grant(pluginId: string, capability: string, grantedBy: string): Promise<void>;
  /** True when a row was removed. */
  revoke(pluginId: string, capability: string): Promise<boolean>;
  /** Uninstall: drop every row of the plugin. Returns how many went. */
  revokeAllForPlugin(pluginId: string): Promise<number>;
  /**
   * Drop every row of the plugin whose capability is not in `keep`, in one
   * statement, and return the removed capabilities. THROWS on failure: a
   * revoke or a clean-up that silently did nothing would leave a grant in
   * effect that the caller believes gone.
   */
  revokeAllExcept(pluginId: string, keep: readonly string[]): Promise<string[]>;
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

  async listForPlugin(pluginId: string): Promise<ReadonlySet<string>> {
    try {
      const result = await this.pool.query<{ capability: string }>(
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

  async grant(pluginId: string, capability: string, grantedBy: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO plugin_kernel_capability_grants (plugin_id, capability, granted_by)
       VALUES ($1, $2, $3)
       ON CONFLICT (plugin_id, capability)
       DO UPDATE SET granted_by = EXCLUDED.granted_by, granted_at = now()`,
      [pluginId, capability, grantedBy],
    );
  }

  async revoke(pluginId: string, capability: string): Promise<boolean> {
    const result = await this.pool.query(
      `DELETE FROM plugin_kernel_capability_grants WHERE plugin_id = $1 AND capability = $2`,
      [pluginId, capability],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async revokeAllExcept(pluginId: string, keep: readonly string[]): Promise<string[]> {
    const result = await this.pool.query<{ capability: string }>(
      `DELETE FROM plugin_kernel_capability_grants
        WHERE plugin_id = $1 AND NOT (capability = ANY($2::text[]))
        RETURNING capability`,
      [pluginId, [...keep]],
    );
    return result.rows.map((row) => row.capability).sort();
  }

  async revokeAllForPlugin(pluginId: string): Promise<number> {
    const result = await this.pool.query(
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
    listForPlugin: (pluginId) => resolve().listForPlugin(pluginId),
    grant: (pluginId, capability, grantedBy) => resolve().grant(pluginId, capability, grantedBy),
    revoke: (pluginId, capability) => resolve().revoke(pluginId, capability),
    revokeAllForPlugin: (pluginId) => resolve().revokeAllForPlugin(pluginId),
    revokeAllExcept: (pluginId, keep) => resolve().revokeAllExcept(pluginId, keep),
  };
}
