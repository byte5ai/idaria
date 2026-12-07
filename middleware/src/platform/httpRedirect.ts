/**
 * Redirect handling of every guarded outbound path: `ctx.http`, the plugin
 * egress guard on the global `fetch` and the Conductor webhooks.
 *
 * The HTTP client is never left to follow a redirect: a hop it follows by
 * itself is a request to a URL the caller's checks have not seen.
 * {@link followRedirects} sends with `redirect: 'manual'`, reads each hop,
 * has it checked like a first URL and sends the next request itself. This
 * module also holds what the Fetch standard says about the next request:
 * which answers are redirects, how method and body change, and which headers
 * stay behind when the hop leaves the origin.
 */

/** Hops followed for one call. The Fetch standard allows 20. */
export const MAX_REDIRECT_HOPS = 10;

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** Headers that describe a body; they go when the body goes. */
const BODY_HEADERS = [
  'content-encoding',
  'content-language',
  'content-length',
  'content-location',
  'content-type',
] as const;

/**
 * Headers that are meant for one origin. The Fetch standard drops
 * `authorization` on a cross-origin hop; a cookie, a proxy credential and an
 * explicit `host` belong to the first origin just the same.
 */
const ORIGIN_BOUND_HEADERS = ['authorization', 'cookie', 'host', 'proxy-authorization'] as const;

/**
 * What this module reads of an answer. The global `Response` and undici's
 * own both have it.
 */
export interface RedirectAnswer {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  readonly body?: { cancel(): Promise<void> } | null;
}

/**
 * Whether an answer is a redirect to follow: one of the five redirect
 * statuses with a location. Any other answer, a 304 or a 3xx without
 * location included, is the caller's to read.
 */
export function isRedirect(response: RedirectAnswer): boolean {
  return REDIRECT_STATUSES.has(response.status) && response.headers.get('location') !== null;
}

/**
 * The URL a redirect answer ({@link isRedirect}) points to, resolved against
 * the URL that was asked; it keeps that URL's fragment when it has none of
 * its own. A location that is not a URL is an error, as in the Fetch
 * standard.
 */
export function redirectTargetOf(response: RedirectAnswer, requested: URL, who = 'ctx.http'): URL {
  let target: URL;
  try {
    target = new URL(response.headers.get('location') ?? '', requested);
  } catch {
    throw new TypeError(`${who}: redirect from '${requested.host}' names no valid URL`);
  }
  if (target.hash === '') target.hash = requested.hash;
  return target;
}

/** Release the connection of an answer nobody reads. */
export async function discardBody(response: RedirectAnswer): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The body was already read or the connection is gone: nothing to release.
  }
}

/**
 * The answer of the last hop, saying what a followed redirect says. Its `url`
 * is already the last hop's; `redirected` would read `false`, because the
 * client itself followed nothing. The answer is changed in place: a copy
 * would be another class than the client's and would lose `url`.
 */
export function markRedirected<R extends RedirectAnswer>(response: R): R {
  Object.defineProperty(response, 'redirected', { value: true, configurable: true });
  return response;
}

function isReplayable(body: unknown): boolean {
  if (body === undefined || body === null) return true;
  if (typeof body === 'string') return true;
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return true;
  if (body instanceof URLSearchParams || body instanceof Blob || body instanceof FormData) return true;
  return false;
}

/**
 * The `init` of the request to the next hop.
 *
 * 303 turns everything but HEAD into a GET, 301 and 302 turn a POST into a
 * GET; the body and its headers go with it. 307 and 308 repeat the request.
 * A body that can be read only once is an error on every status but 303, as
 * in the Fetch standard. A hop to another origin leaves the origin-bound
 * headers behind.
 */
export function initForRedirect(
  init: RequestInit,
  status: number,
  from: URL,
  to: URL,
  who = 'ctx.http',
): RequestInit {
  const method = (init.method ?? 'GET').toUpperCase();
  const becomesGet =
    (status === 303 && method !== 'GET' && method !== 'HEAD') ||
    ((status === 301 || status === 302) && method === 'POST');
  const crossOrigin = from.origin !== to.origin;

  if (status !== 303 && !isReplayable(init.body)) {
    throw new TypeError(
      `${who}: redirect ${String(status)} from '${from.host}' cannot be followed, the request body can be read only once`,
    );
  }
  if (!becomesGet && !crossOrigin) return init;

  const headers = new Headers(init.headers);
  if (becomesGet) for (const name of BODY_HEADERS) headers.delete(name);
  if (crossOrigin) for (const name of ORIGIN_BOUND_HEADERS) headers.delete(name);

  const { body: _body, ...withoutBody } = init;
  return {
    ...(becomesGet ? { ...withoutBody, method: 'GET' } : init),
    headers: [...headers.entries()],
  };
}

export interface FollowRedirectsOptions<R extends RedirectAnswer> {
  /** The URL of the first request; the caller has checked it already. */
  readonly first: URL;
  /** The `init` of the first request. `redirect` is set to `'manual'` here. */
  readonly init: RequestInit;
  /** Sends one request. Never left to follow a redirect by itself. */
  readonly send: (url: URL, init: RequestInit) => Promise<R>;
  /**
   * Checks a hop like a first URL, before anything is sent to it. Throws to
   * refuse the hop; nothing of the request reaches a refused hop.
   */
  readonly checkHop: (url: URL) => void | Promise<void>;
  /** Names the caller in error messages. */
  readonly who: string;
}

/**
 * Follow redirects hop by hop: every hop passes `checkHop` before a request
 * is sent to it, and at most {@link MAX_REDIRECT_HOPS} hops are followed. A
 * hop whose scheme is not http or https is an error, as in the Fetch
 * standard; it is raised after `checkHop`, so a caller's own scheme rule
 * keeps its error. Returns the answer of the last hop, marked as redirected
 * when there was a hop.
 */
export async function followRedirects<R extends RedirectAnswer>(
  options: FollowRedirectsOptions<R>,
): Promise<R> {
  const { send, checkHop, who } = options;
  let current = options.first;
  let hopInit: RequestInit = { ...options.init, redirect: 'manual' };
  for (let hops = 0; ; hops += 1) {
    const response = await send(current, hopInit);
    if (!isRedirect(response)) return hops > 0 ? markRedirected(response) : response;
    // Nobody reads a redirect answer; its connection is released before
    // anything below can throw.
    await discardBody(response);
    const next = redirectTargetOf(response, current, who);
    if (hops >= MAX_REDIRECT_HOPS) {
      throw new TypeError(
        `${who}: more than ${String(MAX_REDIRECT_HOPS)} redirects, last from '${current.host}'`,
      );
    }
    await checkHop(next);
    if (next.protocol !== 'http:' && next.protocol !== 'https:') {
      throw new TypeError(`${who}: redirect from '${current.host}' leaves http and https`);
    }
    hopInit = initForRedirect(hopInit, response.status, current, next, who);
    current = next;
  }
}
