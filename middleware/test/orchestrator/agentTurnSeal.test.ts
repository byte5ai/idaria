/**
 * ADR-0393 — a turn an orchestrator runs carries the kernel's proof of whose
 * turn it is, for exactly as long as the turn lasts. `ctx.tools.invoke`
 * decides by that proof, not by the `agentSlug` field of the turn scope.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { ChatStreamEvent } from '@idaria/channel-sdk';
import type { LlmProvider, LlmResponse, LlmStreamEvent } from '@idaria/llm-provider';
import {
  NativeToolRegistry,
  Orchestrator,
  currentAgentTurn,
  turnContext,
  type TurnContextValue,
} from '@idaria/orchestrator';

const usage = { inputTokens: 50, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0 } as const;

function toolCall(name: string): LlmResponse {
  return {
    content: [{ type: 'tool_call', id: 'use-1', name, input: {} }],
    finishReason: 'tool_calls',
    providerFinishReason: 'tool_use',
    model: 'test',
    usage,
  } as unknown as LlmResponse;
}

function text(value: string): LlmResponse {
  return {
    content: [{ type: 'text', text: value }],
    finishReason: 'stop',
    providerFinishReason: 'end_turn',
    model: 'test',
    usage,
  } as unknown as LlmResponse;
}

function scriptedProvider(responses: readonly LlmResponse[]): LlmProvider {
  let idx = 0;
  const next = (): LlmResponse => {
    const response = responses[idx];
    idx += 1;
    if (!response) throw new Error('scriptedProvider: no response left');
    return response;
  };
  return {
    id: 'anthropic',
    capabilities: {
      tools: true,
      vision: true,
      streaming: true,
      promptCaching: true,
      forcedToolChoice: true,
      parallelToolCalls: true,
    },
    complete: () => Promise.resolve(next()),
    stream: (): AsyncIterable<LlmStreamEvent> => {
      const response = next();
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: 'final', response } as LlmStreamEvent;
        },
      };
    },
    classifyError: () => ({ retryable: false, kind: 'other' as const }),
  } as unknown as LlmProvider;
}

interface Probe {
  /** The grant check the tool handler found for its turn. */
  grants: unknown;
  /** The turn scope the handler ran in, kept past the turn. */
  scope: TurnContextValue | undefined;
}

function setup(): { orchestrator: Orchestrator; probe: Probe } {
  const probe: Probe = { grants: undefined, scope: undefined };
  const registry = new NativeToolRegistry();
  registry.register('probe_tool', {
    spec: {
      name: 'probe_tool',
      description: 'probe',
      input_schema: { type: 'object' as const, properties: {}, required: [] },
    } as never,
    handler: async () => {
      probe.grants = currentAgentTurn()?.grants;
      probe.scope = turnContext.current();
      return 'probed';
    },
  });
  const orchestrator = new Orchestrator({
    provider: scriptedProvider([toolCall('probe_tool'), text('done')]),
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 5,
    domainTools: [],
    nativeToolRegistry: registry,
  });
  return { orchestrator, probe };
}

/** An orchestrator whose one tool runs `onTool` inside the turn. */
function orchestratorWithTool(toolName: string, onTool: () => Promise<void>): Orchestrator {
  const registry = new NativeToolRegistry();
  registry.register(toolName, {
    spec: {
      name: toolName,
      description: toolName,
      input_schema: { type: 'object' as const, properties: {}, required: [] },
    } as never,
    handler: async () => {
      await onTool();
      return 'ok';
    },
  });
  return new Orchestrator({
    provider: scriptedProvider([toolCall(toolName), text('done')]),
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 5,
    domainTools: [],
    nativeToolRegistry: registry,
  });
}

function assertSealedForTheTurnOnly(orchestrator: Orchestrator, probe: Probe): void {
  assert.equal(probe.grants, orchestrator, "the handler's turn is this orchestrator's");
  const kept = probe.scope;
  assert.ok(kept?.agentTurn, 'the turn scope carried a seal');
  assert.equal(
    turnContext.runScoped({ ...kept }, () => currentAgentTurn()),
    undefined,
    'a kept copy of the scope proves nothing after the turn',
  );
}

describe('an orchestrator seals the turns it runs', () => {
  it('chat()', async () => {
    const { orchestrator, probe } = setup();
    await orchestrator.chat({ userMessage: 'go' });
    assertSealedForTheTurnOnly(orchestrator, probe);
  });

  it('chatStream()', async () => {
    const { orchestrator, probe } = setup();
    const events: ChatStreamEvent[] = [];
    for await (const event of orchestrator.chatStream({ userMessage: 'go' })) events.push(event);
    assert.ok(events.some((e) => e.type === 'done'));
    assertSealedForTheTurnOnly(orchestrator, probe);
  });

  it("a turn that runs inside another agent's turn is its own agent's (a consultation)", async () => {
    const seen: { inner?: unknown; outerBefore?: unknown; outerAfter?: unknown } = {};
    const colleague = orchestratorWithTool('colleague_tool', async () => {
      seen.inner = currentAgentTurn()?.grants;
    });
    const asker = orchestratorWithTool('ask_colleague', async () => {
      seen.outerBefore = currentAgentTurn()?.grants;
      await colleague.chat({ userMessage: 'help' });
      seen.outerAfter = currentAgentTurn()?.grants;
    });
    await asker.chat({ userMessage: 'go' });
    assert.equal(seen.outerBefore, asker);
    assert.equal(seen.inner, colleague, "the colleague's tool calls are judged by the colleague's grants");
    assert.equal(seen.outerAfter, asker, "the colleague's turn ending does not end the asker's");
  });

  it('a scope that only names an agent is no agent turn', () => {
    const forged = turnContext.runScoped(
      { turnId: 'x', turnDate: '2026-12-07', agentSlug: 'anyone' },
      () => currentAgentTurn(),
    );
    assert.equal(forged, undefined);
    assert.equal(currentAgentTurn(), undefined);
  });
});
