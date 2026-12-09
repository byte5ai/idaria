// ADR-0433 — with `upload_ingest: off` the model request of the turn carries
// no image block, no file name, no key and no link of an upload: the
// placeholder and the kernel's instruction instead.

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { attachmentsInfoBlock, type ChatTurnInput } from '@idaria/channel-sdk';
import type { LlmProvider, LlmRequest, LlmResponse, LlmStreamEvent } from '@idaria/llm-provider';
import {
  NativeToolRegistry,
  UPLOADS_WITHHELD_INSTRUCTION,
} from '@idaria/orchestrator';
import { Orchestrator, wrapChatAgentWithUploadIngest } from '../_helpers/kernelBuiltHolders.js';

function response(text: string): LlmResponse {
  return {
    content: [{ type: 'text', text }],
    finishReason: 'stop',
    providerFinishReason: 'end_turn',
    model: 'test',
    usage: { inputTokens: 10, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
  } as unknown as LlmResponse;
}

function recordingProvider(seen: LlmRequest[]): LlmProvider {
  return {
    id: 'anthropic',
    capabilities: { tools: true, vision: true, streaming: true, promptCaching: true, forcedToolChoice: true, parallelToolCalls: true },
    complete: async (req: LlmRequest) => {
      seen.push(req);
      return response('ok');
    },
    stream: (req: LlmRequest) => {
      seen.push(req);
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: 'text_delta', text: 'ok' } as LlmStreamEvent;
          yield { type: 'final', response: response('ok') } as LlmStreamEvent;
        },
      };
    },
    classifyError: () => ({ retryable: false, kind: 'other' as const }),
  } as unknown as LlmProvider;
}

const STORED = [{ fileName: 'Beleg Hotel Berlin.pdf', contentType: 'application/pdf', storageKey: 'teams/k1', signedUrl: 'https://store.example/k1?sig=1' }];
const INPUT: ChatTurnInput = {
  userMessage: `hier der Beleg${attachmentsInfoBlock(STORED)}`,
  sessionScope: 'sess-0433',
  userId: 'u1',
  storedAttachments: STORED,
  attachments: [{ kind: 'image', url: 'https://cdn.example/foto.png', mediaType: 'image/png', bytesBase64: 'iVBORw0KGgo=', name: 'foto.png' }],
};

describe('ADR-0433 · the model request of a turn with ingest off', () => {
  it('carries the placeholder and the instruction, and nothing of the files (call and stream)', async () => {
    const seen: LlmRequest[] = [];
    const orchestrator = new Orchestrator({
      provider: recordingProvider(seen),
      model: 'agent-model',
      maxTokens: 256,
      maxToolIterations: 1,
      domainTools: [],
      nativeToolRegistry: new NativeToolRegistry(),
      assistantIdentity: 'You are a test agent.',
      identityName: 'Test',
    });
    const agent = wrapChatAgentWithUploadIngest(orchestrator, () => Promise.resolve('off'));
    await agent.chat(INPUT);
    for await (const _ of agent.chatStream(INPUT)) {
      // consume
    }
    assert.ok(seen.length >= 2);
    for (const req of seen) {
      const wire = JSON.stringify(req);
      for (const secret of ['Hotel', 'teams/k1', 'store.example', 'foto.png', 'iVBORw0KGgo', 'attachments-info', '"type":"image"']) {
        assert.ok(!wire.includes(secret), `the request carries ${secret}`);
      }
      assert.ok(wire.includes('[file received: #1, application/pdf, size unknown]'));
      assert.ok(wire.includes('[file received: #2, image/png, size unknown]'));
      assert.ok(wire.includes(JSON.stringify(UPLOADS_WITHHELD_INSTRUCTION).slice(1, 60)), 'the instruction');
    }
  });
});
