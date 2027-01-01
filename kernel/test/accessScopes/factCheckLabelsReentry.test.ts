/**
 * ADR 0424 — a pass of a verified request starts with the scope labels a
 * verification of an earlier pass added (`ToolReplayLedger.verificationLabels`),
 * and the agent runtime keeps each pass's verification context.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { ContentPart, LlmProvider, LlmResponse, LlmStreamEvent } from '@idaria/llm-provider';
// One module graph with the probe: the turn scope is the source package's.
import { NativeToolRegistry } from '../../packages/harness-agent-runtime/src/nativeToolRegistry.js';

import { currentTurnLabels } from '../../packages/harness-agent-runtime/src/discretion/turnLabels.js';
import { ToolReplayLedger } from '../../packages/harness-agent-runtime/src/toolReplayLedger.js';
import { kernelCapabilityGrantId } from '../../packages/harness-agent-runtime/src/kernelCapabilities.js';
import { AgentRuntime } from '../_helpers/kernelBuiltHoldersSrc.js';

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

const PROBE = 'list_triggers';

async function labelsSeenInPass(ledger: ToolReplayLedger | undefined): Promise<{ seen: unknown[]; agentRuntime: AgentRuntime; input: object }> {
  const seen: unknown[] = [];
  const registry = new NativeToolRegistry();
  // A kernel tool (a plugin's tool counts as leaving for an access scope),
  // granted: a kernel tool is held only through its capability (AGT-22).
  registry.register(PROBE, {
    spec: { name: PROBE, description: 'probe', input_schema: { type: 'object', properties: {} } },
    handler: async () => {
      seen.push(...currentTurnLabels().labels);
      return 'ok';
    },
  });
  const agentRuntime = new AgentRuntime({
    provider: scripted([
      response([{ type: 'tool_call', id: 'p1', name: PROBE, input: {} }], true),
      response([{ type: 'text', text: 'Done.' }], false),
    ]),
    model: 'test',
    maxTokens: 256,
    maxToolIterations: 3,
    domainTools: [],
    nativeToolRegistry: registry,
    grantedPluginIds: [kernelCapabilityGrantId('triggers')],
  });
  const input = { userMessage: 'q', sessionScope: 's' };
  const release = ledger ? agentRuntime.bindToolReplayLedger(input, ledger) : undefined;
  try {
    await agentRuntime.runTurn(input);
  } finally {
    release?.();
  }
  return { seen, agentRuntime, input };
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

  void it('the agent runtime keeps the pass\'s verification context, keyed on the caller\'s input', async () => {
    const { agentRuntime, input } = await labelsSeenInPass(undefined);
    const context = agentRuntime.takeVerificationContext(input as never);
    assert.ok(context, 'a context exists for the pass');
    assert.ok(context.discretion, 'with the pass\'s label state');
    assert.equal(context.turn.agentSlug, agentRuntime.agentId);
    assert.equal(typeof context.turn.turnId, 'string');
    assert.equal(agentRuntime.takeVerificationContext(input as never), undefined, 'handed out once');
    assert.equal(agentRuntime.takeVerificationContext({ userMessage: 'other' } as never), undefined);
  });
});
