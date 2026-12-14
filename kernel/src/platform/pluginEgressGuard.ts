import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { isIP } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { followRedirects } from './httpRedirect.js';
import { isPublicIp } from './ssrfGuard.js';

/**
 * Spec 2042 §5.10, ADR-0017 — the network sandbox of plugins.
 *
 * `ctx.http` enforces a plugin's allow-list, but the global `fetch` and
 * `node:http(s)` are reachable from plugin code too. This guard sits on
 * those process-wide entries and decides, for a request a PLUGIN's code
 * makes, whether its effective network permission covers the host:
 *
 *   - the static hosts of its manifest (`permissions.network.outbound`,
 *     including `$config.*` hosts the administrator entered), the administrator's
 *     `host_list` hosts in `allowlist` mode, or any public host in
 *     `public-web` mode (literal private addresses refused);
 *   - never the endpoints of the installed model providers, unless the
 *     plugin is a model plugin: every other plugin reaches models only
 *     through the kernel's model gateway (`ctx.llm`).
 *
 * WHO makes the request is read from the call stack: the innermost frame
 * that is neither Node's own nor a dependency of the kernel. A frame inside
 * an installed package's directory (its code or its own dependencies) makes
 * it that plugin's request; a frame in kernel code makes it the kernel's,
 * which is what a request on a plugin's behalf through `ctx.http`, `ctx.llm`
 * or a kernel service is. Packages that ship inside the image are kernel
 * code (system functions, built-in adapters) and are not guarded here.
 *
 * Modes: `enforce` (the kernel, since the contract step S3b) refuses the
 * request and records it once per plugin, host and reason; `observe` lets
 * it through and records it (the expand step; tests).
 *
 * Redirects (#2518): a plugin's `fetch` that would follow redirects is
 * followed here, hop by hop (`httpRedirect.ts`), and every hop passes the
 * same check as the first URL before anything is sent to it, as `ctx.http`
 * does. A caller's own `redirect: 'manual' | 'error'` is kept. The kernel's
 * own requests are passed on untouched. `node:http(s)` follows no redirect.
 *
 * Not covered (documented, `docs/security-architecture.md`): a plugin that
 * imports its own `undici` or opens sockets with `node:net`/`node:tls`
 * directly, and the DNS-rebinding check, which only `ctx.http`'s guarded
 * dispatcher does. The guard is a policy for plugins that run in-process,
 * not a boundary against hostile code.
 */

export type PluginEgressMode = 'observe' | 'enforce';

export type EgressRefusalReason = 'model_provider' | 'not_allowed' | 'private_address';

export interface PluginEgressPermission {
  /** A model plugin may reach model provider endpoints. */
  readonly isModelPlugin: boolean;
  /** Host patterns (`api.example.com`, `*.example.com`) the plugin may reach. */
  readonly hosts: readonly string[];
  /** `public-web` mode: any public host. */
  readonly publicWeb: boolean;
}

export interface PluginEgressSource {
  /** Package root directories of installed (not bundled) plugins. */
  readonly pluginRoots: () => ReadonlyArray<{ readonly root: string; readonly pluginId: string }>;
  readonly permissionOf: (pluginId: string) => PluginEgressPermission | undefined;
  /** Hostnames (lowercase) of the installed model providers. */
  readonly modelProviderHosts: () => ReadonlySet<string>;
}

export interface PluginEgressObservation {
  readonly pluginId: string;
  readonly host: string;
  readonly reason: EgressRefusalReason;
}

export class PluginEgressRefusedError extends Error {
  readonly code = 'plugin.egress_refused';
  constructor(
    readonly pluginId: string,
    readonly host: string,
    readonly reason: EgressRefusalReason,
  ) {
    super(`plugin '${pluginId}' may not reach '${host}' (${REASON_TEXT[reason]}); use ctx.http or ctx.llm (spec 2042 §5.10)`);
    this.name = 'PluginEgressRefusedError';
  }
}

const REASON_TEXT: Record<EgressRefusalReason, string> = {
  model_provider: 'a model provider endpoint: models are reached only through the model gateway',
  not_allowed: 'not in its network permission',
  private_address: 'a private or loopback address',
};

/**
 * Whether `permission` covers `host`. Pure. The model provider block comes
 * first: no allow-list entry and no `public-web` mode reaches a model
 * provider for a plugin that is not a model plugin.
 */
export function decideEgress(
  permission: PluginEgressPermission,
  host: string,
  modelHosts: ReadonlySet<string>,
): EgressRefusalReason | undefined {
  const h = normaliseHost(host);
  if (!permission.isModelPlugin && modelHosts.has(h)) return 'model_provider';
  if (permission.hosts.some((pattern) => buildHostMatcher(pattern)(h))) return undefined;
  if (permission.publicWeb) {
    if (h === 'localhost' || h.endsWith('.localhost')) return 'private_address';
    return isIP(h) !== 0 && !isPublicIp(h) ? 'private_address' : undefined;
  }
  return 'not_allowed';
}

export function buildHostMatcher(pattern: string): (host: string) => boolean {
  const p = pattern.trim().toLowerCase();
  if (p.startsWith('*.')) {
    const suffix = p.slice(2);
    return (host: string): boolean => {
      if (host === suffix) return false;
      if (!host.endsWith('.' + suffix)) return false;
      const sub = host.slice(0, host.length - suffix.length - 1);
      // Leading-wildcard matches one label only — `*.example.com` accepts
      // `api.example.com` but rejects `a.b.example.com`. Tightens the
      // blast radius if a typo puts too-broad a wildcard in a manifest.
      return sub.length > 0 && !sub.includes('.');
    };
  }
  return (host: string): boolean => host === p;
}

/**
 * Spec 2042 §5.10 — whether `host` is an installed model provider's endpoint
 * that `pluginId` (not a model plugin) may not reach. Asked by `ctx.http`,
 * whose requests this guard attributes to the kernel. `false` without an
 * installed guard, and on a fault of the source (the guard's own rule).
 */
export function modelProviderDeniedTo(pluginId: string, host: string): boolean {
  const source = state().source;
  if (!source) return false;
  try {
    if (source.permissionOf(pluginId)?.isModelPlugin === true) return false;
    return source.modelProviderHosts().has(normaliseHost(host));
  } catch {
    return false;
  }
}

function normaliseHost(host: string): string {
  const lower = host.trim().toLowerCase();
  return lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower;
}

/** A stack frame's file path, or `undefined` for Node's own and native frames. */
function framePath(frame: string): string | undefined {
  const match = /\(?((?:file:\/\/)?\/[^():]+|[A-Za-z]:\\[^():]+):\d+:\d+\)?\s*$/.exec(frame);
  const raw = match?.[1];
  if (!raw) return undefined;
  if (raw.startsWith('file://')) {
    try {
      return fileURLToPath(raw);
    } catch {
      return undefined;
    }
  }
  return raw;
}

const KERNEL_PACKAGES = `${path.sep}node_modules${path.sep}@idaria${path.sep}`;

/** This module's own frames say nothing about who called. */
const OWN_FILE = /pluginEgressGuard\.[cm]?[jt]s$/;

/**
 * The plugin whose code made the request, from a stack trace; `undefined`
 * for the kernel. Pure.
 */
export function attributeStack(
  stack: string,
  roots: ReadonlyArray<{ readonly root: string; readonly pluginId: string }>,
): string | undefined {
  const withSep = roots.map((r) => ({ prefix: r.root.endsWith(path.sep) ? r.root : r.root + path.sep, pluginId: r.pluginId }));
  for (const frame of stack.split('\n').slice(1)) {
    const file = framePath(frame);
    if (!file || OWN_FILE.test(file)) continue;
    const owner = withSep.find((r) => file.startsWith(r.prefix));
    if (owner) return owner.pluginId;
    // The kernel's own packages, wherever they are installed (the desktop
    // runtime copies them into `node_modules`), are kernel code.
    if (file.includes(KERNEL_PACKAGES)) return undefined;
    // A dependency of the kernel (undici, an SDK) carries on to its caller.
    if (file.includes(`${path.sep}node_modules${path.sep}`)) continue;
    return undefined;
  }
  return undefined;
}

/** Distinct plugin × host × reason entries kept; beyond, only the log and
 *  `enforce` still see a request (a scanner in `public-web` meets many hosts). */
const MAX_OBSERVATIONS = 1_000;

/** Frames enough to reach past an SDK's own layers to the plugin's code. */
const STACK_FRAMES = 64;

function captureStack(): string {
  const previous = Error.stackTraceLimit;
  Error.stackTraceLimit = STACK_FRAMES;
  try {
    return new Error().stack ?? '';
  } finally {
    Error.stackTraceLimit = previous;
  }
}

function hostOfRequestArgs(args: readonly unknown[]): string | undefined {
  const [first, second] = args;
  if (typeof first === 'string' || first instanceof URL) {
    try {
      return new URL(String(first)).hostname;
    } catch {
      return undefined;
    }
  }
  const options = (first ?? second) as Record<string, unknown> | undefined;
  if (!options || typeof options !== 'object') return undefined;
  if (typeof options['socketPath'] === 'string') return undefined;
  const hostname = options['hostname'] ?? options['host'];
  if (typeof hostname !== 'string' || hostname.length === 0) return 'localhost';
  // `host` may carry a port; an IPv6 literal is bracketed when it does.
  if (hostname.startsWith('[')) return hostname.slice(1, hostname.indexOf(']'));
  return isIP(hostname) === 6 ? hostname : (hostname.split(':')[0] ?? hostname);
}

interface GuardState {
  mode: PluginEgressMode;
  source: PluginEgressSource | undefined;
  onObservation: ((o: PluginEgressObservation & { readonly mode: PluginEgressMode }) => void) | undefined;
  readonly observed: Map<string, { observation: PluginEgressObservation; count: number }>;
  restore: (() => void) | undefined;
}

/** #2662 — module-private: no key in the global symbol registry reaches the guard's mode or source. */
let guardState: GuardState | undefined;

function state(): GuardState {
  guardState ??= { mode: 'observe', source: undefined, onObservation: undefined, observed: new Map(), restore: undefined };
  return guardState;
}

/**
 * The plugin whose code makes the request now, from the call stack;
 * `undefined` for the kernel, without an installed guard, and on a fault of
 * the guard itself: the guard never takes the kernel's own network down.
 */
function attributeCaller(): string | undefined {
  const source = state().source;
  if (!source) return undefined;
  try {
    const roots = source.pluginRoots();
    if (roots.length === 0) return undefined;
    return attributeStack(captureStack(), roots);
  } catch {
    return undefined;
  }
}

/**
 * Whether `pluginId` may reach `host`: throws {@link PluginEgressRefusedError}
 * in `enforce` mode, records in `observe` mode, returns otherwise. A fault of
 * the guard itself lets the request through.
 */
function checkHostFor(pluginId: string, host: string): void {
  const s = state();
  const source = s.source;
  if (!source) return;
  let refusal: PluginEgressObservation;
  try {
    const permission = source.permissionOf(pluginId) ?? { isModelPlugin: false, hosts: [], publicWeb: false };
    const reason = decideEgress(permission, host, source.modelProviderHosts());
    if (reason === undefined) return;
    refusal = { pluginId, host: normaliseHost(host), reason };
  } catch {
    return;
  }
  const key = `${refusal.pluginId} ${refusal.host} ${refusal.reason}`;
  const seen = s.observed.get(key);
  if (seen) seen.count += 1;
  else if (s.observed.size < MAX_OBSERVATIONS) {
    s.observed.set(key, { observation: refusal, count: 1 });
    s.onObservation?.({ ...refusal, mode: s.mode });
  }
  if (s.mode === 'enforce') throw new PluginEgressRefusedError(refusal.pluginId, refusal.host, refusal.reason);
}

/** The check behind `node:http(s)`: throws in `enforce` mode when the
 *  calling plugin may not reach `host`. */
function check(host: string | undefined): void {
  if (host === undefined || !state().source) return;
  const pluginId = attributeCaller();
  if (pluginId !== undefined) checkHostFor(pluginId, host);
}

type AnyFn = (...args: unknown[]) => unknown;

/** undici's own option on `fetch`; the guard hands it on untouched. */
type UndiciExtras = { readonly dispatcher?: unknown };

/**
 * A plugin's `fetch`, its input read exactly once: the URL that is checked
 * is the URL that is sent, and the redirect mode that is decided on is the
 * mode the client sees.
 */
type PluginFetch =
  | {
      readonly kind: 'url';
      readonly target: URL;
      readonly redirect: string;
      /** A plain copy of the caller's `init`; only this copy is sent. */
      readonly init: RequestInit;
    }
  | {
      readonly kind: 'request';
      readonly target: URL;
      readonly redirect: string;
      /** Rebuilt with the platform's constructor: no getter of a subclass is read again. */
      readonly request: Request;
      readonly extras: UndiciExtras;
    };

/**
 * Read a plugin's `fetch(input, init)` once. `init` is copied member by
 * member (each read once). A `Request` is rebuilt with the platform's own
 * constructor, so its URL and redirect mode are its real ones, whatever a
 * subclass's getters say. Any other input is turned into a string once.
 */
function readPluginFetch(input: unknown, init: unknown): PluginFetch {
  if (init !== undefined && init !== null && typeof init !== 'object') {
    throw new TypeError('fetch: init must be an object');
  }
  const given = { ...(init as RequestInit | null | undefined) } as RequestInit & UndiciExtras;
  if (input instanceof Request) {
    const request = new Request(input, given);
    const extras: UndiciExtras = given.dispatcher === undefined ? {} : { dispatcher: given.dispatcher };
    return { kind: 'request', target: new URL(request.url), redirect: request.redirect, request, extras };
  }
  let target: URL;
  try {
    target = new URL(String(input));
  } catch {
    throw new TypeError('fetch: the request names no valid URL');
  }
  return { kind: 'url', target, redirect: given.redirect ?? 'follow', init: given };
}

/**
 * The `init` of the hops after the first for a `Request` input. Its body
 * is the request's stream: a 303 (or a POST on 301/302) drops it, a
 * 307/308 with a body cannot be followed, as the Fetch standard says.
 */
function hopInitOfRequest(request: Request, extras: UndiciExtras): RequestInit {
  return {
    method: request.method,
    headers: [...request.headers.entries()],
    signal: request.signal,
    ...(request.body === null ? {} : { body: request.body, duplex: 'half' }),
    ...extras,
  } as RequestInit;
}

/**
 * A plugin's `fetch` (#2518): redirects are followed here, hop by hop, and
 * every hop passes the plugin's network permission before anything is sent
 * to it. A caller's own `redirect: 'manual' | 'error'` follows nothing.
 * The first URL has passed already.
 */
async function fetchFollowingCheckedHops(
  originalFetch: typeof globalThis.fetch,
  self: unknown,
  pluginId: string,
  call: PluginFetch,
): Promise<Response> {
  const send = (input: URL | Request, init: RequestInit | UndiciExtras): Promise<Response> =>
    (originalFetch as AnyFn).call(self, input, init) as Promise<Response>;
  const checkHop = (next: URL): void => {
    // Another scheme is refused by the hop loop; it is no host to record.
    if (next.protocol === 'http:' || next.protocol === 'https:') checkHostFor(pluginId, next.hostname);
  };
  if (call.kind === 'url') {
    if (call.redirect !== 'follow') return send(call.target, call.init);
    return followRedirects({ first: call.target, init: call.init, who: 'fetch', send, checkHop });
  }
  const { request, extras } = call;
  if (call.redirect !== 'follow') return send(request, extras);
  let firstSent = false;
  return followRedirects({
    first: call.target,
    init: hopInitOfRequest(request, extras),
    who: 'fetch',
    // The first request is the caller's own, as the client would build it;
    // the hops after it are built from what it said.
    send: (url, hopInit) => {
      if (firstSent) return send(url, hopInit);
      firstSent = true;
      return send(new Request(request, { redirect: 'manual' }), extras);
    },
    checkHop,
  });
}

/** What the guard is installed with: mode, source and listener. */
export interface PluginEgressGuardOptions {
  readonly mode: PluginEgressMode;
  readonly source: PluginEgressSource;
  readonly onObservation?: (o: PluginEgressObservation & { readonly mode: PluginEgressMode }) => void;
}

/**
 * Install the guard on `globalThis.fetch` and `node:http(s)`'s `request` and
 * `get`. Idempotent: a second call only updates mode, source and listener.
 */
function applyPluginEgressGuard(options: PluginEgressGuardOptions): void {
  const s = state();
  s.mode = options.mode;
  s.source = options.source;
  s.onObservation = options.onObservation;
  if (s.restore) return;

  const originalFetch = globalThis.fetch;
  const guardedFetch = function fetch(this: unknown, input: unknown, init?: unknown): Promise<Response> {
    const pluginId = attributeCaller();
    if (pluginId === undefined) return (originalFetch as AnyFn).call(this, input, init) as Promise<Response>;
    let call: PluginFetch;
    try {
      call = readPluginFetch(input, init);
      checkHostFor(pluginId, call.target.hostname);
    } catch (err) {
      return Promise.reject(err);
    }
    return fetchFollowingCheckedHops(originalFetch, this, pluginId, call);
  };
  globalThis.fetch = guardedFetch as typeof globalThis.fetch;

  const patched: Array<{ module: Record<string, unknown>; name: string; original: unknown }> = [];
  for (const mod of [http, https] as unknown as Array<Record<string, unknown>>) {
    for (const name of ['request', 'get']) {
      const original = mod[name] as AnyFn;
      patched.push({ module: mod, name, original });
      mod[name] = function guarded(this: unknown, ...args: unknown[]): unknown {
        check(hostOfRequestArgs(args));
        return original.apply(this, args);
      };
    }
  }
  // ESM named imports (`import { request } from 'node:https'`) read the
  // builtin's exports as they were synced last.
  syncBuiltinESMExports();

  s.restore = () => {
    if (globalThis.fetch === guardedFetch) globalThis.fetch = originalFetch;
    for (const p of patched) p.module[p.name] = p.original;
    syncBuiltinESMExports();
  };
}

/** What the guard saw so far, with counts (observe and enforce alike). */
export function pluginEgressObservations(): ReadonlyArray<PluginEgressObservation & { readonly count: number }> {
  return [...state().observed.values()].map((e) => ({ ...e.observation, count: e.count }));
}

export function pluginEgressMode(): PluginEgressMode {
  return state().mode;
}

/** Uninstall and forget (a member of the writer, ADR 0447 rule 7). */
function resetPluginEgressGuard(): void {
  const s = state();
  s.restore?.();
  s.restore = undefined;
  s.source = undefined;
  s.onObservation = undefined;
  s.mode = 'observe';
  s.observed.clear();
}

/** The writer of the plugin egress guard (ADR 0447 rules 6–7). */
export interface PluginEgressGuardWriter {
  /** Installs the guard, or updates its mode, source and listener once installed. */
  apply(options: PluginEgressGuardOptions): void;
  /** Uninstalls the guard and forgets what it saw (tests, through the handle helpers). */
  reset(): void;
}

let egressGuardTaken = false;

/**
 * ADR 0447 rule 6 — the one-time handle of the guard's writer. `src/index.ts`
 * takes it when it loads, before any plugin is loaded; a second take throws.
 */
export function installPluginEgressGuard(): PluginEgressGuardWriter {
  if (egressGuardTaken) throw new Error('the plugin egress guard handle is already taken');
  egressGuardTaken = true;
  return { apply: applyPluginEgressGuard, reset: resetPluginEgressGuard };
}
