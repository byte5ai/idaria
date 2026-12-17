/**
 * Mid-turn steering (`POST /chat/steer`) belongs to one turn: an older turn of
 * the same session that is still running cannot drain or end the newer turn's
 * registration, and a steer the route acknowledged reaches the model even when
 * it arrives while the model writes its final answer. Once nothing can apply a
 * steer any more, the bus answers "not live" so the route says 409.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type {
  LlmProvider,
  LlmRequest,
  LlmResponse,
  LlmStreamEvent,
} from '@idaria/llm-provider';
import { NativeToolRegistry, SteeringBus, steeringBus } from '@idaria/orchestrator';
import { AgentRuntime } from '../_helpers/kernelBuiltHolders.js';

const providerCapabilities = {
  tools: true,
  vision: true,
  streaming: true,
  promptCaching: true,
  forcedToolChoice: true,
  parallelToolCalls: true,
} as const;

type StreamEvent = { type: string } & Record<string, unknown>;

/** A provider that answers each streamed call with plain text. `answer` sees
 *  the serialized request and may act while the answer is "being written". */
function textProvider(
  answer: (serializedRequest: string, call: number) => string,
): { provider: LlmProvider; requests: string[] } {
  const requests: string[] = [];
  const provider = {
    id: 'anthropic',
    capabilities: providerCapabilities,
    complete: async (): Promise<LlmResponse> => {
      throw new Error('steering provider: complete() not scripted');
    },
    stream: (req: LlmRequest): AsyncIterable<LlmStreamEvent> => {
      const serialized = JSON.stringify(req);
      requests.push(serialized);
      const call = requests.length;
      return {
        async *[Symbol.asyncIterator]() {
          const text = answer(serialized, call);
          yield { type: 'text_delta', text } as LlmStreamEvent;
          yield {
            type: 'final',
            response: {
              content: [{ type: 'text', text }],
              finishReason: 'stop',
              providerFinishReason: 'end_turn',
              model: 'test',
              usage: { inputTokens: 10, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
            },
          } as LlmStreamEvent;
        },
      };
    },
    classifyError: () => ({ retryable: false, kind: 'other' as const }),
  } as unknown as LlmProvider;
  return { provider, requests };
}

function runtimeWith(provider: LlmProvider): InstanceType<typeof AgentRuntime> {
  return new AgentRuntime({
    provider,
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 3,
    domainTools: [],
    nativeToolRegistry: new NativeToolRegistry(),
  });
}

/** Pull events until one of `type` arrived; returns everything pulled. */
async function pullUntil(
  stream: AsyncGenerator<unknown>,
  type: string,
): Promise<StreamEvent[]> {
  const seen: StreamEvent[] = [];
  for (;;) {
    const next = await stream.next();
    assert.ok(!next.done, `the stream ended before a ${type} event`);
    const event = next.value as StreamEvent;
    seen.push(event);
    if (event.type === type) return seen;
  }
}

async function drainAll(stream: AsyncGenerator<unknown>): Promise<StreamEvent[]> {
  const seen: StreamEvent[] = [];
  for await (const event of stream) seen.push(event as StreamEvent);
  return seen;
}

describe('SteeringBus', () => {
  it('an older turn of the same session neither drains nor ends the newer turn', () => {
    const bus = new SteeringBus();
    bus.beginTurn('s', 'old');
    bus.beginTurn('s', 'new');
    assert.equal(bus.enqueue('s', 'leave out Denmark').live, true);
    assert.deepEqual(bus.drain('s', 'old'), []);
    bus.endTurn('s', 'old');
    assert.equal(bus.isLive('s'), true);
    assert.equal(bus.enqueue('s', 'and Poland').queued, 2);
    assert.deepEqual(bus.drain('s', 'new'), ['leave out Denmark', 'and Poland']);
    bus.endTurn('s', 'new');
    assert.equal(bus.enqueue('s', 'too late').live, false);
  });

  it('a sealed turn takes no steers; a waiting steer keeps it open', () => {
    const bus = new SteeringBus();
    bus.beginTurn('s', 't');
    bus.enqueue('s', 'only five points');
    assert.equal(bus.seal('s', 't'), false, 'a buffered steer must keep the turn open');
    assert.equal(bus.isLive('s'), true);
    assert.deepEqual(bus.drain('s', 't'), ['only five points']);
    assert.equal(bus.seal('s', 't'), true);
    assert.deepEqual(bus.enqueue('s', 'too late'), { live: false, queued: 0 });
    assert.equal(bus.seal('s', 't'), true, 'sealing twice stays sealed');
    assert.equal(bus.seal('s', 'unknown'), true);
  });
});

describe('AgentRuntime steering', () => {
  it('a steer sent while the model writes its final answer is applied in another round', async () => {
    const session = 'sess-steer-late';
    let enqueued: { live: boolean; queued: number } | undefined;
    const { provider, requests } = textProvider((req, call) => {
      if (call === 1) {
        // The steer lands while the model streams what would be its answer.
        enqueued = steeringBus.enqueue(session, 'Please only five points.');
        return 'Fifteen points: one, two, three …';
      }
      assert.ok(req.includes('Please only five points.'), 'the second round must carry the steer');
      return 'Five points.';
    });
    const stream = runtimeWith(provider).chatStream({
      userMessage: 'A checklist with fifteen points, please.',
      sessionScope: session,
      userId: 'u1',
    });
    const events = await pullUntil(stream, 'done');
    assert.deepEqual(enqueued, { live: true, queued: 1 });
    assert.equal(requests.length, 2);
    const applied = events.filter((e) => e.type === 'steer_applied');
    assert.equal(applied.length, 1);
    assert.equal(applied[0]!['message'], 'Please only five points.');
    assert.ok(events.some((e) => e.type === 'text_retract'), 'the draft must leave the preview');
    const answer = String(events.at(-1)!['answer']);
    assert.ok(answer.startsWith('Five points.') && !answer.includes('Fifteen'), answer);
    // The answer is out: a steer now is refused (409), not acknowledged.
    assert.equal(steeringBus.enqueue(session, 'and shorter').live, false);
    await drainAll(stream);
  });

  it('a turn without a late steer answers in one round and then refuses steers', async () => {
    const session = 'sess-steer-none';
    const { provider, requests } = textProvider(() => 'Done.');
    const stream = runtimeWith(provider).chatStream({
      userMessage: 'Hello',
      sessionScope: session,
      userId: 'u1',
    });
    const events = await pullUntil(stream, 'done');
    assert.equal(requests.length, 1);
    assert.ok(String(events.at(-1)!['answer']).startsWith('Done.'));
    assert.equal(steeringBus.enqueue(session, 'late').live, false);
    await drainAll(stream);
  });

  it('an older turn that ends does not drop or close the newer turn of the same session', async () => {
    const session = 'sess-steer-two-turns';
    const { provider, requests } = textProvider((req) =>
      req.includes('new question') ? 'New answer.' : 'Old answer.',
    );
    const runtime = runtimeWith(provider);
    const oldTurn = runtime.chatStream({ userMessage: 'old question', sessionScope: session, userId: 'u1' });
    await pullUntil(oldTurn, 'iteration_start');
    const newTurn = runtime.chatStream({ userMessage: 'new question', sessionScope: session, userId: 'u1' });
    await pullUntil(newTurn, 'iteration_start');

    assert.equal(steeringBus.enqueue(session, 'Leave out Denmark.').live, true);
    // The stopped turn runs to its end while the new one is still running.
    const oldEvents = await drainAll(oldTurn);
    assert.equal(oldEvents.filter((e) => e.type === 'steer_applied').length, 0);
    const accepted = steeringBus.enqueue(session, 'Leave out Poland.');
    assert.deepEqual(accepted, { live: true, queued: 2 }, 'the old turn must not drop the new turn’s steers');

    const newEvents = await drainAll(newTurn);
    assert.deepEqual(
      newEvents.filter((e) => e.type === 'steer_applied').map((e) => e['message']),
      ['Leave out Denmark.', 'Leave out Poland.'],
    );
    const oldRequest = requests.find((r) => r.includes('old question'));
    assert.ok(oldRequest && !oldRequest.includes('Leave out'), 'no steer reaches the old turn');
    assert.equal(steeringBus.enqueue(session, 'after both').live, false);
  });
});
