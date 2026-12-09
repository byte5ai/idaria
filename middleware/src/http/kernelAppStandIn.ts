import type { IncomingMessage, ServerResponse } from 'node:http';
import { types } from 'node:util';

import type { Express } from 'express';

import { fixIdentityViews } from '../auth/requestIdentity.js';

/**
 * ADR 0447 rule 5, ADR 0408 (#2744) — no request or response of the kernel's
 * express app hands out that app or one of its routes.
 *
 * Express gives every handler the app it runs in (`req.app`, `res.app`) and
 * the matched route (`req.route`). Plugins and channels register handlers, and
 * the contract facades are their way to the kernel, so the kernel replaces both
 * before it mounts anything:
 *
 * - `app` is a stand-in, on the two prototypes express gives every request and
 *   response. It answers the settings express reads while it serves a request,
 *   and nothing else. The kernel has no views, so `res.render` fails with an
 *   error.
 * - `req.route` states the matched path only. It is a fixed property of each
 *   request, set when the request enters the app; a request that does not take
 *   it is not served.
 *
 * ADR 0449 — two more fields of a request are fixed at the same point: the
 * views of the verified identity (`auth/requestIdentity.ts`), and `req.next`,
 * which ends a request and never continues it.
 *
 * A control under ADR 0411, not isolation.
 */

type RenderCallback = (err: Error) => void;

/** What `req.app` and `res.app` are. */
export interface KernelAppStandIn {
  get(setting: string): unknown;
  enabled(setting: string): boolean;
  disabled(setting: string): boolean;
  render(view: string, options: object, callback: RenderCallback): void;
  /** Read by express when a mounted app hands the request back. */
  readonly request: object;
  readonly response: object;
}

function standInFor(app: Express): KernelAppStandIn {
  const standIn: KernelAppStandIn = {
    // One string argument only: with more, express's `get` registers a route.
    get: (setting) => app.get(String(setting)) as unknown,
    enabled: (setting) => app.enabled(String(setting)),
    disabled: (setting) => app.disabled(String(setting)),
    render: (_view, _options, callback) => {
      callback(new Error('the kernel renders no views; send the HTML with res.send'));
    },
    request: app.request,
    response: app.response,
  };
  return Object.freeze(standIn);
}

type Handle = (req: IncomingMessage, res: ServerResponse, done?: (err?: unknown) => void) => void;

/**
 * Gives `req` its own `route`, which keeps the path of what express assigns
 * and cannot be defined again. Throws when the request does not take it: it is
 * a proxy, is not extensible, or already has a fixed `route`, as one the app
 * has served does.
 */
function fixRoute(req: IncomingMessage): void {
  if (types.isProxy(req)) throw new TypeError('the request is a proxy');
  let matched: { readonly path: unknown } | undefined;
  Object.defineProperty(req, 'route', {
    configurable: false,
    enumerable: true,
    get: () => matched,
    set: (route: { readonly path?: unknown } | undefined) => {
      matched = route === undefined ? undefined : Object.freeze({ path: route.path });
    },
  });
}

type Next = (err?: unknown) => void;

/**
 * Gives `req` its own `next`. Express keeps the current `next` there for
 * `res.sendFile`, which reports an error with it, or calls it without one for
 * a path that is no file. Both end the request here: the error as it is, the
 * call without one as a 404. A handler continues a request with the `next` it
 * was called with.
 */
function fixNext(req: IncomingMessage): void {
  const ending = new WeakSet<Next>();
  let current: Next | undefined;
  Object.defineProperty(req, 'next', {
    configurable: false,
    enumerable: true,
    get: () => current,
    set: (next: Next | undefined) => {
      if (next === undefined || ending.has(next)) {
        // A router puts back what it read before it ran.
        current = next;
        return;
      }
      const ends: Next = (err) => {
        next(err instanceof Error ? err : Object.assign(new Error('not found'), { status: 404 }));
      };
      ending.add(ends);
      current = ends;
    },
  });
}

/** What every request gets when it enters the app. Throws when it does not take it. */
function fixRequest(req: IncomingMessage): void {
  fixRoute(req);
  fixNext(req);
  fixIdentityViews(req);
}

/**
 * Replaces `req.app`, `res.app` and `req.route` of `app`, and fixes `req.next`
 * and the identity views. Called once, before the first mount.
 */
export function hideKernelApp(app: Express): void {
  const value = standInFor(app);
  for (const prototype of [app.request, app.response]) {
    Object.defineProperty(prototype, 'app', { configurable: false, enumerable: true, writable: false, value });
    Object.freeze(prototype);
  }
  // Express's app function calls `app.handle` for every request it is given.
  const entry = app as unknown as { handle: Handle };
  const serve = entry.handle.bind(app);
  entry.handle = (req, res, done) => {
    try {
      fixRequest(req);
    } catch (err) {
      // Nothing is served: the caller's terminal handler answers the error.
      if (done === undefined) throw err;
      done(err);
      return;
    }
    serve(req, res, done);
  };
}
