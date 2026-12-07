import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * #2459 N6a — the broad-reach checks (ADR-0388) read the current grants,
 * team edges and availability, and the route writes afterwards. Two such
 * requests at the same time could each pass their check against the state
 * before the other one's write: "add member" and "grant on member" together
 * both pass without a confirmation, although their sum needs one.
 *
 * Every route that runs a broad-reach check takes this lock as middleware:
 * check and write of one request finish before the next request's check
 * starts. It is released when the response is finished or the connection
 * closes, so a handler that answers early releases it early.
 *
 * In process: one kernel serves one instance. Several kernel processes on
 * one database would each have their own lock.
 */
let tail: Promise<void> = Promise.resolve();

/** Wait for every earlier holder; resolves with the release of this one. */
export function acquireBroadReachLock(): Promise<() => void> {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ready = tail.then(() => release);
  tail = tail.then(() => held);
  return ready;
}

/** Express middleware: holds the lock for the rest of the request. */
export const broadReachLock: RequestHandler = (_req: Request, res: Response, next: NextFunction): void => {
  void acquireBroadReachLock().then((release) => {
    let released = false;
    const done = (): void => {
      if (released) return;
      released = true;
      release();
    };
    res.once('finish', done);
    res.once('close', done);
    if (res.writableEnded || res.destroyed) {
      done();
      return;
    }
    next();
  });
};
