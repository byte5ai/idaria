import { describe, it, mock } from 'node:test';
import { strict as assert } from 'node:assert';
import { getEventListeners } from 'node:events';

import {
  TranscriptionQuotaExceededError,
  withTranscriptionGuardrails,
} from '../src/index.js';
import type {
  TranscribeOpts,
  Transcript,
  TranscriptDelta,
  TranscriptionService,
} from '../src/index.js';

/** A provider that records the opts it saw and answers with a fixed-duration
 *  transcript / a scripted delta stream. */
function fakeProvider(opts: {
  durationMs?: number;
  streamDeltas?: number;
}): TranscriptionService & { seenOpts: Array<TranscribeOpts | undefined> } {
  const seenOpts: Array<TranscribeOpts | undefined> = [];
  return {
    providerId: 'fake:stt',
    seenOpts,
    async transcribeFile(_ref, o): Promise<Transcript> {
      seenOpts.push(o);
      return {
        text: 'hallo',
        segments: [{ text: 'hallo' }],
        ...(opts.durationMs !== undefined
          ? { durationMs: opts.durationMs }
          : {}),
        provider: 'fake:stt',
      };
    },
    transcribeStream(_audio, o): AsyncIterable<TranscriptDelta> {
      seenOpts.push(o);
      const n = opts.streamDeltas ?? 3;
      return (async function* (): AsyncGenerator<TranscriptDelta> {
        for (let i = 0; i < n; i++) {
          yield { kind: 'partial', itemId: 'item_1', text: `d${String(i)}` };
        }
      })();
    },
  };
}

async function* emptyAudio(): AsyncGenerator<Uint8Array> {
  yield new Uint8Array([0]);
}

describe('withTranscriptionGuardrails', () => {
  it('meters batch minutes per agent from the reported duration', async () => {
    const metered: Array<[string, number, string]> = [];
    const service = withTranscriptionGuardrails(
      fakeProvider({ durationMs: 120_000 }),
      {
        resolveAgentKey: () => 'agent-a',
        onMinutesMetered: (k, m, p) => {
          metered.push([k, m, p]);
        },
      },
    );
    await service.transcribeFile({ bytes: new Uint8Array() });
    assert.deepEqual(metered, [['agent-a', 2, 'fake:stt']]);
  });

  it('falls back to the last segment end offset, and never invents spend for unknown durations', async () => {
    const metered: number[] = [];
    const inner = fakeProvider({});
    inner.transcribeFile = async () => ({
      text: 'x',
      segments: [{ text: 'x', startMs: 0, endMs: 30_000 }],
      provider: 'fake:stt',
    });
    const service = withTranscriptionGuardrails(inner, {
      onMinutesMetered: (_k, m) => {
        metered.push(m);
      },
    });
    await service.transcribeFile({ bytes: new Uint8Array() });
    assert.deepEqual(metered, [0.5]);

    const unknown = fakeProvider({}); // no durationMs, no offsets
    const meteredUnknown: number[] = [];
    const s2 = withTranscriptionGuardrails(unknown, {
      onMinutesMetered: (_k, m) => {
        meteredUnknown.push(m);
      },
    });
    await s2.transcribeFile({ bytes: new Uint8Array() });
    assert.deepEqual(meteredUnknown, []); // 0 minutes → no metering event
  });

  it('throws TranscriptionQuotaExceededError once the per-agent tally reaches the quota', async () => {
    const service = withTranscriptionGuardrails(
      fakeProvider({ durationMs: 60_000 * 5 }),
      { agentQuotaMinutes: 8, resolveAgentKey: () => 'agent-b' },
    );
    await service.transcribeFile({ bytes: new Uint8Array() }); // 5 of 8 used
    await service.transcribeFile({ bytes: new Uint8Array() }); // 10 of 8 used
    await assert.rejects(
      service.transcribeFile({ bytes: new Uint8Array() }),
      TranscriptionQuotaExceededError,
    );
  });

  it('quota tallies are per agent key, not global', async () => {
    let agent = 'agent-1';
    const service = withTranscriptionGuardrails(
      fakeProvider({ durationMs: 60_000 * 10 }),
      { agentQuotaMinutes: 5, resolveAgentKey: () => agent },
    );
    await service.transcribeFile({ bytes: new Uint8Array() });
    await assert.rejects(
      service.transcribeFile({ bytes: new Uint8Array() }),
      TranscriptionQuotaExceededError,
    );
    agent = 'agent-2';
    await service.transcribeFile({ bytes: new Uint8Array() }); // fresh tally
  });

  it('tightens (never widens) the caller-supplied per-call cap', async () => {
    const inner = fakeProvider({ durationMs: 1 });
    const service = withTranscriptionGuardrails(inner, { maxCallMinutes: 2 });
    await service.transcribeFile(
      { bytes: new Uint8Array() },
      { maxDurationMs: 60_000 },
    );
    await service.transcribeFile(
      { bytes: new Uint8Array() },
      { maxDurationMs: 600_000 },
    );
    assert.equal(inner.seenOpts[0]?.maxDurationMs, 60_000); // caller tighter
    assert.equal(inner.seenOpts[1]?.maxDurationMs, 120_000); // cap tighter
  });

  it('stream: captures attribution before the first yield and cuts off at the wall-clock cap', async () => {
    let clock = 0;
    let agent = 'stream-agent';
    const deltas: TranscriptDelta[] = [];
    const metered: Array<[string, number]> = [];
    const service = withTranscriptionGuardrails(fakeProvider({ streamDeltas: 10 }), {
      maxCallMinutes: 1,
      resolveAgentKey: () => agent,
      onMinutesMetered: (k, m) => {
        metered.push([k, m]);
      },
      now: () => clock,
    });
    const stream = service.transcribeStream(emptyAudio());
    // Attribution was resolved synchronously at the call above; a later agent
    // switch must not re-attribute the running stream.
    agent = 'someone-else';
    for await (const d of stream) {
      deltas.push(d);
      clock += 20_000; // 20s per delta → cap (60s) hit after the 3rd
    }
    assert.equal(deltas.length, 4); // 0s, 20s, 40s, 60s — 80s exceeds the cap
    assert.equal(metered.length, 1);
    assert.equal(metered[0]?.[0], 'stream-agent');
    assert.ok((metered[0]?.[1] ?? 0) <= 1); // never bills past the cap
  });

  it('#2836 — stream: a wall-clock timer ends a silent provider at the cap', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let returned = false;
      // A provider that sends one delta and then never answers again.
      const silent: AsyncIterable<TranscriptDelta> = {
        [Symbol.asyncIterator]() {
          let sent = false;
          return {
            next: () => {
              if (sent) return new Promise<IteratorResult<TranscriptDelta>>(() => undefined);
              sent = true;
              return Promise.resolve({ done: false, value: { kind: 'partial', itemId: 'i', text: 'd0' } as TranscriptDelta });
            },
            return: () => {
              returned = true;
              return Promise.resolve({ done: true, value: undefined });
            },
          };
        },
      };
      const metered: number[] = [];
      const service = withTranscriptionGuardrails(
        { ...fakeProvider({}), transcribeStream: () => silent },
        { maxCallMinutes: 1, onMinutesMetered: (_k, m) => metered.push(m), now: () => 0 },
      );
      const it = service.transcribeStream(emptyAudio())[Symbol.asyncIterator]();
      assert.equal((await it.next()).done, false);
      const second = it.next();
      await Promise.resolve();
      mock.timers.tick(60_000);
      assert.equal((await second).done, true);
      assert.equal(returned, true, 'the provider stream is told to stop');
      assert.deepEqual(metered, [1]);
    } finally {
      mock.timers.reset();
    }
  });

  /** A provider that yields `values` as scripted, records its opts and whether it was told to stop. */
  function scriptedStream(script: Array<TranscriptDelta | 'hang' | number>) {
    const state = { returned: 0, signal: undefined as AbortSignal | undefined };
    const provider: TranscriptionService = {
      ...fakeProvider({}),
      transcribeStream(_audio, o) {
        state.signal = o?.signal;
        let i = 0;
        return {
          [Symbol.asyncIterator]() {
            return {
              async next(): Promise<IteratorResult<TranscriptDelta>> {
                for (;;) {
                  const step = script[i++];
                  if (step === undefined) return { done: true, value: undefined };
                  if (step === 'hang') return new Promise<IteratorResult<TranscriptDelta>>(() => undefined);
                  if (typeof step === 'number') {
                    await new Promise((r) => setTimeout(r, step));
                    continue;
                  }
                  return { done: false, value: step };
                }
              },
              return: () => {
                state.returned += 1;
                return Promise.resolve({ done: true, value: undefined });
              },
            };
          },
        };
      },
    };
    return { provider, state };
  }
  const delta = (text: string): TranscriptDelta => ({ kind: 'partial', itemId: 'i', text });

  it('#2836 — the cap stops the provider and meters once while the consumer still holds a delta', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const { provider, state } = scriptedStream([delta('d0'), delta('d1')]);
      const metered: number[] = [];
      const service = withTranscriptionGuardrails(provider, {
        maxCallMinutes: 1,
        onMinutesMetered: (_k, m) => metered.push(m),
        now: () => 0,
      });
      const it = service.transcribeStream(emptyAudio())[Symbol.asyncIterator]();
      assert.equal((await it.next()).done, false);
      // The consumer is busy with d0; the cap passes before it pulls again.
      mock.timers.tick(60_000);
      assert.deepEqual(metered, [1], 'metered at the cap without another pull');
      assert.equal(state.returned, 1, 'the provider is told to stop without another pull');
      assert.equal(state.signal?.aborted, true, 'the provider session is aborted');
      assert.equal((await it.next()).done, true, 'no delta after the cap');
      assert.deepEqual(metered, [1], 'metered once');
      assert.equal(state.returned, 1, 'stopped once');
    } finally {
      mock.timers.reset();
    }
  });

  it('#2836 — a consumer that breaks early closes the provider stream', async () => {
    const { provider, state } = scriptedStream([delta('d0'), delta('d1'), delta('d2')]);
    const service = withTranscriptionGuardrails(provider, { maxCallMinutes: 1 });
    for await (const _ of service.transcribeStream(emptyAudio())) break;
    assert.equal(state.returned, 1);
    assert.equal(state.signal?.aborted, true);
  });

  it('#2836 — the caller signal reaches the provider', async () => {
    const { provider, state } = scriptedStream([delta('d0')]);
    const caller = new AbortController();
    const service = withTranscriptionGuardrails(provider, {});
    const it = service.transcribeStream(emptyAudio(), { signal: caller.signal })[Symbol.asyncIterator]();
    await it.next();
    assert.equal(state.signal?.aborted, false);
    caller.abort();
    assert.equal(state.signal?.aborted, true);
    await it.return?.(undefined);
  });

  it('#2836 — a cap above the timer limit does not fire early', async () => {
    // 40,000 minutes = 2.4e9 ms, above setTimeout's 2^31-1 ms (which Node fires at 1 ms).
    const { provider } = scriptedStream([delta('d0'), 30, delta('d1')]);
    const metered: number[] = [];
    const service = withTranscriptionGuardrails(provider, {
      maxCallMinutes: 40_000,
      onMinutesMetered: (_k, m) => metered.push(m),
    });
    const seen: string[] = [];
    for await (const d of service.transcribeStream(emptyAudio())) seen.push((d as { text: string }).text);
    assert.deepEqual(seen, ['d0', 'd1']);
    assert.ok((metered[0] ?? 1) < 1, 'not billed the cap');
  });

  it('#2836 — a throwing metering sink at the cap still stops the provider and ends the read', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const { provider, state } = scriptedStream([delta('d0'), 'hang']);
      const service = withTranscriptionGuardrails(provider, {
        maxCallMinutes: 1,
        onMinutesMetered: () => {
          throw new Error('sink down');
        },
        now: () => 0,
      });
      const it = service.transcribeStream(emptyAudio())[Symbol.asyncIterator]();
      assert.equal((await it.next()).done, false);
      const second = it.next();
      await Promise.resolve();
      mock.timers.tick(60_000);
      await assert.rejects(second, /sink down/);
      assert.equal(state.returned, 1, 'the provider is told to stop');
      assert.equal(state.signal?.aborted, true);
    } finally {
      mock.timers.reset();
    }
  });

  it('#2836 — the caller abort listener is removed when a stream ends, and on a synchronous refusal', async () => {
    const caller = new AbortController();
    const { provider } = scriptedStream([delta('d0')]);
    const service = withTranscriptionGuardrails(provider, {});
    for (let i = 0; i < 3; i++) {
      for await (const _ of service.transcribeStream(emptyAudio(), { signal: caller.signal })) {
        // consume
      }
    }
    for await (const _ of service.transcribeStream(emptyAudio(), { signal: caller.signal })) break;
    assert.equal(getEventListeners(caller.signal, 'abort').length, 0);
    const refusing = withTranscriptionGuardrails(
      {
        ...fakeProvider({}),
        transcribeStream: () => {
          throw new Error('refused');
        },
      },
      {},
    );
    assert.throws(() => refusing.transcribeStream(emptyAudio(), { signal: caller.signal }), /refused/);
    assert.equal(getEventListeners(caller.signal, 'abort').length, 0);
  });

  it('#2836 — the caller listener is removed when the provider iterator cannot be created', async () => {
    const caller = new AbortController();
    const service = withTranscriptionGuardrails(
      {
        ...fakeProvider({}),
        transcribeStream: () => ({
          [Symbol.asyncIterator]() {
            throw new Error('no iterator');
          },
        }),
      },
      { maxCallMinutes: 1 },
    );
    await assert.rejects(async () => {
      for await (const _ of service.transcribeStream(emptyAudio(), { signal: caller.signal })) {
        // consume
      }
    }, /no iterator/);
    assert.equal(getEventListeners(caller.signal, 'abort').length, 0);
  });

  it('#2836 — a consumer that returns before the first next() releases the listener and the session', async () => {
    const caller = new AbortController();
    const { provider, state } = scriptedStream([delta('d0')]);
    const service = withTranscriptionGuardrails(provider, { maxCallMinutes: 1 });
    const it = service.transcribeStream(emptyAudio(), { signal: caller.signal })[Symbol.asyncIterator]();
    assert.equal((await it.return?.(undefined))?.done, true);
    assert.equal(getEventListeners(caller.signal, 'abort').length, 0);
    assert.equal(state.signal?.aborted, true, 'the provider session is aborted');
  });

  it('#2836 — a provider return() that throws synchronously does not stall the cap', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let sent = false;
      const silent: AsyncIterable<TranscriptDelta> = {
        [Symbol.asyncIterator]() {
          return {
            next: () => {
              if (sent) return new Promise<IteratorResult<TranscriptDelta>>(() => undefined);
              sent = true;
              return Promise.resolve({ done: false, value: delta('d0') });
            },
            return: () => {
              throw new Error('close failed');
            },
          };
        },
      };
      const metered: number[] = [];
      const service = withTranscriptionGuardrails(
        { ...fakeProvider({}), transcribeStream: () => silent },
        { maxCallMinutes: 1, onMinutesMetered: (_k, m) => metered.push(m), now: () => 0 },
      );
      const it = service.transcribeStream(emptyAudio())[Symbol.asyncIterator]();
      assert.equal((await it.next()).done, false);
      const second = it.next();
      await Promise.resolve();
      mock.timers.tick(60_000);
      assert.equal((await second).done, true, 'the pending read ends at the cap');
      assert.deepEqual(metered, [1]);
    } finally {
      mock.timers.reset();
    }
  });
});
