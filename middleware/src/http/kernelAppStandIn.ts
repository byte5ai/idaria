import type { Express } from 'express';

/**
 * ADR 0447 rule 5, ADR 0408 (#2744) — no request or response of the kernel's
 * express app hands out that app or one of its routes.
 *
 * Express gives every handler the app it runs in (`req.app`, `res.app`) and
 * the matched route (`req.route`). Plugins and channels register handlers, and
 * the contract facades are their way to the kernel, so the kernel replaces both
 * once, on the two prototypes express gives every request and response, before
 * it mounts anything:
 *
 * - `app` is a stand-in. It answers the settings express reads while it serves
 *   a request, and nothing else. The kernel has no views, so `res.render`
 *   fails with an error.
 * - `req.route` states the matched path only.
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

/** Replaces `req.app`, `res.app` and `req.route` of `app`. Called once, before the first mount. */
export function hideKernelApp(app: Express): void {
  const value = standInFor(app);
  const matched = new WeakMap<object, { readonly path: unknown }>();
  Object.defineProperty(app.request, 'route', {
    configurable: false,
    get(this: object) {
      return matched.get(this);
    },
    set(this: object, route: { readonly path?: unknown } | undefined) {
      if (route === undefined) matched.delete(this);
      else matched.set(this, Object.freeze({ path: route.path }));
    },
  });
  for (const prototype of [app.request, app.response]) {
    Object.defineProperty(prototype, 'app', { configurable: false, enumerable: true, writable: false, value });
    Object.freeze(prototype);
  }
}
