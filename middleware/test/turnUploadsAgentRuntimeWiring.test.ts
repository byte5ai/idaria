/**
 * ADR-0415 — the wiring through the real agent runtime: a turn the kernel
 * attested for a person in a channel opens its agent turn WITH upload facts,
 * and the stated upload is bound inside that turn (so the binding records
 * sender and turn) — on `chat()` and on `chatStream()`, the channel entry
 * point. Without the attestation, or for an unattended turn, the binding is
 * written without facts.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { ChatStreamEvent, ChatTurnInput } from '@idaria/channel-sdk';
import type { LlmProvider, LlmRequest, LlmResponse, LlmStreamEvent } from '@idaria/llm-provider';
import {
  attestationOf,
  currentAgentTurn,
  NativeToolRegistry,
  type AttachmentReader,
  type UploadTurnFacts,
} from '@idaria/orchestrator';
import { runWithChannelAttestation } from './_helpers/kernelBootHandles.js';
import { AgentRuntime } from './_helpers/kernelBuiltHolders.js';

const capabilities = {
  tools: true,
  vision: false,
  streaming: true,
  promptCaching: true,
  forcedToolChoice: true,
  parallelToolCalls: true,
} as const;

function response(): LlmResponse {
  return {
    content: [{ type: 'text', text: 'ok' }],
    finishReason: 'stop',
    providerFinishReason: 'end_turn',
    model: 'test',
    usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
  };
}

function provider(): LlmProvider {
  return {
    id: 'anthropic',
    capabilities,
    complete: async (_req: LlmRequest) => response(),
    stream: (_req: LlmRequest): AsyncIterable<LlmStreamEvent> => ({
      async *[Symbol.asyncIterator]() {
        yield { type: 'text_delta', text: 'ok' } as LlmStreamEvent;
        yield { type: 'final', response: response() } as LlmStreamEvent;
      },
    }),
    classifyError: () => ({ retryable: false, kind: 'other' as const }),
  } as unknown as LlmProvider;
}

/** A reader that records the kernel's upload facts at the moment of binding. */
function recordingReader(): { reader: AttachmentReader; bound: (UploadTurnFacts | undefined)[] } {
  const bound: (UploadTurnFacts | undefined)[] = [];
  return {
    bound,
    reader: {
      readByStorageKey: async () => ({ bytes: Buffer.from('%PDF-1.7'), contentType: 'application/pdf', fileName: 'beleg.pdf' }),
      readByUrl: async () => undefined,
      bindToCurrentConversation: async () => {
        bound.push(currentAgentTurn()?.identity?.uploadTurn);
      },
    },
  };
}

const TURN = {
  userMessage: 'hier der Beleg',
  sessionScope: 'personal:teams-user-1',
  userId: 'teams-user-1',
  channelIdentity: { channelKind: 'teams', channelUserId: 'teams-user-1' },
  origin: { channelType: 'teams', scope: { kind: 'personal', userId: 'teams-user-1' }, messageId: 'm-1' },
  storedAttachments: [{ fileName: 'beleg.pdf', contentType: 'application/pdf', storageKey: 'teams-attachments/t/c/beleg.pdf' }],
} as unknown as ChatTurnInput;

function agentRuntime(reader: AttachmentReader): AgentRuntime {
  return new AgentRuntime({
    provider: provider(),
    model: 'test',
    maxTokens: 256,
    maxToolIterations: 1,
    domainTools: [],
    nativeToolRegistry: new NativeToolRegistry(),
    attachmentReader: reader,
  } as ConstructorParameters<typeof AgentRuntime>[0]);
}

async function drain(stream: AsyncIterable<ChatStreamEvent>): Promise<void> {
  for await (const _ of stream) {
    // consume
  }
}

describe('ADR-0415 · upload facts through the agent runtime', () => {
  it('chat(): an attested person turn binds its upload with sender and turn', async () => {
    const { reader, bound } = recordingReader();
    await runWithChannelAttestation(attestationOf(TURN), () => agentRuntime(reader).chat(TURN));
    assert.equal(bound.length, 1);
    assert.equal(bound[0]?.senderPrincipal, 'user:teams-user-1');
    assert.equal(bound[0]?.messageId, 'm-1');
  });

  it('chatStream(): the channel entry point does the same', async () => {
    const { reader, bound } = recordingReader();
    await runWithChannelAttestation(attestationOf(TURN), () => drain(agentRuntime(reader).chatStream(TURN)));
    assert.equal(bound.length, 1);
    assert.equal(bound[0]?.senderPrincipal, 'user:teams-user-1');
  });

  it('without the attestation, or unattended, the upload is bound without facts', async () => {
    const { reader, bound } = recordingReader();
    await agentRuntime(reader).chat(TURN);
    await runWithChannelAttestation(attestationOf(TURN), () =>
      agentRuntime(reader).chat({ ...TURN, unattended: true } as ChatTurnInput),
    );
    assert.deepEqual(bound, [undefined, undefined]);
  });
});
