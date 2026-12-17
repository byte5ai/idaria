import { turnContext } from '../turnContext.js';

/** Slot for values stored with no turn id (outside a turn, tests). */
const NO_TURN = '';

/** Turns with an undrained value kept at once before the oldest is dropped. */
export const MAX_PENDING_TURNS = 256;

/**
 * One value per turn, for a kernel-native tool whose state belongs to the
 * turn that set it (a choice card, follow-up buttons, a slot-picker card, a
 * consent flag, the caller's SSO context).
 *
 * The kernel builds one tool instance per agent and every turn of that agent
 * shares it, whoever sends it and on whichever channel. A single instance
 * field would hand one turn's card (or SSO context) to whichever concurrent
 * turn reads it first.
 * The value is filed under the active turn id (`turnContext.currentTurnId()`)
 * and only that turn reads or takes it back.
 *
 * Bounded: a turn that never drains (it failed before its end) must not grow
 * the map forever, so the oldest turn is dropped once {@link MAX_PENDING_TURNS}
 * turns hold a value.
 */
export class TurnLocalSlot<T> {
  readonly #byTurn = new Map<string, T>();

  /** The active turn's value, if it stored one. */
  get(): T | undefined {
    return this.#byTurn.get(currentKey());
  }

  has(): boolean {
    return this.#byTurn.has(currentKey());
  }

  /** Store `value` for the active turn, replacing what it stored before. */
  set(value: T): void {
    const key = currentKey();
    if (!this.#byTurn.has(key) && this.#byTurn.size >= MAX_PENDING_TURNS) {
      const oldest = this.#byTurn.keys().next().value;
      if (oldest !== undefined) this.#byTurn.delete(oldest);
    }
    this.#byTurn.set(key, value);
  }

  /** Return and forget the active turn's value. */
  take(): T | undefined {
    const key = currentKey();
    const value = this.#byTurn.get(key);
    this.#byTurn.delete(key);
    return value;
  }

  /** Number of turns holding an undrained value (tests, diagnostics). */
  get pendingTurns(): number {
    return this.#byTurn.size;
  }
}

function currentKey(): string {
  return turnContext.currentTurnId() ?? NO_TURN;
}
