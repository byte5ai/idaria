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
} from '@idaria/plugin-api';

import type { AccessScopeResolver, ScopePerson } from './accessScopeResolver.js';
import { sessionCallerPerson, teamsCallerPerson, type AccessScopeIdentityDeps } from './callerIdentity.js';
// The `req.teamsSsoUser` augmentation lives next to the gate that sets it.
import type {} from '../auth/teamsSsoGate.js';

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
const records = new WeakMap<object, RouteCallerRecord | undefined>();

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
  const descriptor = Object.getOwnPropertyDescriptor(req, ROUTE_CALLER_REQUEST_KEY);
  if (descriptor?.get !== readStatedCaller) {
    if (descriptor && descriptor.configurable !== true) return false;
    if (descriptor) delete (req as unknown as Record<string, unknown>)[ROUTE_CALLER_REQUEST_KEY];
    Object.defineProperty(req, ROUTE_CALLER_REQUEST_KEY, {
      get: readStatedCaller,
      enumerable: true,
      configurable: false,
    });
  }
  records.set(req, undefined);
  return true;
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
}

export interface RouteAccess {
  /** For a `session` or `teams-sso` entry of `source`: states the caller and,
   *  with `scope`, refuses one who does not hold it. */
  caller(source: string, kind: RouteCallerKind, scope?: string): RequestHandler;
}

function freezeCaller(kind: RouteCallerKind, person: ScopePerson, scopes: RouteCaller['scopes']): RouteCaller {
  return Object.freeze({
    kind,
    ...(person.principal !== undefined ? { principal: person.principal } : {}),
    administrator: person.administrator,
    scopes: Object.freeze([...scopes]),
  });
}

export function createRouteAccess(deps: RouteAccessDeps): RouteAccess {
  const log = deps.log ?? ((line: string) => console.warn(line));

  async function personOf(req: Request, kind: RouteCallerKind): Promise<ScopePerson> {
    if (kind === 'session') {
      // The session gate ran first; without its claims there is nobody.
      return req.session ? sessionCallerPerson(req.session) : { administrator: false };
    }
    return req.teamsSsoUser ? teamsCallerPerson(deps.identity, req.teamsSsoUser) : { administrator: false };
  }

  return {
    caller(source, kind, scope) {
      return (req, res, next) => {
        if (!claimCallerSlot(req)) {
          next(slotTaken(source));
          return;
        }
        void (async () => {
          const person = await personOf(req, kind);
          if (scope !== undefined) {
            const answer = await deps.resolver.holds(source, scope, person, 'route');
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
          const caller = freezeCaller(kind, person, await deps.resolver.heldScopes(source, person));
          records.set(req, Object.freeze({ pluginId: source, kind, person, caller }));
          next();
        })().catch((err: unknown) => {
          log(
            `[access-scopes] could not state the caller on ${source}: ${err instanceof Error ? err.message : String(err)}`,
          );
          next(err);
        });
      };
    },
  };
}
