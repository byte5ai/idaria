import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type {
  LlmProvider,
  LlmRequest,
  LlmResponse,
  LlmStreamEvent,
} from '@idaria/llm-provider';
import type { ChatStreamEvent } from '@idaria/channel-sdk';
import { PerTurnBuffer } from '@idaria/diagrams';
import type { NativeToolCallContext } from '@idaria/plugin-api';
import { NativeToolRegistry } from '@idaria/orchestrator';
import { AgentRuntime } from '../_helpers/kernelBuiltHolders.js';

/** A scripted stream: the ordered neutral `LlmStreamEvent`s the fake provider
 *  yields for one `stream()` call. The terminal `final` event carries the full
 *  `LlmResponse` (no `finalMessage()` on the neutral contract). */
interface ScriptedStream {
  events: LlmStreamEvent[];
}

const providerCapabilities = {
  tools: true,
  vision: true,
  streaming: true,
  promptCaching: true,
  forcedToolChoice: true,
  parallelToolCalls: true,
} as const;

function fakeStreamProvider(streams: ScriptedStream[]): LlmProvider {
  let idx = 0;
  const provider = {
    id: 'anthropic',
    capabilities: providerCapabilities,
    // The buffered loop reads the same script: the response of the next
    // stream's terminal `final` event.
    complete: async (): Promise<LlmResponse> => {
      const final = streams[idx]?.events.find((ev) => ev.type === 'final');
      if (final?.type !== 'final') {
        throw new Error(`fakeStreamProvider: no scripted response for call ${String(idx + 1)}`);
      }
      idx += 1;
      return final.response;
    },
    stream: (_req: LlmRequest): AsyncIterable<LlmStreamEvent> => {
      if (idx >= streams.length) {
        throw new Error(
          `fakeStreamProvider: no scripted stream for call ${String(idx + 1)}`,
        );
      }
      const fake = streams[idx]!;
      idx += 1;
      return {
        async *[Symbol.asyncIterator]() {
          for (const ev of fake.events) yield ev;
        },
      };
    },
    classifyError: () => ({ retryable: false, kind: 'other' as const }),
  };
  return provider as unknown as LlmProvider;
}

function streamWithTools(
  toolUses: Array<{ id: string; name: string; input: unknown }>,
): ScriptedStream {
  const events: LlmStreamEvent[] = [];
  toolUses.forEach((u) => {
    events.push(
      { type: 'tool_use_start' },
      { type: 'tool_input_delta', text: JSON.stringify(u.input) },
    );
  });
  // The terminal `final` carries EVERY tool_call (with real inputs) so the
  // agent runtime sees all tool_use blocks in the response and dispatches them
  // in parallel — matching the old `finalMessage.content`.
  events.push({
    type: 'final',
    response: {
      content: toolUses.map((u) => ({
        type: 'tool_call',
        id: u.id,
        name: u.name,
        input: u.input,
      })),
      finishReason: 'tool_calls',
      providerFinishReason: 'tool_use',
      model: 'test',
      usage: {
        inputTokens: 50,
        outputTokens: 4,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    },
  });
  return { events };
}

const finalTextStream: ScriptedStream = {
  events: [
    { type: 'text_delta', text: 'done' },
    {
      type: 'final',
      response: {
        content: [{ type: 'text', text: 'done' }],
        finishReason: 'stop',
        providerFinishReason: 'end_turn',
        model: 'test',
        usage: {
          inputTokens: 100,
          outputTokens: 1,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
      },
    },
  ],
};

function buildAgentRuntime(
  provider: LlmProvider,
  registry: NativeToolRegistry,
): AgentRuntime {
  return new AgentRuntime({
    provider,
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 5,
    domainTools: [],
    nativeToolRegistry: registry,
  });
}

const minimalSpec = (name: string): Record<string, unknown> => ({
  name,
  description: `${name} for testing`,
  input_schema: { type: 'object' as const, properties: {}, required: [] },
});

describe('Agent runtime parallel tool dispatch', () => {
  it('emits all tool_use blocks before any tool_result, then tool_result in completion order', async () => {
    const registry = new NativeToolRegistry();
    const startTimes: Record<string, number> = {};
    const endTimes: Record<string, number> = {};
    const makeHandler = (name: string, latencyMs: number) =>
      async (_input: unknown): Promise<string> => {
        startTimes[name] = Date.now();
        await new Promise((r) => setTimeout(r, latencyMs));
        endTimes[name] = Date.now();
        return `${name}-output`;
      };
    registry.register('slow_tool', {
      agentId: '@test/tools',
      handler: makeHandler('slow_tool', 200),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      spec: minimalSpec('slow_tool') as any,
    });
    registry.register('fast_tool', {
      agentId: '@test/tools',
      handler: makeHandler('fast_tool', 50),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      spec: minimalSpec('fast_tool') as any,
    });

    const stream0 = streamWithTools([
      { id: 'use-slow', name: 'slow_tool', input: {} },
      { id: 'use-fast', name: 'fast_tool', input: {} },
    ]);
    const provider = fakeStreamProvider([stream0, finalTextStream]);
    const agentRuntime = buildAgentRuntime(provider, registry);

    const events: ChatStreamEvent[] = [];
    for await (const ev of agentRuntime.chatStream({ userMessage: 'go' })) {
      events.push(ev);
    }

    // Slice the iteration-0 batch (between iteration_start[0] and iteration_start[1]).
    const iter0End = events.findIndex(
      (e, i) => i > 0 && e.type === 'iteration_start',
    );
    const batch = iter0End === -1 ? events : events.slice(0, iter0End);

    const toolUses = batch.filter((e) => e.type === 'tool_use');
    const toolResults = batch.filter((e) => e.type === 'tool_result');

    // Both tool_use blocks must precede any tool_result (parallel-dispatch
    // contract: pills appear immediately, results stream as tools finish).
    assert.equal(toolUses.length, 2, 'both tool_use blocks should be yielded');
    assert.equal(toolResults.length, 2, 'both tool_results should be yielded');
    const lastToolUseIdx = batch.findLastIndex((e) => e.type === 'tool_use');
    const firstResultIdx = batch.findIndex((e) => e.type === 'tool_result');
    assert.ok(
      lastToolUseIdx < firstResultIdx,
      `all tool_use must come before any tool_result, got lastUse=${String(lastToolUseIdx)} firstResult=${String(firstResultIdx)}`,
    );

    // Completion-order: fast_tool finishes first, even though slow_tool was
    // emitted first by the model.
    assert.equal(
      toolResults[0]?.type === 'tool_result' ? toolResults[0].id : '',
      'use-fast',
    );
    assert.equal(
      toolResults[1]?.type === 'tool_result' ? toolResults[1].id : '',
      'use-slow',
    );

    // Parallel-dispatch evidence: slow_tool started before fast_tool ended.
    // Sequential dispatch would have slow_tool start AFTER fast_tool's end.
    assert.ok(
      startTimes.slow_tool !== undefined && endTimes.fast_tool !== undefined,
      'both tools must have run',
    );
    assert.ok(
      startTimes.slow_tool! < endTimes.fast_tool!,
      `slow_tool dispatch must overlap fast_tool dispatch; got slow_start=${String(startTimes.slow_tool)} fast_end=${String(endTimes.fast_tool)}`,
    );
  });

  it('delivers the diagrams of one round in call order, not in the order they were finished', async () => {
    const registry = new NativeToolRegistry();
    const renders = new PerTurnBuffer<string>();
    const finished: string[] = [];
    registry.register('draw', {
      agentId: '@test/tools',
      handler: async (input: unknown, call?: NativeToolCallContext): Promise<string> => {
        const { title, ms } = input as { title: string; ms: number };
        await new Promise((r) => setTimeout(r, ms));
        finished.push(title);
        renders.push(undefined, title, call?.callSequence);
        return `${title} drawn`;
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      spec: minimalSpec('draw') as any,
      attachmentSink: () =>
        renders.drain(undefined)?.map((title) => ({
          kind: 'diagram',
          payload: { url: `https://x/${title}.png`, altText: title, diagramKind: 'mermaid', cacheHit: false },
        })),
    });

    const stream0 = streamWithTools([
      { id: 'use-bar', name: 'draw', input: { title: 'bar-chart', ms: 120 } },
      { id: 'use-flow', name: 'draw', input: { title: 'flow-chart', ms: 10 } },
    ]);
    const agentRuntime = buildAgentRuntime(fakeStreamProvider([stream0, finalTextStream]), registry);

    let done: Extract<ChatStreamEvent, { type: 'done' }> | undefined;
    for await (const ev of agentRuntime.chatStream({ userMessage: 'go' })) {
      if (ev.type === 'done') done = ev;
    }

    assert.deepEqual(finished, ['flow-chart', 'bar-chart'], 'the second call finished first');
    assert.deepEqual(
      done?.attachments?.map((a) => a.altText),
      ['bar-chart', 'flow-chart'],
    );
  });

  /** A `draw` tool whose renders are collected per turn and handed out by its sink. */
  function registryWithDrawTool(finished: string[]): {
    registry: NativeToolRegistry;
    draw: (input: unknown, call?: NativeToolCallContext) => Promise<string>;
  } {
    const registry = new NativeToolRegistry();
    const renders = new PerTurnBuffer<string>();
    const draw = async (input: unknown, call?: NativeToolCallContext): Promise<string> => {
      const { title, ms } = input as { title: string; ms: number };
      await new Promise((r) => setTimeout(r, ms));
      finished.push(title);
      renders.push(undefined, title, call?.callSequence);
      return `${title} drawn`;
    };
    registry.register('draw', {
      agentId: '@test/tools',
      handler: draw,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      spec: minimalSpec('draw') as any,
      attachmentSink: () =>
        renders.drain(undefined)?.map((title) => ({
          kind: 'diagram',
          payload: { url: `https://x/${title}.png`, altText: title, diagramKind: 'mermaid', cacheHit: false },
        })),
    });
    return { registry, draw };
  }

  it('buffered loop: delivers the diagrams of one round in call order', async () => {
    const finished: string[] = [];
    const { registry } = registryWithDrawTool(finished);
    const round = streamWithTools([
      { id: 'use-bar', name: 'draw', input: { title: 'bar-chart', ms: 120 } },
      { id: 'use-flow', name: 'draw', input: { title: 'flow-chart', ms: 10 } },
    ]);
    const agentRuntime = buildAgentRuntime(fakeStreamProvider([round, finalTextStream]), registry);

    const answer = await agentRuntime.chat({ userMessage: 'go' });

    assert.deepEqual(finished, ['flow-chart', 'bar-chart'], 'the second call finished first');
    assert.deepEqual(
      answer.attachments?.map((a) => a.altText),
      ['bar-chart', 'flow-chart'],
    );
  });

  // A helper agent's tool handler is started without a call context, so its
  // output carries no number. It arrived in an earlier round and stays first.
  for (const loop of ['chatStream', 'chat'] as const) {
    it(`${loop}: an unnumbered output of an earlier round stays before a numbered one of a later round`, async () => {
      const finished: string[] = [];
      const { registry, draw } = registryWithDrawTool(finished);
      registry.register('delegate', {
        agentId: '@test/tools',
        handler: async (input: unknown): Promise<string> => `helper: ${await draw(input)}`,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        spec: minimalSpec('delegate') as any,
      });
      const provider = fakeStreamProvider([
        streamWithTools([{ id: 'use-helper', name: 'delegate', input: { title: 'file-x', ms: 5 } }]),
        streamWithTools([{ id: 'use-own', name: 'draw', input: { title: 'file-y', ms: 5 } }]),
        finalTextStream,
      ]);
      const agentRuntime = buildAgentRuntime(provider, registry);

      let attachments: Array<{ altText?: string }> | undefined;
      if (loop === 'chat') {
        attachments = (await agentRuntime.chat({ userMessage: 'go' })).attachments;
      } else {
        for await (const ev of agentRuntime.chatStream({ userMessage: 'go' })) {
          if (ev.type === 'done') attachments = ev.attachments;
        }
      }

      assert.deepEqual(finished, ['file-x', 'file-y']);
      assert.deepEqual(
        attachments?.map((a) => a.altText),
        ['file-x', 'file-y'],
      );
    });
  }

  it('regression: single-tool case still surfaces tool_use → tool_result → done', async () => {
    const registry = new NativeToolRegistry();
    registry.register('only_tool', {
      agentId: '@test/tools',
      handler: async (): Promise<string> => 'only-output',
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      spec: minimalSpec('only_tool') as any,
    });

    const stream0 = streamWithTools([
      { id: 'use-1', name: 'only_tool', input: {} },
    ]);
    const provider = fakeStreamProvider([stream0, finalTextStream]);
    const agentRuntime = buildAgentRuntime(provider, registry);

    const events: ChatStreamEvent[] = [];
    for await (const ev of agentRuntime.chatStream({ userMessage: 'go' })) {
      events.push(ev);
    }

    const toolUses = events.filter((e) => e.type === 'tool_use');
    const toolResults = events.filter((e) => e.type === 'tool_result');
    assert.equal(toolUses.length, 1);
    assert.equal(toolResults.length, 1);
    assert.equal(
      toolResults[0]?.type === 'tool_result' ? toolResults[0].id : '',
      'use-1',
    );

    const done = events.find((e) => e.type === 'done');
    assert.ok(done, 'done event must be emitted');
  });

  it('parallel dispatch achieves wallclock speedup vs sequential expectation', async () => {
    // Two 100ms tools dispatched in parallel should complete in ~100ms
    // wallclock, not ~200ms. Allow a generous slack for CI noise but well
    // under the sequential lower bound.
    const registry = new NativeToolRegistry();
    const handler = async (): Promise<string> => {
      await new Promise((r) => setTimeout(r, 100));
      return 'ok';
    };
    registry.register('tool_a', {
      agentId: '@test/tools',
      handler,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      spec: minimalSpec('tool_a') as any,
    });
    registry.register('tool_b', {
      agentId: '@test/tools',
      handler,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      spec: minimalSpec('tool_b') as any,
    });

    const stream0 = streamWithTools([
      { id: 'use-a', name: 'tool_a', input: {} },
      { id: 'use-b', name: 'tool_b', input: {} },
    ]);
    const provider = fakeStreamProvider([stream0, finalTextStream]);
    const agentRuntime = buildAgentRuntime(provider, registry);

    const before = Date.now();
    const events: ChatStreamEvent[] = [];
    for await (const ev of agentRuntime.chatStream({ userMessage: 'go' })) {
      events.push(ev);
    }
    const elapsed = Date.now() - before;

    // Sequential: 2 × 100ms = 200ms minimum. Parallel: ~100ms + overhead.
    // Tick loop adds up to TICK_MS=1000ms quantization between drain and
    // result-yield — give 180ms ceiling (well under sequential floor).
    assert.ok(
      elapsed < 180,
      `expected parallel dispatch under 180ms, got ${String(elapsed)}ms (sequential would be ≥200ms)`,
    );
  });
});
