/**
 * The person stops a streamed turn (`TurnStoppedError` on the turn's abort
 * signal): no further model or tool call runs, and the turn ends with a
 * `done` marked `stopped` that carries the text written so far. Its row keeps
 * that text for the chat (`transcriptAnswer`) and the text with the stop
 * marker for the agent's memory (`assistantAnswer`).
 *
 * Imported from SOURCE so a change in `src/` is never tested against stale
 * build output.
 */
import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type { LlmProvider, LlmRequest, LlmResponse, LlmStreamEvent } from '@idaria/llm-provider';
import type { ChatStreamEvent, ChatTurnInput } from '../../packages/harness-channel-sdk/src/chatAgent.js';
import { NativeToolRegistry } from '../../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import type { SessionLogEntry } from '../../packages/harness-agent-runtime/src/sessionLogger.js';
import { turnContext, type TurnContextValue } from '../../packages/harness-agent-runtime/src/turnContext.js';
import { TurnStoppedError } from '../../packages/harness-agent-runtime/src/turnStop.js';
import {
  enforcedVerifiedStream,
  shadowVerifiedStream,
} from '../../packages/harness-agent-runtime/src/factCheckDelivery.js';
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

type Step =
  | { readonly text?: string; readonly tools: readonly string[] }
  | { readonly text: string }
  /** Streams `text`, then waits until the request's signal aborts and throws. */
  | { readonly hangAfter: string };

function responseOf(step: { readonly text?: string; readonly tools?: readonly string[] }, seq: number): LlmResponse {
  const content = [
    ...(step.text !== undefined ? [{ type: 'text', text: step.text }] : []),
    ...(step.tools ?? []).map((name, i) => ({ type: 'tool_call', id: `use-${String(seq)}-${String(i)}`, name, input: {} })),
  ];
  const tools = (step.tools ?? []).length > 0;
  return {
    content,
    finishReason: tools ? 'tool_calls' : 'stop',
    providerFinishReason: tools ? 'tool_use' : 'end_turn',
    model: 'test',
    usage,
  } as unknown as LlmResponse;
}

function scriptedProvider(steps: readonly Step[], requests: LlmRequest[], onHang?: () => void): LlmProvider {
  let idx = 0;
  return {
    id: 'anthropic',
    capabilities,
    complete: async (): Promise<LlmResponse> => {
      throw new Error('not used');
    },
    stream: (request: LlmRequest): AsyncIterable<LlmStreamEvent> => {
      requests.push(request);
      const step = steps[idx];
      const seq = idx;
      idx += 1;
      if (!step) throw new Error(`no scripted step ${String(idx)}`);
      return {
        async *[Symbol.asyncIterator]() {
          if ('hangAfter' in step) {
            yield { type: 'text_delta', text: step.hangAfter } as LlmStreamEvent;
            onHang?.();
            await new Promise<void>((_resolve, reject) => {
              const signal = request.signal;
              if (!signal) return;
              if (signal.aborted) {
                reject(new Error('request aborted'));
                return;
              }
              signal.addEventListener('abort', () => reject(new Error('request aborted')), { once: true });
            });
            return;
          }
          if (step.text !== undefined) yield { type: 'text_delta', text: step.text } as LlmStreamEvent;
          yield { type: 'final', response: responseOf(step, seq) } as LlmStreamEvent;
        },
      };
    },
    classifyError: () => ({ retryable: true, kind: 'other' as const }),
  } as unknown as LlmProvider;
}

interface Harness {
  readonly controller: AbortController;
  readonly ran: string[];
  readonly requests: LlmRequest[];
  readonly logged: SessionLogEntry[];
  readonly runtime: AgentRuntime;
}

function harness(steps: readonly Step[], options: { readonly keepText?: boolean } = {}): Harness {
  const controller = new AbortController();
  const stop = (): void => controller.abort(new TurnStoppedError({ keepText: options.keepText !== false }));
  const ran: string[] = [];
  const requests: LlmRequest[] = [];
  const logged: SessionLogEntry[] = [];
  const r = new NativeToolRegistry();
  const spec = (name: string) =>
    ({ name, description: name, input_schema: { type: 'object', properties: {}, required: [] } }) as never;
  // `stopping_tool` is the person pressing Stop while a tool runs.
  r.register('stopping_tool', {
    agentId: '@test/tools',
    handler: async () => {
      ran.push('stopping_tool');
      stop();
      await new Promise((resolve) => setTimeout(resolve, 20));
      return 'done anyway';
    },
    spec: spec('stopping_tool'),
  });
  r.register('create_thing', {
    agentId: '@test/tools',
    handler: async () => {
      ran.push('create_thing');
      return 'created';
    },
    spec: spec('create_thing'),
  });
  const runtime = new AgentRuntime({
    provider: scriptedProvider(steps, requests, stop),
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 5,
    domainTools: [],
    nativeToolRegistry: r,
    sessionLogger: {
      log: async (entry: SessionLogEntry) => {
        logged.push(entry);
        return { turnExternalId: `turn:${entry.scope}:stub` };
      },
    } as never,
  });
  return { controller, ran, requests, logged, runtime };
}

async function run(h: Harness, input: ChatTurnInput): Promise<ChatStreamEvent[]> {
  const events: ChatStreamEvent[] = [];
  const outer = { abortSignal: h.controller.signal } as unknown as TurnContextValue;
  const original = console.error;
  console.error = () => undefined;
  try {
    for await (const ev of turnContext.runGenerator(outer, () => h.runtime.chatStream(input))) events.push(ev);
  } finally {
    console.error = original;
  }
  return events;
}

function terminalOf(events: readonly ChatStreamEvent[]): ChatStreamEvent {
  const terminal = events.filter((e) => e.type === 'done' || e.type === 'error');
  assert.equal(terminal.length, 1, 'the stream ends in exactly one done or error');
  return terminal[0]!;
}

/** The answer without the AI disclosure a first turn of a scope folds in. */
function withoutDisclosure(done: Extract<ChatStreamEvent, { type: 'done' }>): string {
  const disclosure = done.aiDisclosure?.text;
  const answer = disclosure ? done.answer.replace(disclosure, '') : done.answer;
  return answer.trim();
}

const INPUT: ChatTurnInput = { userMessage: 'Search first, then create the routine.', sessionScope: 's-stop' };

describe('a stopped turn', () => {
  it('runs no further model or tool call after a stop during a tool, and keeps its text marked as stopped', async () => {
    const h = harness([
      { text: 'Searching first.', tools: ['stopping_tool'] },
      { tools: ['create_thing'] },
      { text: 'Created.' },
    ]);
    const done = terminalOf(await run(h, INPUT));

    assert.equal(done.type, 'done');
    if (done.type !== 'done') return;
    assert.equal(done.stopped, true);
    assert.equal(withoutDisclosure(done), 'Searching first.');
    assert.deepEqual(h.ran, ['stopping_tool'], 'the tool requested after the stop never runs');
    assert.equal(h.requests.length, 1, 'no model call after the stop');

    assert.equal(h.logged.length, 1, 'the stopped turn is recorded once');
    const row = h.logged[0]!;
    assert.equal(row.stopped, true);
    assert.equal(row.transcriptAnswer, 'Searching first.', 'the chat mirror keeps the shown text');
    assert.match(row.assistantAnswer, /^Searching first\.\n\n\[The person stopped this turn/);
    assert.match(row.assistantAnswer, /stopping_tool/, 'memory names the tool that was running at the stop');
  });

  it('cancels the running model call and keeps the text it streamed', async () => {
    const h = harness([{ hangAfter: 'Here is the start' }]);
    const done = terminalOf(await run(h, INPUT));

    assert.equal(done.type, 'done');
    if (done.type !== 'done') return;
    assert.equal(done.stopped, true);
    assert.equal(withoutDisclosure(done), 'Here is the start');
    assert.ok(h.requests[0]?.signal, 'the model request carries the stop signal');
    assert.equal(h.requests[0]?.signal?.aborted, true);
    assert.equal(h.requests.length, 1, 'neither retried nor sent to a fallback');
  });

  it('keeps no text when the turn text was held from the person (keepText: false)', async () => {
    const h = harness([{ text: 'Searching first.', tools: ['stopping_tool'] }], { keepText: false });
    const done = terminalOf(await run(h, INPUT));

    assert.equal(done.type, 'done');
    if (done.type !== 'done') return;
    assert.equal(done.stopped, true);
    assert.equal(withoutDisclosure(done), '');
    assert.equal(h.logged[0]?.transcriptAnswer, '');
    assert.match(h.logged[0]?.assistantAnswer ?? '', /^\[The person stopped this turn/);
  });

  it('a stop before the first step calls no model and no tool', async () => {
    const h = harness([{ text: 'never', tools: ['create_thing'] }]);
    h.controller.abort(new TurnStoppedError());
    const done = terminalOf(await run(h, INPUT));

    assert.equal(done.type, 'done');
    if (done.type !== 'done') return;
    assert.equal(done.stopped, true);
    assert.equal(withoutDisclosure(done), '');
    assert.equal(h.requests.length, 0);
    assert.deepEqual(h.ran, []);
  });

  it('an abort that is not a stop (a routine timeout) still fails the turn', async () => {
    const h = harness([{ text: 'never' }]);
    h.controller.abort(new Error('routine timed out'));
    const terminal = terminalOf(await run(h, INPUT));
    assert.equal(terminal.type, 'error');
    assert.equal(h.logged.length, 0);
  });
});

describe('the fact check and a stopped turn', () => {
  const stoppedDone = {
    type: 'done',
    answer: '',
    toolCalls: 1,
    iterations: 1,
    stopped: true,
  } as Extract<ChatStreamEvent, { type: 'done' }>;

  async function* streamOf(events: readonly ChatStreamEvent[]): AsyncGenerator<ChatStreamEvent> {
    for (const event of events) yield event;
  }

  it('enforce releases it without a verdict and without its held text', async () => {
    let verified = 0;
    const out: ChatStreamEvent[] = [];
    for await (const ev of enforcedVerifiedStream(
      streamOf([{ type: 'text_delta', text: 'held draft' }, stoppedDone]),
      () => {
        verified += 1;
        throw new Error('no verdict for a stopped turn');
      },
      'en',
    )) {
      out.push(ev);
    }
    assert.equal(verified, 0);
    assert.equal(out.some((e) => e.type === 'text_delta' && e.text.includes('held draft')), false);
    const done = out.find((e) => e.type === 'done');
    assert.equal(done?.type === 'done' && done.stopped, true);
  });

  it('shadow does not verify it', async () => {
    let verified = 0;
    for await (const _ev of shadowVerifiedStream(streamOf([stoppedDone]), {
      holdDone: () => false,
      verify: () => {
        verified += 1;
        return Promise.resolve(undefined);
      },
      finish: (done) => Promise.resolve(done),
    })) {
      // drain
    }
    assert.equal(verified, 0);
  });
});
