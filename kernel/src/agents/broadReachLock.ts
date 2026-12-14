import type { Request, Response } from 'express';

/**
 * #2459 N6a, ADR-0401 — the broad-reach checks (ADR-0388) read the current
 * grants, team edges and availability, and the route writes afterwards. Two
 * such requests at the same time could each pass their check against the
 * state before the other one's write: "add member" and "grant on member"
 * together both pass without a confirmation, although their sum needs one.
 *
 * Every route that runs a broad-reach check wraps its handler in
 * {@link withBroadReachLock}: check and write of one request finish before
 * the next request's check starts. The lock is bound to the handler, not to
 * the response: a client that disconnects does not release it while the
 * handler still runs. A handler that hangs releases it after
 * {@link BROAD_REACH_LOCK_MAX_HOLD_MS}, logged.
 *
 * In process: one kernel serves one instance. Several kernel processes on
 * one database would each have their own lock (the residual ADR-0401 names).
 */
export const BROAD_REACH_LOCK_MAX_HOLD_MS = 60_000;

let tail: Promise<void> = Promise.resolve();

/** Wait for every earlier holder; resolves with the release of this one (idempotent). */
export function acquireBroadReachLock(maxHoldMs: number = BROAD_REACH_LOCK_MAX_HOLD_MS): Promise<() => void> {
  let resolveHeld!: () => void;
  const held = new Promise<void>((resolve) => {
    resolveHeld = resolve;
  });
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    resolveHeld();
  };
  const ready = tail.then(() => {
    const timer = setTimeout(() => {
      if (released) return;
      console.error(`[broad-reach] a gated request held the lock longer than ${String(maxHoldMs)} ms; released`);
      release();
    }, maxHoldMs);
    timer.unref?.();
    return (): void => {
      clearTimeout(timer);
      release();
    };
  });
  tail = tail.then(() => held);
  return ready;
}

type Handler = (req: Request, res: Response) => Promise<void>;

/** The handler, run while holding the lock; released when it settles. */
export function withBroadReachLock(handler: Handler): Handler {
  return async (req, res) => {
    const release = await acquireBroadReachLock();
    try {
      await handler(req, res);
    } finally {
      release();
    }
  };
}
