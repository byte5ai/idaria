// ADR-0420 — durable administrator grants of `direct_messages` with their policy
// (`plugin_direct_message_grants`, migration 0140). One row per plugin.
//
// Unlike the sibling grant stores, `get` THROWS when the read fails: the send
// path must answer `unavailable` then, not `not_granted` (an unreadable table
// is not a fact about the plugin). Callers that only show the grant catch it.
// Writes never swallow: an administrator who grants and gets a silent no-op would
// believe the plugin can do what it cannot.

import type { Pool } from 'pg';

import type { Queryable, Transaction } from '../../platform/transaction.js';

import { readStoredPolicy, type DirectMessagePolicy } from './policy.js';

export interface DirectMessageGrant {
  readonly pluginId: string;
  /** `undefined` = a row whose policy the kernel cannot read: nothing is in
   *  effect, and the consent surface shows it as broken. */
  readonly policy: DirectMessagePolicy | undefined;
  readonly grantedBy: string;
  readonly grantedAt: Date;
}

export interface DirectMessageGrantStore {
  /** The grant on record; `undefined` = none. Throws when the read fails. */
  get(pluginId: string, tx?: Transaction): Promise<DirectMessageGrant | undefined>;
  /** Create or replace the plugin's grant. */
  put(pluginId: string, policy: DirectMessagePolicy, grantedBy: string, tx?: Transaction): Promise<void>;
  /** True when a row was removed. */
  revoke(pluginId: string, tx?: Transaction): Promise<boolean>;
  /**
   * Keep only `keep` of the granted channel types (a version change, an
   * activation). Returns the channel types removed. THROWS on failure: a
   * clean-up that silently did nothing would leave a grant in effect for a
   * channel the administrator never confirmed for this version.
   */
  narrowChannels(pluginId: string, keep: readonly string[]): Promise<string[]>;
  /**
   * A deleted agent leaves every grant that names it; a grant left with no
   * agent is deleted (it could send for nobody). Returns the plugin ids whose
   * grant changed. Throws on failure. ADR 0482 — `tx` = the caller's step:
   * the statements join it instead of running in a transaction of their own.
   */
  removeAgent?(agentSlug: string, tx?: Transaction): Promise<string[]>;
  /**
   * #2804 — false when no database backs the store (no Postgres): the send
   * path answers `unavailable` then, not `not_granted` (a missing database is
   * not a fact about the plugin). Absent = available.
   */
  available?(): boolean;
}

/** Used without a database: grants nothing, refuses to write. */
export const NULL_DIRECT_MESSAGE_GRANT_STORE: DirectMessageGrantStore = {
  get: () => Promise.resolve(undefined),
  put: () => Promise.reject(new Error('direct-message grants require a database — none is configured')),
  revoke: () => Promise.resolve(false),
  narrowChannels: () => Promise.resolve([]),
  removeAgent: () => Promise.resolve([]),
  available: () => false,
};

interface GrantRow {
  plugin_id: string;
  channel_types: string[];
  policy: unknown;
  granted_by: string;
  granted_at: Date;
}

export class PostgresDirectMessageGrantStore implements DirectMessageGrantStore {
  constructor(private readonly pool: Pool) {}

  async get(pluginId: string, tx?: Transaction): Promise<DirectMessageGrant | undefined> {
    const result = await (tx?.db ?? this.pool).query<GrantRow>(
      `SELECT plugin_id, channel_types, policy, granted_by, granted_at
         FROM plugin_direct_message_grants WHERE plugin_id = $1`,
      [pluginId],
    );
    const row = result.rows[0];
    if (!row) return undefined;
    const stored = readStoredPolicy(row.policy);
    // The column is the authority on channel types: the ingest narrows it.
    const policy = stored
      ? { ...stored, channelTypes: stored.channelTypes.filter((type) => row.channel_types.includes(type)) }
      : undefined;
    return { pluginId: row.plugin_id, policy, grantedBy: row.granted_by, grantedAt: row.granted_at };
  }

  async put(pluginId: string, policy: DirectMessagePolicy, grantedBy: string, tx?: Transaction): Promise<void> {
    await (tx?.db ?? this.pool).query(
      `INSERT INTO plugin_direct_message_grants (plugin_id, channel_types, policy, granted_by)
       VALUES ($1, $2::text[], $3::jsonb, $4)
       ON CONFLICT (plugin_id) DO UPDATE
         SET channel_types = EXCLUDED.channel_types, policy = EXCLUDED.policy,
             granted_by = EXCLUDED.granted_by, granted_at = now()`,
      [pluginId, [...policy.channelTypes], JSON.stringify(policy), grantedBy],
    );
  }

  async revoke(pluginId: string, tx?: Transaction): Promise<boolean> {
    const result = await (tx?.db ?? this.pool).query(`DELETE FROM plugin_direct_message_grants WHERE plugin_id = $1`, [pluginId]);
    return (result.rowCount ?? 0) > 0;
  }

  async narrowChannels(pluginId: string, keep: readonly string[]): Promise<string[]> {
    const result = await this.pool.query<{ before: string[] }>(
      `WITH prior AS (
         SELECT channel_types FROM plugin_direct_message_grants WHERE plugin_id = $1 FOR UPDATE
       )
       UPDATE plugin_direct_message_grants g
          SET channel_types = ARRAY(SELECT t FROM unnest(g.channel_types) AS t WHERE t = ANY($2::text[]))
         FROM prior
        WHERE g.plugin_id = $1
        RETURNING prior.channel_types AS before`,
      [pluginId, [...keep]],
    );
    const before = result.rows[0]?.before ?? [];
    return before.filter((type) => !keep.includes(type)).sort();
  }

  async removeAgent(agentSlug: string, tx?: Transaction): Promise<string[]> {
    if (tx) return removeAgentOn(tx.db, agentSlug);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const removed = await removeAgentOn(client, agentSlug);
      await client.query('COMMIT');
      return removed;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}

/** The statements of `removeAgent` on an open transaction. */
async function removeAgentOn(db: Queryable, agentSlug: string): Promise<string[]> {
  const changed = await db.query<{ plugin_id: string }>(
    `UPDATE plugin_direct_message_grants
        SET policy = jsonb_set(
              policy, '{agentSlugs}',
              COALESCE((SELECT jsonb_agg(a) FROM jsonb_array_elements(policy->'agentSlugs') AS a
                         WHERE a <> to_jsonb($1::text)), '[]'::jsonb))
      WHERE policy->'agentSlugs' ? $1
      RETURNING plugin_id`,
    [agentSlug],
  );
  await db.query(
    `DELETE FROM plugin_direct_message_grants
      WHERE plugin_id = ANY($1::text[]) AND jsonb_array_length(policy->'agentSlugs') = 0`,
    [changed.rows.map((row) => row.plugin_id)],
  );
  return changed.rows.map((row) => row.plugin_id).sort();
}

/**
 * Late-bound like the other grant stores: `graphPool` is published after
 * plugins activate, so the pool is resolved per call.
 */
export function createLazyDirectMessageGrantStore(getPool: () => Pool | undefined): DirectMessageGrantStore {
  const resolve = (): DirectMessageGrantStore => {
    const pool = getPool();
    return pool ? new PostgresDirectMessageGrantStore(pool) : NULL_DIRECT_MESSAGE_GRANT_STORE;
  };
  return {
    get: (pluginId, tx) => resolve().get(pluginId, tx),
    put: (pluginId, policy, grantedBy, tx) => resolve().put(pluginId, policy, grantedBy, tx),
    revoke: (pluginId, tx) => resolve().revoke(pluginId, tx),
    narrowChannels: (pluginId, keep) => resolve().narrowChannels(pluginId, keep),
    removeAgent: (agentSlug, tx) => resolve().removeAgent?.(agentSlug, tx) ?? Promise.resolve([]),
    available: () => getPool() !== undefined,
  };
}

/**
 * Best-effort clean-up when the kernel reads a plugin at activation (and with
 * it a bundled module whose version came with the image): narrow the grant to
 * the channel types the installed manifest declares, delete it when the
 * manifest declares none. The binding clean-up is the ingest's. Never throws.
 */
export async function pruneUndeclaredDirectMessageGrant(input: {
  readonly pluginId: string;
  readonly declaredChannels: readonly string[] | undefined;
  readonly store: DirectMessageGrantStore | undefined;
  readonly log: (line: string) => void;
  readonly tag: string;
}): Promise<void> {
  const { pluginId, declaredChannels, store, log, tag } = input;
  if (!store) return;
  try {
    if (!declaredChannels || declaredChannels.length === 0) {
      if (await store.revoke(pluginId)) {
        log(`${tag} ${pluginId}: removed the direct-message grant — the manifest no longer asks for it`);
      }
      return;
    }
    const removed = await store.narrowChannels(pluginId, declaredChannels);
    if (removed.length > 0) {
      log(`${tag} ${pluginId}: direct-message grant no longer covers ${removed.join(', ')} — the manifest dropped them`);
    }
  } catch (err) {
    log(
      `${tag} ${pluginId}: direct-message grant clean-up failed (the undeclared part stays out of effect): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
