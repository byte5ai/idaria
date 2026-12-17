/**
 * Mid-turn steering bus — a process-local registry that lets an out-of-band
 * HTTP request (`POST /chat/steer`) inject an extra user message into a chat
 * turn that is *already running* its server-side iteration loop.
 *
 * Steering belongs to one turn. The route only knows the session, so each
 * session key holds the newest turn that began under it; an older turn of the
 * same session that is still running (a turn the user stopped in the browser
 * keeps running in the kernel) can neither drain nor end the newer turn's
 * registration.
 *
 * Lifecycle:
 *   1. `AgentRuntime.chatStream` calls {@link SteeringBus.beginTurn} when a turn
 *      starts and {@link SteeringBus.endTurn} from its `finally` block.
 *   2. The `/chat/steer` route calls {@link SteeringBus.enqueue}. While the
 *      session's turn takes steers the message is buffered; otherwise the
 *      caller is told no turn is live (HTTP 409) so it can fall back to
 *      sending a normal new turn.
 *   3. At the top of every iteration the loop calls {@link SteeringBus.drain}
 *      and folds any buffered messages into the chat before the next
 *      model call.
 *   4. Before the turn answers for good (a model round without tool use, or
 *      the forced last round) the loop calls {@link SteeringBus.seal}. From
 *      then on `enqueue` answers "not live", so a message that can no longer
 *      reach the model is never acknowledged. A message buffered while the
 *      model wrote its answer keeps the turn open for one more iteration.
 *
 * Single-process by design: the agent runtime loop and the HTTP route share one
 * Node process, so a module-level singleton is sufficient. A multi-instance
 * deployment with sticky sessions (a session pinned to one instance) stays
 * correct; a fan-out deployment would need a shared bus (Redis / Postgres
 * LISTEN-NOTIFY) — out of scope for this slice.
 *
 * The bus deliberately holds no message history and no PII beyond the transient
 * in-flight buffer, which is cleared on `endTurn` and on each `drain`.
 */

/**
 * Max buffered steer messages per live turn. A hammering client can't grow the
 * buffer without bound — the oldest entries are dropped beyond this cap.
 */
const MAX_QUEUED_PER_TURN = 8;

/** Max accepted length (chars) of a single steer message. */
export const MAX_STEER_LENGTH = 4000;

export interface SteerEnqueueResult {
  /** True when a turn was live and the message was buffered. */
  live: boolean;
  /** Number of messages now buffered for this turn (0 when not live). */
  queued: number;
}

interface SteeredTurn {
  readonly turnId: string;
  /** False once the turn was sealed: it takes no further steers. */
  open: boolean;
  queue: string[];
}

export class SteeringBus {
  /** Session key → the newest turn that began under it. */
  private readonly turns = new Map<string, SteeredTurn>();

  /** Register `turnId` as the steerable turn of session `key`. It replaces an
   *  older turn of the same session, whose unread buffer is dropped so it
   *  cannot leak forward. */
  beginTurn(key: string, turnId: string): void {
    this.turns.set(key, { turnId, open: true, queue: [] });
  }

  /** Drop the registration of `turnId`. A no-op when a newer turn of the same
   *  session has replaced it. Idempotent. */
  endTurn(key: string, turnId: string): void {
    if (this.turns.get(key)?.turnId === turnId) this.turns.delete(key);
  }

  /** Whether the session's turn takes steers now. */
  isLive(key: string): boolean {
    return this.turns.get(key)?.open === true;
  }

  /**
   * Buffer a steer message for the session's turn under `key`. Returns whether
   * that turn takes steers (so the caller can 409 + fall back) and the
   * resulting queue depth. No-op for an empty message or when no turn takes
   * steers.
   */
  enqueue(key: string, text: string): SteerEnqueueResult {
    const trimmed = text.trim();
    const turn = this.turns.get(key);
    const live = turn?.open === true;
    if (!turn || !live || trimmed.length === 0) {
      return { live, queued: 0 };
    }
    turn.queue.push(trimmed.slice(0, MAX_STEER_LENGTH));
    while (turn.queue.length > MAX_QUEUED_PER_TURN) turn.queue.shift();
    return { live: true, queued: turn.queue.length };
  }

  /** Return and clear all messages buffered for `turnId` (FIFO order). Empty
   *  for a turn a newer one of the same session has replaced. */
  drain(key: string, turnId: string): string[] {
    const turn = this.turns.get(key);
    if (!turn || turn.turnId !== turnId || turn.queue.length === 0) return [];
    const queue = turn.queue;
    turn.queue = [];
    return queue;
  }

  /**
   * Stop taking steers for `turnId` when nothing is buffered for it. Returns
   * false when messages are waiting: the turn stays open and the caller must
   * run another iteration that drains them. True once the turn takes no
   * steers (also when it was sealed before or is no longer registered).
   */
  seal(key: string, turnId: string): boolean {
    const turn = this.turns.get(key);
    if (!turn || turn.turnId !== turnId || !turn.open) return true;
    if (turn.queue.length > 0) return false;
    turn.open = false;
    return true;
  }
}

/** Process-wide singleton shared by the agent runtime loop and the chat route. */
export const steeringBus = new SteeringBus();
