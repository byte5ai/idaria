// ADR 0449 — the writer of a request's verified identity, taken once per test
// process as `src/index.ts` takes it at boot. A test that stands in for a gate
// states the caller with these helpers; assigning `req.session` states nobody.

import type { Request, RequestHandler } from 'express';

import { installRequestIdentity } from '../../src/auth/requestIdentity.js';
import type { SessionClaims } from '../../src/auth/sessionJwt.js';

export const requestIdentity = installRequestIdentity();

/** Signs `req` in with `claims` (the routes read only some of them), or out when there are none. */
export function signIn(req: object, claims: object | null | undefined): void {
  requestIdentity.session(req, (claims ?? undefined) as SessionClaims | undefined);
}

/** A bare request that is signed in with `claims`. */
export function signedInRequest(claims: object | undefined, fields: object = {}): Request {
  const req = { ...fields };
  signIn(req, claims);
  return req as unknown as Request;
}

/** The operator of a test that does not care who is signed in. */
export const TEST_OPERATOR = { sub: 'test-operator', email: 'operator@example.com' } as const;

/** Stands in for the session gate: every request is signed in with `claims`. */
export function signedInAs(claims: object = TEST_OPERATOR): RequestHandler {
  return (req, _res, next) => {
    signIn(req, claims);
    next();
  };
}
