/**
 * MCP source catalog client (epic #459 W3, issue #455). Modeled on the
 * plugin `PluginSourceClient`: injectable fetch, hard timeouts, bounded response
 * size, per-source graceful degradation. Fetches a source's server
 * catalog and normalizes entries into the shape the from-source import
 * route needs.
 *
 * Wire format: primary target is the official MCP source API
 * (`GET {url}/v0/servers`, entries in server.json shape with `remotes` and
 * `packages`); a plain `{ "servers": [...] }` document at the URL itself is
 * accepted too, so private/static catalogs work without implementing the
 * official API.
 */

import { isDeprecatedMcpTransport, type McpConfigField } from '@idaria/orchestrator';

import {
  checkAdminOutboundUrl,
  classifyHostSync,
  isBlockedResolvedIp,
  unmapIpv4,
} from './mcpOutboundHostGuard.js';

export interface McpSourceConfig {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly authKind: 'none' | 'bearer';
  readonly token: string | null;
  /** Catalog-API dialect (issue #455 W7). Defaults to 'generic'. */
  readonly kind?: 'official' | 'smithery' | 'generic';
}

export interface McpCatalogEntry {
  /** Stable id within the source (the server's namespaced name). */
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly version: string | null;
  /** Derived connection candidate; null when the entry only ships packages
   *  we cannot translate into a transport (then it is browse-only). */
  readonly transport: 'http' | 'sse' | 'stdio' | null;
  /** Issue #541 — the derived transport is deprecated by MCP 2026-07-28. Only
   *  true when the entry offers no non-deprecated alternative; the import is
   *  still allowed (removal window open), the administrator just gets warned. */
  readonly transportDeprecated: boolean;
  readonly endpoint: string | null;
  readonly license: string | null;
  readonly author: string | null;
  readonly sourceUrl: string | null;
  /** Epic #459 — config fields declared by the source (env vars for stdio,
   *  JSON-Schema properties for Smithery). Empty when the entry declares none. */
  readonly configSchema?: readonly McpConfigField[];
}

/** Map a source package's `environmentVariables[]` (official server.json,
 *  camelCase; snake_case tolerated for generic catalogs) to config fields:
 *  name→key, description→label, isRequired→required, isSecret→secret. */
function packageEnvSchema(pkg: unknown): McpConfigField[] {
  if (!pkg || typeof pkg !== 'object') return [];
  const evs =
    (pkg as Record<string, unknown>)['environmentVariables'] ??
    (pkg as Record<string, unknown>)['environment_variables'];
  if (!Array.isArray(evs)) return [];
  const out: McpConfigField[] = [];
  for (const e of evs) {
    if (!e || typeof e !== 'object') continue;
    const ev = e as Record<string, unknown>;
    const name = str(ev['name']);
    if (!name) continue;
    out.push({
      key: name,
      label: str(ev['description']) ?? name,
      type: 'string',
      required: (ev['isRequired'] ?? ev['is_required']) === true,
      secret: (ev['isSecret'] ?? ev['is_secret']) === true,
    });
  }
  return out;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_CATALOG_BYTES = 5 * 1024 * 1024;
const CACHE_TTL_MS = 5 * 60 * 1000;
/** How long a host that refused to answer is skipped instead of re-dialled.
 *  Short on purpose: long enough to stop an auto-loading UI from stacking
 *  timeouts, short enough that a source coming back is noticed quickly. */
const UNREACHABLE_TTL_MS = 60 * 1000;

export class McpSourceError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'McpSourceError';
  }
}

/** Transport-level failures: the source host never produced an HTTP answer.
 *  Retrying the same host inside one administrator action only multiplies the wait,
 *  so these short-circuit instead of falling through to a second round-trip.
 *
 *  Deliberately excludes `fetch_failed` and every protocol-level code
 *  (`http_error`, `bad_catalog_shape`): those mean the source answered, and
 *  an answering source may simply be ignoring the search param — which is
 *  exactly the case the local-filter fallback exists to rescue. */
const UNREACHABLE_CODES = new Set(['timeout', 'transport_failed', 'blocked_host']);

/** Substring match over name and description, the fallback ranking whenever a
 *  source's own search is unavailable or ignored. */
function localFilter(
  entries: readonly McpCatalogEntry[],
  needle: string,
): readonly McpCatalogEntry[] {
  return entries.filter(
    (e) =>
      e.name.toLowerCase().includes(needle) ||
      (e.description ?? '').toLowerCase().includes(needle),
  );
}

/** An aborted fetch is our own deadline firing, not a network error — it gets
 *  its own code so the administrator is told "too slow", not "unreachable". */
function isAbort(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
}

interface CacheSlot {
  readonly fetchedAtMs: number;
  readonly entries: readonly McpCatalogEntry[];
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v : null;
}

/** Derive author from the namespaced name (`io.github.owner/server`) or the
 *  repository URL — the official source has no dedicated author field. */
function deriveAuthor(name: string, repoUrl: string | null): string | null {
  const ghName = /^io\.github\.([^/]+)\//.exec(name);
  if (ghName?.[1]) return ghName[1];
  const ghRepo = repoUrl ? /github\.com\/([^/]+)\//.exec(repoUrl) : null;
  return ghRepo?.[1] ?? null;
}

type RemoteCandidate = {
  readonly transport: 'http' | 'sse';
  readonly endpoint: string;
};

/**
 * Pick the connection candidate from a catalog entry's `remotes[]`.
 *
 * Second registration path for issue #541: a marketplace/catalog import is the
 * other way an `sse` row can be minted, so the deprecation has to be enforced
 * here too — a UI-only change would keep importing legacy SSE servers.
 *
 * When an entry advertises BOTH a Streamable-HTTP and a legacy HTTP+SSE remote
 * we now take the `http` one (MCP 2026-07-28 deprecated HTTP+SSE, Streamable
 * HTTP is the migration target). `sse` is still returned when it is the only
 * remote offered — nothing is hard-blocked while the removal window is open;
 * the row is flagged `transportDeprecated` instead.
 *
 * Every candidate must clear the same UNTRUSTED-remote validation as before
 * (https only, host not internal/metadata); unlike the previous version this
 * scans all remotes rather than only the first, which is what makes the
 * preference possible and also rescues entries whose first remote is malformed.
 */
function pickRemoteCandidate(remotes: readonly unknown[]): RemoteCandidate | null {
  const candidates: RemoteCandidate[] = [];
  for (const r of remotes) {
    if (!r || typeof r !== 'object') continue;
    const remote = r as Record<string, unknown>;
    const kind = str(remote['type'] ?? remote['transport_type'] ?? remote['transport']);
    const url = str(remote['url']);
    // Catalog entries are UNTRUSTED (codex fold): only well-formed https
    // remotes become endpoints — a catalog must not be able to point the
    // middleware at plain-http, custom schemes, or metadata addresses.
    if (!url || !kind) continue;
    try {
      const parsed = new URL(url);
      // https only, and the host must clear the untrusted-remote block —
      // an untrusted catalog must not yield an internal/metadata endpoint.
      if (parsed.protocol !== 'https:' || !isUntrustedRemoteHostSafe(parsed.hostname)) continue;
      candidates.push({ transport: kind.includes('sse') ? 'sse' : 'http', endpoint: url });
    } catch {
      /* malformed remote URL → not a candidate */
    }
  }
  // Prefer the first non-deprecated candidate; fall back to the first overall.
  return (
    candidates.find((c) => !isDeprecatedMcpTransport(c.transport)) ?? candidates[0] ?? null
  );
}

/** ADR-0418 — the curated catalog (`mcpCuratedCatalog.ts`) vets its entries'
 *  remotes with the same untrusted-remote rule as a source browse. */
export function normalizeMcpCatalogServer(raw: Record<string, unknown>): McpCatalogEntry | null {
  return normalizeEntry(raw);
}

function normalizeEntry(raw: Record<string, unknown>): McpCatalogEntry | null {
  // Official API wraps the server.json under `server`; accept both.
  const server = (raw['server'] ?? raw) as Record<string, unknown>;
  const name = str(server['name']);
  if (!name) return null;
  const repo = server['repository'] as Record<string, unknown> | undefined;
  const repoUrl = str(repo?.['url']);

  let transport: McpCatalogEntry['transport'] = null;
  let endpoint: string | null = null;
  const remotes = Array.isArray(server['remotes']) ? server['remotes'] : [];
  const picked = pickRemoteCandidate(remotes);
  if (picked) {
    transport = picked.transport;
    endpoint = picked.endpoint;
  }
  if (!endpoint) {
    const packages = Array.isArray(server['packages']) ? server['packages'] : [];
    const npmPkg = packages.find(
      (p): p is Record<string, unknown> =>
        !!p &&
        typeof p === 'object' &&
        (str((p as Record<string, unknown>)['registry_name'] ?? (p as Record<string, unknown>)['registry_type'] ?? (p as Record<string, unknown>)['registryType']) ?? '').includes('npm'),
    );
    const identifier = npmPkg ? str(npmPkg['name'] ?? npmPkg['identifier']) : null;
    // Strict npm-name grammar (codex fold): refuses flags ("-e …"), paths,
    // and shell metacharacters. Non-conforming entries stay browse-only.
    if (identifier && NPM_NAME_RE.test(identifier) && identifier.length <= 214) {
      transport = 'stdio';
      // `--` separator: the identifier can never be read as an npx option.
      endpoint = `npx -y -- ${identifier}`;
    }
  }

  // Config fields declared by the source (epic #459): the env vars the
  // package/server requires. Prefer the package that ships them.
  const allPackages = Array.isArray(server['packages']) ? server['packages'] : [];
  const cfgPkg = allPackages.find(
    (p) =>
      !!p &&
      typeof p === 'object' &&
      Array.isArray(
        (p as Record<string, unknown>)['environmentVariables'] ??
          (p as Record<string, unknown>)['environment_variables'],
      ),
  );
  const configSchema = packageEnvSchema(cfgPkg);

  return {
    id: name,
    name,
    description: str(server['description']),
    version:
      str(server['version']) ??
      str((server['version_detail'] as Record<string, unknown> | undefined)?.['version']),
    transport,
    transportDeprecated: transport !== null && isDeprecatedMcpTransport(transport),
    endpoint,
    license: str(server['license']) ?? str(raw['license']),
    author: deriveAuthor(name, repoUrl),
    sourceUrl: safeHttpUrl(repoUrl ?? str(server['website_url'])),
    ...(configSchema.length > 0 ? { configSchema } : {}),
  };
}

/**
 * Smithery list entry (issue #455 W7). The listing has no connection URL, so
 * the endpoint is resolved per-server at connect time (`resolveSmithery`). We
 * mark it http-connectable when the source reports it as remote/deployed;
 * the actual deploymentUrl is fetched lazily. `qualifiedName` is the id.
 */
/** Official source lists every version of a server; keep one row per name,
 *  preferring the entry flagged latest, else the first seen (issue #455 W7). */
function dedupOfficialToLatest(
  rawList: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  const byName = new Map<string, Record<string, unknown>>();
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    const server = (raw['server'] ?? raw) as Record<string, unknown>;
    const name = str(server['name']);
    if (!name) continue;
    const meta = (raw['_meta'] ?? {}) as Record<string, unknown>;
    const isLatest =
      meta['isLatest'] === true ||
      (meta['io.modelcontextprotocol.registry/official'] as Record<string, unknown> | undefined)?.[
        'isLatest'
      ] === true;
    if (isLatest || !byName.has(name)) byName.set(name, raw);
  }
  return [...byName.values()];
}

function normalizeSmitheryEntry(raw: Record<string, unknown>): McpCatalogEntry | null {
  const qualifiedName = str(raw['qualifiedName']);
  if (!qualifiedName) return null;
  const remote = raw['remote'] === true || raw['isDeployed'] === true;
  return {
    id: qualifiedName,
    name: str(raw['displayName']) ?? qualifiedName,
    description: str(raw['description']),
    version: null,
    // Remote Smithery servers are streamable-http; endpoint deferred to connect.
    transport: remote ? 'http' : null,
    transportDeprecated: false,
    endpoint: null,
    license: null,
    author: str(raw['owner']) ?? str(raw['namespace']),
    sourceUrl: safeHttpUrl(str(raw['homepage'])),
  };
}

/** True for a resolved IP an UNTRUSTED (catalog-sourced) endpoint must never
 *  reach — the full internal set, not just link-local. */
function isPrivateResolvedIp(ip: string): boolean {
  const v = ip.toLowerCase();
  const v4 = unmapIpv4(v);
  if (isBlockedResolvedIp(ip)) return true;
  if (/^127\./.test(v4) || v4 === '::1') return true;
  if (/^10\./.test(v4) || /^192\.168\./.test(v4)) return true;
  if (/^172\.(1[6-9]|2[0-9]|3[01])\./.test(v4)) return true;
  if (/^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\./.test(v4)) return true;
  if (v4 === '0.0.0.0' || v4 === '::' || /^fc[0-9a-f]|^fd[0-9a-f]/.test(v)) return true; // unspecified + ULA
  return false;
}

/**
 * Validate a catalog-sourced connection endpoint before it is persisted
 * (codex W7 fold): https-only, the literal host must clear the untrusted-remote
 * block, AND the resolved addresses must all be public — so a public-looking
 * hostname that DNS-resolves to internal infrastructure is refused at import,
 * not connected to at discover time. Redirect validation at the MCP client
 * layer is a separate broader item (noted on #463).
 */
async function assertUntrustedEndpointSafe(rawUrl: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new McpSourceError('mcp_catalog_entry_not_importable', `bad endpoint URL: ${rawUrl}`);
  }
  if (parsed.protocol !== 'https:' || !isUntrustedRemoteHostSafe(parsed.hostname)) {
    throw new McpSourceError('blocked_host', `endpoint host refused: ${parsed.hostname}`);
  }
  try {
    const { lookup } = await import('node:dns/promises');
    // Brackets off: `dns.lookup` fails on a bracketed IPv6 literal.
    const results = await lookup(parsed.hostname.replace(/^\[|\]$/g, ''), { all: true });
    for (const r of results) {
      if (isPrivateResolvedIp(r.address)) {
        throw new McpSourceError(
          'blocked_host',
          `endpoint host "${parsed.hostname}" resolves to a private address (${r.address})`,
        );
      }
    }
  } catch (err) {
    if (err instanceof McpSourceError) throw err;
    // Unresolvable: the connect attempt will fail loudly anyway.
  }
}

/** Accept only http(s) URLs for display/provenance fields; drop anything else
 *  (javascript:, data:, …) so a catalog-controlled string can never become a
 *  live href (codex W7 fold). */
function safeHttpUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const p = new URL(url);
    return p.protocol === 'http:' || p.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/**
 * Source URLs are ADMINISTRATOR configuration: the administrator outbound host rule in
 * `mcpOutboundHostGuard.ts` applies (link-local/metadata refused on the literal
 * host and the resolved addresses; private/loopback allowed). Thin wrapper so
 * the catalog code keeps its typed `McpSourceError`.
 */
async function assertFetchableSourceUrl(raw: string): Promise<void> {
  const refusal = await checkAdminOutboundUrl(raw);
  if (refusal) throw new McpSourceError(refusal.code, refusal.message);
}

/**
 * Catalog-provided remote endpoints are UNTRUSTED (a source we browsed, not
 * administrator config). Stricter than the source URL: loopback, private, and
 * link-local hosts are all refused, so an untrusted catalog cannot point the
 * middleware at internal infrastructure at discover/test-call time. Sync
 * (normalizeEntry is sync) — literal + hostname classes only; the
 * connect-time guard in the runtime layer is the resolved-IP backstop.
 */
function isUntrustedRemoteHostSafe(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (classifyHostSync(h) !== null) return false;
  if (h === 'localhost' || h.endsWith('.localhost')) return false;
  if (h.endsWith('.internal') || h.endsWith('.local')) return false;
  const v4 = unmapIpv4(h);
  // Loopback + RFC-1918 + CGNAT literals, unspecified and ULA IPv6.
  if (/^127\./.test(v4) || v4 === '::1') return false;
  if (v4 === '::' || /^f[cd][0-9a-f]{0,2}:/.test(v4)) return false;
  if (/^10\./.test(v4) || /^192\.168\./.test(v4)) return false;
  if (/^172\.(1[6-9]|2[0-9]|3[01])\./.test(v4)) return false;
  if (/^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\./.test(v4)) return false;
  return true;
}

/** Stream the body up to `cap` bytes; abort with a typed error beyond it. */
async function readTextCapped(res: Response, cap: number, url: string): Promise<string> {
  const lengthHeader = Number(res.headers.get('content-length'));
  if (Number.isFinite(lengthHeader) && lengthHeader > cap) {
    throw new McpSourceError('catalog_too_large', `${url} exceeded the size limit`);
  }
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > cap) {
      throw new McpSourceError('catalog_too_large', `${url} exceeded the size limit`);
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > cap) {
        await reader.cancel();
        throw new McpSourceError('catalog_too_large', `${url} exceeded the size limit`);
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** npm package-name grammar (scoped or unscoped). The first char of each
 *  segment must NOT be a hyphen or dot (codex fold): `-y`/`--foo`-shaped
 *  identifiers would be parsed by npx as CLI options, not package names. The
 *  stdio endpoint additionally uses `npx -y -- <identifier>` so the `--`
 *  separator makes the identifier un-optionable even if the grammar ever
 *  loosened. */
const NPM_NAME_RE = /^(@[a-z0-9~][a-z0-9-._~]*\/)?[a-z0-9~][a-z0-9-._~]*$/;

export interface McpSourceClientDeps {
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly log?: (msg: string) => void;
}

export class McpSourceClient {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly log: (msg: string) => void;
  private readonly cache = new Map<string, CacheSlot>();

  constructor(deps?: McpSourceClientDeps) {
    this.fetchImpl = deps?.fetchImpl ?? globalThis.fetch;
    this.timeoutMs = deps?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.log = deps?.log ?? ((m) => console.log(m));
  }

  /**
   * Short-lived memory of "this host just refused to answer".
   *
   * Successes were already cached; failures were not, so a black-holing
   * source charged the full timeout to every single caller. That was
   * tolerable while browsing was behind an explicit button and is not now
   * that the UI loads the catalog on its own — without this, re-entering the
   * Marketplace tab or clicking between source pills stacks 15s requests.
   * The window is deliberately much shorter than the success TTL so a
   * recovering source is picked up quickly, and `invalidate()` clears it.
   */
  private readonly unreachableUntil = new Map<string, number>();

  /** The error a suppressed re-dial would raise, or `null` when the host may
   *  be tried again. Returning it rather than throwing lets callers that hold
   *  a usable cached catalog answer from it instead of failing. */
  private recentlyUnreachable(sourceId: string): McpSourceError | null {
    const until = this.unreachableUntil.get(sourceId);
    if (until === undefined) return null;
    if (Date.now() >= until) {
      this.unreachableUntil.delete(sourceId);
      return null;
    }
    return new McpSourceError(
      'transport_failed',
      'source did not answer on the previous attempt; not retried yet',
    );
  }

  /** The cached catalog for a source if it is still inside the success TTL,
   *  else `null`. Deliberately bypasses the unreachable gate — reading a cache
   *  we already hold touches no network. */
  private freshlyCached(sourceId: string): readonly McpCatalogEntry[] | null {
    const slot = this.cache.get(sourceId);
    if (!slot || Date.now() - slot.fetchedAtMs >= CACHE_TTL_MS) return null;
    return slot.entries;
  }

  private throwIfRecentlyUnreachable(sourceId: string): void {
    const suppressed = this.recentlyUnreachable(sourceId);
    if (suppressed) throw suppressed;
  }

  private noteUnreachable(sourceId: string, err: unknown): void {
    if (err instanceof McpSourceError && UNREACHABLE_CODES.has(err.code)) {
      this.unreachableUntil.set(sourceId, Date.now() + UNREACHABLE_TTL_MS);
    }
  }

  /** Fetch (or serve from the 5-minute cache) a source's full catalog. */
  async catalog(source: McpSourceConfig): Promise<readonly McpCatalogEntry[]> {
    const cached = this.cache.get(source.id);
    if (cached && Date.now() - cached.fetchedAtMs < CACHE_TTL_MS) {
      return cached.entries;
    }
    this.throwIfRecentlyUnreachable(source.id);
    let entries: readonly McpCatalogEntry[];
    try {
      entries = await this.fetchCatalog(source);
    } catch (err) {
      this.noteUnreachable(source.id, err);
      throw err;
    }
    this.cache.set(source.id, { fetchedAtMs: Date.now(), entries });
    return entries;
  }

  /**
   * Search the source. A non-empty query is passed to the source's
   * SERVER-SIDE search (Smithery `?q=`, official/generic `?search=`) so the
   * whole catalog is reachable, not just the first browsed page. An empty
   * query serves the cached full-first-page browse.
   *
   * Failure handling matters for latency, not just correctness: a source
   * whose host black-holes packets (registry.modelcontextprotocol.io did
   * exactly that) costs one full timeout per attempt, and retrying the same
   * dead host doubled that into a ~60s spinner.
   *
   * `scope` tells the caller what it actually got, because the two are not
   * interchangeable and the administrator must not mistake one for the other:
   *   'source' — the source's own search ranked the whole catalog.
   *   'cached-page' — its search was unavailable, so this is a substring
   *                   filter over the browse page we already held. Correct as
   *                   far as it goes, but only covers that page.
   */
  async search(
    source: McpSourceConfig,
    q: string,
  ): Promise<{ entries: readonly McpCatalogEntry[]; scope: 'source' | 'cached-page' }> {
    const needle = q.trim().toLowerCase();
    if (needle === '') return { entries: await this.catalog(source), scope: 'source' };
    // official (?search=) and smithery (?q=) honor the query server-side — trust
    // their relevance ranking and return as-is.
    if (source.kind === 'official' || source.kind === 'smithery') {
      // Already known unreachable: serve a cached browse page if we have one
      // rather than reporting nothing, and only fail when we have nothing.
      const suppressed = this.recentlyUnreachable(source.id);
      if (suppressed) {
        const cached = this.freshlyCached(source.id);
        if (cached) return { entries: localFilter(cached, needle), scope: 'cached-page' };
        throw suppressed;
      }
      try {
        return { entries: await this.fetchCatalog(source, q.trim()), scope: 'source' };
      } catch (err) {
        if (err instanceof McpSourceError && UNREACHABLE_CODES.has(err.code)) {
          this.noteUnreachable(source.id, err);
          // The endpoint that failed is the SEARCH endpoint, which is not
          // necessarily the whole host: registry.modelcontextprotocol.io
          // serves /v0/servers in under a second while ?search= hangs to the
          // full timeout. When the browse page is already cached, filtering it
          // costs no network and gives the administrator real results instead of an
          // error card — strictly better than surfacing the failure.
          const cached = this.freshlyCached(source.id);
          if (cached) {
            this.log(
              `[mcpSource] "${source.name}": server-side search failed (${err.code}); ` +
                `filtering the cached browse page instead`,
            );
            return { entries: localFilter(cached, needle), scope: 'cached-page' };
          }
          throw err;
        }
        /* the source answered but not usefully — fall through to local filter */
        return {
          entries: localFilter(await this.catalog(source), needle),
          // Reached only because the server-side search failed. Whatever comes
          // back is a filter over one page, so it carries the same caveat as
          // the cached-page path — labelling it 'source' would overstate it.
          scope: 'cached-page',
        };
      }
    }
    // A `generic` source is expected to be a plain document rather than a
    // search API, so filtering what it serves IS the whole source, not a
    // degraded substitute for something better.
    return { entries: localFilter(await this.catalog(source), needle), scope: 'source' };
  }

  /** Resolve one entry by its catalog id — the from-source import path.
   *  For Smithery the listing carries no endpoint, so this does the second
   *  fetch to the per-server detail endpoint to obtain the deploymentUrl. */
  async resolve(source: McpSourceConfig, entryId: string): Promise<McpCatalogEntry> {
    // Fast path: the entry is on the browsed first page. Otherwise (a
    // server-side search hit beyond that page), look it up directly by id so
    // Connect works for the whole catalog, not just the browse window.
    const cached = await this.catalog(source);
    let hit = cached.find((e) => e.id === entryId);
    if (!hit) {
      hit = await this.resolveById(source, entryId);
    }
    const resolved =
      source.kind === 'smithery' && hit.endpoint === null && hit.transport !== null
        ? await this.resolveSmitheryEndpoint(source, hit)
        : hit;
    // Resolved-IP SSRF check before the endpoint is handed to the import route
    // (codex W7 fold): covers every marketplace import path uniformly, so a
    // public-looking host that resolves to internal infrastructure is refused
    // now rather than connected to at discover time.
    if ((resolved.transport === 'http' || resolved.transport === 'sse') && resolved.endpoint) {
      await assertUntrustedEndpointSafe(resolved.endpoint);
    }
    return resolved;
  }

  /** Look up one entry by id when it is not on the browsed first page — a
   *  server-side search hit deeper in the catalog. Smithery has a per-id
   *  detail endpoint; official/generic get a targeted server-side search on
   *  the id with an exact-id match. */
  private async resolveById(
    source: McpSourceConfig,
    entryId: string,
  ): Promise<McpCatalogEntry> {
    if (source.kind === 'smithery') {
      // A minimal entry; resolveSmitheryEndpoint fills the endpoint + enriches
      // name/description from the detail doc.
      return { id: entryId, name: entryId, description: null, version: null, transport: 'http', transportDeprecated: false, endpoint: null, license: null, author: null, sourceUrl: null };
    }
    const results = await this.fetchCatalog(source, entryId);
    const exact = results.find((e) => e.id === entryId);
    if (!exact) {
      throw new McpSourceError(
        'catalog_entry_not_found',
        `entry "${entryId}" not found in source "${source.name}"`,
      );
    }
    return exact;
  }

  /** Second-hop fetch for Smithery: GET {url}/servers/{qualifiedName} →
   *  connections[].deploymentUrl. The resolved host still passes the
   *  untrusted-remote guard, and https is required. Also enriches the entry's
   *  name/description from the detail doc (for direct-by-id resolves). */
  private async resolveSmitheryEndpoint(
    source: McpSourceConfig,
    entry: McpCatalogEntry,
  ): Promise<McpCatalogEntry> {
    const base = source.url.replace(/\/+$/, '');
    const doc = (await this.fetchJson(
      `${base}/servers/${encodeURIComponent(entry.id)}`,
      source,
    )) as Record<string, unknown>;
    const connections = Array.isArray(doc['connections']) ? doc['connections'] : [];
    const httpConn = connections.find(
      (c): c is Record<string, unknown> =>
        !!c && typeof c === 'object' && str((c as Record<string, unknown>)['deploymentUrl']) !== null,
    );
    const url = str(httpConn?.['deploymentUrl']) ?? str(doc['deploymentUrl']);
    if (!url) {
      throw new McpSourceError(
        'mcp_catalog_entry_not_importable',
        `Smithery entry "${entry.id}" exposes no deployment URL`,
      );
    }
    // Sync host classification here; the resolved-IP check runs once in
    // resolve() for every marketplace path (see assertUntrustedEndpointSafe).
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' || !isUntrustedRemoteHostSafe(parsed.hostname)) {
        throw new McpSourceError('blocked_host', `Smithery endpoint refused: ${url}`);
      }
    } catch (err) {
      if (err instanceof McpSourceError) throw err;
      throw new McpSourceError('mcp_catalog_entry_not_importable', `bad Smithery URL: ${url}`);
    }
    return {
      ...entry,
      // Enrich from the detail doc when the entry came straight from a by-id
      // resolve (name was just the id there).
      name: str(doc['displayName']) ?? str(doc['qualifiedName']) ?? entry.name,
      description: entry.description ?? str(doc['description']),
      sourceUrl: entry.sourceUrl ?? safeHttpUrl(str(doc['homepage'])),
      endpoint: url,
    };
  }

  /** Test seam / administrator action: drop the cache for one or all sources. */
  invalidate(sourceId?: string): void {
    if (sourceId) {
      this.cache.delete(sourceId);
      // Also forget the "recently unreachable" note, so an administrator who
      // explicitly asks to retry actually reaches the host instead of being
      // served the suppressed-retry error for the rest of the window.
      this.unreachableUntil.delete(sourceId);
    } else {
      this.cache.clear();
      this.unreachableUntil.clear();
    }
  }

  private async fetchCatalog(
    source: McpSourceConfig,
    query?: string,
  ): Promise<readonly McpCatalogEntry[]> {
    const base = source.url.replace(/\/+$/, '');
    // A non-empty query is passed to the source's SERVER-SIDE search param
    // (Smithery `q`, official/generic `search`) so the full catalog is
    // reachable, not just the first browsed page (issue #455 W7 follow-up).
    const q = query && query.trim() !== '' ? query.trim() : null;
    // Kind selects the list endpoint + normalizer. Smithery has its own API;
    // official/generic share the official-shape parser (which also reads a
    // plain { servers:[...] } document).
    const candidates =
      source.kind === 'smithery'
        ? [
            `${base}/servers?pageSize=100${q ? `&q=${encodeURIComponent(q)}` : ''}`,
            `${base}/servers`,
          ]
        : [
            `${base}/v0/servers?limit=100${q ? `&search=${encodeURIComponent(q)}` : ''}`,
            // The bare base URL is a `generic` affordance (a plain
            // { servers: [...] } document). `official` is not administrator-set —
            // migration 0013 assigns it to exactly
            // registry.modelcontextprotocol.io, whose base URL is a landing
            // page, never a catalog. Probing it there only buys a second full
            // timeout when the host is down, and no administrator-added source
            // can reach this branch (those default to `generic`).
            ...(source.kind === 'official' ? [] : [base]),
          ];
    const normalize = source.kind === 'smithery' ? normalizeSmitheryEntry : normalizeEntry;
    let lastError: McpSourceError | null = null;
    for (const url of candidates) {
      try {
        const doc = await this.fetchJson(url, source);
        const rawList = Array.isArray((doc as Record<string, unknown>)['servers'])
          ? ((doc as Record<string, unknown>)['servers'] as unknown[])
          : Array.isArray(doc)
            ? (doc as unknown[])
            : null;
        if (!rawList) {
          lastError = new McpSourceError('bad_catalog_shape', `no servers array at ${url}`);
          continue;
        }
        // isLatest dedup for the official source (issue #455 W7 fix): the
        // list carries multiple versions of the same name; keep the newest so
        // browse shows one row per server.
        const filtered =
          source.kind === 'smithery'
            ? rawList
            : dedupOfficialToLatest(rawList as Array<Record<string, unknown>>);
        const entries = filtered
          .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
          .map(normalize)
          .filter((e): e is McpCatalogEntry => e !== null);
        this.log(
          `[mcpSource] "${source.name}" (${source.kind ?? 'generic'}): ${String(entries.length)} catalog entries from ${url}`,
        );
        return entries;
      } catch (err) {
        // fetchJson already classified transport vs. protocol; anything else
        // reaching here (a parse/shape failure) is the source answering
        // badly, which is explicitly NOT a transport code.
        lastError =
          err instanceof McpSourceError
            ? err
            : new McpSourceError('bad_catalog_shape', String(err));
      }
    }
    throw lastError ?? new McpSourceError('fetch_failed', 'no catalog endpoint reachable');
  }

  private async fetchJson(url: string, source: McpSourceConfig): Promise<unknown> {
    await assertFetchableSourceUrl(url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      // Only the call itself is classified as transport-level. Everything
      // after it (status, body read, JSON parse) means the source DID
      // answer, and those failures must stay on non-transport codes — the
      // fast-fail in search() keys off transport codes, and mislabelling a
      // 200-with-HTML as unreachable would both skip the local-filter
      // fallback and tell the administrator their host is down when it is not.
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          headers: {
            accept: 'application/json',
            ...(source.authKind === 'bearer' && source.token
              ? { authorization: `Bearer ${source.token}` }
              : {}),
          },
          signal: controller.signal,
          // A redirect could bounce the (token-carrying) request to a host the
          // administrator never configured — refuse instead of following (codex fold).
          redirect: 'error',
        });
      } catch (err) {
        throw isAbort(err)
          ? new McpSourceError(
              'timeout',
              `${url} did not answer within ${String(this.timeoutMs)}ms`,
            )
          : new McpSourceError('transport_failed', `${url} could not be reached: ${String(err)}`);
      }
      if (!res.ok) {
        throw new McpSourceError('http_error', `${url} answered ${String(res.status)}`);
      }
      // Enforce the size cap WHILE streaming, not after buffering the full
      // body (codex fold) — a broken source cannot balloon process memory.
      const text = await readTextCapped(res, MAX_CATALOG_BYTES, url);
      return JSON.parse(text) as unknown;
    } finally {
      clearTimeout(timer);
    }
  }
}
