import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { ChatAgentBundle, ChatStreamEvent } from '@idaria/channel-sdk';
import { buildSystemNotice } from '@idaria/orchestrator';


import type { ChannelManifestBlock } from '../src/api/admin-v1.js';
import { NO_AGENT_AVAILABLE_MESSAGE, readTurnOrigin } from '../src/channels/channelDispatcher.js';
import { managementChatAgent } from './_helpers/kernelBuiltHoldersSrc.js';
import { createChannelDispatcher } from './_helpers/kernelBuiltFactories.js';

/**
 * PR-6 — the agent runtime dispatcher routes a turn to the channel's configured
 * `dispatch_service` (default `chatAgent`), fetches that bundle from the
 * registry, and streams its events. Classic channels (no `dispatch_service`)
 * must keep hitting `chatAgent`; the canvas channel routes to `canvasChatAgent`.
 */

function stubBundle(events: ChatStreamEvent[]): ChatAgentBundle {
  return {
    agent: {
      chat: () => Promise.resolve({ text: '' }),
      async *chatStream() {
        await Promise.resolve();
        for (const e of events) yield e;
      },
    },
  };
}

async function collect(
  it: AsyncIterable<ChatStreamEvent>,
): Promise<ChatStreamEvent[]> {
  const out: ChatStreamEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

const turn = {
  scope: 'ch::conv',
  userRef: { kind: 'custom' as const, id: 'u1' },
  text: 'hi',
};

const canvasBlock: ChannelManifestBlock = {
  transport: { kind: 'websocket', routes: [], verify_signature: false },
  capabilities: ['text', 'canvas'],
  adapters: ['text'],
  dispatch_service: 'canvasChatAgent',
};

describe('createChannelDispatcher', () => {
  it('routes a classic channel (no dispatch_service) to chatAgent', async () => {
    const asked: string[] = [];
    const dispatcher = createChannelDispatcher({
      getChannelBlock: () => undefined,
      getAgentBundle: (service) => {
        asked.push(service);
        return stubBundle([{ type: 'done', answer: 'ok', toolCalls: 0, iterations: 1 }]);
      },
    });
    const events = await collect(dispatcher.streamTurn({ ...turn, channelId: 'de.byte5.channel.teams' }));
    assert.deepEqual(asked, ['chatAgent']);
    assert.equal(events.at(-1)?.type, 'done');
  });

  it('routes a canvas channel to its declared dispatch_service', async () => {
    const asked: string[] = [];
    const dispatcher = createChannelDispatcher({
      getChannelBlock: () => canvasBlock,
      getAgentBundle: (service) => {
        asked.push(service);
        return stubBundle([{ type: 'text_delta', text: 'x' }]);
      },
    });
    const events = await collect(dispatcher.streamTurn({ ...turn, channelId: 'de.byte5.channel.idaria-ui' }));
    assert.deepEqual(asked, ['canvasChatAgent']);
    assert.equal(events[0]?.type, 'text_delta');
  });

  it('threads canvasSessionId + the structured UI action (with target) into ChatTurnInput', async () => {
    const seen: unknown[] = [];
    const dispatcher = createChannelDispatcher({
      getChannelBlock: () => canvasBlock,
      getAgentBundle: () => ({
        agent: {
          chat: () => Promise.resolve({ text: '' }),
          async *chatStream(input) {
            seen.push(input);
            await Promise.resolve();
            yield { type: 'done', answer: 'ok', toolCalls: 0, iterations: 1 } as ChatStreamEvent;
          },
        },
      }),
    });
    await collect(
      dispatcher.streamTurn({
        ...turn,
        text: '',
        channelId: 'de.byte5.channel.idaria-ui',
        target: { kind: 'element', elementId: 'choice_1' },
        metadata: {
          canvasSessionId: 'cs-1',
          action: { type: 'choice_select', payload: { value: 'mukran' } },
        },
      }),
    );
    const input = seen[0] as {
      canvasSessionId?: string;
      action?: { type: string; payload?: unknown; target?: unknown };
    };
    assert.equal(input.canvasSessionId, 'cs-1');
    assert.equal(input.action?.type, 'choice_select');
    assert.deepEqual(input.action?.payload, { value: 'mukran' });
    assert.deepEqual(input.action?.target, { kind: 'element', elementId: 'choice_1' });
  });

  it('threads the target for a row-bound TEXT turn (beam / context action) without an action', async () => {
    const seen: unknown[] = [];
    const dispatcher = createChannelDispatcher({
      getChannelBlock: () => canvasBlock,
      getAgentBundle: () => ({
        agent: {
          chat: () => Promise.resolve({ text: '' }),
          async *chatStream(input) {
            seen.push(input);
            await Promise.resolve();
            yield { type: 'done', answer: 'ok', toolCalls: 0, iterations: 1 } as ChatStreamEvent;
          },
        },
      }),
    });
    await collect(
      dispatcher.streamTurn({
        ...turn,
        text: 'Zeige die Teilnehmerliste zu diesem Kurs',
        channelId: 'de.byte5.channel.idaria-ui',
        target: { kind: 'item', containerId: 'courses', itemKey: 'k-7' },
        metadata: { canvasSessionId: 'cs-1' },
      }),
    );
    const input = seen[0] as { target?: unknown; action?: unknown };
    assert.equal(input.action, undefined);
    assert.deepEqual(input.target, { kind: 'item', containerId: 'courses', itemKey: 'k-7' });
  });

  it('yields a single error event when no agent is registered (criterion 12: in product words)', async () => {
    const dispatcher = createChannelDispatcher({
      getChannelBlock: () => undefined,
      getAgentBundle: () => undefined,
    });
    const events = await collect(dispatcher.streamTurn({ ...turn, channelId: 'x' }));
    assert.deepEqual(events, [{ type: 'error', message: NO_AGENT_AVAILABLE_MESSAGE }]);
    assert.doesNotMatch(NO_AGENT_AVAILABLE_MESSAGE, /runtime/i);
  });

  // ── US7 per-binding routing ───────────────────────────────────────────────

  it('routes a classic-channel turn to the bound Agent (channelResolver wins over the chatAgent singleton)', async () => {
    const asked: string[] = [];
    const resolved: Array<[string, string]> = [];
    const principals: Array<string | undefined> = [];
    const boundAgent = stubBundle([
      { type: 'done', answer: 'scoped', toolCalls: 0, iterations: 1 },
    ]).agent;
    const dispatcher = createChannelDispatcher({
      getChannelBlock: () => undefined, // classic — no dispatch_service
      getAgentBundle: (service) => {
        asked.push(service); // must NOT be hit when a binding matches
        return stubBundle([{ type: 'done', answer: 'singleton', toolCalls: 0, iterations: 1 }]);
      },
      channelTypeFor: (channelId) => channelId.split('.').pop() ?? channelId,
      resolveBinding: (channelType, channelKey, context) => {
        resolved.push([channelType, channelKey]);
        principals.push(context.principal);
        return boundAgent;
      },
    });
    const events = await collect(
      dispatcher.streamTurn({
        ...turn,
        channelId: 'de.byte5.channel.teams',
        channelKey: 'conv-42',
      }),
    );
    assert.deepEqual(resolved, [['teams', 'conv-42']]);
    // #2055 — routing knows the sender: selections and default entries key on it.
    assert.equal(principals.length, 1);
    assert.match(principals[0] ?? '', /^user:.*u1/);
    assert.deepEqual(asked, []); // singleton never consulted
    assert.equal(
      (events.at(-1) as { answer?: string }).answer,
      'scoped',
    );
  });

  it('falls back to the static dispatch_service when no binding matches', async () => {
    const asked: string[] = [];
    const dispatcher = createChannelDispatcher({
      getChannelBlock: () => undefined,
      getAgentBundle: (service) => {
        asked.push(service);
        return stubBundle([{ type: 'done', answer: 'singleton', toolCalls: 0, iterations: 1 }]);
      },
      channelTypeFor: (channelId) => channelId.split('.').pop() ?? channelId,
      resolveBinding: () => undefined, // no resolver answer (Postgres-less boot)
    });
    const events = await collect(
      dispatcher.streamTurn({
        ...turn,
        channelId: 'de.byte5.channel.teams',
        channelKey: 'conv-42',
      }),
    );
    assert.deepEqual(asked, ['chatAgent']);
    assert.equal((events.at(-1) as { answer?: string }).answer, 'singleton');
  });

  it('#1598/#2055 — a resolver REJECT is the management layer answering with its notice, never the shared agent', async () => {
    const asked: string[] = [];
    const dispatcher = createChannelDispatcher({
      getChannelBlock: () => undefined,
      getAgentBundle: (service) => {
        asked.push(service);
        return stubBundle([{ type: 'done', answer: 'ungated', toolCalls: 0, iterations: 1 }]);
      },
      channelTypeFor: (channelId) => channelId.split('.').pop() ?? channelId,
      // What the channelResolver hands out on `reject`: the management layer
      // with no agent behind it, answering with the refusal.
      resolveBinding: (channelType, channelKey) =>
        managementChatAgent(
          undefined,
          { channelType, chatKey: channelKey },
          buildSystemNotice('agent_disabled', {
            agent: { slug: 'hr', displayName: 'HR', agentId: 'a-hr' },
            locale: 'en',
          }),
        ),
    });
    const events = await collect(
      dispatcher.streamTurn({
        ...turn,
        channelId: 'de.byte5.channel.teams',
        channelKey: 'conv-42',
      }),
    );
    assert.deepEqual(asked, [], 'the shared bundle must not be consulted');
    assert.equal(events.length, 1);
    const done = events[0] as {
      type: string;
      answer?: string;
      speaker?: unknown;
      systemNotice?: { code: string; agent?: { slug: string }; text: string };
    };
    assert.equal(done.type, 'done', 'a notice is a finished turn, not an error');
    assert.deepEqual(done.speaker, { kind: 'system' });
    assert.equal(done.systemNotice?.code, 'agent_disabled');
    assert.equal(done.systemNotice?.agent?.slug, 'hr', 'the notice names the agent');
    assert.equal(done.answer, done.systemNotice?.text);
  });

  it('never re-routes a channel with an explicit dispatch_service (canvas opt-out)', async () => {
    const asked: string[] = [];
    let bindingConsulted = false;
    const dispatcher = createChannelDispatcher({
      getChannelBlock: () => canvasBlock, // dispatch_service: canvasChatAgent
      getAgentBundle: (service) => {
        asked.push(service);
        return stubBundle([{ type: 'text_delta', text: 'x' }]);
      },
      channelTypeFor: (channelId) => channelId.split('.').pop() ?? channelId,
      resolveBinding: () => {
        bindingConsulted = true;
        return stubBundle([]).agent;
      },
    });
    await collect(
      dispatcher.streamTurn({
        ...turn,
        channelId: 'de.byte5.channel.idaria-ui',
        channelKey: 'canvas-1',
      }),
    );
    assert.equal(bindingConsulted, false);
    assert.deepEqual(asked, ['canvasChatAgent']);
  });

  it('skips binding routing when the turn carries no channelKey', async () => {
    const asked: string[] = [];
    let bindingConsulted = false;
    const dispatcher = createChannelDispatcher({
      getChannelBlock: () => undefined,
      getAgentBundle: (service) => {
        asked.push(service);
        return stubBundle([{ type: 'done', answer: 'ok', toolCalls: 0, iterations: 1 }]);
      },
      channelTypeFor: () => 'teams',
      resolveBinding: () => {
        bindingConsulted = true;
        return undefined;
      },
    });
    await collect(
      dispatcher.streamTurn({ ...turn, channelId: 'de.byte5.channel.teams' }),
    );
    assert.equal(bindingConsulted, false);
    assert.deepEqual(asked, ['chatAgent']);
  });

  // ── #430 fixup — channelIdentity threading ─────────────────────────────

  it('threads a resolvable channelIdentity for a teams-aad userRef', async () => {
    const seen: unknown[] = [];
    const dispatcher = createChannelDispatcher({
      getChannelBlock: () => undefined,
      getAgentBundle: () => ({
        agent: {
          chat: () => Promise.resolve({ text: '' }),
          async *chatStream(input) {
            seen.push(input);
            await Promise.resolve();
            yield { type: 'done', answer: 'ok', toolCalls: 0, iterations: 1 } as ChatStreamEvent;
          },
        },
      }),
    });
    await collect(
      dispatcher.streamTurn({
        ...turn,
        userRef: { kind: 'teams-aad', id: 'aad-oid-123' },
        channelId: 'de.byte5.channel.teams',
      }),
    );
    const input = seen[0] as {
      userId?: string;
      channelIdentity?: { channelKind: string; channelUserId: string };
    };
    // `userId` stays the raw channel-native id (unchanged, documented
    // behaviour) — `channelIdentity` is the NEW, typed, resolvable signal.
    assert.equal(input.userId, 'aad-oid-123');
    assert.deepEqual(input.channelIdentity, {
      channelKind: 'teams',
      channelUserId: 'aad-oid-123',
    });
  });

  it('threads channelIdentity {api} for the public API channel (key:-prefixed custom ref, #1107)', async () => {
    const seen: unknown[] = [];
    const dispatcher = createChannelDispatcher({
      getChannelBlock: () => undefined,
      getAgentBundle: () => ({
        agent: {
          chat: () => Promise.resolve({ text: '' }),
          async *chatStream(input) {
            seen.push(input);
            await Promise.resolve();
            yield { type: 'done', answer: 'ok', toolCalls: 0, iterations: 1 } as ChatStreamEvent;
          },
        },
      }),
    });
    await collect(
      dispatcher.streamTurn({
        ...turn,
        // harness-channel-api sets `id: key:<uuid>` — the key IS its identity.
        userRef: { kind: 'custom', id: 'key:11111111-2222-3333-4444-555555555555' },
        channelId: 'de.byte5.channel.api',
      }),
    );
    const input = seen[0] as {
      channelIdentity?: { channelKind: string; channelUserId: string };
    };
    assert.deepEqual(input.channelIdentity, {
      channelKind: 'api',
      channelUserId: 'key:11111111-2222-3333-4444-555555555555',
    });
  });

  it('omits channelIdentity for a userRef kind the KG ChannelKind model has no mapping for (custom)', async () => {
    const seen: unknown[] = [];
    const dispatcher = createChannelDispatcher({
      getChannelBlock: () => undefined,
      getAgentBundle: () => ({
        agent: {
          chat: () => Promise.resolve({ text: '' }),
          async *chatStream(input) {
            seen.push(input);
            await Promise.resolve();
            yield { type: 'done', answer: 'ok', toolCalls: 0, iterations: 1 } as ChatStreamEvent;
          },
        },
      }),
    });
    // The shared `turn` fixture uses `kind: 'custom'` (e.g. the canvas
    // channel) — no ChannelKind counterpart, so no identity is guessed.
    await collect(dispatcher.streamTurn({ ...turn, channelId: 'de.byte5.channel.idaria-ui' }));
    const input = seen[0] as { channelIdentity?: unknown };
    assert.equal(input.channelIdentity, undefined);
  });
});

describe('#1774 / #1826 — reserved origin types at intake (ADR-0182)', () => {
  async function originSeen(channelId: string, channelType: string): Promise<unknown> {
    let seen: unknown = 'not-called';
    const bundle: ChatAgentBundle = {
      agent: {
        chat: () => Promise.resolve({ text: '' }),
        async *chatStream(input) {
          seen = input.origin;
          await Promise.resolve();
          yield { type: 'done', answer: 'ok', toolCalls: 0, iterations: 1 };
        },
      },
    };
    const dispatcher = createChannelDispatcher({
      getChannelBlock: () => undefined,
      getAgentBundle: () => bundle,
    });
    await collect(
      dispatcher.streamTurn({
        ...turn,
        channelId,
        metadata: { origin: { channelType, scope: { kind: 'personal', userId: 'victim' } } },
      }),
    );
    return seen;
  }

  it('no channel plugin may state the kernel web origin `http`', async () => {
    assert.equal(await originSeen('de.byte5.channel.teams', 'http'), undefined);
    assert.equal(await originSeen('@idaria/channel-api', 'HTTP'), undefined);
  });

  it('only the Public API channel may state `api`', async () => {
    assert.equal(await originSeen('de.byte5.channel.teams', 'api'), undefined);
    assert.deepEqual(await originSeen('@idaria/channel-api', 'api'), {
      channelType: 'api',
      scope: { kind: 'personal', userId: 'victim' },
    });
  });

  it('other channel types pass unchanged', async () => {
    assert.equal(((await originSeen('de.byte5.channel.teams', 'teams')) as { channelType: string }).channelType, 'teams');
  });
});

describe('#2897 — readTurnOrigin keeps the platform ids and the speaker', () => {
  const scope = { kind: 'chat', chatId: 'c1' };

  it('keeps channelChatId, messageId, replyToMessageId verbatim and a well-formed speaker', () => {
    const origin = readTurnOrigin(
      {
        channelType: 'teams',
        scope,
        channelChatId: ' 19:abc@thread.tacv2;messageid=1 ',
        messageId: 'MSG-1',
        replyToMessageId: 'Root-9',
        speaker: { kind: 'teams-aad', id: 'aad-1', displayName: 'Ada' },
      },
      'de.byte5.channel.teams',
    );
    assert.equal(origin?.channelChatId, ' 19:abc@thread.tacv2;messageid=1 ');
    assert.equal(origin?.messageId, 'MSG-1');
    assert.equal(origin?.replyToMessageId, 'Root-9');
    assert.deepEqual(origin?.speaker, { kind: 'teams-aad', id: 'aad-1', displayName: 'Ada' });
  });

  it('drops an empty, over-long or non-string id field by field and keeps the origin', () => {
    const origin = readTurnOrigin(
      { channelType: 'teams', scope, channelChatId: '', messageId: 'x'.repeat(513), replyToMessageId: 42 },
      'de.byte5.channel.teams',
    );
    assert.equal(origin?.channelType, 'teams');
    assert.equal(origin?.channelChatId, undefined);
    assert.equal(origin?.messageId, undefined);
    assert.equal(origin?.replyToMessageId, undefined);
  });

  it('drops a malformed speaker and copies a good one as plain data', () => {
    for (const speaker of [
      null,
      'ada',
      { kind: 'teams-aad' },
      { kind: '', id: 'a' },
      { kind: 'teams-aad', id: 'a', displayName: 7 },
      { kind: 'teams-aad', id: 'a', displayName: 'n'.repeat(257) },
    ]) {
      assert.equal(readTurnOrigin({ channelType: 'teams', scope, speaker }, 'de.byte5.channel.teams')?.speaker, undefined);
    }
    const raw = { kind: 'telegram', id: '7', extra: 'x' };
    const speaker = readTurnOrigin({ channelType: 'telegram', scope, speaker: raw }, 'de.byte5.channel.telegram')?.speaker;
    assert.deepEqual(speaker, { kind: 'telegram', id: '7' });
    assert.notEqual(speaker, raw);
  });

  it('a bad principal or chatType is still dropped field by field', () => {
    const origin = readTurnOrigin(
      { channelType: 'teams', scope, principal: 'p', chatType: 'channel', messageId: 'm1' },
      'de.byte5.channel.teams',
    );
    assert.equal(origin?.principal, undefined);
    assert.equal(origin?.chatType, undefined);
    assert.equal(origin?.messageId, 'm1');
  });
});
