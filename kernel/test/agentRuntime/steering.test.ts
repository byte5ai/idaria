/**
 * Mid-turn steering (`POST /chat/steer`) belongs to one turn: an older turn of
 * the same session that is still running cannot drain or end the newer turn's
 * registration, and a steer reaches the model even when it arrives while the
 * model writes its final answer. Every steer is settled: applied, or not
 * applied when the turn ends without it (a card, an error, an abort), so the
 * route can answer 409 instead of dropping it. Once nothing can apply a steer
 * any more, the bus answers "not live" so the route says 409 at once.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type {
  LlmProvider,
  LlmRequest,
  LlmResponse,
  LlmStreamEvent,
} from '@idaria/llm-provider';
import {
  NativeToolRegistry,
  SteeringBus,
  ToolReplayLedger,
  steeringBus,
  turnContext,
} from '@idaria/orchestrator';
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
  it('an older registration keeps its own steers; new steers go to the newest', async () => {
    const bus = new SteeringBus();
    const old = bus.open('s');
    const early = bus.enqueue('s', 'for the old turn');
    const fresh = bus.open('s');
    const first = bus.enqueue('s', 'leave out Denmark');
    assert.equal(first.live, true);
    assert.deepEqual(bus.drain(old).map((m) => m.text), ['for the old turn']);
    bus.close(old);
    assert.equal(await early.outcome, 'not_applied', 'drained but never applied');
    assert.equal(bus.isLive('s'), true);
    const second = bus.enqueue('s', 'and Poland');
    assert.equal(second.queued, 2);
    const drained = bus.drain(fresh);
    assert.deepEqual(drained.map((m) => m.text), ['leave out Denmark', 'and Poland']);
    for (const m of drained) m.applied();
    assert.equal(await first.outcome, 'applied');
    assert.equal(await second.outcome, 'applied');
    bus.close(fresh);
    assert.equal(bus.enqueue('s', 'too late').live, false);
  });

  it('a sealed turn takes no steers; a waiting steer keeps it open', () => {
    const bus = new SteeringBus();
    const t = bus.open('s');
    bus.enqueue('s', 'only five points');
    assert.equal(bus.seal(t), false, 'a buffered steer must keep the turn open');
    assert.equal(bus.isLive('s'), true);
    assert.deepEqual(bus.drain(t).map((m) => m.text), ['only five points']);
    assert.equal(bus.seal(t), true);
    assert.deepEqual(bus.enqueue('s', 'too late'), { live: false, queued: 0 });
    assert.equal(bus.seal(t), true, 'sealing twice stays sealed');
    assert.equal(bus.seal('unknown'), true);
  });

  it('closing, the cap and a withdrawn sender settle a steer as not applied', async () => {
    const bus = new SteeringBus();
    const t = bus.open('s');
    const results = Array.from({ length: 9 }, (_, i) => bus.enqueue('s', `steer ${i}`));
    assert.equal(await results[0]!.outcome, 'not_applied', 'the ninth pushes the oldest out');
    results[1]!.withdraw!();
    assert.equal(await results[1]!.outcome, 'not_applied');
    bus.close(t);
    for (const r of results.slice(2)) assert.equal(await r.outcome, 'not_applied');
    bus.close(t);
  });

  it('attaches only to an open registration of the same session', () => {
    const bus = new SteeringBus();
    const t = bus.open('s');
    assert.equal(bus.attach('s', t), t);
    assert.equal(bus.attach('other', t), undefined);
    assert.equal(bus.attach('s', undefined), undefined);
    bus.close(t);
    assert.equal(bus.attach('s', t), undefined);
  });

  it('a reservation no turn attached to hands the session back when it closes', async () => {
    const bus = new SteeringBus();
    const running = bus.open('s');
    const command = bus.open('s', { reserve: true });
    const during = bus.enqueue('s', 'while the command ran');
    bus.close(command);
    assert.equal(await during.outcome, 'not_applied');
    assert.equal(bus.isLive('s'), true, 'the running turn takes steers again');
    bus.enqueue('s', 'leave out Denmark');
    assert.deepEqual(bus.drain(running).map((m) => m.text), ['leave out Denmark']);

    const turn = bus.open('s', { reserve: true });
    assert.equal(bus.attach('s', turn), turn);
    bus.close(turn);
    assert.equal(bus.isLive('s'), false, 'a turn that ran does not hand the session back');
    bus.close(running);
  });
});

describe('AgentRuntime steering', () => {
  it('a steer sent while the model writes its final answer is applied in another round', async () => {
    const session = 'sess-steer-late';
    let enqueued: ReturnType<typeof steeringBus.enqueue> | undefined;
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
    assert.equal(enqueued?.live, true);
    assert.equal(enqueued?.queued, 1);
    assert.equal(await enqueued?.outcome, 'applied');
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

    const denmark = steeringBus.enqueue(session, 'Leave out Denmark.');
    assert.equal(denmark.live, true);
    // The stopped turn runs to its end while the new one is still running.
    const oldEvents = await drainAll(oldTurn);
    assert.equal(oldEvents.filter((e) => e.type === 'steer_applied').length, 0);
    const accepted = steeringBus.enqueue(session, 'Leave out Poland.');
    assert.equal(accepted.live, true);
    assert.equal(accepted.queued, 2, 'the old turn must not drop the new turn’s steers');

    const newEvents = await drainAll(newTurn);
    assert.deepEqual(
      newEvents.filter((e) => e.type === 'steer_applied').map((e) => e['message']),
      ['Leave out Denmark.', 'Leave out Poland.'],
    );
    const oldRequest = requests.find((r) => r.includes('old question'));
    assert.ok(oldRequest && !oldRequest.includes('Leave out'), 'no steer reaches the old turn');
    assert.equal(steeringBus.enqueue(session, 'after both').live, false);
    assert.equal(await denmark.outcome, 'applied');
    assert.equal(await accepted.outcome, 'applied');
  });

  it('a steer still buffered when the turn ends with an error is settled as not applied', async () => {
    const session = 'sess-steer-error';
    let enqueued: ReturnType<typeof steeringBus.enqueue> | undefined;
    const { provider } = textProvider(() => {
      enqueued = steeringBus.enqueue(session, 'Also add Austria.');
      throw new Error('provider down');
    });
    const events = await drainAll(
      runtimeWith(provider).chatStream({ userMessage: 'Countries?', sessionScope: session, userId: 'u1' }),
    );
    assert.ok(events.some((e) => e.type === 'error' || e.type === 'done'));
    assert.equal(enqueued?.live, true);
    assert.equal(await enqueued?.outcome, 'not_applied');
    assert.equal(events.filter((e) => e.type === 'steer_applied').length, 0);
  });

  it('a steer sent before the turn starts waits for it, not for the older turn of the chat', async () => {
    const session = 'sess-steer-window';
    const { provider, requests } = textProvider((req) =>
      req.includes('new question') ? 'New answer.' : 'Old answer.',
    );
    const runtime = runtimeWith(provider);
    const runWithTicket = (userMessage: string, ticket: string): AsyncGenerator<unknown> =>
      turnContext.runGenerator(
        { turnId: 'http-chat-test', turnDate: '2026-01-01', turnIdIsPlaceholder: true, steeringTicket: ticket },
        () => runtime.chatStream({ userMessage, sessionScope: session, userId: 'u1' }),
      );
    const oldTicket = steeringBus.open(session);
    const oldTurn = runWithTicket('old question', oldTicket);
    await pullUntil(oldTurn, 'iteration_start');
    // The route opened the new turn's registration; the runtime has not started yet.
    const newTicket = steeringBus.open(session, { reserve: true });
    const steer = steeringBus.enqueue(session, 'Leave out Denmark.');
    assert.equal(steer.live, true);
    const oldEvents = await drainAll(oldTurn);
    steeringBus.close(oldTicket);
    assert.equal(oldEvents.filter((e) => e.type === 'steer_applied').length, 0);

    const newEvents = await drainAll(runWithTicket('new question', newTicket));
    assert.deepEqual(
      newEvents.filter((e) => e.type === 'steer_applied').map((e) => e['message']),
      ['Leave out Denmark.'],
    );
    assert.equal(await steer.outcome, 'applied');
    const newRequest = requests.find((r) => r.includes('new question'));
    assert.ok(newRequest?.includes('Leave out Denmark.'), 'the steer reaches the new turn');
    // The registration stays the route's to close.
    steeringBus.close(newTicket);
    assert.equal(steeringBus.enqueue(session, 'after both').live, false);
  });

  it('a fact check re-entry starts with the steers the first pass applied and takes no new ones', async () => {
    const session = 'sess-steer-reentry';
    let enqueued: ReturnType<typeof steeringBus.enqueue> | undefined;
    let duringRetry: ReturnType<typeof steeringBus.enqueue> | undefined;
    const { provider, requests } = textProvider((_req, call) => {
      if (call === 1) {
        enqueued = steeringBus.enqueue(session, 'Please only five points.');
        return 'Fifteen points.';
      }
      if (call === 3) duringRetry = steeringBus.enqueue(session, 'and shorter');
      return 'Five points.';
    });
    const runtime = runtimeWith(provider);
    const ledger = new ToolReplayLedger();
    const input = { userMessage: 'A checklist, please.', sessionScope: session, userId: 'u1' };
    const release = runtime.bindToolReplayLedger(input, ledger);
    await drainAll(runtime.chatStream(input));
    assert.equal(await enqueued?.outcome, 'applied');
    assert.equal(requests.length, 2);

    ledger.beginReentry();
    const retryInput = { ...input, extraSystemHint: 'Correct the count.' };
    const releaseRetry = runtime.bindToolReplayLedger(retryInput, ledger);
    const retryEvents = await drainAll(runtime.chatStream(retryInput));
    releaseRetry();
    release();
    assert.equal(requests.length, 3);
    assert.ok(requests[2]!.includes('Please only five points.'), 'the retry carries the applied steer');
    assert.equal(duringRetry?.live, false, 'the retry takes no new steers');
    assert.equal(retryEvents.filter((e) => e.type === 'steer_applied').length, 0);
  });
});
