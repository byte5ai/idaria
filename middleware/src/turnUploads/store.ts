// ADR-0415 — the Postgres side of `turnUploads@1`: which bound uploads one
// call may read, the first-read mark, release, the retention sweep, the audit
// and the user purge. The bindings are ADR-0178's `attachment_scope_bindings`
// with the columns of migration 0148.
//
// The reach conditions that live in the database are decided in one query
// (`READABLE`), so a list and a read can never disagree: the room, the sender,
// a live row with upload facts, bound after the plugin's assignment to the
// turn's agent, not past a retention, and either handed over in this turn, in
// answer to a message this plugin sent through the turn's agent (send log of
// ADR-0420, same channel conversation), or inside the administrator's window.

import type { Pool } from 'pg';

/** One readable upload, as the service needs it. Never leaves the kernel as is. */
export interface ReadableUploadRow {
  readonly uploadId: string;
  readonly storageKey: string;
  readonly fileName: string;
  readonly mediaType: string;
  readonly sizeBytes: number | null;
  readonly boundAt: Date;
  readonly inCurrentTurn: boolean;
  readonly replyToMessageId: string | null;
  readonly firstPluginReadAt: Date | null;
}

/** Who may read, as the kernel's record of the turn says. */
export interface ReachQuery {
  readonly pluginId: string;
  readonly agentSlug: string;
  /** The live agent's id, from the kernel's registry (tombstones are never in it). */
  readonly agentId: string;
  readonly scopeKind: string;
  readonly scopeRef: string;
  readonly senderPrincipal: string;
  readonly turnKey: string;
  readonly messageId?: string;
  readonly channelConversationId?: string;
  /** Uploads bound at or after this instant are in the administrator's window; `null` = no window. */
  readonly windowStart: Date | null;
  /** Uploads a plugin first read at or before this instant are past their retention. */
  readonly readRetentionCutoff: Date;
  /** Uploads bound at or before this instant are past `chat_upload_retention_days`; `null` = unset. */
  readonly boundRetentionCutoff: Date | null;
}

export interface TurnUploadAuditRow {
  readonly action: 'read' | 'release';
  readonly pluginId: string;
  readonly agentSlug?: string;
  readonly scopeKind: string;
  readonly scopeRef: string;
  readonly senderPrincipal: string;
  readonly uploadId: string;
  readonly sha256?: string;
  readonly sizeBytes?: number;
  readonly mediaType?: string;
  readonly fileExtension?: string;
  readonly reason?: string;
}

/** A live upload past one of its retentions. */
export interface ExpiredUploadRow {
  readonly storageKey: string;
  readonly uploadId: string | null;
  readonly scopeKind: string;
  readonly scopeRef: string;
  readonly senderPrincipal: string | null;
  /** `true` = a plugin read it (its release is audited). */
  readonly pluginRead: boolean;
}

export interface TurnUploadStore {
  listReadable(query: ReachQuery, limit: number): Promise<ReadableUploadRow[]>;
  findReadable(query: ReachQuery, uploadId: string): Promise<ReadableUploadRow | undefined>;
  /** Set the first plugin read, once. */
  markFirstRead(uploadId: string): Promise<void>;
  /** Mark released; returns the storage key, or `undefined` when it already was. */
  release(uploadId: string, reason: string): Promise<string | undefined>;
  /** Mark released by key (the sweep); `true` when this call released it. */
  releaseByKey(storageKey: string, reason: string): Promise<boolean>;
  expired(readRetentionCutoff: Date, boundRetentionCutoff: Date | null, limit: number): Promise<ExpiredUploadRow[]>;
  /** Mark the object of every binding with this key deleted. */
  markObjectDeleted(storageKey: string): Promise<void>;
  /** Storage keys of released bindings whose object was not deleted yet (the sweep retries). */
  releasedWithObject(limit: number): Promise<string[]>;
  audit(row: TurnUploadAuditRow): Promise<void>;
  /** User purge: the live and released storage keys of these senders. */
  storageKeysOfSenders(principals: readonly string[]): Promise<string[]>;
  /** User purge: delete the senders' binding rows and audit rows. */
  deleteForSenders(principals: readonly string[]): Promise<number>;
  countForSenders(principals: readonly string[]): Promise<number>;
}

interface ReadableDbRow {
  upload_id: string;
  storage_key: string;
  file_name: string | null;
  media_type: string | null;
  size_bytes: string | number | null;
  bound_at: Date;
  in_current_turn: boolean;
  reply_to_message_id: string | null;
  first_plugin_read_at: Date | null;
}

/**
 * The reach query. Parameters:
 *  $1 scope_kind  $2 scope_ref  $3 sender  $4 turn key  $5 message id
 *  $6 window start  $7 read retention cutoff  $8 bound retention cutoff
 *  $9 plugin id  $10 agent slug  $11 channel conversation id  $12 agent id
 * The assignment of the plugin to the agent is an enabled `agent_plugins`
 * row of the live agent (its id from the kernel's registry, which holds no
 * tombstone; `agents` itself is read by the config store only); without one
 * nothing is readable.
 * Its `created_at` is kept when an administrator disables and re-enables the
 * plugin (upsert), so uploads of a disabled stretch count as after the
 * assignment: the agent held the plugin before them, and the person's
 * answer was to that agent.
 */
const READABLE = `
  SELECT b.upload_id::text AS upload_id, b.storage_key, b.file_name, b.media_type, b.size_bytes,
         b.bound_at, b.reply_to_message_id, b.first_plugin_read_at,
         COALESCE(b.turn_key = $4 OR (b.message_id IS NOT NULL AND b.message_id = $5), false) AS in_current_turn
    FROM attachment_scope_bindings b
    JOIN agent_plugins ap ON ap.plugin_id = $9 AND ap.enabled AND ap.agent_id = $12
   WHERE b.scope_kind = $1 AND b.scope_ref = $2
     AND b.sender_principal = $3
     AND b.upload_id IS NOT NULL
     AND b.released_at IS NULL
     AND b.bound_at > ap.created_at
     AND (b.first_plugin_read_at IS NULL OR b.first_plugin_read_at > $7)
     AND ($8::timestamptz IS NULL OR b.bound_at > $8::timestamptz)
     AND (
           b.turn_key = $4
        OR (b.message_id IS NOT NULL AND b.message_id = $5)
        OR ($6::timestamptz IS NOT NULL AND b.bound_at >= $6::timestamptz)
        OR (b.reply_to_message_id IS NOT NULL
            AND b.channel_conversation_id IS NOT NULL
            AND b.channel_conversation_id = $11
            AND EXISTS (
              SELECT 1 FROM admin_direct_sends s
               WHERE s.plugin_id = $9 AND s.agent_slug = $10
                 AND s.outcome = 'delivered' AND NOT s.dry_run
                 AND s.message_id = b.reply_to_message_id
                 AND s.conversation_id = b.channel_conversation_id))
     )`;

function readableParams(q: ReachQuery): unknown[] {
  return [
    q.scopeKind,
    q.scopeRef,
    q.senderPrincipal,
    q.turnKey,
    q.messageId ?? null,
    q.windowStart,
    q.readRetentionCutoff,
    q.boundRetentionCutoff,
    q.pluginId,
    q.agentSlug,
    q.channelConversationId ?? null,
    q.agentId,
  ];
}

function toReadable(row: ReadableDbRow): ReadableUploadRow {
  return {
    uploadId: row.upload_id,
    storageKey: row.storage_key,
    fileName: row.file_name ?? 'upload',
    mediaType: row.media_type ?? 'application/octet-stream',
    sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
    boundAt: row.bound_at,
    inCurrentTurn: row.in_current_turn,
    replyToMessageId: row.reply_to_message_id,
    firstPluginReadAt: row.first_plugin_read_at,
  };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class PostgresTurnUploadStore implements TurnUploadStore {
  constructor(private readonly pool: Pool) {}

  async listReadable(query: ReachQuery, limit: number): Promise<ReadableUploadRow[]> {
    const result = await this.pool.query<ReadableDbRow>(`${READABLE} ORDER BY b.bound_at DESC LIMIT $13`, [
      ...readableParams(query),
      limit,
    ]);
    return result.rows.map(toReadable);
  }

  async findReadable(query: ReachQuery, uploadId: string): Promise<ReadableUploadRow | undefined> {
    // A malformed handle is `not_found`, never a database error.
    if (!UUID_PATTERN.test(uploadId)) return undefined;
    const result = await this.pool.query<ReadableDbRow>(`${READABLE} AND b.upload_id = $13::uuid`, [
      ...readableParams(query),
      uploadId,
    ]);
    const row = result.rows[0];
    return row ? toReadable(row) : undefined;
  }

  async markFirstRead(uploadId: string): Promise<void> {
    await this.pool.query(
      `UPDATE attachment_scope_bindings SET first_plugin_read_at = now()
        WHERE upload_id = $1::uuid AND first_plugin_read_at IS NULL`,
      [uploadId],
    );
  }

  async release(uploadId: string, reason: string): Promise<string | undefined> {
    const result = await this.pool.query<{ storage_key: string }>(
      `UPDATE attachment_scope_bindings SET released_at = now(), released_reason = $2
        WHERE upload_id = $1::uuid AND released_at IS NULL
        RETURNING storage_key`,
      [uploadId, reason],
    );
    return result.rows[0]?.storage_key;
  }

  async releaseByKey(storageKey: string, reason: string): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE attachment_scope_bindings SET released_at = now(), released_reason = $2
        WHERE storage_key = $1 AND released_at IS NULL`,
      [storageKey, reason],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async expired(readRetentionCutoff: Date, boundRetentionCutoff: Date | null, limit: number): Promise<ExpiredUploadRow[]> {
    const result = await this.pool.query<{
      storage_key: string;
      upload_id: string | null;
      scope_kind: string;
      scope_ref: string;
      sender_principal: string | null;
      plugin_read: boolean;
    }>(
      `SELECT storage_key, upload_id::text AS upload_id, scope_kind, scope_ref, sender_principal,
              first_plugin_read_at IS NOT NULL AS plugin_read
         FROM attachment_scope_bindings
        WHERE released_at IS NULL
          AND ((first_plugin_read_at IS NOT NULL AND first_plugin_read_at <= $1)
            OR ($2::timestamptz IS NOT NULL AND bound_at <= $2::timestamptz))
        ORDER BY bound_at
        LIMIT $3`,
      [readRetentionCutoff, boundRetentionCutoff, limit],
    );
    return result.rows.map((row) => ({
      storageKey: row.storage_key,
      uploadId: row.upload_id,
      scopeKind: row.scope_kind,
      scopeRef: row.scope_ref,
      senderPrincipal: row.sender_principal,
      pluginRead: row.plugin_read,
    }));
  }

  async markObjectDeleted(storageKey: string): Promise<void> {
    await this.pool.query(
      `UPDATE attachment_scope_bindings SET object_deleted_at = now()
        WHERE storage_key = $1 AND object_deleted_at IS NULL`,
      [storageKey],
    );
  }

  async releasedWithObject(limit: number): Promise<string[]> {
    const result = await this.pool.query<{ storage_key: string }>(
      `SELECT storage_key FROM attachment_scope_bindings
        WHERE released_at IS NOT NULL AND object_deleted_at IS NULL
        ORDER BY released_at
        LIMIT $1`,
      [limit],
    );
    return result.rows.map((row) => row.storage_key);
  }

  async audit(row: TurnUploadAuditRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO turn_upload_audit
         (action, plugin_id, agent_slug, scope_kind, scope_ref, sender_principal, upload_id,
          sha256, size_bytes, media_type, file_extension, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7::uuid, $8, $9, $10, $11, $12)`,
      [
        row.action,
        row.pluginId,
        row.agentSlug ?? null,
        row.scopeKind,
        row.scopeRef,
        row.senderPrincipal,
        row.uploadId,
        row.sha256 ?? null,
        row.sizeBytes ?? null,
        row.mediaType ?? null,
        row.fileExtension ?? null,
        row.reason ?? null,
      ],
    );
  }

  async storageKeysOfSenders(principals: readonly string[]): Promise<string[]> {
    if (principals.length === 0) return [];
    const result = await this.pool.query<{ storage_key: string }>(
      `SELECT storage_key FROM attachment_scope_bindings WHERE sender_principal = ANY($1::text[])`,
      [principals],
    );
    return result.rows.map((row) => row.storage_key);
  }

  async deleteForSenders(principals: readonly string[]): Promise<number> {
    if (principals.length === 0) return 0;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const bindings = await client.query(
        `DELETE FROM attachment_scope_bindings WHERE sender_principal = ANY($1::text[])`,
        [principals],
      );
      const audit = await client.query(`DELETE FROM turn_upload_audit WHERE sender_principal = ANY($1::text[])`, [
        principals,
      ]);
      await client.query('COMMIT');
      return (bindings.rowCount ?? 0) + (audit.rowCount ?? 0);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async countForSenders(principals: readonly string[]): Promise<number> {
    if (principals.length === 0) return 0;
    const result = await this.pool.query<{ n: string }>(
      `SELECT (SELECT count(*) FROM attachment_scope_bindings WHERE sender_principal = ANY($1::text[]))
            + (SELECT count(*) FROM turn_upload_audit WHERE sender_principal = ANY($1::text[])) AS n`,
      [principals],
    );
    return Number(result.rows[0]?.n ?? 0);
  }
}
