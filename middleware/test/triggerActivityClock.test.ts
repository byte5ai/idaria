/**
 * Live E2E 2026-11-23 (spec 2042, criteria 21/22/26) — "anything new since
 * the last firing?" compares two moments on one clock, counts a message at
 * the very instant of the last firing as news, and never books a bot's own
 * post, reported back by its channel, as news.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { storeContextChecks } from '../src/triggers/contextChecks.js';
import { DEFAULT_TRIGGER_LIMITS } from '../src/triggers/triggerPolicy.js';
import { RETIRED_EVENT_CHAT_KEY } from '../src/triggers/retiredEventPayloadKey.js';
import { TriggerService } from '../src/triggers/triggerService.js';
import type { TriggerStore } from '../src/triggers/triggerStore.js';
import type { Occurrence, Trigger } from '../src/triggers/types.js';

const OCC = {} as Occurrence;

const T0 = new Date('2026-11-23T10:00:00Z');

const checksWith = (lastActivityAt: Date | undefined) =>
  storeContextChecks({
    contextActivity: async () => (lastActivityAt ? { lastActivityAt, endedAt: null } : undefined),
  } as unknown as TriggerStore);

const trigger = (lastFiredAt: Date | null): Trigger =>
  ({ contextKind: 'chat', contextId: 'teams:19:abc', createdAt: new Date(T0.getTime() - 60_000), lastFiredAt }) as unknown as Trigger;

describe('new activity since the last firing', () => {
  it('a message at the instant the last chain started is news', async () => {
    assert.equal(await checksWith(T0).newActivity(trigger(T0), OCC), true);
  });
  it('a message before it is not', async () => {
    assert.equal(await checksWith(new Date(T0.getTime() - 1)).newActivity(trigger(T0), OCC), false);
  });
  it('no firing yet: counted from creation', async () => {
    assert.equal(await checksWith(T0).newActivity(trigger(null), OCC), true);
  });
  it('no activity at all: nothing new', async () => {
    assert.equal(await checksWith(undefined).newActivity(trigger(T0), OCC), false);
  });
});

describe('a bot\'s own post is no activity', () => {
  const rig = () => {
    const noted: string[] = [];
    const store = {
      noteActivity: async (kind: string, contextId: string) => {
        noted.push(`${kind}:${contextId}`);
      },
      listHooks: async () => [],
    } as unknown as TriggerStore;
    const service = new TriggerService({
      store,
      limits: DEFAULT_TRIGGER_LIMITS,
      eventSources: () => [],
      checkDataAction: () => undefined,
      targetAllowed: () => true,
      now: () => T0,
    });
    return { noted, service };
  };

  it('a person\'s message is booked', async () => {
    const { noted, service } = rig();
    await service.onEvent(
      'chat.message.created',
      { channelType: 'teams', chatId: '19:abc', authorId: '29:person', receivedByChannelKey: '28:bot' },
      'm1',
    );
    assert.deepEqual(noted, ['chat:teams:19:abc', 'meeting:teams:19:abc']);
  });

  it('the receiving bot\'s own post is not', async () => {
    const { noted, service } = rig();
    await service.onEvent(
      'chat.message.created',
      { channelType: 'teams', chatId: '19:abc', authorId: '28:bot', receivedByChannelKey: '28:bot' },
      'm2',
    );
    assert.deepEqual(noted, []);
  });
});

describe('an event that names its chat by the retired payload key', () => {
  const hook = (id: string, contextKind: string, contextId: string): Trigger =>
    ({ id, agentSlug: 'mira', kind: 'on_event', contextKind, contextId, deliveryRef: null, eventFilter: null }) as unknown as Trigger;
  const rig = () => {
    const enqueued: string[] = [];
    const logs: string[] = [];
    const store = {
      noteActivity: async () => undefined,
      listHooks: async () => [hook('in-chat-a', 'chat', 'teams:A'), hook('in-meeting-a', 'meeting', 'teams:A'), hook('task-wide', 'task', 't-1')],
      enqueueEvent: async (hookId: string) => {
        enqueued.push(hookId);
        return true;
      },
    } as unknown as TriggerStore;
    const service = new TriggerService({
      store,
      limits: DEFAULT_TRIGGER_LIMITS,
      eventSources: () => [],
      checkDataAction: () => undefined,
      targetAllowed: () => true,
      now: () => T0,
      log: (m: string) => logs.push(m),
    });
    return { enqueued, logs, service };
  };

  it('does not reach a hook bound to another chat, and says why', async () => {
    const { enqueued, logs, service } = rig();
    // A plugin of before the rename: the chat is B, under the old key.
    await service.onEvent('x.happened', { channelType: 'teams', [RETIRED_EVENT_CHAT_KEY]: 'B' }, 'e1');
    assert.deepEqual(enqueued, ['task-wide']);
    assert.equal(logs.length, 1);
    assert.match(logs[0]!, /renamed to 'chatId'/);
  });

  it('an event of the current key still reaches only its chat, and one without a chat reaches every hook', async () => {
    const a = rig();
    await a.service.onEvent('x.happened', { channelType: 'teams', chatId: 'A' }, 'e2');
    assert.deepEqual(a.enqueued, ['in-chat-a', 'in-meeting-a', 'task-wide']);
    const b = rig();
    await b.service.onEvent('x.happened', { channelType: 'teams', chatId: 'B' }, 'e3');
    assert.deepEqual(b.enqueued, ['task-wide']);
    const none = rig();
    await none.service.onEvent('x.happened', { channelType: 'teams' }, 'e4');
    assert.deepEqual(none.enqueued, ['in-chat-a', 'in-meeting-a', 'task-wide']);
    assert.deepEqual(none.logs, []);
  });
});
