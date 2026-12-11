// ADR-0423 — every turn entry of the agent runtime runs outside the Conductor
// action scope: `runTurn` (the fact check and routines call it directly),
// `chat` and `chatStream`. A turn a plugin starts from inside its action step
// therefore reaches no `conductor_only` handler.

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { ChatTurnInput } from '@idaria/channel-sdk';
import type { LlmProvider, LlmResponse, LlmStreamEvent } from '@idaria/llm-provider';
import { NativeToolRegistry, currentConductorAction } from '@idaria/orchestrator';

import { conductorActions } from '../_helpers/conductorActions.js';
import { AgentRuntime } from '../_helpers/kernelBuiltHolders.js';

const runInConductorAction = conductorActions.run;

function response(text: string): LlmResponse {
  return {
    content: [{ type: 'text', text }],
    finishReason: 'stop',
    providerFinishReason: 'end_turn',
    model: 'test',
    usage: { inputTokens: 10, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
  } as unknown as LlmResponse;
}

function recordingProvider(seen: unknown[]): LlmProvider {
  return {
    id: 'anthropic',
    capabilities: { tools: true, vision: true, streaming: true, promptCaching: true, forcedToolChoice: true, parallelToolCalls: true },
    complete: async () => {
      seen.push(currentConductorAction());
      return response('ok');
    },
    stream: () => {
      seen.push(currentConductorAction());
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

const INPUT: ChatTurnInput = { userMessage: 'Hallo', sessionScope: 'sess-0423', userId: 'u1' };
const STEP = { runId: 'run-1', stepId: 'send', actionId: 'pleo_receipts_send_reminders', declaringPluginId: '@byte5/pleo' };

describe('ADR-0423 · agent runtime turn entries clear the action scope', () => {
  it('runTurn, chat and chatStream run their model calls outside the step', async () => {
    const seen: unknown[] = [];
    const o = new AgentRuntime({
      provider: recordingProvider(seen),
      model: 'agent-model',
      maxTokens: 256,
      maxToolIterations: 1,
      domainTools: [],
      nativeToolRegistry: new NativeToolRegistry(),
      assistantIdentity: 'You are a test agent.',
      identityName: 'Test',
    });
    await runInConductorAction(STEP, async () => {
      assert.equal(currentConductorAction()?.actionId, STEP.actionId);
      await o.runTurn(INPUT);
      await o.chat(INPUT);
      for await (const _ of o.chatStream(INPUT)) {
        // consume
      }
    });
    assert.ok(seen.length >= 3, 'every entry reached the model');
    assert.ok(seen.every((scope) => scope === undefined), 'no model call ran inside the action step');
  });
});
