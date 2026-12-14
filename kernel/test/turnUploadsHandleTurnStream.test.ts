/**
 * #2900 / ADR-0415 — a reply-carried upload on the main channel path: a turn
 * a channel drives through `CoreApi.handleTurnStream` reaches the real agent
 * runtime with the carrying message's id and reply id in its upload facts, so
 * an upload sent in answer to a plugin's message can be bound to it. Before
 * #2897 `readTurnOrigin` dropped both ids at intake.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { ChatStreamEvent } from '@idaria/channel-sdk';
import type { LlmProvider, LlmRequest, LlmResponse, LlmStreamEvent } from '@idaria/llm-provider';
import { currentAgentTurn, NativeToolRegistry, type UploadTurnFacts } from '@idaria/orchestrator';

import { createCoreApi, type CreateCoreApiOptions } from '../src/channels/coreApi.js';
import { AgentRuntime } from './_helpers/kernelBuiltHolders.js';
import { createChannelDispatcher } from './_helpers/kernelBuiltFactories.js';

function response(): LlmResponse {
  return {
    content: [{ type: 'text', text: 'ok' }],
    finishReason: 'stop',
    providerFinishReason: 'end_turn',
    model: 'test',
    usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
  };
}

/** A provider that records the upload facts of the agent turn it is called in. */
function recordingProvider(seen: (UploadTurnFacts | undefined)[]): LlmProvider {
  return {
    id: 'anthropic',
    capabilities: {
      tools: true,
      vision: false,
      streaming: true,
      promptCaching: true,
      forcedToolChoice: true,
      parallelToolCalls: true,
    },
    complete: async (_req: LlmRequest) => {
      seen.push(currentAgentTurn()?.identity?.uploadTurn);
      return response();
    },
    stream: (_req: LlmRequest): AsyncIterable<LlmStreamEvent> => ({
      async *[Symbol.asyncIterator]() {
        seen.push(currentAgentTurn()?.identity?.uploadTurn);
        yield { type: 'text_delta', text: 'ok' } as LlmStreamEvent;
        yield { type: 'final', response: response() } as LlmStreamEvent;
      },
    }),
    classifyError: () => ({ retryable: false, kind: 'other' as const }),
  } as unknown as LlmProvider;
}

describe('#2900 · upload reply binding through CoreApi.handleTurnStream', () => {
  it('the agent turn carries the message id and reply id the channel stated', async () => {
    const seen: (UploadTurnFacts | undefined)[] = [];
    const runtime = new AgentRuntime({
      provider: recordingProvider(seen),
      model: 'test',
      maxTokens: 256,
      maxToolIterations: 1,
      domainTools: [],
      nativeToolRegistry: new NativeToolRegistry(),
    } as ConstructorParameters<typeof AgentRuntime>[0]);
    const dispatcher = createChannelDispatcher({
      getChannelBlock: () => undefined,
      getAgentBundle: () => ({ agent: runtime }),
    });
    const api = createCoreApi({
      dispatcher,
      routes: { register: () => undefined, registerRouter: () => undefined } as unknown as CreateCoreApiOptions['routes'],
      log: () => undefined,
    });
    const events: ChatStreamEvent[] = [];
    for await (const event of api.handleTurnStream({
      channelId: 'de.byte5.channel.teams',
      chatId: 'conv-1',
      userRef: { kind: 'teams-aad', id: 'aad-user-1' },
      text: 'hier der Beleg',
      metadata: {
        origin: {
          channelType: 'teams',
          scope: { kind: 'chat', chatId: 'conv-1' },
          channelChatId: 'conv-1',
          messageId: 'm-2',
          replyToMessageId: 'plugin-card-1',
        },
      },
    })) {
      events.push(event);
    }
    assert.ok(seen.length > 0, `the model ran (events: ${JSON.stringify(events.map((e) => e.type))})`);
    const facts = seen[0];
    assert.equal(facts?.messageId, 'm-2');
    assert.equal(facts?.replyToMessageId, 'plugin-card-1');
    assert.equal(facts?.channelChatId, 'conv-1');
    assert.equal(facts?.senderPrincipal, 'user:aad-user-1');
  });
});
