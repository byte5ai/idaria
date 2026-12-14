import type { Pool } from 'pg';

import { systemAuditActor, type AdminAuditLog } from '../auth/adminAuditLog.js';
import type { Transaction } from '../platform/transaction.js';

/**
 * ADR 0424 §2 — durable administrator bindings of a plugin's access scopes.
 *
 * Backs `plugin_access_scope_grants` (migration 0144). Sibling of the
 * kernel-capability grant store (one row per plugin and item), with one
 * difference that matters: **a failed read throws** instead of answering
 * "nothing bound". A scope check that cannot read its bindings must say so
 * (`unavailable`), so the refusal reads as an outage, not as policy, and so
 * the consent view never shows "unbound" over an unreadable table.
 *
 * Writes do not swallow either: an administrator who binds and gets a silent no-op
 * would believe a person has access who does not, or the reverse.
 */

export interface AccessScopeBinding {
  /** Local scope id, as the plugin declares it. */
  readonly scopeId: string;
  /** `user:<…>` or `group:<key>`, canonical. */
  readonly principal: string;
  readonly grantedBy: string;
  readonly grantedAt: Date;
}

export interface AccessScopeGrantStore {
  /** Every binding on record for one plugin, including bindings of scopes its
   *  manifest no longer declares; the caller decides what is in effect.
   *  THROWS when the bindings cannot be read. */
  listForPlugin(pluginId: string, tx?: Transaction): Promise<readonly AccessScopeBinding[]>;
  /** Idempotent by primary key; re-binding keeps who bound it first. */
  bind(pluginId: string, scopeId: string, principal: string, grantedBy: string, tx?: Transaction): Promise<void>;
  /** True when a row was removed. */
  unbind(pluginId: string, scopeId: string, principal: string, tx?: Transaction): Promise<boolean>;
  /** Uninstall: drop every row of the plugin. Returns how many went. */
  revokeAllForPlugin(pluginId: string, tx?: Transaction): Promise<number>;
  /** Update: drop every row whose scope is not in `keepScopeIds`, in one
   *  statement. THROWS on failure. Returns how many went. */
  revokeAllExceptScopes(pluginId: string, keepScopeIds: readonly string[], tx?: Transaction): Promise<number>;
  /** Whether bindings can be written (a database is configured). Absent:
   *  assumed. The consent surface answers 503 when not. */
  hasDatabase?(): boolean;
}

/** Used without a database: nothing is bound, and nothing can be. */
export const NULL_ACCESS_SCOPE_GRANT_STORE: AccessScopeGrantStore = {
  listForPlugin: () => Promise.resolve([]),
  bind: () => Promise.reject(new Error('access-scope bindings require a database — none is configured')),
  unbind: () => Promise.resolve(false),
  revokeAllForPlugin: () => Promise.resolve(0),
  revokeAllExceptScopes: () => Promise.resolve(0),
  hasDatabase: () => false,
};

interface BindingRow {
  scope_id: string;
  principal: string;
  granted_by: string;
  granted_at: Date;
}

export class PostgresAccessScopeGrantStore implements AccessScopeGrantStore {
  constructor(private readonly pool: Pool) {}

  async listForPlugin(pluginId: string, tx?: Transaction): Promise<readonly AccessScopeBinding[]> {
    const result = await (tx?.db ?? this.pool).query<BindingRow>(
      `SELECT scope_id, principal, granted_by, granted_at
         FROM plugin_access_scope_grants
        WHERE plugin_id = $1
        ORDER BY scope_id, principal`,
      [pluginId],
    );
    return result.rows.map((row) => ({
      scopeId: row.scope_id,
      principal: row.principal,
      grantedBy: row.granted_by,
      grantedAt: row.granted_at,
    }));
  }

  async bind(pluginId: string, scopeId: string, principal: string, grantedBy: string, tx?: Transaction): Promise<void> {
    await (tx?.db ?? this.pool).query(
      `INSERT INTO plugin_access_scope_grants (plugin_id, scope_id, principal, granted_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (plugin_id, scope_id, principal) DO NOTHING`,
      [pluginId, scopeId, principal, grantedBy],
    );
  }

  async unbind(pluginId: string, scopeId: string, principal: string, tx?: Transaction): Promise<boolean> {
    const result = await (tx?.db ?? this.pool).query(
      `DELETE FROM plugin_access_scope_grants
        WHERE plugin_id = $1 AND scope_id = $2 AND principal = $3`,
      [pluginId, scopeId, principal],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async revokeAllForPlugin(pluginId: string, tx?: Transaction): Promise<number> {
    const result = await (tx?.db ?? this.pool).query(`DELETE FROM plugin_access_scope_grants WHERE plugin_id = $1`, [pluginId]);
    return result.rowCount ?? 0;
  }

  async revokeAllExceptScopes(pluginId: string, keepScopeIds: readonly string[], tx?: Transaction): Promise<number> {
    const result = await (tx?.db ?? this.pool).query(
      `DELETE FROM plugin_access_scope_grants
        WHERE plugin_id = $1 AND NOT (scope_id = ANY($2::text[]))`,
      [pluginId, [...keepScopeIds]],
    );
    return result.rowCount ?? 0;
  }
}

/**
 * Late-bound: `graphPool` is published after plugins activate, so the store
 * resolves the pool per call (the pattern of the other consent stores).
 * Without a pool the null store answers: nothing bound.
 */
export function createLazyAccessScopeGrantStore(getPool: () => Pool | undefined): AccessScopeGrantStore {
  const resolve = (): AccessScopeGrantStore => {
    const pool = getPool();
    return pool ? new PostgresAccessScopeGrantStore(pool) : NULL_ACCESS_SCOPE_GRANT_STORE;
  };
  return {
    listForPlugin: (pluginId, tx) => resolve().listForPlugin(pluginId, tx),
    bind: (pluginId, scopeId, principal, grantedBy, tx) => resolve().bind(pluginId, scopeId, principal, grantedBy, tx),
    unbind: (pluginId, scopeId, principal, tx) => resolve().unbind(pluginId, scopeId, principal, tx),
    revokeAllForPlugin: (pluginId, tx) => resolve().revokeAllForPlugin(pluginId, tx),
    revokeAllExceptScopes: (pluginId, keep, tx) => resolve().revokeAllExceptScopes(pluginId, keep, tx),
    hasDatabase: () => getPool() !== undefined,
  };
}

/** For tests and single-process tools: the same contract in memory. */
export class InMemoryAccessScopeGrantStore implements AccessScopeGrantStore {
  private readonly byPlugin = new Map<string, AccessScopeBinding[]>();
  /** Set to make every read throw, as an unreachable database would. */
  failReads = false;

  listForPlugin(pluginId: string): Promise<readonly AccessScopeBinding[]> {
    if (this.failReads) return Promise.reject(new Error('bindings unreadable'));
    return Promise.resolve([...(this.byPlugin.get(pluginId) ?? [])]);
  }

  bind(pluginId: string, scopeId: string, principal: string, grantedBy: string): Promise<void> {
    const current = this.byPlugin.get(pluginId) ?? [];
    if (!current.some((row) => row.scopeId === scopeId && row.principal === principal)) {
      this.byPlugin.set(pluginId, [...current, { scopeId, principal, grantedBy, grantedAt: new Date() }]);
    }
    return Promise.resolve();
  }

  unbind(pluginId: string, scopeId: string, principal: string): Promise<boolean> {
    const current = this.byPlugin.get(pluginId) ?? [];
    const next = current.filter((row) => !(row.scopeId === scopeId && row.principal === principal));
    this.byPlugin.set(pluginId, next);
    return Promise.resolve(next.length !== current.length);
  }

  revokeAllForPlugin(pluginId: string): Promise<number> {
    const count = this.byPlugin.get(pluginId)?.length ?? 0;
    this.byPlugin.delete(pluginId);
    return Promise.resolve(count);
  }

  revokeAllExceptScopes(pluginId: string, keepScopeIds: readonly string[]): Promise<number> {
    const current = this.byPlugin.get(pluginId) ?? [];
    const next = current.filter((row) => keepScopeIds.includes(row.scopeId));
    this.byPlugin.set(pluginId, next);
    return Promise.resolve(current.length - next.length);
  }
}

/** Where the kernel removes bindings without an administrator. */
export type BindingCleanupReason = 'uninstall' | 'install' | 'update';

/**
 * ADR 0424 §12 — remove the bindings of `pluginId` whose scope is not in
 * `keepScopeIds` (all of them for `[]`), and record what went as one
 * `access_scope.revoke` row with the kernel as actor: an update or an
 * uninstall ends access no administrator revoked. THROWS when the removal fails;
 * the audit write is best-effort and loud — except inside a step (`tx`,
 * ADR 0481), where the row commits with the removal and a failed write throws
 * and rolls it back.
 */
export async function cleanUpBindings(
  store: AccessScopeGrantStore,
  pluginId: string,
  keepScopeIds: readonly string[],
  reason: BindingCleanupReason,
  audit: Pick<AdminAuditLog, 'record'> | undefined,
  tx?: Transaction,
): Promise<number> {
  // The removal below decides; an unreadable prior state makes the row say
  // `unknown`. Inside a step a failed read has aborted the transaction, so
  // the removal below throws.
  const before: readonly AccessScopeBinding[] = await store.listForPlugin(pluginId, tx).catch(() => []);
  const removedCount =
    keepScopeIds.length === 0
      ? await store.revokeAllForPlugin(pluginId, tx)
      : await store.revokeAllExceptScopes(pluginId, keepScopeIds, tx);
  if (removedCount === 0) return 0;
  const removed = before
    .filter((binding) => !keepScopeIds.includes(binding.scopeId))
    .map((binding) => ({ scope: binding.scopeId, principal: binding.principal }));
  const entry = {
    actor: systemAuditActor('system:access-scope'),
    action: 'access_scope.revoke' as const,
    target: `plugin:${pluginId}`,
    before: removed.length > 0 ? { plugin: pluginId, bindings: removed } : 'unknown',
    after: { plugin: pluginId, reason, removed: removedCount },
  };
  if (tx) {
    await audit?.record(entry, tx);
    return removedCount;
  }
  try {
    await audit?.record(entry);
  } catch (err) {
    console.error(
      `[access-scopes] audit of the ${reason} clean-up of ${JSON.stringify(pluginId)} failed:`,
      err instanceof Error ? err.message : String(err),
    );
  }
  return removedCount;
}
