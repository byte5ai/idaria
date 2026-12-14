/**
 * ADR 0424 §6 and §7 — the caller on a plugin route, and the scope check.
 *
 * On EVERY plugin route, whatever its auth mode, the kernel first removes
 * the caller stated so far. On `session` and `teams-sso` routes it then
 * states the caller as `req.idariaCaller` (`RouteCaller`), frozen. The
 * property is an accessor the kernel defines once per request, neither
 * writable nor configurable: it reads the kernel's own record of the request
 * (a `WeakMap` beside the request object), so nothing later in the chain can
 * replace the value, while a request that falls through from one plugin
 * entry to the next still gets that entry's caller.
 *
 * A route registered with `scope` then refuses a caller who does not hold it
 * with `403 access.scope_required`, before the body parser and the router.
 * The body names no scope and no group; the reason goes to the server log.
 */

import type { Request, RequestHandler } from 'express';
import {
  AccessScopeRequiredError,
  ROUTE_CALLER_REQUEST_KEY,
  type RouteCaller,
  type RouteCallerKind,
  type TeamsSsoUser,
} from '@idaria/plugin-api';
import {
  defineProperty,
  fixedMap,
  fixedWeakMap,
  freeze,
  getOwnPropertyDescriptor,
  hasFixedGetter,
  ownFields,
} from '@idaria/orchestrator/dist/fixedBuiltins.js';

import type { AccessScopeResolver, ScopePerson } from './accessScopeResolver.js';
import { sessionCallerPerson, teamsCallerPerson, type AccessScopeIdentityDeps } from './callerIdentity.js';
import { sessionOf, teamsSsoUserOf } from '../auth/requestIdentity.js';

declare module 'express-serve-static-core' {
  interface Request {
    /** ADR 0424 — stated by the kernel on `session` and `teams-sso` plugin
     *  routes only (`routeAccess.ts`). Not writable. */
    readonly idariaCaller?: RouteCaller;
  }
}

/** The kernel's record of one authenticated plugin-route request. */
export interface RouteCallerRecord {
  /** The plugin whose route the kernel authenticated the request for. */
  readonly pluginId: string;
  readonly kind: RouteCallerKind;
  readonly person: ScopePerson;
  readonly caller: RouteCaller;
}

/** Kernel-private: never reachable from the request object itself. */
const records = fixedWeakMap<object, RouteCallerRecord | undefined>();

/** The one getter every request's `idariaCaller` property is defined with. */
function readStatedCaller(this: object): RouteCaller | undefined {
  return records.get(this)?.caller;
}

/** The kernel's record of `req`, for `ctx.accessScopes.routeCallerHolds`. */
export function routeCallerRecordOf(req: unknown): RouteCallerRecord | undefined {
  return typeof req === 'object' && req !== null ? records.get(req) : undefined;
}

/**
 * Make sure `req.idariaCaller` is the kernel's accessor, and clear what it
 * reads. Returns false when a non-configurable property someone else defined
 * is in the way: the request is then refused, never served with that value.
 */
function claimCallerSlot(req: Request): boolean {
  if (!hasFixedGetter(req, ROUTE_CALLER_REQUEST_KEY, readStatedCaller)) {
    const descriptor = getOwnPropertyDescriptor(req, ROUTE_CALLER_REQUEST_KEY);
    if (descriptor && descriptor.configurable !== true) return false;
    if (descriptor) delete (req as unknown as Record<string, unknown>)[ROUTE_CALLER_REQUEST_KEY];
    defineProperty(req, ROUTE_CALLER_REQUEST_KEY, {
      get: readStatedCaller,
      enumerable: true,
      configurable: false,
    });
  }
  records.set(req, undefined);
  return true;
}

/**
 * ADR 0424 §7 — for a plugin route that is not a `session`/`teams-sso` entry
 * of the plugin route registry (a channel plugin's own routes): remove any
 * stated caller. False when it cannot be removed; refuse the request then.
 */
export function clearStatedCaller(req: Request): boolean {
  return claimCallerSlot(req);
}

function slotTaken(source: string): Error {
  return new Error(`[access-scopes] req.idariaCaller was defined non-configurably before the ${source} route — refused`);
}

/**
 * For a `public` or `custom` entry: removes the caller stated so far, so a
 * plugin's `requireRouteScope` refuses there.
 */
export function clearRouteCaller(source: string): RequestHandler {
  return (req, _res, next) => {
    if (!claimCallerSlot(req)) {
      next(slotTaken(source));
      return;
    }
    next();
  };
}

export interface RouteAccessDeps {
  readonly resolver: AccessScopeResolver;
  readonly identity: AccessScopeIdentityDeps;
  readonly log?: (line: string) => void;
  /** Injected for tests. */
  readonly now?: () => number;
}

export interface RouteAccess {
  /** For a `session` or `teams-sso` entry of `source`: states the caller and,
   *  with `scope`, refuses one who does not hold it. */
  caller(source: string, kind: RouteCallerKind, scope?: string): RequestHandler;
}

function freezeCaller(kind: RouteCallerKind, person: ScopePerson, scopes: RouteCaller['scopes']): RouteCaller {
  return freeze({
    kind,
    ...(person.principal !== undefined ? { principal: person.principal } : {}),
    administrator: person.administrator,
    scopes: freeze([...scopes]),
  });
}

/** A field the lookup did not state is `undefined`, never inherited. */
function fixedPerson(person: ScopePerson): ScopePerson {
  const own = ownFields(person);
  return own.account ? ownFields({ ...own, account: ownFields(own.account) }) : own;
}

/** How long a Teams caller's person (directory + account lookups) is reused. */
const TEAMS_PERSON_TTL_MS = 30_000;
const TEAMS_PERSON_CACHE_MAX = 1_000;

export function createRouteAccess(deps: RouteAccessDeps): RouteAccess {
  const log = deps.log ?? ((line: string) => console.warn(line));
  const now = deps.now ?? Date.now;
  // A Teams tab fires several requests per page; the person behind one oid is
  // looked up once per TTL, as availability's group snapshot is (30 s).
  const teamsPeople = fixedMap<string, { readonly at: number; readonly person: Promise<ScopePerson> }>();
  // Lookups since the cache was last emptied: never fewer than its entries.
  let lookups = 0;

  function teamsPersonOf(user: TeamsSsoUser): Promise<ScopePerson> {
    const key = `${user.tenantId}\u0000${user.oid}`;
    const cached = teamsPeople.get(key);
    if (cached && now() - cached.at < TEAMS_PERSON_TTL_MS) return cached.person;
    if (lookups >= TEAMS_PERSON_CACHE_MAX) {
      teamsPeople.clear();
      lookups = 0;
    }
    lookups++;
    const person = teamsCallerPerson(deps.identity, user);
    teamsPeople.set(key, { at: now(), person });
    person.catch(() => teamsPeople.delete(key));
    return person;
  }

  async function personOf(req: Request, kind: RouteCallerKind): Promise<ScopePerson> {
    if (kind === 'session') {
      // The session gate ran first; without its claims there is nobody.
      return sessionCallerPerson(sessionOf(req));
    }
    const user = teamsSsoUserOf(req);
    return user ? teamsPersonOf(user) : { administrator: false };
  }

  return {
    caller(source, kind, scope) {
      return (req, res, next) => {
        if (!claimCallerSlot(req)) {
          next(slotTaken(source));
          return;
        }
        void (async () => {
          const person = fixedPerson(await personOf(req, kind));
          const { held, answer } = await deps.resolver.evaluate(
            source,
            person,
            scope !== undefined ? { scopeId: scope, use: 'route' } : undefined,
          );
          if (scope !== undefined && answer !== undefined) {
            if (answer.outcome === 'refused') {
              log(
                `[access-scopes] refused: plugin=${source} scope=${scope} reason=${answer.reason} caller=${kind}:${
                  person.principal ?? (person.account?.id ? `account:${person.account.id}` : 'unnamed')
                }`,
              );
              const refusal = new AccessScopeRequiredError(scope, 'not_held');
              res.status(refusal.status).json(refusal.toResponseBody());
              return;
            }
          }
          const caller = freezeCaller(kind, person, held);
          records.set(req, freeze({ pluginId: source, kind, person, caller }));
          next();
        })().catch((err: unknown) => {
          log(
            `[access-scopes] could not state the caller on ${source}: ${err instanceof Error ? err.message : String(err)}`,
          );
          // Only an error is passed on.
          next(err instanceof Error ? err : new Error('the caller could not be stated'));
        });
      };
    },
  };
}
