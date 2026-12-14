import type { Pool } from 'pg';

import type { Queryable, Transaction } from '../platform/transaction.js';

export interface ConductorGroup {
  key: string;
  label: string;
  description: string | null;
  scope: string | null;
  members: string[];
}

interface GroupRow {
  key: string;
  label: string;
  description: string | null;
  scope: string | null;
}

export class ConductorGroupNotFoundError extends Error {}
export class ConductorGroupExistsError extends Error {}
export class ConductorGroupInUseError extends Error {}

/**
 * Groups + assignments (the "baton"). The default GroupResolver: a group's current members are the
 * assignment rows that are still open (valid_to null or future). `resolve()` is late-bound — call
 * it at dispatch and on every reminder so a moved baton routes to the current member (FR-022).
 *
 * #754 — the external-resolver seam is filled: this store is registered as the
 * `'conductor-local'` `GroupMemberSource` (see `groupMemberResolver.ts`) alongside whatever
 * external sources (Entra, an Odoo HR org chart) the administrator activates. Conductor's executor
 * and workers resolve group → members through the `GroupMemberRegistry`, never through this
 * class's `resolve()` directly — that union carries the `partial`/`unavailable` discipline this
 * store's own `string[]` return type cannot express.
 */
export class ConductorGroupStore {
  private readonly changeListeners = new Set<() => void>();

  constructor(private readonly pool: Pool) {}

  /**
   * Spec 2042 §5.3 — called after every group or assignment write of THIS
   * process (the group-membership snapshot refreshes at once; other replicas
   * catch up on their periodic refresh). Returns the unsubscribe.
   */
  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  /** ADR 0482 — inside a step the listeners wait for the commit; a rolled-back step fires none. */
  private changedAfter(tx: Transaction | undefined): void {
    if (tx) tx.afterCommit(() => this.changed());
    else this.changed();
  }

  private changed(): void {
    for (const listener of this.changeListeners) {
      try {
        listener();
      } catch (err) {
        console.error('[conductor] group change listener failed:', err instanceof Error ? err.message : err);
      }
    }
  }

  async createGroup(
    input: { key: string; label: string; description?: string | null; scope?: string | null },
    tx?: Transaction,
  ): Promise<GroupRow> {
    const { rows } = await (tx?.db ?? this.pool).query<GroupRow>(
      `INSERT INTO conductor_groups (key, label, description, scope)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (key) DO NOTHING
       RETURNING key, label, description, scope`,
      [input.key, input.label, input.description ?? null, input.scope ?? null],
    );
    if (!rows[0]) throw new ConductorGroupExistsError(input.key);
    this.changedAfter(tx);
    return rows[0];
  }

  async updateLabel(key: string, label: string, tx?: Transaction): Promise<{ before: GroupRow; after: GroupRow }> {
    const { rows } = await (tx?.db ?? this.pool).query<GroupRow & { previous_label: string }>(
      `WITH existing AS (
         SELECT key, label FROM conductor_groups WHERE key = $1 FOR UPDATE
       )
       UPDATE conductor_groups r SET label = $2 FROM existing
        WHERE r.key = existing.key
       RETURNING r.key, r.label, r.description, r.scope, existing.label AS previous_label`,
      [key, label],
    );
    if (!rows[0]) throw new ConductorGroupNotFoundError(key);
    const { previous_label, ...after } = rows[0];
    this.changedAfter(tx);
    return { before: { ...after, label: previous_label }, after };
  }

  async deleteGroup(key: string, tx?: Transaction): Promise<GroupRow> {
    return this.withLockedGroup(key, tx, async (client, group) => {
      const { rows } = await client.query<{ referenced: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM conductor_group_members
            WHERE group_key = $1 AND (valid_to IS NULL OR valid_to > (SELECT clock_timestamp()))
         ) OR EXISTS (
           SELECT 1 FROM conductor_workflows w
             JOIN conductor_workflow_versions v ON v.id = w.active_version_id
            WHERE w.reaped_at IS NULL AND v.graph->'steps' @> $2::jsonb
         ) AS referenced`,
        [key, JSON.stringify([{ human: { principal: { kind: 'group', ref: key } } }])],
      );
      if (rows[0]?.referenced) throw new ConductorGroupInUseError(key);
      await client.query('DELETE FROM conductor_groups WHERE key = $1', [key]);
      return group;
    });
  }

  /**
   * Lock the group row and run `mutate` on it. Handed a step's transaction
   * (ADR 0482), it runs on that client and the step commits; without one it
   * opens its own transaction, as before.
   *
   * Membership is judged and stamped by the wall clock (`clock_timestamp()`), never by
   * `now()`: `now()` is the transaction's start, which can lie before the commit of a
   * change this transaction only sees once it holds the lock. Read at transaction start,
   * a member removed by such a change would still count as current.
   */
  private async withLockedGroup<T>(
    key: string,
    tx: Transaction | undefined,
    mutate: (client: Queryable, group: GroupRow) => Promise<T>,
  ): Promise<T> {
    const lock = async (client: Queryable): Promise<T> => {
      const { rows } = await client.query<GroupRow>(
        'SELECT key, label, description, scope FROM conductor_groups WHERE key = $1 FOR UPDATE',
        [key],
      );
      if (!rows[0]) throw new ConductorGroupNotFoundError(key);
      return mutate(client, rows[0]);
    };
    if (tx) {
      const result = await lock(tx.db);
      this.changedAfter(tx);
      return result;
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await lock(client);
      await client.query('COMMIT');
      this.changed();
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /** Current members of a group (the default resolver). Re-resolved live — never frozen. */
  async resolve(groupKey: string, tx?: Transaction): Promise<string[]> {
    const r = await (tx?.db ?? this.pool).query<{ member_id: string }>(
      `SELECT member_id FROM conductor_group_members
        WHERE group_key = $1 AND (valid_to IS NULL OR valid_to > (SELECT clock_timestamp()))
        ORDER BY valid_from ASC`,
      [groupKey],
    );
    return r.rows.map((row) => row.member_id);
  }

  /** Every group key, without resolving members. */
  async listGroupKeys(): Promise<string[]> {
    const { rows } = await this.pool.query<{ key: string }>('SELECT key FROM conductor_groups ORDER BY key');
    return rows.map((row) => row.key);
  }

  async listGroups(): Promise<ConductorGroup[]> {
    const groups = await this.pool.query<GroupRow>('SELECT key, label, description, scope FROM conductor_groups ORDER BY key');
    const out: ConductorGroup[] = [];
    for (const group of groups.rows) {
      out.push({ ...group, members: await this.resolve(group.key) });
    }
    return out;
  }

  /** Add a member (open a new assignment). Fires conductor_group_changed (notify trigger). */
  async addMember(groupKey: string, memberId: string, tx?: Transaction): Promise<void> {
    await this.withLockedGroup(groupKey, tx, async (client) => {
      await client.query(
        `INSERT INTO conductor_group_members (group_key, member_id, provenance, valid_from)
         SELECT $1, $2, 'manual', clock_timestamp()
          WHERE NOT EXISTS (
            SELECT 1 FROM conductor_group_members
             WHERE group_key = $1 AND member_id = $2 AND (valid_to IS NULL OR valid_to > (SELECT clock_timestamp()))
          )`,
        [groupKey, memberId],
      );
    });
  }

  /** Move the baton: close the open member's assignment (a removeMember + addMember = a move). */
  async removeMember(groupKey: string, memberId: string, tx?: Transaction): Promise<void> {
    await this.withLockedGroup(groupKey, tx, async (client) => {
      await client.query(
        `UPDATE conductor_group_members SET valid_to = clock_timestamp()
          WHERE group_key = $1 AND member_id = $2 AND valid_to IS NULL`,
        [groupKey, memberId],
      );
    });
  }
}
