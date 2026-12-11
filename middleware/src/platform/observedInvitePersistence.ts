// Write-through backing store for the kernel-side invite index (#330
// follow-up). The in-memory map in ObservedChatInvites stays the hot
// path; this store only makes it survive restarts — a deploy between the
// Teams invite and the facilitation start must not force a re-invite.

import type { Pool } from 'pg';

import type { ObservedInvite } from './observedChatInvites.js';

export interface PersistedInviteRow {
  /** Key columns — authoritative for map keys and deletes. The JSONB payload
   *  must agree with them; hydration drops rows where it does not. */
  channelType: string;
  chatId: string;
  invite: ObservedInvite;
  seenAt: number;
}

export interface ObservedInvitePersistence {
  upsert(invite: ObservedInvite, seenAtMs: number): Promise<void>;
  delete(channelType: string, chatId: string): Promise<void>;
  /** Rows seen at or after `minSeenAtMs`; anything older is pruned. */
  loadFresh(minSeenAtMs: number): Promise<PersistedInviteRow[]>;
}

export class PgObservedInvitePersistence implements ObservedInvitePersistence {
  constructor(private readonly pool: Pool) {}

  async upsert(invite: ObservedInvite, seenAtMs: number): Promise<void> {
    await this.pool.query(
      `INSERT INTO observed_chat_invites (channel_type, chat_id, invite, seen_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (channel_type, chat_id)
       DO UPDATE SET invite = EXCLUDED.invite, seen_at = EXCLUDED.seen_at`,
      [invite.channelType, invite.chatId, JSON.stringify(invite), seenAtMs],
    );
  }

  async delete(channelType: string, chatId: string): Promise<void> {
    await this.pool.query(
      `DELETE FROM observed_chat_invites WHERE channel_type = $1 AND chat_id = $2`,
      [channelType, chatId],
    );
  }

  async loadFresh(minSeenAtMs: number): Promise<PersistedInviteRow[]> {
    // Prune first so the table stays bounded by the TTL, not by history.
    await this.pool.query(`DELETE FROM observed_chat_invites WHERE seen_at < $1`, [minSeenAtMs]);
    const r = await this.pool.query<{
      channel_type: string;
      chat_id: string;
      invite: ObservedInvite;
      seen_at: string;
    }>(`SELECT channel_type, chat_id, invite, seen_at FROM observed_chat_invites`);
    return r.rows.map((row) => ({
      channelType: row.channel_type,
      chatId: row.chat_id,
      invite: row.invite,
      seenAt: Number(row.seen_at),
    }));
  }
}
