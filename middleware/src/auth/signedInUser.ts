/**
 * ADR 0449 rule 1 — the name a kernel route records for what a signed-in person
 * does. There is no substitute name: without a verified session, or without the
 * field in it, the request is refused with 401.
 *
 * Read it at the start of a handler, before the first change and outside the
 * handler's own `try`, so the refusal is the whole answer.
 */

import type { Request } from 'express';

import { sessionOf } from './requestIdentity.js';
import type { SessionClaims } from './sessionJwt.js';

/** Answered as 401 by the kernel's terminal handler. */
export class NotSignedInError extends Error {
  readonly status = 401;

  constructor() {
    super('the request has no signed-in person');
    this.name = 'NotSignedInError';
  }
}

function claimOf(req: Request, claim: 'sub' | 'email'): string {
  const value: SessionClaims[typeof claim] | undefined = sessionOf(req)?.[claim];
  if (!value) throw new NotSignedInError();
  return value;
}

/**
 * Refuses a request without a signed-in person, for a handler that records them
 * as the audit actor (`auditActorFromRequest`).
 */
export function assertSignedIn(req: Request): void {
  claimOf(req, 'email');
}

/** The signed-in person's id at their sign-in provider (claim `sub`). */
export function signedInSub(req: Request): string {
  return claimOf(req, 'sub');
}

/** The signed-in person's e-mail address. */
export function signedInEmail(req: Request): string {
  return claimOf(req, 'email');
}
