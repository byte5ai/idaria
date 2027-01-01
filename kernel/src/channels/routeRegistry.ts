import type {
  Express,
  NextFunction,
  Request,
  RequestHandler,
  Response,
  Router,
} from 'express';

import type { HttpMethod } from '@idaria/channel-sdk';
import { clearStatedCaller } from '../accessScopes/routeAccess.js';
import { publicPaths } from '../auth/publicPaths.js';
import { sessionOf } from '../auth/requestIdentity.js';
import {
  transitionEntryFor,
  type ChannelRouteKind,
  type ChannelRouteTransitionEntry,
} from './channelRouteTransition.js';

/**
 * Per-channel Express route mount. Express itself has no clean way to
 * un-register middleware, so we use an indirection: every channel-owned route
 * is mounted ONCE at first registration and reads its handler from a mutable
 * per-route record plus a per-channel `active` flag. Deactivate flips the flag;
 * the handler short-circuits with 503 afterwards. Re-activation flips it back,
 * and a re-registration by the same channel (hot-reinstall) rebinds the handler
 * in place rather than mounting a second, shadowed route.
 *
 * When a future slice adds dynamic load/unload we can swap this out for a
 * mutable `app.use` router-swap variant.
 *
 * ADR 0452 — a channel route runs only with a verified session. The kernel
 * composes the check into every mount; the plugin's handler is called from
 * inside it, never as a step after it (ADR 0449 rule 5). Without a session a
 * request reaches the handler only on a path of the kernel's public path list
 * (the route authenticates itself, ADR 0105) or through a registration on the
 * closed transition list (`channelRouteTransition.ts`). A session record a
 * kernel gate already stated for the request counts; otherwise the mount runs
 * the gate. Order per mount: active flag (503) → caller cleared (ADR 0424) →
 * listed path, or session record, or session check → handler.
 */

/** The kernel's session check without a public-path short-circuit
 *  (`createSessionGate`). Resolved at registration, like the plugin route
 *  registry's `sessionAuth`. */
export type ChannelSessionGateResolver = () => RequestHandler | undefined;

export interface ExpressRouteRegistryOptions {
  /** Required: a registry without a session check would serve every channel
   *  route to anyone. */
  readonly sessionGate: ChannelSessionGateResolver;
}

interface RouteMount {
  method: HttpMethod;
  path: string;
  channelId: string;
  handler: RequestHandler;
  readonly transition: ChannelRouteTransitionEntry | undefined;
  readonly sessionGate: RequestHandler;
}

interface RouterMount {
  prefix: string;
  channelId: string;
  router: Router;
  readonly transition: ChannelRouteTransitionEntry | undefined;
  readonly sessionGate: RequestHandler;
}

type ChannelMount = RouteMount | RouterMount;

function isKernelPublicPath(url: string): boolean {
  return publicPaths().some((pattern) => pattern.test(url));
}

/**
 * A path of the kernel's closed public path list. Both the URL the request
 * arrived with (what `requireAuth` matches) and the path this mount serves now
 * must be on it, so a request a handler before it rewrote is not served here as
 * the public path it once was.
 */
function onKernelPublicPath(req: Request): boolean {
  return isKernelPublicPath(req.originalUrl) && isKernelPublicPath(req.baseUrl + req.path);
}

/**
 * #2762 — a path the channel's router serves: a layer of its stack matches it
 * (a router-level middleware without a path matches every path). A router
 * mounted at a broad prefix (Teams at `/api`) answers `channel.inactive` only
 * there; any other request goes on to the kernel's handlers.
 */
function routerServesPath(router: Router, path: string): boolean {
  return router.stack.some((layer) => (layer as unknown as { match(path: string): boolean }).match(path));
}

function servedWithoutSession(mount: ChannelMount, req: Request): boolean {
  if (mount.transition?.methods.includes(req.method) === true) return true;
  return onKernelPublicPath(req);
}

export class ExpressRouteRegistry {
  /** Keyed by `${method} ${path}` — the Express dispatch key. */
  private readonly routeMounts = new Map<string, RouteMount>();
  /** Keyed by mount prefix. */
  private readonly routerMounts = new Map<string, RouterMount>();
  private readonly activeByChannel = new Map<string, boolean>();

  /** ADR 0447 rule 5 (#2744) — the kernel's app, never readable from outside. */
  readonly #app: Express;
  readonly #sessionGate: ChannelSessionGateResolver;

  constructor(app: Express, options: ExpressRouteRegistryOptions) {
    this.#app = app;
    this.#sessionGate = options.sessionGate;
  }

  /** ADR 0452 — the session check every mount composes; fails closed when the
   *  kernel has not built it yet. */
  private resolveSessionGate(kind: ChannelRouteKind, path: string, channelId: string): RequestHandler {
    const gate = this.#sessionGate();
    if (!gate) {
      throw new Error(
        `ExpressRouteRegistry: channel '${channelId}' registered ${kind} '${path}' before the kernel's session check exists`,
      );
    }
    return gate;
  }

  /**
   * ADR 0452 — runs `serve` for a request with a verified session, or on a
   * listed path. `serve` is called from inside the check, so a refusal leaves
   * nothing behind it to continue with (ADR 0449 rule 5).
   */
  private dispatch(
    mount: ChannelMount,
    req: Request,
    res: Response,
    next: NextFunction,
    serve: () => void,
  ): void {
    if (!this.activeByChannel.get(mount.channelId)) {
      if ('router' in mount && !routerServesPath(mount.router, req.path)) {
        next();
        return;
      }
      this.sendChannelInactive(res);
      return;
    }
    // ADR 0424 §7 — a channel route states no caller.
    if (!clearStatedCaller(req)) {
      next(new Error(`[access-scopes] req.idariaCaller could not be cleared on ${mount.channelId}`));
      return;
    }
    if (servedWithoutSession(mount, req)) {
      serve();
      return;
    }
    // A kernel gate already verified this request (the blanket `/api` gate):
    // its record is the kernel's own (ADR 0449), so it is not verified again.
    if (sessionOf(req) !== undefined) {
      serve();
      return;
    }
    let settled = false;
    const verified = (refusal?: unknown): void => {
      // One answer per check: a gate that continues twice does not serve twice.
      if (settled) return;
      settled = true;
      if (refusal !== undefined) {
        next(refusal);
        return;
      }
      if (sessionOf(req) === undefined) {
        res.status(401).json({ code: 'auth.missing', message: 'no session' });
        return;
      }
      serve();
    };
    void Promise.resolve(mount.sessionGate(req, res, verified)).catch((err: unknown) => {
      next(err);
    });
  }

  register(
    channelId: string,
    method: HttpMethod,
    path: string,
    handler: RequestHandler,
  ): void {
    const key = `${method} ${path}`;
    const existing = this.routeMounts.get(key);
    if (existing) {
      if (existing.channelId !== channelId) {
        throw new Error(
          `route '${key}' already owned by channel '${existing.channelId}'`,
        );
      }
      // Same channel re-registering (hot-reinstall): rebind in place.
      // Every hot-swap path (config reactivate, version upload) deactivates
      // then re-activates the channel, which re-runs the plugin's activate()
      // and lands here. The mounted wrapper reads `mount.handler` on each
      // dispatch, so overwriting it swaps the freshly-loaded module's handler
      // in — no second, shadowing app.<method>() mount (#395).
      existing.handler = handler;
      this.activeByChannel.set(channelId, true);
      console.log(`[channels] route rebound ${key} (channel=${channelId})`);
      return;
    }

    const mount: RouteMount = {
      method,
      path,
      channelId,
      handler,
      transition: transitionEntryFor(channelId, 'route', path),
      sessionGate: this.resolveSessionGate('route', path, channelId),
    };
    const wrapper: RequestHandler = (
      req: Request,
      res: Response,
      next: NextFunction,
    ) => {
      this.dispatch(mount, req, res, next, () => {
        void Promise.resolve(mount.handler(req, res, next)).catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          console.error(
            `[channel:${mount.channelId}] unhandled route error on ${method} ${path}:`,
            message,
          );
          // CHN-19 — a fixed text; the detail is in the log line above (#2763).
          if (!res.headersSent) {
            res.status(500).json({
              code: 'channel.handler_failed',
              message: 'the channel could not handle this request',
            });
          }
        });
      });
    };

    switch (method) {
      case 'GET':
        this.#app.get(path, wrapper);
        break;
      case 'POST':
        this.#app.post(path, wrapper);
        break;
      case 'PUT':
        this.#app.put(path, wrapper);
        break;
      case 'DELETE':
        this.#app.delete(path, wrapper);
        break;
      case 'PATCH':
        this.#app.patch(path, wrapper);
        break;
    }

    this.routeMounts.set(key, mount);
    this.activeByChannel.set(channelId, true);
    console.log(
      `[channels] route registered ${method} ${path} (channel=${channelId})`,
    );
  }

  /**
   * Register a full Router under a prefix. Same active-flag gate — requests
   * the router serves return 503 while the channel is inactive — and the same
   * session rule (ADR 0452) for every request under it. Re-registration
   * by the same channel rebinds the router in place, mirroring {@link register}.
   */
  registerRouter(channelId: string, prefix: string, router: Router): void {
    const existing = this.routerMounts.get(prefix);
    if (existing) {
      if (existing.channelId !== channelId) {
        throw new Error(
          `router prefix '${prefix}' already owned by channel '${existing.channelId}'`,
        );
      }
      existing.router = router;
      this.activeByChannel.set(channelId, true);
      console.log(`[channels] router rebound at ${prefix} (channel=${channelId})`);
      return;
    }

    const mount: RouterMount = {
      prefix,
      channelId,
      router,
      transition: transitionEntryFor(channelId, 'router', prefix),
      sessionGate: this.resolveSessionGate('router', prefix, channelId),
    };
    this.#app.use(
      prefix,
      (req: Request, res: Response, next: NextFunction) => {
        this.dispatch(mount, req, res, next, () => {
          mount.router(req, res, next);
        });
      },
    );
    this.routerMounts.set(prefix, mount);
    this.activeByChannel.set(channelId, true);
    console.log(
      `[channels] router registered at ${prefix} (channel=${channelId})`,
    );
  }

  /** Activate a channel's routes. Typically called right after register. */
  setActive(channelId: string, active: boolean): void {
    this.activeByChannel.set(channelId, active);
  }

  /** The answer names no channel: it is given before any session check. The
   *  channel id is in the log line of {@link deactivateChannel}. */
  private sendChannelInactive(res: Response): void {
    res.status(503).json({
      code: 'channel.inactive',
      message: 'this channel is currently deactivated',
    });
  }

  /** Mark every route owned by this channel as inactive (returns 503). */
  deactivateChannel(channelId: string): void {
    this.activeByChannel.set(channelId, false);
    console.log(`[channels] routes deactivated (channel=${channelId})`);
  }

  /** For introspection / dev-tools. */
  describe(): Array<{ method: HttpMethod; path: string; channelId: string; active: boolean }> {
    return Array.from(this.routeMounts.values()).map((r) => ({
      method: r.method,
      path: r.path,
      channelId: r.channelId,
      active: this.activeByChannel.get(r.channelId) ?? false,
    }));
  }
}
