/**
 * #584 — cost guardrails for the `transcription@1` capability.
 *
 * Wraps a {@link TranscriptionService} with the day-one guardrails the issue
 * demands: a per-call duration cap, a per-agent minute quota, and minute
 * metering — mirroring the conductor's runaway-generation guardrails (#818).
 *
 * The quota tally is IN-MEMORY and per-process by design: it resets on
 * restart. It is a spend brake, not an accounting ledger — a pg-backed ledger
 * is a deliberate non-goal of #584's first cut.
 *
 * Attribution is resolved via the injected `resolveAgentKey` AT CALL TIME
 * (AsyncLocalStorage-friendly: adapters pass a thunk over the `turnContext`
 * service). For `transcribeStream` the key is captured SYNCHRONOUSLY before
 * the iterable is returned — the ALS store does not survive across generator
 * yields (see `turnContext.ts`'s `enterWith` warning), so resolving lazily
 * inside the generator body would attribute every stream to the fallback key.
 */

import {
  TranscriptionQuotaExceededError,
  type TranscribeFileRef,
  type TranscribeOpts,
  type Transcript,
  type TranscriptDelta,
  type TranscriptionService,
} from './transcription.js';

export interface TranscriptionGuardrailOptions {
  /** Per-call cap on billable audio, in minutes. Tightens (never widens) any
   *  caller-supplied `opts.maxDurationMs`. Omit for no cap. */
  readonly maxCallMinutes?: number;
  /** Per-agent minute quota (in-memory, per-process). Omit for no quota. */
  readonly agentQuotaMinutes?: number;
  /** Attribution key resolver, read at call time. Defaults to `'default'`. */
  readonly resolveAgentKey?: () => string;
  /** Metering sink — called once per completed call with the billed minutes. */
  readonly onMinutesMetered?: (
    agentKey: string,
    minutes: number,
    providerId: string,
  ) => void;
  /** Injectable clock for tests. */
  readonly now?: () => number;
}

const MS_PER_MINUTE = 60_000;
const CAP_REACHED = Symbol('transcription cap reached');
/** The longest delay Node's `setTimeout` honours; a longer one fires at 1 ms. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** Wrap `inner` with cap/quota/metering guardrails. The wrapper owns the
 *  in-memory per-agent tally; wrap once at provider construction. */
export function withTranscriptionGuardrails(
  inner: TranscriptionService,
  options: TranscriptionGuardrailOptions = {},
): TranscriptionService {
  const now = options.now ?? ((): number => Date.now());
  const resolveKey = options.resolveAgentKey ?? ((): string => 'default');
  const minutesByAgent = new Map<string, number>();

  const usedMinutes = (key: string): number => minutesByAgent.get(key) ?? 0;

  const assertQuota = (key: string): void => {
    const quota = options.agentQuotaMinutes;
    if (quota === undefined) return;
    const used = usedMinutes(key);
    if (used >= quota) {
      throw new TranscriptionQuotaExceededError(key, quota, used);
    }
  };

  const meter = (key: string, minutes: number): void => {
    if (minutes <= 0) return;
    minutesByAgent.set(key, usedMinutes(key) + minutes);
    options.onMinutesMetered?.(key, minutes, inner.providerId);
  };

  const cappedOpts = (opts: TranscribeOpts | undefined): TranscribeOpts => {
    const capMs =
      options.maxCallMinutes === undefined
        ? undefined
        : options.maxCallMinutes * MS_PER_MINUTE;
    if (capMs === undefined) return opts ?? {};
    const requested = opts?.maxDurationMs;
    return {
      ...(opts ?? {}),
      maxDurationMs:
        requested === undefined ? capMs : Math.min(requested, capMs),
    };
  };

  return {
    providerId: inner.providerId,

    async transcribeFile(
      ref: TranscribeFileRef,
      opts?: TranscribeOpts,
    ): Promise<Transcript> {
      const key = resolveKey();
      assertQuota(key);
      const transcript = await inner.transcribeFile(ref, cappedOpts(opts));
      meter(key, billedMinutesFromTranscript(transcript));
      return transcript;
    },

    transcribeStream(
      audio: AsyncIterable<Uint8Array>,
      opts?: TranscribeOpts,
    ): AsyncIterable<TranscriptDelta> {
      // Capture attribution BEFORE the first yield — see module doc.
      const key = resolveKey();
      assertQuota(key);
      const effective = cappedOpts(opts);
      const capMs = effective.maxDurationMs;
      // #2836 — the guardrail's own cancellation, linked to the caller's: the
      // cap stops the provider session (socket, audio feeder) through
      // `opts.signal` even while one of its reads is pending, which a queued
      // `return()` cannot do.
      const controller = new AbortController();
      const callerSignal = effective.signal;
      const forwardAbort = (): void => controller.abort(callerSignal?.reason);
      // The forwarding listener is removed on every end of the stream, so a
      // caller reusing one long-lived signal keeps no state per stream.
      const detach = (): void => callerSignal?.removeEventListener('abort', forwardAbort);
      if (callerSignal?.aborted === true) controller.abort(callerSignal.reason);
      else callerSignal?.addEventListener('abort', forwardAbort, { once: true });
      let source: AsyncIterable<TranscriptDelta>;
      try {
        source = inner.transcribeStream(audio, { ...effective, signal: controller.signal });
      } catch (err) {
        detach();
        throw err;
      }

      let started = false;
      async function* metered(): AsyncGenerator<TranscriptDelta> {
        started = true;
        const startedAt = now();
        let lastMeteredMs = 0;
        let iterator: AsyncIterator<TranscriptDelta> | undefined;
        let exhausted = false;
        let stopped = false;
        let meteredOnce = false;
        let capped = false;
        const stop = (): void => {
          if (stopped) return;
          stopped = true;
          controller.abort(new Error('transcription stream stopped'));
          // Not awaited: an async generator queues `return()` behind its
          // pending `next()`, which may never settle. A `return()` that throws
          // synchronously must not skip what follows a stop (metering, the
          // release of the pending read, cleanup).
          try {
            void Promise.resolve(iterator?.return?.()).catch(() => undefined);
          } catch {
            // the provider's close failed; the abort above already ended its session
          }
        };
        const meterOnce = (ms: number): void => {
          if (meteredOnce) return;
          meteredOnce = true;
          meter(key, ms / MS_PER_MINUTE);
        };
        // #2836 — wall-clock backstop: when the cap elapses the timer itself
        // stops the provider and meters the cap, also while the consumer is
        // still busy with the last delta, so the cap holds by construction
        // rather than by courtesy. Long caps are armed in steps below Node's
        // timer limit, never as one oversized delay (which Node fires at 1 ms).
        let timer: ReturnType<typeof setTimeout> | undefined;
        /** Releases the one outstanding read at the cap; bounded state, no reaction per delta. */
        let wakeAtCap: (() => void) | undefined;
        /** A metering sink that threw inside the timer, rethrown to the consumer. */
        let meterError: unknown;
        let meterFailed = false;
        if (capMs !== undefined) {
          const arm = (remainingMs: number): void => {
            const stepMs = Math.min(remainingMs, MAX_TIMER_DELAY_MS);
            timer = setTimeout(() => {
              const left = remainingMs - stepMs;
              if (left > 0) {
                arm(left);
                return;
              }
              capped = true;
              // Cancellation and the pending read's release never depend on
              // the metering sink: they run first, its failure is kept for
              // the consumer instead of escaping the timer.
              stop();
              try {
                meterOnce(capMs);
              } catch (err) {
                meterFailed = true;
                meterError = err;
              }
              wakeAtCap?.();
            }, stepMs);
            (timer as { unref?: () => void }).unref?.();
          };
          arm(Math.max(0, capMs));
        }
        const endAtCap = (): void => {
          if (meterFailed) throw meterError;
        };
        try {
          // Inside the try: a provider whose iterator cannot even be created
          // still reaches the cleanup in `finally`.
          iterator = source[Symbol.asyncIterator]();
          for (;;) {
            if (capped) return endAtCap();
            const pending = iterator.next();
            const result =
              capMs === undefined
                ? await pending
                : await new Promise<IteratorResult<TranscriptDelta> | typeof CAP_REACHED>((resolve, reject) => {
                    wakeAtCap = () => resolve(CAP_REACHED);
                    pending.then(resolve, reject);
                  }).finally(() => {
                    wakeAtCap = undefined;
                  });
            if (result === CAP_REACHED || capped) {
              pending.catch(() => undefined);
              return endAtCap();
            }
            if (result.done === true) {
              exhausted = true;
              return;
            }
            const elapsedMs = now() - startedAt;
            if (capMs !== undefined && elapsedMs > capMs) {
              meterOnce(capMs);
              stop();
              return;
            }
            lastMeteredMs = elapsedMs;
            yield result.value;
          }
        } finally {
          if (timer !== undefined) clearTimeout(timer);
          detach();
          // A consumer that breaks or throws, a provider error: the provider
          // session ends here too, as a `for await` would have ended it.
          if (!exhausted) stop();
          meterOnce(lastMeteredMs);
        }
      }
      const stream = metered();
      // A consumer that ends the stream before its first `next()` never runs
      // the generator body, so its `finally` does not run either: release the
      // caller's listener and end the provider session here.
      const endBeforeStart = (): void => {
        if (started) return;
        detach();
        controller.abort(new Error('transcription stream stopped'));
      };
      const ret = stream.return.bind(stream);
      const thr = stream.throw.bind(stream);
      stream.return = (value) => {
        endBeforeStart();
        return ret(value);
      };
      stream.throw = (err: unknown) => {
        endBeforeStart();
        return thr(err);
      };
      return stream;
    },
  };
}

/** Billed minutes for a batch call: the provider-reported duration, falling
 *  back to the last segment's end offset, else 0 (metered as free rather than
 *  guessed — an unknown duration must not invent spend). */
function billedMinutesFromTranscript(transcript: Transcript): number {
  const ms =
    transcript.durationMs ??
    transcript.segments.reduce<number>(
      (max, s) => (s.endMs !== undefined && s.endMs > max ? s.endMs : max),
      0,
    );
  return ms / MS_PER_MINUTE;
}
