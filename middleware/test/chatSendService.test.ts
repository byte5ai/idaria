import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type { ChatSendProvider } from '@idaria/channel-sdk';

import { ChatSendRegistry } from '../src/channels/chatSendRegistry.js';
import { createChatSendService } from '../src/channels/chatSendService.js';

// Posting into a chat as an agent's own identity: named outcomes,
// never a throw; first-registrant ownership like every provider registry in
// this kernel. What a permitted post does is pinned in
// `ownIdentitySend.test.ts`, its authorization in `scopedSendService.test.ts`.
// This file pins what is refused before anything reaches a channel.

describe('chatSend', () => {
  function provider(sent: string[]): ChatSendProvider {
    return {
      channelType: 'teams',
      supports: { asChannelKey: true },
      sendToChat: async (chatId, message) => {
        sent.push(`${chatId}:${message.text}`);
        return { outcome: 'delivered' };
      },
    };
  }
  const GROUND = { subscriptions: [] };

  it('posts nothing without an agent, and nothing without the ground an authorization leaves', async () => {
    const sent: string[] = [];
    const providers = new ChatSendRegistry();
    providers.register('plugin-teams', provider(sent));
    const logs: string[] = [];
    const service = createChatSendService({
      providers,
      ownIdentity: { identityFor: () => ({ channelKey: '28:bot' }) },
      log: (m) => logs.push(m),
    });
    const input = { agentSlug: 'mara', channelType: 'teams', chatId: 'conv-1', message: { text: 'nudge' } };
    const anonymous = await service.sendToChat({ ...input, agentSlug: ' ' }, GROUND);
    assert.equal(anonymous.outcome === 'unreachable' ? anonymous.message : '', 'agentSlug is required');
    // The type requires the ground; a caller that comes without it has no
    // authorization (there is no other permission to fall back to).
    const unauthorized = await service.sendToChat(input, undefined as never);
    assert.equal(unauthorized.outcome === 'unreachable' ? unauthorized.code : '', 'not_permitted');
    assert.match(unauthorized.outcome === 'unreachable' ? unauthorized.message : '', /only under an execution scope/);
    const card = await service.updateCard(
      { ...input, cardMessageId: 'card-1', update: { state: 'closed' } },
      undefined as never,
    );
    assert.equal(card.outcome === 'unreachable' ? card.code : '', 'not_permitted');
    assert.deepEqual(sent, [], 'nothing reaches a channel');
    assert.ok(logs.some((l) => /refused \(no authorization\)/.test(l)));
    // With the ground, the same input is posted.
    assert.deepEqual(await service.sendToChat(input, GROUND), { outcome: 'delivered' });
    assert.deepEqual(sent, ['conv-1:nudge']);
  });

  it('without own-identity wiring (no registry, no database) every send fails closed', async () => {
    const sent: string[] = [];
    const providers = new ChatSendRegistry();
    providers.register('plugin-teams', provider(sent));
    const bare = createChatSendService({ providers, log: () => undefined });
    const noIdentity = await bare.sendToChat(
      { agentSlug: 'mara', channelType: 'teams', chatId: 'c', message: { text: 'x' } },
      GROUND,
    );
    assert.equal(noIdentity.outcome === 'unreachable' ? noIdentity.code : '', 'no_identity');
    // An agent whose archetype does not add posting as itself: not permitted,
    // whatever was authorized.
    const notAdded = createChatSendService({
      providers,
      ownIdentity: { identityFor: () => ({ channelKey: '28:bot' }), archetypeAddsOwnIdentitySend: () => false },
      log: () => undefined,
    });
    const closed = await notAdded.sendToChat(
      { agentSlug: 'hr', channelType: 'teams', chatId: 'c', message: { text: 'x' } },
      GROUND,
    );
    assert.equal(closed.outcome === 'unreachable' ? closed.code : '', 'not_permitted');
    assert.deepEqual(sent, []);
  });

  it('rejects a foreign replace — first registrant owns the channel type', () => {
    const providers = new ChatSendRegistry();
    providers.register('plugin-a', provider([]));
    assert.throws(() => providers.register('plugin-b', provider([])), /already owned by channel 'plugin-a'/);
    providers.unregisterChannel('plugin-a');
    assert.equal(providers.get('teams'), undefined);
  });
});

describe('chatSend: reactions (spec 2043 §5.14)', () => {
  const GROUND = { subscriptions: [] };
  const input = { agentSlug: 'mara', channelType: 'teams', chatId: 'conv-1', messageId: 'msg-7', reaction: 'acknowledge' as const };
  function service(provider: ChatSendProvider, opts: { noIdentity?: boolean } = {}) {
    const providers = new ChatSendRegistry();
    providers.register('plugin-teams', provider);
    return createChatSendService({ providers, ownIdentity: { identityFor: () => (opts.noIdentity ? undefined : { channelKey: '28:bot' }) }, log: () => undefined });
  }

  it('a channel that declares reactions and has the method reacts as the agent\'s own identity', async () => {
    const calls: unknown[] = [];
    const s = service({
      channelType: 'teams',
      supports: { asChannelKey: true, reactions: true },
      sendToChat: async () => ({ outcome: 'delivered' }),
      react: async (chatId, messageId, reaction, opts) => {
        calls.push({ chatId, messageId, reaction, opts });
        return { outcome: 'reacted' };
      },
    });
    assert.equal(s.capabilities('teams')?.reactions, true);
    assert.deepEqual(await s.react(input, GROUND), { outcome: 'reacted' });
    assert.deepEqual(calls, [{ chatId: 'conv-1', messageId: 'msg-7', reaction: 'acknowledge', opts: { asChannelKey: '28:bot' } }]);
  });

  it('declared without the method, the method without the declaration, an unknown reaction, no identity or no ground: nothing is set', async () => {
    let called = 0;
    const react = async () => {
      called += 1;
      return { outcome: 'reacted' as const };
    };
    const send = async () => ({ outcome: 'delivered' as const });
    const declaredOnly = service({ channelType: 'teams', supports: { asChannelKey: true, reactions: true }, sendToChat: send });
    assert.equal(declaredOnly.capabilities('teams')?.reactions, false);
    assert.equal((await declaredOnly.react(input, GROUND)).outcome, 'unreachable');
    const undeclared = service({ channelType: 'teams', supports: { asChannelKey: true }, sendToChat: send, react });
    assert.equal(undeclared.capabilities('teams')?.reactions, false);
    assert.equal((await undeclared.react(input, GROUND)).outcome, 'unreachable');
    const able = service({ channelType: 'teams', supports: { asChannelKey: true, reactions: true }, sendToChat: send, react });
    assert.equal((await able.react({ ...input, reaction: 'party' as never }, GROUND)).outcome, 'unreachable');
    assert.equal((await able.react(input, undefined as never)).outcome, 'unreachable');
    const noIdentity = service({ channelType: 'teams', supports: { asChannelKey: true, reactions: true }, sendToChat: send, react }, { noIdentity: true });
    const refused = await noIdentity.react(input, GROUND);
    assert.equal(refused.outcome === 'unreachable' ? refused.code : '', 'no_identity');
    assert.equal(called, 0);
  });
});
