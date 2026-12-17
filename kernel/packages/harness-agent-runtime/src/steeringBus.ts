/**
 * Mid-turn steering bus — a process-local registry that lets an out-of-band
 * HTTP request (`POST /chat/steer`) inject an extra user message into a chat
 * turn that is *already running* its server-side iteration loop.
 *
 * Steering belongs to one turn. A turn holds a registration (a ticket); the
 * route only knows the session, so each session key points at the newest
 * registration made under it. An older turn of the same session that is still
 * running (a turn the user stopped in the browser keeps running in the
 * kernel) keeps draining its own registration but takes no new steers.
 *
 * Every steer is settled exactly once: `applied` when the turn folded it into
 * its model messages, `not_applied` when the registration closed first (the turn
 * ended with a card, an error, an abort or a quarantine), when the buffer cap
 * pushed it out, or when its sender withdrew it. The route answers only then,
 * so an acknowledged steer has reached the model and every other one is
 * reported as not applied.
 *
 * Lifecycle:
 *   1. `POST /chat/stream` reserves a registration ({@link SteeringBus.open})
 *      as soon as the chat's owner check passed and hands the ticket to the
 *      agent runtime through the turn context, so steers sent while the
 *      turn's prelude runs already wait for this turn. A turn that starts
 *      without a ticket (a direct caller) opens its own. Whoever opened the
 *      registration calls {@link SteeringBus.close} when it is done; a
 *      reservation no turn attached to hands the session back to the
 *      registration that took its steers before. A fact check re-entry
 *      seals its registration at once: it takes no new steers.
 *   2. `POST /chat/steer` calls {@link SteeringBus.enqueue}. While the
 *      session's registration takes steers the message is buffered and the
 *      route waits for its outcome; otherwise the caller is told no turn is
 *      live (HTTP 409) so it can fall back to sending a normal new turn.
 *   3. At the top of every iteration the loop calls {@link SteeringBus.drain},
 *      folds the messages into the chat and marks each one applied.
 *   4. Before the turn answers for good (a model round without tool use, or
 *      the forced last round) the loop calls {@link SteeringBus.seal}. From
 *      then on `enqueue` answers "not live". A message buffered while the
 *      model wrote its answer keeps the turn open for one more iteration.
 *
 * Single-process by design: the agent runtime loop and the HTTP route share one
 * Node process, so a module-level singleton is sufficient. A multi-instance
 * deployment with sticky sessions (a session pinned to one instance) stays
 * correct; a fan-out deployment would need a shared bus (Redis / Postgres
 * LISTEN-NOTIFY) — out of scope for this slice.
 *
 * The bus deliberately holds no message history and no PII beyond the transient
 * in-flight buffer, which is cleared on `close` and on each `drain`.
 */

/**
 * Max buffered steer messages per live turn. A hammering client can't grow the
 * buffer without bound — the oldest entries are dropped (not applied) beyond
 * this cap.
 */
const MAX_QUEUED_PER_TURN = 8;

/** Max accepted length (chars) of a single steer message. */
export const MAX_STEER_LENGTH = 4000;

/** How a buffered steer ended. */
export type SteerOutcome = 'applied' | 'not_applied';

export interface SteerEnqueueResult {
  /** True when a turn was live and the message was buffered. */
  live: boolean;
  /** Number of messages now buffered for this turn (0 when not live). */
  queued: number;
  /** Settles once the turn applied the message or can no longer apply it.
   *  Absent when not live. */
  outcome?: Promise<SteerOutcome>;
  /** The sender gave up waiting: drop the message unless it was already
   *  drained. Absent when not live. */
  withdraw?: () => void;
}

/** A buffered steer handed to the turn. */
export interface DrainedSteer {
  readonly text: string;
  /** The turn folded the message into its model messages. */
  applied(): void;
}

interface PendingSteer {
  readonly text: string;
  settled: boolean;
  readonly resolve: (outcome: SteerOutcome) => void;
}

interface Registration {
  readonly ticket: string;
  readonly key: string;
  /** False once the turn was sealed: it takes no further steers. */
  open: boolean;
  queue: PendingSteer[];
  /** Drained but not yet marked applied. */
  readonly inFlight: Set<PendingSteer>;
  /** True once a turn runs on it: opened by the turn itself or attached. */
  started: boolean;
  /** The session's newest registration when this one was opened. */
  readonly previous: Registration | undefined;
}

function settle(steer: PendingSteer, outcome: SteerOutcome): void {
  if (steer.settled) return;
  steer.settled = true;
  steer.resolve(outcome);
}

export class SteeringBus {
  /** Ticket → registration, for every registration not yet closed. */
  private readonly registrations = new Map<string, Registration>();
  /** Session key → the newest registration made under it. */
  private readonly newest = new Map<string, Registration>();
  private nextTicket = 0;

  /** Open a registration for a turn of session `key` and make it the one
   *  that takes the session's steers. An older registration of the session
   *  keeps what it buffered; it only takes no new steers. `reserve` opens it
   *  for a turn that has not started yet (the chat route's): when it closes
   *  before a turn attached, the session's steers go back to the
   *  registration that took them before. */
  open(key: string, options: { reserve?: boolean } = {}): string {
    this.nextTicket += 1;
    const ticket = `steer-${this.nextTicket}`;
    const registration: Registration = {
      ticket,
      key,
      open: true,
      queue: [],
      inFlight: new Set(),
      started: options.reserve !== true,
      previous: this.newest.get(key),
    };
    this.registrations.set(ticket, registration);
    this.newest.set(key, registration);
    return ticket;
  }

  /** `ticket` when it names a registration of session `key` that is not
   *  closed, else undefined (the caller then opens its own). */
  attach(key: string, ticket: string | undefined): string | undefined {
    if (ticket === undefined) return undefined;
    const registration = this.registrations.get(ticket);
    if (registration?.key !== key) return undefined;
    registration.started = true;
    return ticket;
  }

  /** Close the registration: every steer it still holds is settled as not
   *  applied. Idempotent. */
  close(ticket: string): void {
    const registration = this.registrations.get(ticket);
    if (!registration) return;
    this.registrations.delete(ticket);
    if (this.newest.get(registration.key) === registration) {
      // A reservation no turn ran on (a command answered, an upload refused)
      // hands the session back to the turn that took its steers before.
      let previous = registration.started ? undefined : registration.previous;
      while (previous !== undefined && this.registrations.get(previous.ticket) !== previous) {
        previous = previous.previous;
      }
      if (previous !== undefined) this.newest.set(registration.key, previous);
      else this.newest.delete(registration.key);
    }
    registration.open = false;
    for (const steer of registration.queue) settle(steer, 'not_applied');
    for (const steer of registration.inFlight) settle(steer, 'not_applied');
    registration.queue = [];
    registration.inFlight.clear();
  }

  /** Whether the session's turn takes steers now. */
  isLive(key: string): boolean {
    return this.newest.get(key)?.open === true;
  }

  /**
   * Buffer a steer message for the session's newest registration under `key`.
   * Returns whether that turn takes steers (so the caller can 409 + fall back),
   * the resulting queue depth, and the message's outcome. No-op for an empty
   * message or when no turn takes steers.
   */
  enqueue(key: string, text: string): SteerEnqueueResult {
    const trimmed = text.trim();
    const registration = this.newest.get(key);
    const live = registration?.open === true;
    if (!registration || !live || trimmed.length === 0) {
      return { live, queued: 0 };
    }
    let resolve: (outcome: SteerOutcome) => void = () => undefined;
    const outcome = new Promise<SteerOutcome>((r) => {
      resolve = r;
    });
    const steer: PendingSteer = { text: trimmed.slice(0, MAX_STEER_LENGTH), settled: false, resolve };
    registration.queue.push(steer);
    while (registration.queue.length > MAX_QUEUED_PER_TURN) {
      const dropped = registration.queue.shift();
      if (dropped) settle(dropped, 'not_applied');
    }
    const withdraw = (): void => {
      const at = registration.queue.indexOf(steer);
      if (at < 0) return;
      registration.queue.splice(at, 1);
      settle(steer, 'not_applied');
    };
    return { live: true, queued: registration.queue.length, outcome, withdraw };
  }

  /** Return and clear all messages buffered for `ticket` (FIFO order). Each
   *  is settled as applied when the turn calls its `applied()`, or as not
   *  applied when the registration closes first. */
  drain(ticket: string): DrainedSteer[] {
    const registration = this.registrations.get(ticket);
    if (!registration || registration.queue.length === 0) return [];
    const queue = registration.queue;
    registration.queue = [];
    return queue.map((steer) => {
      registration.inFlight.add(steer);
      return {
        text: steer.text,
        applied: () => {
          registration.inFlight.delete(steer);
          settle(steer, 'applied');
        },
      };
    });
  }

  /**
   * Stop taking steers for `ticket` when nothing is buffered for it. Returns
   * false when messages are waiting: the turn stays open and the caller must
   * run another iteration that drains them. True once the turn takes no
   * steers (also when it was sealed before or is no longer registered).
   */
  seal(ticket: string): boolean {
    const registration = this.registrations.get(ticket);
    if (!registration || !registration.open) return true;
    if (registration.queue.length > 0) return false;
    registration.open = false;
    return true;
  }
}

/** Process-wide singleton shared by the agent runtime loop and the chat route. */
export const steeringBus = new SteeringBus();
