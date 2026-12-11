/**
 * ADR 0449 rule 5 — `serve` runs only for a request with the kernel's record of
 * a `session` or `teams-sso` caller. It is called from here and is no layer of
 * its own, so a refusal leaves nothing behind it to continue with.
 */

import type { RequestHandler } from 'express';

import { sessionOf, teamsSsoUserOf } from './requestIdentity.js';

export function verifiedCallerOnly(auth: 'session' | 'teams-sso', serve: RequestHandler): RequestHandler {
  const callerOf = auth === 'session' ? sessionOf : teamsSsoUserOf;
  return (req, res, next) => {
    if (callerOf(req) === undefined) {
      res.status(401).json({ code: 'auth.missing', message: 'no session' });
      return;
    }
    return serve(req, res, next);
  };
}
