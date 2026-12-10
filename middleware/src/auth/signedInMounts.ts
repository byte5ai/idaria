/**
 * ADR 0449 — what the kernel mounts behind its session gate runs only for a
 * request with a verified session.
 *
 * `app.use(path, requireAuth, router)` makes two independent layers. The gate
 * answers for a request without a session; this module makes the second layer
 * hold on its own. Every handler listed after the gate in the same mount call
 * first asks for the kernel's record of the session (`requestIdentity.ts`).
 * Without one the handler is not run and the request moves on, so a public path
 * that passes the gate of a broad mount still reaches its own route, and
 * nothing else does.
 */

import { METHODS } from 'node:http';

import type { Express, RequestHandler } from 'express';

import { apply, fixedWeakSet } from '@idaria/orchestrator/dist/fixedBuiltins.js';

import { sessionOf } from './requestIdentity.js';

const { isArray } = Array;

const ROUTE_METHODS = ['all', ...METHODS.map((method) => method.toLowerCase())];

/** An express error handler is recognised by its four parameters. */
const ERROR_HANDLER_ARITY = 4;

const selfAuthenticatedHandlers = fixedWeakSet<object>();

/**
 * Marks a handler that sits behind the gate on a public path and checks its
 * caller itself. It is run without a session.
 */
export function selfAuthenticated<H extends RequestHandler>(handler: H): H {
  selfAuthenticatedHandlers.add(handler);
  return handler;
}

function signedInOnly(handler: RequestHandler): RequestHandler {
  return (req, res, next) => {
    if (sessionOf(req) === undefined) {
      next();
      return;
    }
    return handler(req, res, next);
  };
}

/**
 * Rewrites the arguments of mount calls: every handler after `gate` is
 * signed-in only. One instance remembers the gate across its calls.
 */
function behindGate(gate: RequestHandler): (args: readonly unknown[]) => unknown[] {
  let behind = false;
  const visit = (arg: unknown): unknown => {
    if (isArray(arg)) return visitAll(arg);
    if (arg === gate) {
      behind = true;
      return arg;
    }
    if (!behind || typeof arg !== 'function') return arg;
    if (arg.length === ERROR_HANDLER_ARITY || selfAuthenticatedHandlers.has(arg)) return arg;
    return signedInOnly(arg as RequestHandler);
  };
  const visitAll = (args: readonly unknown[]): unknown[] => {
    const visited: unknown[] = [];
    for (let i = 0; i < args.length; i++) visited[i] = visit(args[i]);
    return visited;
  };
  return visitAll;
}

type Mount = (...args: unknown[]) => unknown;
type Mounts = Record<string, Mount | undefined>;

/**
 * Applies the rule to every later mount on `app`. Called once, before the first
 * mount. Express builds `app.get` and the other methods on `app.route`, so `use`
 * and `route` cover all of them.
 */
export function guardSignedInMounts(app: Express, gate: RequestHandler): void {
  const mounts = app as unknown as Mounts;
  const { use, route } = mounts as { readonly use: Mount; readonly route: Mount };
  mounts['use'] = (...args) => apply(use, app, behindGate(gate)(args));
  mounts['route'] = (...path) => {
    const created = apply(route, app, path) as Mounts;
    const guarded = behindGate(gate);
    for (let i = 0; i < ROUTE_METHODS.length; i++) {
      const method = ROUTE_METHODS[i] as string;
      const add = created[method];
      if (add) created[method] = (...args) => apply(add, created, guarded(args));
    }
    return created;
  };
}
