/**
 * Pending tool outputs, kept apart per turn (#1961, ADR-0177).
 *
 * A plugin creates one tool instance at activation and every turn shares it.
 * A single instance-wide buffer therefore handed a file or diagram to whichever
 * concurrent turn drained first, even in another user's chat. Outputs are
 * filed under the id of the turn whose tool call produced them, and a drain
 * returns only the finishing turn's entries.
 *
 * The tool calls of one round run at the same time, so outputs arrive in the
 * order their calls finished. A drain returns the outputs of numbered calls in
 * the order of the calls instead (`sequence`, the kernel's
 * `NativeToolCallContext.callSequence`), which is the order the answer text
 * announces them in. An output without a number (its handler was started
 * without a call context: a helper agent's tool, a call a plugin made itself)
 * keeps the place at which it arrived.
 *
 * A call without a turn id (outside a turn, or a host that does not state one)
 * files under {@link NO_TURN}; only a drain without a turn id takes those.
 *
 * Bounded: a turn that never drains (crashed before its end) must not grow the
 * map forever, so the oldest turn is dropped once {@link MAX_PENDING_TURNS}
 * turns hold entries.
 */

/** Bucket for outputs produced with no turn id. */
const NO_TURN = '';

/** Turns with undrained outputs kept at once before the oldest is dropped. */
export const MAX_PENDING_TURNS = 256;

/** An output and the place of the call that produced it. */
interface Filed<T> {
  readonly item: T;
  /** Undefined when the handler got none: such an output keeps its arrival
   *  place. */
  readonly sequence: number | undefined;
}

interface Numbered<T> extends Filed<T> {
  readonly sequence: number;
}

function isNumbered<T>(entry: Filed<T>): entry is Numbered<T> {
  return entry.sequence !== undefined;
}

/**
 * `filed` (arrival order) with the numbered outputs put in call order. Only
 * the places the numbered outputs arrived at are reassigned, so an output
 * without a number stays where it arrived: one that arrived in an earlier
 * round is never moved behind a later numbered one.
 */
function inCallOrder<T>(filed: readonly Filed<T>[]): T[] {
  const numbered = filed.filter(isNumbered).sort((a, b) => a.sequence - b.sequence);
  let next = 0;
  return filed.map((entry) => (isNumbered(entry) ? numbered[next++]! : entry).item);
}

export class PerTurnBuffer<T> {
  readonly #byTurn = new Map<string, Filed<T>[]>();

  /**
   * File `item` under `turnId` (or the no-turn bucket). `sequence` is the
   * place of the producing tool call among the turn's calls.
   */
  push(turnId: string | undefined, item: T, sequence?: number): void {
    const key = turnId ?? NO_TURN;
    const filed: Filed<T> = { item, sequence };
    const existing = this.#byTurn.get(key);
    if (existing) {
      existing.push(filed);
      return;
    }
    if (this.#byTurn.size >= MAX_PENDING_TURNS) {
      const oldest = this.#byTurn.keys().next().value;
      if (oldest !== undefined) this.#byTurn.delete(oldest);
    }
    this.#byTurn.set(key, [filed]);
  }

  /**
   * Return and forget the outputs of `turnId`: numbered ones in the order of
   * their calls (equal sequences keep arrival order), ones without a number at
   * the place they arrived; undefined when it has none.
   */
  drain(turnId: string | undefined): T[] | undefined {
    const key = turnId ?? NO_TURN;
    const filed = this.#byTurn.get(key);
    if (!filed) return undefined;
    this.#byTurn.delete(key);
    return inCallOrder(filed);
  }

  /** Number of turns holding undrained outputs (tests, diagnostics). */
  get pendingTurns(): number {
    return this.#byTurn.size;
  }
}
