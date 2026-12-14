import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type {
  ChatStreamEvent,
  ChatCoInviteProvider,
  ChatRosterProvider,
  DefaultChannelKeyProvider,
  TargetedSendProvider,
} from '@idaria/channel-sdk';

import { createCoreApi } from '../src/channels/coreApi.js';
import type { CreateCoreApiOptions } from '../src/channels/coreApi.js';
import { ChatRosterRegistry } from '../src/channels/rosterRegistry.js';
import { ChannelProviderRegistry } from '../src/channels/sessionCapabilities/providerRegistry.js';
import { ChatEventHub } from '../src/channels/chatEventHub.js';
import { TargetedSendRegistry } from '../src/channels/targetedSendRegistry.js';

// #330 B1 — the additivity contract: without the new registries the three new
// CoreApi methods are simply NOT defined (the registerWebSocket pattern), so
// an old kernel wiring and an old plugin against a new kernel both stay
// byte-for-byte on today's behaviour.

function baseOptions(): CreateCoreApiOptions {
  return {
    dispatcher: {
      streamTurn(): AsyncIterable<ChatStreamEvent> {
        return (async function* () {})();
      },
    },
    routes: {
      register: () => undefined,
      registerRouter: () => undefined,
    } as unknown as CreateCoreApiOptions['routes'],
    log: () => undefined,
  };
}

describe('createCoreApi — #330 optional group capabilities', () => {
  it('without the registries the new methods are undefined (feature-detect holds)', () => {
    const api = createCoreApi(baseOptions());
    assert.equal(api.registerRosterProvider, undefined);
    assert.equal(api.registerTargetedSendProvider, undefined);
    assert.equal(api.emitChatEvent, undefined);
    // The pre-existing optional capability behaves identically.
    assert.equal(api.registerWebSocket, undefined);
  });

  it('with the registries, registration round-trips into them', async () => {
    const rosterRegistry = new ChatRosterRegistry();
    const targetedSends = new TargetedSendRegistry();
    const chatEvents = new ChatEventHub();
    const api = createCoreApi({ ...baseOptions(), rosterRegistry, targetedSends, chatEvents });

    const roster: ChatRosterProvider = {
      channelType: 'teams',
      getRoster: async () => ({ chatType: 'group', participants: [], partial: false }),
    };
    api.registerRosterProvider?.('plugin-teams', roster);
    assert.deepEqual(rosterRegistry.types(), ['teams']);
    assert.deepEqual(await rosterRegistry.getRoster('teams', 'c1'), {
      chatType: 'group',
      participants: [],
      partial: false,
    });

    const sender: TargetedSendProvider = {
      channelType: 'teams',
      sendToUser: async () => ({ outcome: 'delivered' }),
    };
    api.registerTargetedSendProvider?.('plugin-teams', sender);
    assert.equal(targetedSends.get('teams'), sender);

    const kinds: string[] = [];
    chatEvents.subscribe((e) => kinds.push(e.kind));
    api.emitChatEvent?.({
      kind: 'members_added',
      channelId: 'de.byte5.channel.teams',
      chatId: 'c1',
      members: [],
      occurredAt: '2026-08-21T10:00:00.000Z',
    });
    assert.deepEqual(kinds, ['members_added']);
  });
});

describe('createCoreApi — the default bot of a channel without identity provider', () => {
  it('is absent without the registry (feature-detect holds)', () => {
    assert.equal(createCoreApi(baseOptions()).registerDefaultChannelKeyProvider, undefined);
  });

  it('registers the provider per channel type and drops it with its channel', () => {
    const defaultChannelKeys = new ChannelProviderRegistry<DefaultChannelKeyProvider>('defaultChannelKey');
    const api = createCoreApi({ ...baseOptions(), defaultChannelKeys });
    const provider: DefaultChannelKeyProvider = { channelType: 'teams', defaultChannelKey: () => '28:app' };
    api.registerDefaultChannelKeyProvider?.('@idaria/channel-teams', provider);
    assert.equal(defaultChannelKeys.get('teams')?.defaultChannelKey(), '28:app');
    // One owner per channel type: another plugin cannot take it over.
    assert.throws(() => api.registerDefaultChannelKeyProvider?.('other-plugin', provider), /already owned/);
    defaultChannelKeys.unregisterChannel('@idaria/channel-teams');
    assert.equal(defaultChannelKeys.get('teams'), undefined);
  });
});

describe('createCoreApi — co-invitation of a team (ADR-0386)', () => {
  it('is absent without the registry (feature-detect holds)', () => {
    assert.equal(createCoreApi(baseOptions()).registerCoInviteProvider, undefined);
  });

  it('registers the provider per channel type and drops it with its channel', async () => {
    const coInvites = new ChannelProviderRegistry<ChatCoInviteProvider>('coInvite');
    const api = createCoreApi({ ...baseOptions(), coInvites });
    const provider: ChatCoInviteProvider = {
      channelType: 'slack',
      invite: async () => ({ status: 'invited' }),
    };
    api.registerCoInviteProvider?.('@idaria/channel-slack', provider);
    assert.deepEqual(
      await coInvites.get('slack')?.invite({ chatId: 'C1', leadChannelKey: 'a', memberChannelKey: 'b' }),
      { status: 'invited' },
    );
    // One owner per channel type: another plugin cannot take it over.
    assert.throws(() => api.registerCoInviteProvider?.('other-plugin', provider), /already owned/);
    coInvites.unregisterChannel('@idaria/channel-slack');
    assert.equal(coInvites.get('slack'), undefined);
  });
});
