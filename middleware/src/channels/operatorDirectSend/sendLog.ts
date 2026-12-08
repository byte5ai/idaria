// ADR-0420 — the send log of `operatorDirectSend@1` (`operator_direct_sends`,
// migration 0140). Never the message text.
//
// A real send reserves its row inside `withPluginLock`: one transaction that
// holds a transaction-level advisory lock for the plugin (Neon's pooler
// allows no session locks), reads the idempotency key and the counts, and
// inserts the `sending` row. Two concurrent sends of one plugin therefore see
// each other's reservation; the partial unique index on the key is the second
// line. The channel is called after the commit, and `settle` writes what it
// answered.

import type { Pool, PoolClient } from 'pg';

import type { OperatorDirectSendCorrelation, OperatorDirectSendRecord } from '@idaria/plugin-api';

/** What a row's `outcome` column may hold. */
export type SendLogOutcome = 'sending' | 'delivered' | 'would_deliver' | 'deferred' | 'refused' | 'unreachable';

/** The row that owns an idempotency key. */
export interface HeldSend {
  readonly id: string;
  readonly agentSlug: string;
  readonly outcome: SendLogOutcome;
  readonly code: string | null;
  readonly requestHash: string;
  readonly messageId: string | null;
  readonly conversationId: string | null;
  readonly decidedAt: Date;
}

export interface SendCounts {
  /** Key-holding sends of this agent to this person since `dayStart`. */
  readonly recipientToday: number;
  /** Key-holding sends of the plugin since `dayStart`. */
  readonly totalToday: number;
  /** Key-holding sends of the plugin since `minuteStart`. */
  readonly lastMinute: number;
}

export interface NewSendRow {
  readonly pluginId: string;
  readonly agentSlug: string;
  readonly channelType: string;
  readonly personId: string;
  readonly outcome: SendLogOutcome;
  readonly code?: string;
  readonly correlation?: OperatorDirectSendCorrelation;
  readonly idempotencyKeyHash: string;
  readonly requestHash: string;
  readonly dryRun: boolean;
  readonly keyHeld: boolean;
}

export interface SendSettlement {
  readonly outcome: 'delivered' | 'unreachable';
  readonly code?: string;
  readonly messageId?: string;
  readonly conversationId?: string;
  /** `false` frees the key (an unreachable person may be asked again). */
  readonly keyHeld: boolean;
}

export interface SendLogTx {
  findHeld(pluginId: string, keyHash: string): Promise<HeldSend | undefined>;
  counts(input: {
    readonly pluginId: string;
    readonly agentSlug: string;
    readonly personId: string;
    readonly dayStart: Date;
    readonly minuteStart: Date;
  }): Promise<SendCounts>;
  insert(row: NewSendRow): Promise<string>;
  /** A `sending` row whose outcome never came back: keeps its key. */
  markOutcomeUnknown(id: string, code: string): Promise<void>;
}

export interface SendLogListQuery {
  readonly limit: number;
  /** Rows decided strictly before this instant (paging). */
  readonly before?: Date;
}

export interface SendLogStore {
  withPluginLock<T>(pluginId: string, fn: (tx: SendLogTx) => Promise<T>): Promise<T>;
  /** Read the key's holder outside a reservation (dry run). */
  findHeld(pluginId: string, keyHash: string): Promise<HeldSend | undefined>;
  /** Counts outside a reservation (dry run). */
  counts(input: Parameters<SendLogTx['counts']>[0]): Promise<SendCounts>;
  /** Store a decided request that reserved nothing (refusal, deferral, dry run). */
  record(row: NewSendRow): Promise<void>;
  settle(id: string, settlement: SendSettlement): Promise<void>;
  list(pluginId: string, query: SendLogListQuery): Promise<OperatorDirectSendRecordView[]>;
  /** User purge (ADR-0186): every row of these people. */
  deleteForPeople(personIds: readonly string[]): Promise<number>;
  /** Purge preview: how many rows these people have. */
  countForPeople(personIds: readonly string[]): Promise<number>;
  /** Retention: rows decided before `cutoff`. */
  pruneDecidedBefore(cutoff: Date): Promise<number>;
}

/** One row as the operator's list shows it: the contract record plus the
 *  dry-run mark, and `replayed` for a request answered from an earlier
 *  delivery with the same key (nothing was sent again). */
export interface OperatorDirectSendRecordView extends Omit<OperatorDirectSendRecord, 'outcome'> {
  readonly outcome: OperatorDirectSendRecord['outcome'] | 'would_deliver' | 'sending';
  readonly dryRun: boolean;
  readonly replayed?: true;
}

interface HeldRow {
  id: string;
  agent_slug: string;
  outcome: SendLogOutcome;
  code: string | null;
  request_hash: string;
  message_id: string | null;
  conversation_id: string | null;
  decided_at: Date;
}

const HELD_COLUMNS = 'id, agent_slug, outcome, code, request_hash, message_id, conversation_id, decided_at';

function toHeld(row: HeldRow): HeldSend {
  return {
    id: row.id,
    agentSlug: row.agent_slug,
    outcome: row.outcome,
    code: row.code,
    requestHash: row.request_hash,
    messageId: row.message_id,
    conversationId: row.conversation_id,
    decidedAt: row.decided_at,
  };
}

type Queryable = Pick<Pool | PoolClient, 'query'>;

async function findHeldWith(db: Queryable, pluginId: string, keyHash: string): Promise<HeldSend | undefined> {
  const result = await db.query<HeldRow>(
    `SELECT ${HELD_COLUMNS} FROM operator_direct_sends
      WHERE plugin_id = $1 AND idempotency_key_hash = $2 AND key_held`,
    [pluginId, keyHash],
  );
  return result.rows[0] ? toHeld(result.rows[0]) : undefined;
}

/**
 * Unreachable codes a channel answers. A real row with one of them was handed
 * to the channel, so it counts toward the rate per minute (it cost the channel
 * a call), though not toward the daily limits, which count what may have
 * arrived (`key_held`). `user_not_found` is also the kernel's answer for a
 * person without a channel identity, before any call: counting that too errs
 * toward fewer sends, never more.
 */
export const CHANNEL_ANSWER_CODES: readonly string[] = ['user_not_found', 'app_not_installed', 'blocked', 'channel_error'];

async function countsWith(db: Queryable, input: Parameters<SendLogTx['counts']>[0]): Promise<SendCounts> {
  const result = await db.query<{ recipient_today: string; total_today: string; last_minute: string }>(
    `SELECT
       count(*) FILTER (WHERE key_held AND agent_slug = $2 AND person_id = $3 AND decided_at >= $4) AS recipient_today,
       count(*) FILTER (WHERE key_held AND decided_at >= $4) AS total_today,
       count(*) FILTER (WHERE decided_at >= $5) AS last_minute
       FROM operator_direct_sends
      WHERE plugin_id = $1 AND NOT dry_run
        AND (key_held OR (outcome = 'unreachable' AND code = ANY($6::text[])))
        AND decided_at >= LEAST($4::timestamptz, $5::timestamptz)`,
    [input.pluginId, input.agentSlug, input.personId, input.dayStart, input.minuteStart, CHANNEL_ANSWER_CODES],
  );
  const row = result.rows[0];
  return {
    recipientToday: Number(row?.recipient_today ?? 0),
    totalToday: Number(row?.total_today ?? 0),
    lastMinute: Number(row?.last_minute ?? 0),
  };
}

async function insertWith(db: Queryable, row: NewSendRow): Promise<string> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO operator_direct_sends
       (plugin_id, agent_slug, channel_type, person_id, outcome, code, correlation,
        idempotency_key_hash, request_hash, dry_run, key_held)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11)
     RETURNING id`,
    [
      row.pluginId,
      row.agentSlug,
      row.channelType,
      row.personId,
      row.outcome,
      row.code ?? null,
      row.correlation ? JSON.stringify(row.correlation) : null,
      row.idempotencyKeyHash,
      row.requestHash,
      row.dryRun,
      row.keyHeld,
    ],
  );
  const id = result.rows[0]?.id;
  if (!id) throw new Error('operator_direct_sends insert returned no id');
  return id;
}

interface ListRow {
  id: string;
  agent_slug: string;
  channel_type: string;
  person_id: string;
  decided_at: Date;
  outcome: SendLogOutcome;
  code: string | null;
  message_id: string | null;
  correlation: OperatorDirectSendCorrelation | null;
  dry_run: boolean;
  key_held: boolean;
}

export class PostgresSendLogStore implements SendLogStore {
  constructor(private readonly pool: Pool) {}

  async withPluginLock<T>(pluginId: string, fn: (tx: SendLogTx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('operator_direct_send:' || $1, 0))`, [pluginId]);
      const tx: SendLogTx = {
        findHeld: (p, k) => findHeldWith(client, p, k),
        counts: (input) => countsWith(client, input),
        insert: (row) => insertWith(client, row),
        markOutcomeUnknown: async (id, code) => {
          await client.query(
            `UPDATE operator_direct_sends SET outcome = 'unreachable', code = $2 WHERE id = $1 AND outcome = 'sending'`,
            [id, code],
          );
        },
      };
      const value = await fn(tx);
      await client.query('COMMIT');
      return value;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  findHeld(pluginId: string, keyHash: string): Promise<HeldSend | undefined> {
    return findHeldWith(this.pool, pluginId, keyHash);
  }

  counts(input: Parameters<SendLogTx['counts']>[0]): Promise<SendCounts> {
    return countsWith(this.pool, input);
  }

  async record(row: NewSendRow): Promise<void> {
    await insertWith(this.pool, row);
  }

  async settle(id: string, settlement: SendSettlement): Promise<void> {
    await this.pool.query(
      `UPDATE operator_direct_sends
          SET outcome = $2, code = $3, message_id = $4, conversation_id = $5, key_held = $6
        WHERE id = $1`,
      [
        id,
        settlement.outcome,
        settlement.code ?? null,
        settlement.messageId ?? null,
        settlement.conversationId ?? null,
        settlement.keyHeld,
      ],
    );
  }

  async list(pluginId: string, query: SendLogListQuery): Promise<OperatorDirectSendRecordView[]> {
    const result = await this.pool.query<ListRow>(
      `SELECT id, agent_slug, channel_type, person_id, decided_at, outcome, code, message_id, correlation, dry_run, key_held
         FROM operator_direct_sends
        WHERE plugin_id = $1 AND ($2::timestamptz IS NULL OR decided_at < $2)
        ORDER BY decided_at DESC, id DESC
        LIMIT $3`,
      [pluginId, query.before ?? null, query.limit],
    );
    return result.rows.map((row) => ({
      id: row.id,
      agentSlug: row.agent_slug,
      channelType: row.channel_type,
      personId: row.person_id,
      at: row.decided_at.toISOString(),
      outcome: row.outcome as OperatorDirectSendRecordView['outcome'],
      ...(row.code ? { code: row.code as NonNullable<OperatorDirectSendRecord['code']> } : {}),
      ...(row.message_id ? { messageId: row.message_id } : {}),
      ...(row.correlation ? { correlation: row.correlation } : {}),
      dryRun: row.dry_run,
      ...(row.outcome === 'delivered' && !row.key_held ? { replayed: true as const } : {}),
    }));
  }

  async countForPeople(personIds: readonly string[]): Promise<number> {
    if (personIds.length === 0) return 0;
    const result = await this.pool.query<{ n: string }>(
      `SELECT count(*) AS n FROM operator_direct_sends WHERE person_id = ANY($1::uuid[])`,
      [[...personIds]],
    );
    return Number(result.rows[0]?.n ?? 0);
  }

  async deleteForPeople(personIds: readonly string[]): Promise<number> {
    if (personIds.length === 0) return 0;
    const result = await this.pool.query(`DELETE FROM operator_direct_sends WHERE person_id = ANY($1::uuid[])`, [
      [...personIds],
    ]);
    return result.rowCount ?? 0;
  }

  async pruneDecidedBefore(cutoff: Date): Promise<number> {
    const result = await this.pool.query(`DELETE FROM operator_direct_sends WHERE decided_at < $1`, [cutoff]);
    return result.rowCount ?? 0;
  }
}

/**
 * Late-bound like the grant stores: `graphPool` is published after plugins
 * activate, so the pool is resolved per call. Without one every call throws,
 * which the service answers as `unavailable` and the route as 503.
 */
export function createLazySendLogStore(getPool: () => Pool | undefined): SendLogStore {
  const resolve = (): SendLogStore => {
    const pool = getPool();
    if (!pool) throw new Error('the direct-send log requires a database — none is configured');
    return new PostgresSendLogStore(pool);
  };
  const lazy = <T>(fn: (store: SendLogStore) => Promise<T>): Promise<T> => {
    try {
      return fn(resolve());
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  };
  return {
    withPluginLock: (pluginId, fn) => lazy((s) => s.withPluginLock(pluginId, fn)),
    findHeld: (pluginId, keyHash) => lazy((s) => s.findHeld(pluginId, keyHash)),
    counts: (input) => lazy((s) => s.counts(input)),
    record: (row) => lazy((s) => s.record(row)),
    settle: (id, settlement) => lazy((s) => s.settle(id, settlement)),
    list: (pluginId, query) => lazy((s) => s.list(pluginId, query)),
    deleteForPeople: (personIds) => lazy((s) => s.deleteForPeople(personIds)),
    countForPeople: (personIds) => lazy((s) => s.countForPeople(personIds)),
    pruneDecidedBefore: (cutoff) => lazy((s) => s.pruneDecidedBefore(cutoff)),
  };
}
