/**
 * Redirect handling of `ctx.http`.
 *
 * The HTTP client is never left to follow a redirect: a hop it follows by
 * itself is a request to a URL the accessor's checks have not seen. The
 * accessor asks for `redirect: 'manual'`, reads the hop here, checks it like
 * a first URL and sends the next request itself. This module holds what the
 * Fetch standard says about the next request: which answers are redirects,
 * how method and body change, and which headers stay behind when the hop
 * leaves the origin.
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
 * Whether an answer is a redirect to follow: one of the five redirect
 * statuses with a location. Any other answer, a 304 or a 3xx without
 * location included, is the caller's to read.
 */
export function isRedirect(response: Response): boolean {
  return REDIRECT_STATUSES.has(response.status) && response.headers.get('location') !== null;
}

/**
 * The URL a redirect answer ({@link isRedirect}) points to, resolved against
 * the URL that was asked; it keeps that URL's fragment when it has none of
 * its own. A location that is not a URL is an error, as in the Fetch
 * standard.
 */
export function redirectTargetOf(response: Response, requested: URL): URL {
  let target: URL;
  try {
    target = new URL(response.headers.get('location') ?? '', requested);
  } catch {
    throw new TypeError(`ctx.http: redirect from '${requested.host}' names no valid URL`);
  }
  if (target.hash === '') target.hash = requested.hash;
  return target;
}

/** Release the connection of an answer nobody reads. */
export async function discardBody(response: Response): Promise<void> {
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
export function markRedirected(response: Response): Response {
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
): RequestInit {
  const method = (init.method ?? 'GET').toUpperCase();
  const becomesGet =
    (status === 303 && method !== 'GET' && method !== 'HEAD') ||
    ((status === 301 || status === 302) && method === 'POST');
  const crossOrigin = from.origin !== to.origin;

  if (status !== 303 && !isReplayable(init.body)) {
    throw new TypeError(
      `ctx.http: redirect ${String(status)} from '${from.host}' cannot be followed, the request body can be read only once`,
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
