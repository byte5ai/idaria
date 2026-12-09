/**
 * ADR 0449 — who a request comes from, as the kernel verified it.
 *
 * The gates (`requireAuth.ts`, `teamsSsoGate.ts`) verify a credential and state
 * the result here, in records beside the request object. Kernel code reads the
 * records ({@link sessionOf}, {@link teamsSsoUserOf}) and never a field of the
 * request. Without a record there is no identity. A record that a later check
 * withdrew is not "nobody" either: reading it throws, so work that started for
 * a person never goes on without one.
 *
 * The writer is a one-time boot handle (ADR 0442): `src/index.ts` takes it when
 * it loads and passes it to the gates only.
 *
 * Plugins read `req.session` and `req.teamsSsoUser`. Both are fixed, read-only
 * views of the records.
 */

import type { TeamsSsoUser } from '@idaria/plugin-api';

import { oneTimeHandle } from '@idaria/orchestrator/dist/bootHandles.js';

import type { SessionClaims } from './sessionJwt.js';

/** A later check took the identity back that a gate had stated for the request. */
export class IdentityWithdrawnError extends Error {
  constructor() {
    super('the identity of this request was withdrawn');
    this.name = 'IdentityWithdrawnError';
  }
}

interface IdentityRecord<T> {
  readonly value: Readonly<T>;
  /** False once a later check withdrew it. */
  readonly stands: boolean;
}
type Records<T> = WeakMap<object, IdentityRecord<T>>;

const sessions: Records<SessionClaims> = new WeakMap();
const teamsSsoUsers: Records<TeamsSsoUser> = new WeakMap();

function standing<T>(records: Records<T>, req: object): Readonly<T> | undefined {
  const record = records.get(req);
  return record?.stands ? record.value : undefined;
}

function read<T>(records: Records<T>, req: object): Readonly<T> | undefined {
  if (records.get(req)?.stands === false) throw new IdentityWithdrawnError();
  return standing(records, req);
}

/**
 * The session claims a kernel gate verified for `req`, or `undefined`. Throws
 * {@link IdentityWithdrawnError} when they were verified once and no longer stand.
 */
export function sessionOf(req: object): Readonly<SessionClaims> | undefined {
  return read(sessions, req);
}

/**
 * The session last verified for `req`, also after it was withdrawn. For the
 * audit trail only: the row of finished work names the person it was done for.
 */
export function lastSessionOf(req: object): Readonly<SessionClaims> | undefined {
  return sessions.get(req)?.value;
}

/** The Teams user a kernel gate verified for `req`; otherwise as {@link sessionOf}. */
export function teamsSsoUserOf(req: object): Readonly<TeamsSsoUser> | undefined {
  return read(teamsSsoUsers, req);
}

function readSession(this: object): Readonly<SessionClaims> | undefined {
  return standing(sessions, this);
}

function readTeamsSsoUser(this: object): Readonly<TeamsSsoUser> | undefined {
  return standing(teamsSsoUsers, this);
}

const VIEWS = { session: readSession, teamsSsoUser: readTeamsSsoUser } as const;

/**
 * Makes `req.session` and `req.teamsSsoUser` the views of the records. Throws
 * when the request has a fixed property of that name that is not the view.
 */
export function fixIdentityViews(req: object): void {
  for (const [name, get] of Object.entries(VIEWS)) {
    if (Object.getOwnPropertyDescriptor(req, name)?.get === get) continue;
    Object.defineProperty(req, name, { configurable: false, enumerable: true, get, set: undefined });
  }
}

/** States what a gate verified. `undefined` withdraws what was stated before. */
export interface RequestIdentityWriter {
  session(req: object, claims: SessionClaims | undefined): void;
  teamsSsoUser(req: object, user: TeamsSsoUser | undefined): void;
}

function state<T extends object>(records: Records<T>, req: object, value: T | undefined): void {
  const before = records.get(req);
  if (before) records.set(req, { ...before, stands: false });
  fixIdentityViews(req);
  if (value !== undefined) records.set(req, { value: Object.freeze({ ...value }), stands: true });
}

export const installRequestIdentity = oneTimeHandle<RequestIdentityWriter>(
  'request identity',
  Object.freeze({
    session: (req: object, claims: SessionClaims | undefined) => {
      state(sessions, req, claims);
    },
    teamsSsoUser: (req: object, user: TeamsSsoUser | undefined) => {
      state(teamsSsoUsers, req, user);
    },
  }),
);
