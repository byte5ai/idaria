import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type { ChatMembershipEvent } from '@idaria/channel-sdk';

import { ChatEventHub } from '../src/channels/chatEventHub.js';
import { ObservedChatInvites } from '../src/platform/observedChatInvites.js';
import type { ObservedInvite } from '../src/platform/observedChatInvites.js';

// #330 C2a — the auto-bind scope guard's data source. Only kernel-observed
// GROUP bot_added events count; everything else must never make a
// chat bindable.

function botAdded(overrides: Partial<ChatMembershipEvent> = {}): ChatMembershipEvent {
  return {
    kind: 'bot_added',
    channelId: 'de.byte5.channel.teams',
    channelType: 'teams',
    chatId: 'conv-1',
    chatType: 'group',
    members: [{ kind: 'teams-aad', id: 'bot' }],
    addedBy: { kind: 'teams-aad', id: 'aad-owner', displayName: 'Owner' },
    occurredAt: '2026-08-21T10:00:00.000Z',
    ...overrides,
  } as ChatMembershipEvent;
}

describe('ObservedChatInvites', () => {
  it('records a group bot_added (via the hub) with the inviter', () => {
    const hub = new ChatEventHub();
    const invites = new ObservedChatInvites();
    invites.attach(hub);
    hub.emit(botAdded());

    const invite = invites.get('teams', 'conv-1');
    assert.equal(invite?.channelType, 'teams');
    assert.equal(invite?.addedBy?.id, 'aad-owner');
  });

  it('ignores 1:1, unknown-type and non-invite events — no positive statement, no eligibility', () => {
    const invites = new ObservedChatInvites();
    invites.observe(botAdded({ chatType: 'direct', chatId: 'dm-1' }));
    const noConvType = botAdded({ chatId: 'unknown-1' });
    delete (noConvType as { chatType?: string }).chatType;
    invites.observe(noConvType);
    const noChannelType = botAdded({ chatId: 'nochan-1' });
    delete (noChannelType as { channelType?: string }).channelType;
    invites.observe(noChannelType);
    invites.observe(botAdded({ kind: 'members_added', chatId: 'grp-2' }));

    assert.equal(invites.get('teams', 'dm-1'), undefined);
    assert.equal(invites.get('teams', 'unknown-1'), undefined);
    assert.equal(invites.get('teams', 'grp-2'), undefined);
    assert.equal(invites.get('teams', 'nochan-1'), undefined);
  });

  it("records 'bot_present' (#330 round 3) as eligibility — group-only, like bot_added", () => {
    const invites = new ObservedChatInvites();
    invites.observe(botAdded({ kind: 'bot_present', chatId: 'grp-present' }));
    assert.equal(invites.get('teams', 'grp-present')?.addedBy?.id, 'aad-owner');
    invites.observe(botAdded({ kind: 'bot_present', chatId: 'dm-present', chatType: 'direct' }));
    assert.equal(invites.get('teams', 'dm-present'), undefined);
  });

  it('expires invites after the TTL', () => {
    let now = 1_000_000;
    const invites = new ObservedChatInvites({ ttlMs: 60_000, now: () => now });
    invites.observe(botAdded());
    assert.ok(invites.get('teams', 'conv-1'));
    now += 61_000;
    assert.equal(invites.get('teams', 'conv-1'), undefined);
  });
});

// #330 follow-up — the index survives restarts via a write-through backing
// store. Losing the store degrades to the old re-invite behaviour; it must
// never break the live event path.
describe('ObservedChatInvites persistence', () => {
  function fakePersistence(seed: Array<{ invite: ObservedInvite; seenAt: number }> = []) {
    const rows = new Map(seed.map((r) => [`${r.invite.channelType}::${r.invite.chatId}`, r]));
    return {
      upserts: [] as string[],
      deletes: [] as string[],
      store: rows,
      async upsert(invite: ObservedInvite, seenAt: number) {
        this.upserts.push(invite.chatId);
        rows.set(`${invite.channelType}::${invite.chatId}`, { invite, seenAt });
      },
      async delete(channelType: string, chatId: string) {
        this.deletes.push(chatId);
        rows.delete(`${channelType}::${chatId}`);
      },
      async loadFresh(minSeenAtMs: number) {
        return [...rows.entries()]
          .filter(([, r]) => r.seenAt >= minSeenAtMs)
          .map(([key, r]) => {
            const [channelType, chatId] = key.split('::') as [string, string];
            return { channelType, chatId, invite: r.invite, seenAt: r.seenAt };
          });
      },
    };
  }

  function persistedInvite(chatId: string, seenAt: number): { invite: ObservedInvite; seenAt: number } {
    return {
      invite: { channelId: 'de.byte5.channel.teams', channelType: 'teams', chatId, occurredAt: '2026-08-21T09:00:00.000Z' },
      seenAt,
    };
  }

  it('writes observed invites through and removes expired ones from the store', async () => {
    let now = 1_000_000;
    const persistence = fakePersistence();
    const invites = new ObservedChatInvites({ ttlMs: 60_000, now: () => now });
    invites.attachPersistence(persistence);
    invites.observe(botAdded());
    await Promise.resolve();
    assert.deepEqual(persistence.upserts, ['conv-1']);

    now += 61_000;
    assert.equal(invites.get('teams', 'conv-1'), undefined);
    await Promise.resolve();
    assert.deepEqual(persistence.deletes, ['conv-1']);
  });

  it('hydrates TTL-fresh rows at boot; stale rows and live observations are respected', async () => {
    const now = 1_000_000;
    const persistence = fakePersistence([
      persistedInvite('conv-restored', now - 30_000),
      persistedInvite('conv-stale', now - 61_000),
      { ...persistedInvite('conv-live', now - 30_000), invite: { ...persistedInvite('conv-live', 0).invite, channelId: 'persisted-old' } },
    ]);
    const invites = new ObservedChatInvites({ ttlMs: 60_000, now: () => now });
    invites.attachPersistence(persistence);
    // A live event lands BEFORE hydration (boot race) — it must win.
    invites.observe(botAdded({ chatId: 'conv-live' }));
    await invites.hydrate();

    assert.ok(invites.get('teams', 'conv-restored'), 'fresh persisted invite restored');
    assert.equal(invites.get('teams', 'conv-stale'), undefined);
    assert.equal(invites.get('teams', 'conv-live')?.channelId, 'de.byte5.channel.teams');
  });

  it('a restored invite authorises exactly like a live one (restart survival)', async () => {
    const now = 1_000_000;
    const persistence = fakePersistence();
    const before = new ObservedChatInvites({ ttlMs: 60_000, now: () => now });
    before.attachPersistence(persistence);
    before.observe(botAdded());
    await Promise.resolve();

    // "Restart": a brand-new index over the same backing store.
    const after = new ObservedChatInvites({ ttlMs: 60_000, now: () => now });
    after.attachPersistence(persistence);
    await after.hydrate();
    assert.equal(after.get('teams', 'conv-1')?.addedBy?.id, 'aad-owner');
  });

  it('drops hydrated rows whose payload disagrees with their key columns (scope-guard hardening)', async () => {
    const persistence = fakePersistence();
    // A tampered row: key columns say conv-columns, JSONB names conv-other.
    persistence.store.set('teams::conv-columns', persistedInvite('conv-other', 1_000_000));
    const invites = new ObservedChatInvites({ ttlMs: 60_000, now: () => 1_000_000 });
    invites.attachPersistence(persistence);
    await invites.hydrate();
    assert.equal(invites.get('teams', 'conv-columns'), undefined);
    assert.equal(invites.get('teams', 'conv-other'), undefined);
  });
});
