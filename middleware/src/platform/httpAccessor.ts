import { isIP } from 'node:net';

import { fetch as undiciFetch, type Dispatcher } from 'undici';

import {
  HttpForbiddenError,
  HttpRateLimitError,
  type HttpAccessor,
} from '@idaria/plugin-api';

import {
  PluginEgressRefusedError,
  buildHostMatcher,
  modelProviderDeniedTo,
} from './pluginEgressGuard.js';
import { DEFAULT_HTTP_RATE_LIMIT_PER_MINUTE } from './httpRateLimit.js';
import {
  MAX_REDIRECT_HOPS,
  discardBody,
  initForRedirect,
  isRedirect,
  markRedirected,
  redirectTargetOf,
} from './httpRedirect.js';
import {
  HttpBlockedAddressError,
  createGuardedAgent,
  isPublicIp,
  publicOnlyLookup,
} from './ssrfGuard.js';
import { createHostTrustAgent } from './tlsTrustDispatcher.js';

/**
 * Per-plugin HTTP accessor. Enforces:
 *   - An effective outbound allow-list resolved from the manifest plus the
 *     operator-selected audit mode (#91).
 *   - A per-minute rolling rate limit via a simple token bucket.
 *   - http(s) only — other URL schemes are rejected.
 *
 * #91 audit modes (only honoured when the manifest declares
 * `permissions.network.web_scanner`):
 *   - `single-host`  — manifest `network.outbound[]` only (the default; also
 *                      the forced mode for every non-web_scanner plugin).
 *   - `allowlist`    — manifest hosts ∪ operator-curated `host_list` hosts.
 *   - `public-web`   — any public host; the SSRF guard (see ssrfGuard.ts)
 *                      hard-blocks private / loopback / link-local / metadata
 *                      addresses at connect time.
 *
 * ADR-0395:
 *   - The per-minute budget is the manifest's
 *     `permissions.network.rate_limit_per_minute`, capped by the kernel
 *     (`httpRateLimit.ts`); 60 without a declaration.
 *   - The operator may add a certificate for one NAMED host of the plugin
 *     (`tlsTrust`). Verification stays on; the certificate is seen only by
 *     connections to that host. An entry for a host the plugin does not name
 *     is ignored, so it can never widen where the plugin may go.
 *
 * Redirects:
 *   - A redirect is never followed by the HTTP client itself. `ctx.http`
 *     follows it hop by hop (`httpRedirect.ts`), and every hop passes the
 *     same checks as the first URL before a request is sent to it. At most
 *     `MAX_REDIRECT_HOPS` hops; one call costs one unit of the budget.
 *
 * Returns `undefined` (at the caller seam) when the plugin declares neither
 * outbound hosts nor `web_scanner` — in that case `ctx.http` is left unset.
 */

export type AuditMode = 'single-host' | 'allowlist' | 'public-web';

/** One host's operator-set TLS trust, as the accessor takes it. */
export interface HttpTlsTrust {
  readonly host: string;
  /** PEM certificates added to the default trust store for `host`. */
  readonly caPem: string;
}

/**
 * The mode a plugin's `ctx.http` runs in and the hosts it NAMES: the manifest
 * hosts, plus the operator's `host_list` hosts in `allowlist` mode. One
 * derivation for the accessor and for every caller that has to know which
 * hosts a plugin names (the TLS trust consent, ADR-0395).
 */
export function namedHttpHosts(opts: {
  outbound: readonly string[];
  webScanner?: boolean;
  auditMode?: AuditMode;
  extraHosts?: readonly string[];
}): { mode: AuditMode; hosts: string[] } {
  // A non-web_scanner plugin is always confined to its manifest allow-list,
  // whatever an `audit_mode` config entry might say.
  const mode: AuditMode = opts.webScanner ? (opts.auditMode ?? 'single-host') : 'single-host';
  // Operator-curated extras count only in `allowlist` mode.
  const hosts =
    mode === 'allowlist' ? [...opts.outbound, ...(opts.extraHosts ?? [])] : [...opts.outbound];
  return { mode, hosts };
}

/** Whether `host` is one of the hosts a plugin names (exact or wildcard). */
export function isNamedHttpHost(named: readonly string[], host: string): boolean {
  return named.some((pattern) => buildHostMatcher(pattern)(host));
}

export function isAuditMode(value: unknown): value is AuditMode {
  return (
    value === 'single-host' ||
    value === 'allowlist' ||
    value === 'public-web'
  );
}

export function createHttpAccessor(opts: {
  agentId: string;
  outbound: readonly string[];
  /** #91 — true iff the manifest declares `permissions.network.web_scanner`.
   *  A non-web_scanner plugin is always confined to `single-host`. */
  webScanner?: boolean;
  /** #91 — operator-selected audit mode. Honoured only when `webScanner`. */
  auditMode?: AuditMode;
  /** #91 — operator-curated extra hosts (from `host_list` setup fields).
   *  Unioned into the effective allow-list only in `allowlist` mode. */
  extraHosts?: readonly string[];
  /** The plugin's per-minute budget: the manifest's declared value, already
   *  capped by the kernel (`resolveDeclaredHttpRateLimit`). Default 60. */
  rateLimitPerMinute?: number;
  /** ADR-0395 — operator-set TLS trust per host. Entries for hosts the plugin
   *  does not name are ignored. */
  tlsTrust?: readonly HttpTlsTrust[];
  /** Test seam: builds the dispatcher of a host with TLS trust. */
  trustDispatcher?: (trust: HttpTlsTrust, opts: { publicOnly: boolean }) => Dispatcher;
  /** Test seam: the fetch used for the guarded public-web path. Production
   *  uses undici's OWN fetch — it must match the guarded undici `Agent`, or
   *  the global (version-skewed) fetch throws "invalid onRequestStart method". */
  guardedFetch?: (url: string, init: Record<string, unknown>) => Promise<Response>;
  /**
   * #575 — "may the CURRENT ROOM reach this host at all", asked per request.
   *
   * Passed in rather than read from the orchestrator's turn context directly,
   * so this module keeps knowing nothing about turns; the caller that builds a
   * plugin context owns that wiring.
   *
   * It can only ever NARROW the manifest allow-list: a host absent from the
   * floor's grants says nothing here, because outbound hosts are granted by the
   * manifest, not by the grant store. Only an explicit prohibition subtracts.
   * Absent ⇒ not enforced, the same rule every other audience guard follows.
   */
  audienceDeniesHost?: (host: string) => Promise<boolean>;
  /**
   * Spec 2042 §5.10 — whether `host` is a model provider endpoint this plugin
   * may not reach. Defaults to the kernel's network sandbox (the installed
   * model providers; a model plugin is exempt). A request through `ctx.http`
   * is the kernel's to the process-wide egress guard, so the block has to be
   * here: no manifest host and no `public-web` mode opens a model provider.
   */
  modelProviderDeniesHost?: (host: string) => boolean;
}): HttpAccessor {
  const { agentId } = opts;
  const limit = opts.rateLimitPerMinute ?? DEFAULT_HTTP_RATE_LIMIT_PER_MINUTE;

  const { mode, hosts: staticHosts } = namedHttpHosts(opts);
  const matchers = staticHosts.map(buildHostMatcher);

  const bucket = new TokenBucket(limit, 60_000);
  const modelProviderDeniesHost =
    opts.modelProviderDeniesHost ?? ((host: string): boolean => modelProviderDeniedTo(agentId, host));

  // The rebinding-safe dispatcher is built once and reused. Only public-web
  // mode needs it — the static-allow-list modes trust the named hosts.
  const guardedAgent = mode === 'public-web' ? createGuardedAgent() : undefined;

  // The guarded path MUST use undici's own fetch (see `guardedFetch` doc).
  const guardedFetch =
    opts.guardedFetch ??
    ((url: string, init: Record<string, unknown>): Promise<Response> =>
      undiciFetch(url, init as Parameters<typeof undiciFetch>[1]) as unknown as Promise<Response>);

  // ADR-0395 — TLS trust only for hosts the plugin names. The dispatchers are
  // built on first use and kept: one connection pool per trusted host. Like
  // the guarded agent they are not closed when the plugin is re-activated;
  // their idle connections time out.
  const trustByHost = new Map<string, HttpTlsTrust>();
  for (const trust of opts.tlsTrust ?? []) {
    const trustHost = trust.host.trim().toLowerCase();
    if (matchers.some((m) => m(trustHost))) trustByHost.set(trustHost, trust);
  }
  const buildTrustDispatcher =
    opts.trustDispatcher ??
    ((trust: HttpTlsTrust, o: { publicOnly: boolean }): Dispatcher =>
      createHostTrustAgent({
        host: trust.host,
        caPem: trust.caPem,
        ...(o.publicOnly ? { lookup: publicOnlyLookup } : {}),
      }));
  const trustDispatchers = new Map<string, Dispatcher>();
  const trustDispatcherFor = (host: string): Dispatcher | undefined => {
    const trust = trustByHost.get(host);
    if (!trust) return undefined;
    const existing = trustDispatchers.get(host);
    if (existing) return existing;
    const created = buildTrustDispatcher(trust, { publicOnly: mode === 'public-web' });
    trustDispatchers.set(host, created);
    return created;
  };

  /**
   * Every rule a URL has to pass before a request is sent to it. Runs for the
   * URL the plugin asked for and again for every redirect hop. Returns the
   * bare host.
   */
  const checkTarget = async (parsed: URL): Promise<string> => {
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new HttpBlockedAddressError(
        agentId,
        parsed.protocol,
        'only http and https URLs are permitted via ctx.http',
      );
    }
    // `URL.hostname` brackets IPv6 literals (`[::1]`); strip them so the
    // host is a bare address for matching and SSRF classification.
    const rawHost = parsed.hostname.toLowerCase();
    const host =
      rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;

    // #575 — the room's prohibition is checked BEFORE the mode branches, so
    // it also binds `public-web`: a web_scanner must not be the way around a
    // host an operator forbade. Also before the rate-limit bucket, so a
    // refused call costs the plugin nothing — same ordering as the egress
    // guard sitting ahead of the dispatch deadline.
    if (opts.audienceDeniesHost && (await opts.audienceDeniesHost(host))) {
      throw new HttpForbiddenError(agentId, host);
    }

    // Spec 2042 §5.10 — models are reached only through the model gateway
    // (`ctx.llm`), in every mode and whatever the manifest lists.
    if (modelProviderDeniesHost(host)) {
      throw new PluginEgressRefusedError(agentId, host, 'model_provider');
    }

    if (mode === 'public-web') {
      // Any public host is permitted; the guarded dispatcher enforces the
      // private-range blocklist at connect time. A literal-IP host never
      // triggers DNS, so reject non-public literal IPs here, up front.
      if (isIP(host) !== 0 && !isPublicIp(host)) {
        throw new HttpBlockedAddressError(
          agentId,
          host,
          'is a private, loopback, link-local or otherwise non-public address',
        );
      }
    } else if (!matchers.some((m) => m(host))) {
      throw new HttpForbiddenError(agentId, host);
    }
    return host;
  };

  /** One request to a URL that passed {@link checkTarget}. */
  const send = async (
    parsed: URL,
    host: string,
    init: RequestInit | undefined,
  ): Promise<Response> => {
    // The request goes to the URL that was parsed and checked, not to
    // whatever the original string reads as a second time.
    const target = parsed.href;
    // ADR-0395 — a named host with operator-set TLS trust goes through its
    // own dispatcher (in `public-web` mode with the same address check as
    // the guarded agent). Plain http has no certificate to trust.
    const trustDispatcher = parsed.protocol === 'https:' ? trustDispatcherFor(host) : undefined;
    if (trustDispatcher) {
      return guardedFetch(target, { ...(await undiciInit(init)), dispatcher: trustDispatcher });
    }
    if (guardedAgent) {
      // undici's own fetch + the undici guarded Agent (see `guardedFetch`).
      return guardedFetch(target, { ...(await undiciInit(init)), dispatcher: guardedAgent });
    }
    return fetch(target, init);
  };

  return {
    async fetch(url: string, callerInit?: RequestInit): Promise<Response> {
      const first = safeParseUrl(url);
      if (!first) {
        throw new TypeError(`ctx.http: invalid URL '${url}'`);
      }
      let host = await checkTarget(first);

      if (!bucket.tryConsume()) {
        throw new HttpRateLimitError(agentId);
      }

      // Every option is read once, here. What is decided below and what the
      // client is handed are then the same values, whatever object the
      // caller passed.
      const init: RequestInit | undefined = callerInit ? { ...callerInit } : undefined;

      // `manual` and `error` are the caller's own choice and follow nothing.
      if (init?.redirect === 'manual' || init?.redirect === 'error') {
        return send(first, host, init);
      }

      // The client never follows a redirect by itself: a hop it followed
      // would be a request to a URL none of the checks above has seen.
      let current = first;
      let hopInit: RequestInit = { ...init, redirect: 'manual' };
      for (let hops = 0; ; hops += 1) {
        const response = await send(current, host, hopInit);
        if (!isRedirect(response)) return hops > 0 ? markRedirected(response) : response;
        // Nobody reads a redirect answer; its connection is released before
        // anything below can throw.
        await discardBody(response);
        const next = redirectTargetOf(response, current);
        if (hops >= MAX_REDIRECT_HOPS) {
          throw new TypeError(
            `ctx.http: more than ${String(MAX_REDIRECT_HOPS)} redirects, last from '${current.host}'`,
          );
        }
        host = await checkTarget(next);
        hopInit = initForRedirect(hopInit, response.status, current, next);
        current = next;
      }
    },
  };
}

/**
 * `init` for undici's own fetch. A `FormData` body built with the global
 * class is not one undici's fetch recognises (it ships its own), so it is
 * serialised here, with the multipart boundary the global class chose.
 */
async function undiciInit(init: RequestInit | undefined): Promise<Record<string, unknown>> {
  if (!init) return {};
  if (!(init.body instanceof FormData)) return init as Record<string, unknown>;
  const encoded = new Response(init.body);
  const headers = new Headers(init.headers);
  const contentType = encoded.headers.get('content-type');
  if (contentType) headers.set('content-type', contentType);
  return {
    ...(init as Record<string, unknown>),
    body: Buffer.from(await encoded.arrayBuffer()),
    headers: [...headers.entries()],
  };
}

function safeParseUrl(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

/** Simple rolling-window token bucket. Not wall-clock accurate (uses a
 *  fixed window rather than a sliding one), but good enough to prevent
 *  runaway loops from a broken plugin. */
class TokenBucket {
  private count = 0;
  private windowStart = Date.now();

  constructor(
    private readonly capacity: number,
    private readonly windowMs: number,
  ) {}

  tryConsume(): boolean {
    const now = Date.now();
    if (now - this.windowStart >= this.windowMs) {
      this.count = 0;
      this.windowStart = now;
    }
    if (this.count >= this.capacity) return false;
    this.count++;
    return true;
  }
}
