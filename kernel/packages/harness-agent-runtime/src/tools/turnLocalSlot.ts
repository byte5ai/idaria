import { agentTurnKeyEnded, currentAgentTurnKey, turnContext } from '../turnContext.js';

/** Slot for values stored with no turn id (outside a turn, tests). */
const NO_TURN = '';

/** Turns with an undrained value kept before entries of ended turns are dropped. */
export const MAX_PENDING_TURNS = 256;

interface Entry<T> {
  readonly value: T;
  /** The agent turn the value was stored in (`currentAgentTurnKey()`). */
  readonly agentTurn: object | null | undefined;
}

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
 * Bounded without touching a running turn: a turn drains its values when it
 * ends, and one that ended without draining (it failed first) leaves an entry
 * behind. Once {@link MAX_PENDING_TURNS} turns hold a value, a new turn's
 * value first drops every entry whose agent turn has ended. An entry of a
 * running turn, or of a call no agent turn encloses, is never dropped: when
 * only such entries are left the map grows past the cap and the overflow is
 * logged.
 */
export class TurnLocalSlot<T> {
  readonly #byTurn = new Map<string, Entry<T>>();
  #overflowLogged = false;

  /** The active turn's value, if it stored one. */
  get(): T | undefined {
    return this.#byTurn.get(currentKey())?.value;
  }

  has(): boolean {
    return this.#byTurn.has(currentKey());
  }

  /** Store `value` for the active turn, replacing what it stored before. */
  set(value: T): void {
    const key = currentKey();
    if (!this.#byTurn.has(key) && this.#byTurn.size >= MAX_PENDING_TURNS) this.#dropEndedTurns();
    this.#byTurn.set(key, { value, agentTurn: currentAgentTurnKey() });
  }

  /** Return and forget the active turn's value. */
  take(): T | undefined {
    const key = currentKey();
    const entry = this.#byTurn.get(key);
    this.#byTurn.delete(key);
    return entry?.value;
  }

  /** Number of turns holding an undrained value (tests, diagnostics). */
  get pendingTurns(): number {
    return this.#byTurn.size;
  }

  #dropEndedTurns(): void {
    for (const [key, entry] of this.#byTurn) {
      if (agentTurnKeyEnded(entry.agentTurn)) this.#byTurn.delete(key);
    }
    if (this.#byTurn.size < MAX_PENDING_TURNS) {
      this.#overflowLogged = false;
      return;
    }
    if (this.#overflowLogged) return;
    this.#overflowLogged = true;
    console.warn(
      `[turn-local-slot] ${String(this.#byTurn.size)} turns not known to have ended hold a value (cap ${String(MAX_PENDING_TURNS)}); keeping them all`,
    );
  }
}

function currentKey(): string {
  return turnContext.currentTurnId() ?? NO_TURN;
}
