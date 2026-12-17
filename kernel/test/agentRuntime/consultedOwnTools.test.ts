/**
 * AGT-186 — a non-native tool that is not a registered domain tool is the
 * agent's own work. The Privacy Shield's `v4_*` tools come from the turn's
 * privacy handle, not from the domain-tool registry: a call to one opens no
 * run-trace invocation, so it is never listed in `agentsConsulted` and the run
 * graph shows it as a plain tool call, not as a helper row. Checked on both
 * the non-streaming (`runTurn`) and the streaming (`chatStream`) path.
 * Imported from SOURCE so a change in `src/` is never tested against stale
 * build output.
 */
import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type { LlmProvider, LlmResponse, LlmStreamEvent } from '@idaria/llm-provider';
import type { ChatStreamEvent } from '../../packages/harness-channel-sdk/src/chatAgent.js';
import { deriveAgentsConsulted } from '../../packages/harness-channel-sdk/src/toSemanticAnswer.js';
import { NativeToolRegistry } from '../../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import type { DomainTool } from '../../packages/harness-agent-runtime/src/tools/domainQueryTool.js';
import { AgentRuntime } from '../_helpers/kernelBuiltHoldersSrc.js';

const capabilities = {
  tools: true,
  vision: true,
  streaming: true,
  promptCaching: true,
  forcedToolChoice: true,
  parallelToolCalls: true,
} as const;

const usage = { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 };

const TOOL = 'v4_render_answer';

function response(step: 'tool' | 'text', tool: string): LlmResponse {
  return (
    step === 'tool'
      ? {
          content: [{ type: 'tool_call', id: 'use-1', name: tool, input: {} }],
          finishReason: 'tool_calls',
          providerFinishReason: 'tool_use',
          model: 'test',
          usage,
        }
      : {
          content: [{ type: 'text', text: 'Here is the table.' }],
          finishReason: 'stop',
          providerFinishReason: 'end_turn',
          model: 'test',
          usage,
        }
  ) as unknown as LlmResponse;
}

function provider(tool: string): LlmProvider {
  let calls = 0;
  const next = (): 'tool' | 'text' => (calls++ === 0 ? 'tool' : 'text');
  return {
    id: 'anthropic',
    capabilities,
    complete: async (): Promise<LlmResponse> => response(next(), tool),
    stream: (): AsyncIterable<LlmStreamEvent> => {
      const step = next();
      return {
        async *[Symbol.asyncIterator]() {
          if (step === 'text') yield { type: 'text_delta', text: 'Here is the table.' } as LlmStreamEvent;
          yield { type: 'final', response: response(step, tool) } as LlmStreamEvent;
        },
      };
    },
    classifyError: () => ({ retryable: false, kind: 'other' as const }),
  } as unknown as LlmProvider;
}

const DOMAIN_TOOL = 'ask_sales';

const salesTool = {
  name: DOMAIN_TOOL,
  spec: {
    name: DOMAIN_TOOL,
    description: 'Ask the sales agent (test domain tool)',
    input_schema: { type: 'object', properties: {} },
  },
  domain: 'sales',
  agentId: 'sales',
  handle: () => Promise.resolve('No open deals.'),
} as unknown as DomainTool;

function build(tool = TOOL, domainTools: DomainTool[] = []): AgentRuntime {
  return new AgentRuntime({
    provider: provider(tool),
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 5,
    domainTools,
    nativeToolRegistry: new NativeToolRegistry(),
  });
}

describe('a tool outside the domain-tool registry is never a consulted agent', () => {
  it('runTurn: no invocation, a flat tool call, no agentsConsulted', async () => {
    const turn = await build().runTurn({ userMessage: 'Show me the table.', sessionScope: 'own-tools-sync' });
    assert.ok(turn.runTrace, 'the turn carries a run trace');
    assert.deepEqual(turn.runTrace.agentInvocations, []);
    assert.ok(
      turn.runTrace.agentToolCalls.some((c) => c.toolName === TOOL),
      'the call is recorded as the agent’s own tool call',
    );
    assert.equal(deriveAgentsConsulted(turn.runTrace), undefined);
  });

  it('chatStream: no invocation, a flat tool call, no agentsConsulted', async () => {
    let done: Extract<ChatStreamEvent, { type: 'done' }> | undefined;
    for await (const ev of build().chatStream({
      userMessage: 'Show me the table.',
      sessionScope: 'own-tools-stream',
    })) {
      if (ev.type === 'done') done = ev;
    }
    assert.ok(done, 'the turn must finish');
    assert.equal(done.agentsConsulted, undefined);
    assert.deepEqual(done.runTrace?.agentInvocations, []);
    assert.ok(
      done.runTrace?.agentToolCalls.some((c) => c.toolName === TOOL),
      'the call is recorded as the agent’s own tool call',
    );
  });

  it('a registered domain tool still opens an invocation', async () => {
    let done: Extract<ChatStreamEvent, { type: 'done' }> | undefined;
    for await (const ev of build(DOMAIN_TOOL, [salesTool]).chatStream({
      userMessage: 'Any open deals?',
      sessionScope: 'own-tools-domain',
    })) {
      if (ev.type === 'done') done = ev;
    }
    assert.ok(done, 'the turn must finish');
    assert.deepEqual(
      done.runTrace?.agentInvocations.map((i) => i.agentName),
      [DOMAIN_TOOL],
    );
  });
});
