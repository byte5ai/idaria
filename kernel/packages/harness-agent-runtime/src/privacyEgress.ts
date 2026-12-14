/**
 * Deferred privacy finalisation for turns the fact check wraps.
 *
 * A turn behind a Privacy Shield ends with `finalize`: the turn's surrogate
 * map, dataset store and C1 cache are dropped and the receipt row is written
 * (`turn_receipts`, idempotent on the turn id — it cannot be amended later).
 * The fact check runs AFTER the turn produced its answer, and its model
 * requests must use that same map and land in that same receipt. So a turn
 * run on the fact check's behalf does not finalize itself: it hands a
 * {@link PrivacyEgressContinuation} to the wrapper, which verifies through it
 * and then finalizes — exactly once, also when verification fails or the
 * client goes away.
 *
 * Nothing here is kernel-wide state: the hand-over lives on the agent runtime
 * instance, keyed weakly by the caller's input object.
 */

import type { PrivacyReceipt } from '@idaria/plugin-api';
import type { FactCheckPrivacy } from '@idaria/fact-check';

import type { PrivacyTurnHandle } from './privacyHandle.js';

/** Thrown by the fact check privacy view when masking cannot be guaranteed.
 *  The fact check stages catch it and send nothing. */
export class FactCheckEgressBlockedError extends Error {
  constructor(reason: string) {
    super(`[privacy] fact check request not sent — ${reason}`);
    this.name = 'FactCheckEgressBlockedError';
  }
}

/** What a turn's model saw and wrote — recorded by the answer loops. */
export interface TurnWireView {
  /** The user message as the model received it: normalised (an MCP
   *  input-card reply is its label) and masked under the turn's policy. */
  readonly userMessage: string;
  /** The final answer as the model wrote it, before surrogate restore. */
  readonly answer: string;
}

export interface PrivacyEgressContinuation {
  /** The turn id — also the key of the turn's `turn_receipts` row. */
  readonly receiptId: string;
  /**
   * The view the fact check sends through, bound to this turn's handle.
   * `undefined` when the turn's answer is not model prose the fact check may
   * see: the privacy refusal, a server-rendered v4 answer whose model wrote no prose, or a
   * turn that recorded no wire view. The wrapper then skips verification.
   * For a server-rendered answer with prose, the view's answer is that prose
   * — never the rendered rows, real values its model never saw.
   */
  readonly factCheckPrivacy: FactCheckPrivacy | undefined;
  /**
   * `true` when the turn's answer is system data only: Privacy Shield v4
   * rendered it from the turn's tool results and the model wrote no prose
   * around it. Nothing in it is the model's, so there is nothing to verify.
   */
  readonly systemDataOnly: boolean;
  /**
   * Would the turn's prompt-mask policy change `text`? Side-effect free (no
   * map entry, no receipt line). `true` when masking would be blocked.
   */
  maskWouldAlter(text: string): Promise<boolean>;
  /** Surrogates of this turn still present in `text` (see the handle). */
  countUnresolvedSurrogates(text: string): Promise<number>;
  /**
   * Drop the turn's privacy state and persist its receipt. Memoised: every
   * call returns the first call's result, so wrappers may call it from both
   * the happy path and a `finally`.
   */
  finalize(): Promise<PrivacyReceipt | undefined>;
}

export function createPrivacyEgressContinuation(deps: {
  readonly handle: PrivacyTurnHandle;
  readonly receiptId: string;
  /** The turn's wire view, or `undefined` when the fact check must skip. */
  readonly wireView: TurnWireView | undefined;
  /** The answer is system data only (see the continuation's field). */
  readonly systemDataOnly?: boolean;
  /** Finalize the handle and persist the receipt. Must not throw. */
  readonly settle: () => Promise<PrivacyReceipt | undefined>;
}): PrivacyEgressContinuation {
  const { handle } = deps;
  let settled: Promise<PrivacyReceipt | undefined> | undefined;
  const factCheckPrivacy: FactCheckPrivacy | undefined =
    deps.wireView === undefined
      ? undefined
      : {
          wireUserMessage: deps.wireView.userMessage,
          wireAnswer: deps.wireView.answer,
          async admitWireView(): Promise<void> {
            // The wire view already went through the turn's policy, and a
            // second pass would read its placeholders as new values — so
            // nothing is masked. The request still leaves the process: a
            // fact-check-stage call over no new text books it in the receipt.
            const result = await handle.maskUserPrompt('', { stage: 'fact-check' });
            if (result.outcome === 'blocked') {
              throw new FactCheckEgressBlockedError(result.reason);
            }
          },
          async projectForWire(
            text: string,
            identityValues: readonly string[],
          ): Promise<string> {
            if (handle.projectFactCheckText === undefined) {
              throw new FactCheckEgressBlockedError('projection unavailable');
            }
            const result = await handle.projectFactCheckText(text, identityValues);
            // Anything but `masked` — including a provider that answers
            // `disabled` — means the text is not projected: never send it.
            if (result.outcome !== 'masked') {
              throw new FactCheckEgressBlockedError(
                result.outcome === 'blocked' ? result.reason : 'projection unavailable',
              );
            }
            return result.maskedText;
          },
          restore: (text: string) => handle.restorePromptPseudonyms(text),
        };
  return {
    receiptId: deps.receiptId,
    factCheckPrivacy,
    systemDataOnly: deps.systemDataOnly === true,
    async maskWouldAlter(text: string): Promise<boolean> {
      const result = await handle.maskUserPrompt(text, {
        stage: 'fact-check',
        preview: true,
      });
      if (result.outcome === 'blocked') return true;
      return result.outcome === 'masked' && result.maskedText !== text;
    },
    countUnresolvedSurrogates: async (text: string) =>
      (await handle.countUnresolvedSurrogates?.(text)) ?? 0,
    finalize(): Promise<PrivacyReceipt | undefined> {
      settled ??= deps.settle();
      return settled;
    },
  };
}

/**
 * Hand-over between one agent runtime and the wrapper that runs its turns.
 * Keyed by the caller's input object — the wrapper passes the SAME object to
 * `markPrivacyFinalizeHeld`, `runTurn` / `chatStream` and `takePrivacyEgress`.
 * Both collections are weak, so an input the caller drops takes its entries
 * with it.
 */
export class PrivacyEgressHandover {
  private readonly held = new WeakSet<object>();
  private readonly stashed = new WeakMap<object, PrivacyEgressContinuation>();

  /** Ask the next turn run with `input` to defer its privacy finalisation. */
  hold(input: object): void {
    this.held.add(input);
  }

  /** One-shot: true when `input` was held; the mark is consumed, so a later
   *  direct run with the same object finalizes as usual. */
  consumeHold(input: object): boolean {
    return this.held.delete(input);
  }

  stash(input: object, continuation: PrivacyEgressContinuation): void {
    // A continuation nobody took must not be orphaned: its turn state would
    // otherwise outlive the turn until restart.
    const orphan = this.stashed.get(input);
    if (orphan !== undefined) void orphan.finalize();
    this.stashed.set(input, continuation);
  }

  take(input: object): PrivacyEgressContinuation | undefined {
    const continuation = this.stashed.get(input);
    this.stashed.delete(input);
    return continuation;
  }
}
