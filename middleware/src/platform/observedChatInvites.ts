// Kernel-side invite index (#330 C2a). Subscribes DIRECTLY to the
// ChatEventHub — before any plugin sees the event and independent of
// the subscribe-only service facade — and remembers which GROUP chats
// this deployment's channel adapters reported a bot_added for. It is a
// presence signal the kernel reads itself: a message subscription
// ('chatMessages@1', #2043) is refused for a chat the
// transport never reported a bot in, so a plugin cannot subscribe to an
// arbitrary chat id it made up. (Its first consumer, the plugin-era
// `chatBindings` service, is gone.)

import type { ChannelUserRef, ChatMembershipEvent } from '@idaria/channel-sdk';

import type { ChatEventHub } from '../channels/chatEventHub.js';
import type { ObservedInvitePersistence } from './observedInvitePersistence.js';

export interface ObservedInvite {
  channelId: string;
  channelType: string;
  chatId: string;
  addedBy?: ChannelUserRef;
  occurredAt: string;
}

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 1000;

export class ObservedChatInvites {
  private readonly invites = new Map<string, { invite: ObservedInvite; seenAt: number }>();
  private persistence?: ObservedInvitePersistence;

  constructor(
    private readonly opts: {
      ttlMs?: number;
      now?: () => number;
      log?: (msg: string) => void;
    } = {},
  ) {}

  /** Wire into the hub; returns the unsubscribe function. */
  attach(hub: ChatEventHub): () => void {
    return hub.subscribe((event) => this.observe(event));
  }

  /** Optional write-through backing store — the map stays the hot path, the
   *  store only makes it survive restarts. Every write is fire-and-forget
   *  (log-only on failure): losing a persisted invite degrades to the old
   *  re-invite behaviour, it must never break the live event path. */
  attachPersistence(persistence: ObservedInvitePersistence): void {
    this.persistence = persistence;
  }

  /** Load persisted, TTL-fresh invites into the map. Call once at boot after
   *  the pool is up; keys already observed live in this process win. This
   *  index is a deny-by-default scope guard, so hydration is defensive: the
   *  key comes from the table's key COLUMNS, and a JSONB payload that names a
   *  different chat than its columns is dropped (defense in depth —
   *  such a row would authorise a bind its column-based expiry could never
   *  revoke). The in-memory cap applies to hydration too. */
  async hydrate(): Promise<void> {
    if (!this.persistence) return;
    const now = (this.opts.now ?? Date.now)();
    const rows = await this.persistence.loadFresh(now - (this.opts.ttlMs ?? DEFAULT_TTL_MS));
    let restored = 0;
    for (const row of rows) {
      if (this.invites.size >= MAX_ENTRIES) break;
      if (row.invite?.channelType !== row.channelType || row.invite?.chatId !== row.chatId) {
        this.opts.log?.(`invite hydration dropped a row whose payload disagrees with its key (${row.channelType}::${row.chatId})`);
        continue;
      }
      const key = this.key(row.channelType, row.chatId);
      if (this.invites.has(key)) continue;
      this.invites.set(key, { invite: row.invite, seenAt: row.seenAt });
      restored += 1;
    }
    if (restored > 0) this.opts.log?.(`invite index hydrated: ${restored} persisted invite(s) restored`);
  }

  /** Composite key (review M3): two channels with colliding chat ids
   *  must never shadow each other, and an invite without a channelType is
   *  not eligible at all — no positive statement, no eligibility. */
  private key(channelType: string, chatId: string): string {
    return `${channelType}::${chatId}`;
  }

  observe(event: ChatMembershipEvent): void {
    // 'bot_present' (#330 round 3) counts as eligibility too: an inbound
    // group message is transport-verified proof of membership — a bot that
    // was added long ago never gets another bot_added, and the guard would
    // otherwise stay closed for exactly the chats people talk to the bot in.
    if (event.kind !== 'bot_added' && event.kind !== 'bot_present') return;
    // Group-only by design: a 1:1 never needs a facilitation binding, and
    // treating an unknown type as group would widen the guard on a guess.
    if (event.chatType !== 'group') return;
    if (!event.channelType) return;
    const now = (this.opts.now ?? Date.now)();
    const key = this.key(event.channelType, event.chatId);
    const invite: ObservedInvite = {
      channelId: event.channelId,
      channelType: event.channelType,
      chatId: event.chatId,
      ...(event.addedBy ? { addedBy: event.addedBy } : {}),
      occurredAt: event.occurredAt,
    };
    this.invites.delete(key);
    this.invites.set(key, { invite, seenAt: now });
    void this.persistence
      ?.upsert(invite, now)
      .catch((err: unknown) => this.opts.log?.(`invite persist failed: ${err instanceof Error ? err.message : String(err)}`));
    if (this.invites.size > MAX_ENTRIES) {
      const oldest = this.invites.keys().next().value;
      if (oldest !== undefined) {
        const evicted = this.invites.get(oldest);
        this.invites.delete(oldest);
        if (evicted) {
          void this.persistence
            ?.delete(evicted.invite.channelType, evicted.invite.chatId)
            .catch(() => undefined);
        }
      }
    }
    this.opts.log?.(`observed group invite for ${event.chatId} (${event.channelType})`);
  }

  /** The invite for a chat, if one was observed within the TTL. */
  get(channelType: string, chatId: string): ObservedInvite | undefined {
    const key = this.key(channelType, chatId);
    const entry = this.invites.get(key);
    if (!entry) return undefined;
    const now = (this.opts.now ?? Date.now)();
    if (now - entry.seenAt > (this.opts.ttlMs ?? DEFAULT_TTL_MS)) {
      this.invites.delete(key);
      void this.persistence?.delete(channelType, chatId).catch(() => undefined);
      return undefined;
    }
    return entry.invite;
  }
}
