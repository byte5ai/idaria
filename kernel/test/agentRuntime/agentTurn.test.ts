/**
 * ADR-0393 — the kernel knows whose turn a call runs in, for exactly as long
 * as the turn lasts, and keeps that outside the turn scope plugins can read.
 * `ctx.tools.invoke` decides by it, not by the scope's `agentSlug` field.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { AsyncLocalStorage } from 'node:async_hooks';

import type { ChatStreamEvent } from '@idaria/channel-sdk';
import type { LlmProvider, LlmResponse, LlmStreamEvent } from '@idaria/llm-provider';
import {
  NativeToolRegistry,
  currentAgentTurn,
  currentAgentTurnKey,
  kernelTurnRecord,
  outsideAgentTurn,
  turnContext,
  type TurnContextValue,
} from '@idaria/orchestrator';
import { openAgentTurn } from '../_helpers/kernelBootHandles.js';
import { AgentRuntime } from '../_helpers/kernelBuiltHolders.js';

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
  /** Reads the agent turn from the handler's own async context, whenever called. */
  fromTheHandler: (() => unknown) | undefined;
}

function setup(): { agentRuntime: AgentRuntime; probe: Probe } {
  const probe: Probe = { grants: undefined, scope: undefined, fromTheHandler: undefined };
  const registry = new NativeToolRegistry();
  registry.register('probe_tool', {
    agentId: '@test/tools',
    spec: {
      name: 'probe_tool',
      description: 'probe',
      input_schema: { type: 'object' as const, properties: {}, required: [] },
    } as never,
    handler: async () => {
      probe.grants = currentAgentTurn()?.grants;
      probe.scope = turnContext.current();
      probe.fromTheHandler = AsyncLocalStorage.bind(() => currentAgentTurn()?.grants);
      return 'probed';
    },
  });
  const agentRuntime = new AgentRuntime({
    provider: scriptedProvider([toolCall('probe_tool'), text('done')]),
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 5,
    domainTools: [],
    nativeToolRegistry: registry,
  });
  return { agentRuntime, probe };
}

/** An agent runtime whose one tool runs `onTool` inside the turn. */
function agentRuntimeWithTool(toolName: string, onTool: () => Promise<void>): AgentRuntime {
  const registry = new NativeToolRegistry();
  registry.register(toolName, {
    agentId: '@test/tools',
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
  return new AgentRuntime({
    provider: scriptedProvider([toolCall(toolName), text('done')]),
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 5,
    domainTools: [],
    nativeToolRegistry: registry,
  });
}

function assertAgentTurnForTheTurnOnly(agentRuntime: AgentRuntime, probe: Probe): void {
  assert.equal(probe.grants, agentRuntime, "the handler's turn is this agent runtime's");
  const kept = probe.scope;
  assert.ok(kept, 'the handler ran in a turn scope');
  // Nothing in the scope a plugin can read says whose turn it is.
  assert.equal(
    Object.values(kept).some((value) => value === agentRuntime),
    false,
    'the turn scope does not carry the grant check',
  );
  assert.equal(
    turnContext.runScoped({ ...kept }, () => currentAgentTurn()),
    undefined,
    'a kept copy of the scope is no agent turn',
  );
  assert.equal(
    probe.fromTheHandler?.(),
    undefined,
    "what the turn left running is not the agent's once the turn ended",
  );
}

describe('an agent runtime opens the agent turn for the turns it runs', () => {
  it('chat()', async () => {
    const { agentRuntime, probe } = setup();
    await agentRuntime.chat({ userMessage: 'go' });
    assertAgentTurnForTheTurnOnly(agentRuntime, probe);
  });

  it('chatStream()', async () => {
    const { agentRuntime, probe } = setup();
    const events: ChatStreamEvent[] = [];
    for await (const event of agentRuntime.chatStream({ userMessage: 'go' })) events.push(event);
    assert.ok(events.some((e) => e.type === 'done'));
    assertAgentTurnForTheTurnOnly(agentRuntime, probe);
  });

  it("a turn that runs inside another agent's turn is its own agent's (a consultation)", async () => {
    const seen: { inner?: unknown; outerBefore?: unknown; outerAfter?: unknown } = {};
    const colleague = agentRuntimeWithTool('colleague_tool', async () => {
      seen.inner = currentAgentTurn()?.grants;
    });
    const asker = agentRuntimeWithTool('ask_colleague', async () => {
      seen.outerBefore = currentAgentTurn()?.grants;
      await colleague.chat({ userMessage: 'help' });
      seen.outerAfter = currentAgentTurn()?.grants;
    });
    await asker.chat({ userMessage: 'go' });
    assert.equal(seen.outerBefore, asker);
    assert.equal(seen.inner, colleague, "the colleague's tool calls are judged by the colleague's grants");
    assert.equal(seen.outerAfter, asker, "the colleague's turn ending does not end the asker's");
  });

  it('chatStream() that its consumer leaves early', async () => {
    const { agentRuntime, probe } = setup();
    for await (const event of agentRuntime.chatStream({ userMessage: 'go' })) {
      // Leave as soon as the tool ran: the consumer's `break` closes the stream.
      if (event.type === 'tool_result') break;
    }
    assert.equal(probe.grants, agentRuntime);
    assert.equal(probe.fromTheHandler?.(), undefined, 'closing the stream ended the agent turn');
  });

  it('a build without a grant set holds every plugin, as it grants every tool', () => {
    const { agentRuntime } = setup();
    assert.equal(agentRuntime.holdsPlugin('@acme/anything'), true);
  });

  it('kernel code can step outside the agent turn it runs in', () => {
    const { agentRuntime } = setup();
    const agentTurn = openAgentTurn(agentRuntime);
    const seen = agentTurn.run(() => ({
      inside: currentAgentTurn()?.grants,
      outside: outsideAgentTurn(() => currentAgentTurn()),
      sameKeyOutside: outsideAgentTurn(() => currentAgentTurnKey()) === currentAgentTurnKey(),
    }));
    agentTurn.end();
    assert.equal(seen.inside, agentRuntime);
    assert.equal(seen.outside, undefined);
    assert.equal(seen.sameKeyOutside, false);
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

describe('#2578 / ADR-0427 · the agent turn carries its id and tool call context', () => {
  const input = {
    userMessage: 'go',
    sessionScope: 'conv-scope',
    origin: {
      channelType: 'teams',
      scope: { kind: 'chat', chatId: 'conv-1' },
      chatType: 'group',
      speaker: { kind: 'teams-aad', id: 'Anna' },
    },
  } as never;

  it('chat(): a tool reads the turn id the scope carries from the kernel record, also under a foreign scope', async () => {
    const seen: { record?: ReturnType<typeof kernelTurnRecord>; scopeTurnId?: string; forged?: string } = {};
    const agentRuntime = agentRuntimeWithTool('probe_tool', async () => {
      seen.record = kernelTurnRecord();
      seen.scopeTurnId = turnContext.current()?.turnId;
      seen.forged = await turnContext.run(
        { turnId: 't-forged', turnDate: '2026-12-08' } as TurnContextValue,
        async () => kernelTurnRecord()?.turnId,
      );
    });
    await agentRuntime.chat(input);
    assert.ok(seen.record?.turnId, 'the record names the turn');
    assert.equal(seen.record?.turnId, seen.scopeTurnId);
    assert.equal(seen.forged, seen.record?.turnId);
    assert.equal(seen.record?.toolCall?.channelType, 'teams');
    assert.equal(seen.record?.toolCall?.callerPrincipalId, 'user:anna');
    assert.ok(Object.isFrozen(seen.record) && Object.isFrozen(seen.record?.toolCall));
    assert.equal(kernelTurnRecord(), undefined, 'nothing after the turn');
  });

  it('chatStream(): the same, and two turns have two ids', async () => {
    const ids: (string | undefined)[] = [];
    for (let i = 0; i < 2; i += 1) {
      const agentRuntime = agentRuntimeWithTool('probe_tool', async () => {
        ids.push(kernelTurnRecord()?.turnId);
        assert.equal(kernelTurnRecord()?.turnId, turnContext.current()?.turnId);
      });
      for await (const _event of agentRuntime.chatStream(input)) {
        // drain
      }
    }
    assert.equal(ids.length, 2);
    assert.ok(ids[0] && ids[1] && ids[0] !== ids[1]);
  });
});
