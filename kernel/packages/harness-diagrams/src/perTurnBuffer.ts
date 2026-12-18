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
 * order their calls finished. A drain returns them in the order of the calls
 * instead (`sequence`, the kernel's `NativeToolCallContext.callSequence`),
 * which is the order the answer text announces them in.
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
  /** Undefined when the host stated none: such an output keeps its arrival
   *  order and comes after every output with a sequence. */
  readonly sequence: number | undefined;
}

function bySequence<T>(a: Filed<T>, b: Filed<T>): number {
  if (a.sequence === b.sequence) return 0;
  if (a.sequence === undefined) return 1;
  if (b.sequence === undefined) return -1;
  return a.sequence - b.sequence;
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
   * Return and forget the outputs of `turnId`, in the order of their calls
   * (equal or missing sequences keep arrival order); undefined when it has none.
   */
  drain(turnId: string | undefined): T[] | undefined {
    const key = turnId ?? NO_TURN;
    const filed = this.#byTurn.get(key);
    if (!filed) return undefined;
    this.#byTurn.delete(key);
    return filed.sort(bySequence).map((entry) => entry.item);
  }

  /** Number of turns holding undrained outputs (tests, diagnostics). */
  get pendingTurns(): number {
    return this.#byTurn.size;
  }
}
