/**
 * ADR 0424 — a pass of a verified request starts with the scope labels a
 * verification of an earlier pass added (`ToolReplayLedger.verificationLabels`),
 * and the orchestrator keeps each pass's verification context.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { ContentPart, LlmProvider, LlmResponse, LlmStreamEvent } from '@idaria/llm-provider';
// One module graph with the probe: the turn scope is the source package's.
import { NativeToolRegistry } from '../../packages/harness-orchestrator/src/nativeToolRegistry.js';
import { Orchestrator } from '../../packages/harness-orchestrator/src/orchestrator.js';

import { currentTurnLabels } from '../../packages/harness-orchestrator/src/discretion/turnLabels.js';
import { ToolReplayLedger } from '../../packages/harness-orchestrator/src/toolReplayLedger.js';

const HR_LABEL = { kind: 'access_scope' as const, plugin: '@idaria/agent-odoo-hr', scope: 'hr.records' };

function scripted(responses: LlmResponse[]): LlmProvider {
  let i = 0;
  return {
    id: 'anthropic',
    capabilities: { tools: true, vision: true, streaming: true, promptCaching: true, forcedToolChoice: true, parallelToolCalls: true },
    complete: async () => responses[Math.min(i++, responses.length - 1)]!,
    stream: (): AsyncIterable<LlmStreamEvent> => {
      throw new Error('stream() not scripted');
    },
    classifyError: () => ({ retryable: false, kind: 'other' as const }),
  } as unknown as LlmProvider;
}

const response = (content: ContentPart[], toolCall: boolean): LlmResponse => ({
  content,
  finishReason: toolCall ? 'tool_calls' : 'stop',
  providerFinishReason: toolCall ? 'tool_use' : 'end_turn',
  model: 'test',
  usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
});

async function labelsSeenInPass(ledger: ToolReplayLedger | undefined): Promise<{ seen: unknown[]; orchestrator: Orchestrator; input: object }> {
  const seen: unknown[] = [];
  const registry = new NativeToolRegistry();
  registry.register('probe_labels', {
    spec: { name: 'probe_labels', description: 'probe', input_schema: { type: 'object', properties: {} } },
    handler: async () => {
      seen.push(...currentTurnLabels().labels);
      return 'ok';
    },
  });
  const orchestrator = new Orchestrator({
    provider: scripted([
      response([{ type: 'tool_call', id: 'p1', name: 'probe_labels', input: {} }], true),
      response([{ type: 'text', text: 'Done.' }], false),
    ]),
    model: 'test',
    maxTokens: 256,
    maxToolIterations: 3,
    domainTools: [],
    nativeToolRegistry: registry,
  });
  const input = { userMessage: 'q', sessionScope: 's' };
  const release = ledger ? orchestrator.bindToolReplayLedger(input, ledger) : undefined;
  try {
    await orchestrator.runTurn(input);
  } finally {
    release?.();
  }
  return { seen, orchestrator, input };
}

void describe('ADR 0424 — verification labels reach the later passes of a request', () => {
  void it('a pass with a ledger that holds a verification label starts with it', async () => {
    const ledger = new ToolReplayLedger();
    ledger.addVerificationLabels({ labels: [HR_LABEL] });
    const { seen } = await labelsSeenInPass(ledger);
    assert.ok(seen.some((label) => JSON.stringify(label) === JSON.stringify(HR_LABEL)), JSON.stringify(seen));
  });

  void it('a pass without one starts without it', async () => {
    const { seen } = await labelsSeenInPass(undefined);
    assert.ok(!seen.some((label) => JSON.stringify(label) === JSON.stringify(HR_LABEL)));
  });

  void it('the orchestrator keeps the pass\'s verification context, keyed on the caller\'s input', async () => {
    const { orchestrator, input } = await labelsSeenInPass(undefined);
    const context = orchestrator.takeVerificationContext(input as never);
    assert.ok(context, 'a context exists for the pass');
    assert.ok(context.discretion, 'with the pass\'s label state');
    assert.equal(context.turn.agentSlug, orchestrator.agentId);
    assert.equal(typeof context.turn.turnId, 'string');
    assert.equal(orchestrator.takeVerificationContext(input as never), undefined, 'handed out once');
    assert.equal(orchestrator.takeVerificationContext({ userMessage: 'other' } as never), undefined);
  });
});
