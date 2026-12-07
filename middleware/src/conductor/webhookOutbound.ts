import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';

import { fetch as undiciFetch } from 'undici';

import { followRedirects } from '../platform/httpRedirect.js';
import { createGuardedAgent, isPublicIp } from '../platform/ssrfGuard.js';

/**
 * Shared outbound-HTTP plumbing for Conductor webhooks (issue #437): the
 * run-lifecycle dispatcher (`webhookDispatcher.ts`) and the ad-hoc `webhook.post`
 * Designer action both call `postWebhook`, so the SSRF guard and request shape
 * never drift between the two call sites.
 *
 * Reuses the SAME defence `httpAccessor.ts` applies to plugin `public-web` scans
 * (see `platform/ssrfGuard.ts`): a literal-IP pre-check up front (never triggers
 * DNS), plus a guarded undici `Agent` whose custom `lookup` re-validates every
 * resolved address at connect time — closing the DNS-rebinding gap a hostname
 * allow-check alone would leave open.
 *
 * Redirects (#2519) are followed hop by hop (`platform/httpRedirect.ts`), never
 * by the HTTP client: every hop passes `assertOutboundUrlAllowed` like the first
 * URL before anything is sent to it, so neither the body nor the signature
 * header reaches a hop that fails the check. An endpoint that redirects (http to
 * https, a moved path) keeps working.
 */

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BODY_BYTES = 64 * 1024;

/** Thrown for any URL a Conductor webhook may not target (bad scheme, private /
 *  loopback / link-local / metadata address). Callers surface this as a 4xx. */
export class WebhookUrlNotAllowedError extends Error {}

/** Validate scheme + literal-IP host. Does NOT resolve DNS — the guarded agent in
 *  `postWebhook` re-checks every resolved address at connect time, so a hostname
 *  that later rebinds to a private address is still blocked. */
export function assertOutboundUrlAllowed(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new WebhookUrlNotAllowedError(`invalid URL '${rawUrl}'`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new WebhookUrlNotAllowedError(`only http/https URLs are permitted (got '${parsed.protocol}')`);
  }
  const rawHost = parsed.hostname.toLowerCase();
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  if (isIP(host) !== 0 && !isPublicIp(host)) {
    throw new WebhookUrlNotAllowedError(`'${host}' is a private, loopback, link-local or otherwise non-public address`);
  }
  return parsed;
}

/** `sha256=<hex>` HMAC over the exact bytes sent — the receiver recomputes it over
 *  the raw request body it read, mirroring the inbound route's own verification. */
export function signWebhookBody(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

export interface PostWebhookResult {
  ok: boolean;
  status: number;
  bodySnippet: string;
}

/** One sentence for a non-2xx response. The body is the only diagnosis the
 *  receiver offers, so it is kept — but an empty one must not leave the dangling
 *  `http 500: ` the delivery log showed before #1704. Lives here, with the type
 *  it reads, rather than in the dispatcher that happens to call it. */
export function describeHttpFailure(result: PostWebhookResult): string {
  const snippet = result.bodySnippet.trim();
  return snippet ? `http ${String(result.status)}: ${snippet}` : `http ${String(result.status)}`;
}

/**
 * POST `body` to `url` behind the SSRF-guarded dispatcher, with the signature +
 * delivery headers already attached by the caller. A redirect is followed hop by
 * hop, each hop checked like `url`. Throws `WebhookUrlNotAllowedError` (pre-check,
 * or a hop that fails it), a `TypeError` for too many hops, or lets a network/guard
 * error (DNS rebind, timeout, connection refused) propagate — callers treat any
 * throw or a non-2xx `status` as a failed attempt.
 */
export async function postWebhook(
  input: {
    url: string;
    headers: Record<string, string>;
    body: string;
    timeoutMs?: number;
  },
  /** Test seam: the transport. Production leaves it unset (undici's fetch). */
  deps: { fetchImpl?: typeof undiciFetch } = {},
): Promise<PostWebhookResult> {
  const doFetch = deps.fetchImpl ?? undiciFetch;
  const first = assertOutboundUrlAllowed(input.url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const dispatcher = createGuardedAgent();
  try {
    // The guarded Agent's `lookup` re-validates every resolved address before undici
    // connects to it — a rebind between `assertOutboundUrlAllowed` and now is refused
    // there (as a plain connect error), not silently permitted. The timeout covers
    // the whole chain of hops.
    const res = await followRedirects({
      first,
      init: { method: 'POST', headers: input.headers, body: input.body },
      who: 'webhook',
      send: (url, hopInit) =>
        doFetch(url.href, {
          ...(hopInit as Parameters<typeof undiciFetch>[1]),
          dispatcher,
          signal: controller.signal,
        }),
      checkHop: (next) => {
        assertOutboundUrlAllowed(next.href);
      },
    });
    const text = await res.text().catch(() => '');
    return { ok: res.status >= 200 && res.status < 300, status: res.status, bodySnippet: text.slice(0, MAX_RESPONSE_BODY_BYTES) };
  } finally {
    clearTimeout(timer);
    // One dispatcher per call: its idle sockets are released now, not at their timeout.
    void dispatcher.close().catch(() => undefined);
  }
}
