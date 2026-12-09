// ADR 0449 — a check that cannot finish must not let the request through.

import type { RequestHandler } from 'express';

/** Makes the next read of the request's headers, or every `res.status`, fail. */
export function failingCheck(where: 'headers' | 'status'): RequestHandler {
  return (req, res, next) => {
    const fail = (): never => {
      throw 'route';
    };
    if (where === 'status') {
      res.status = fail;
    } else {
      const { headers } = req;
      let reads = 0;
      Object.defineProperty(req, 'headers', { configurable: true, get: () => (reads++ === 0 ? fail() : headers) });
    }
    next();
  };
}
