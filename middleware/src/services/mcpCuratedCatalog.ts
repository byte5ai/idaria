/**
 * ADR-0418 — the curated MCP catalog.
 *
 * A static document the Hub serves next to the plugin index,
 * `<registry>/registry/mcp-catalog.json`: the registry format the kernel
 * already reads (`{ "servers": [...] }`, entries in `server.json` shape) plus a
 * `catalog` object per entry. The kernel reads it from the plugin registries the
 * instance has configured; nothing of it ships in the core or is persisted.
 *
 * Trust: only an entry served by `registry.idaria.ai` is a catalog entry in the
 * sense of ADR-0418 (`trusted: true`) — it may be checked, shown as the
 * vendor's and connected from. An entry from any other configured registry is
 * returned as a registry hit (`trusted: false`, "not from the vendor").
 *
 * Every entry is untrusted input: a `catalog` object that does not parse in
 * full drops the entry (never completed from defaults), the remote must pass
 * the untrusted-remote rule of the registry client (https, public host), and
 * only a Streamable-HTTP remote qualifies.
 */

import { canonicalIssuer, McpAuthDiscovery, McpAuthDiscoveryError, sameIssuer, DISCOVERY_UNAVAILABLE } from './mcpAuthDiscovery.js';
import type { DiscoveredAuth } from './mcpAuthDiscovery.js';
import { BlockedOutboundAddressError, guardedOutboundFetch } from './guardedOutboundFetch.js';
import { checkOperatorOutboundUrl } from './mcpOutboundHostGuard.js';
import { normalizeMcpCatalogServer } from './mcpRegistryClient.js';
import { MCP_CATALOG_ID_RE, MCP_TOOL_NAME_RE } from '../plugins/mcpDependencies.js';

/** The one source whose catalog entries are vouched for (ADR-0418, ADR-0365). */
export const TRUSTED_CATALOG_ORIGIN = 'https://registry.idaria.ai';
/** Origins that ARE that source: `hub.idaria.ai` is an alias of the same Hub. */
const TRUSTED_CATALOG_ORIGINS: ReadonlySet<string> = new Set([
  TRUSTED_CATALOG_ORIGIN,
  'https://hub.idaria.ai',
]);
/** The catalog format this kernel reads (`catalog_version` on the document). */
export const MCP_CATALOG_VERSION = 1;
/** Where a registry serves the catalog, relative to its base URL. */
export const MCP_CATALOG_PATH = '/registry/mcp-catalog.json';

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_CATALOG_BYTES = 1024 * 1024;
const CACHE_TTL_MS = 5 * 60 * 1000;
const FAILURE_TTL_MS = 30 * 1000;
const MAX_ENTRIES = 500;
const MAX_ALIASES = 32;
const MAX_ALIAS_CHARS = 64;
const MAX_TOOLS = 256;
const MAX_TEXT_CHARS = 500;

export type CatalogAuth =
  | { readonly kind: 'oauth'; readonly issuer: string }
  | { readonly kind: 'none' };

export interface CuratedMcpEntry {
  /** Stable service id (`pleo`): what `catalog_id` settings and plugins name. */
  readonly catalogId: string;
  /** Display name. */
  readonly name: string;
  /** The `server.json` name in the document (`io.pleo/mcp`). */
  readonly serverName: string;
  readonly description: string | null;
  readonly endpoint: string;
  readonly aliases: readonly string[];
  readonly vendor: string | null;
  /** The Hub's maintainers confirmed the vendor operates this endpoint. */
  readonly vendorVerified: boolean;
  readonly auth: CatalogAuth;
  readonly recommendedSignInMode: 'service' | 'per_user';
  readonly recommendedAccess: 'plugin_only' | 'open';
  /** Tools by effect. A tool listed in neither counts as writing. */
  readonly tools: { readonly read: readonly string[]; readonly write: readonly string[] };
  /** Reading tools the connection test may call, a subset of `tools.read`. */
  readonly testTools: readonly string[];
  /** The plugin built for the service, if any. */
  readonly plugin: string | null;
  /** Which configured registry served it, and whether it is vouched for. */
  readonly source: { readonly registry: string; readonly trusted: boolean };
}

export interface CatalogSource {
  readonly name: string;
  readonly url: string;
  readonly token?: string;
}

export type CatalogListing =
  | {
      readonly status: 'ok';
      readonly entries: readonly CuratedMcpEntry[];
      /** Sources that did not answer; their entries are missing. */
      readonly unavailableSources: readonly string[];
    }
  | { readonly status: 'catalog_unavailable'; readonly reason: string }
  | { readonly status: 'no_catalog_source' };

export type VerificationCheck =
  | 'trusted_source'
  | 'metadata_readable'
  | 'resource_matches'
  | 'issuer_matches'
  | 'pkce_s256'
  | 'client_obtainable'
  | 'no_auth_advertised';

export interface VerificationResult {
  readonly verdict: 'verified' | 'mismatch' | 'unavailable';
  readonly checks: readonly { readonly check: VerificationCheck; readonly ok: boolean; readonly detail?: string }[];
  /** How a client is obtained at the issuer, when `verified` with OAuth. */
  readonly clientRegistration?: 'cimd' | 'dcr';
}

/**
 * True for an entry served by the vouched Hub. The registry URL must be the
 * Hub's canonical base: its origin, no path beyond `/`, no query, fragment or
 * credentials. `https://registry.idaria.ai/someone-elses/` is the same origin
 * but not the Hub's catalog, so it is no vouched source.
 */
export function isTrustedCatalogSource(registryUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(registryUrl);
  } catch {
    return false;
  }
  return (
    TRUSTED_CATALOG_ORIGINS.has(parsed.origin) &&
    (parsed.pathname === '' || parsed.pathname === '/') &&
    parsed.search === '' &&
    parsed.hash === '' &&
    parsed.username === '' &&
    parsed.password === ''
  );
}

function record(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, MAX_TEXT_CHARS) : null;
}

/** A tool list: every member a valid name, no duplicates; else null. */
function toolList(v: unknown, allowEmpty: boolean): string[] | null {
  if (v === undefined && allowEmpty) return [];
  if (!Array.isArray(v) || v.length > MAX_TOOLS) return null;
  const out: string[] = [];
  for (const t of v) {
    if (typeof t !== 'string' || !MCP_TOOL_NAME_RE.test(t) || out.includes(t)) return null;
    out.push(t);
  }
  return out.length === 0 && !allowEmpty ? null : out;
}

function parseAuth(v: unknown): CatalogAuth | null {
  const a = record(v);
  if (!a) return null;
  if (a['kind'] === 'none') return { kind: 'none' };
  if (a['kind'] !== 'oauth') return null;
  const issuer = text(a['issuer']);
  if (!issuer) return null;
  try {
    if (new URL(issuer).protocol !== 'https:') return null;
  } catch {
    return null;
  }
  return { kind: 'oauth', issuer };
}

/**
 * One document entry → a curated entry, or null when anything does not parse.
 * Exported for tests and for the Hub's own validator to mirror.
 */
export function parseCatalogEntry(
  raw: unknown,
  source: { registry: string; trusted: boolean },
): CuratedMcpEntry | null {
  const outer = record(raw);
  if (!outer) return null;
  const server = record(outer['server']) ?? outer;
  const catalog = record(server['catalog']) ?? record(outer['catalog']);
  if (!catalog) return null;
  const vetted = normalizeMcpCatalogServer(outer);
  // Streamable HTTP only: a catalog does not mint deprecated SSE or stdio rows.
  if (!vetted || vetted.transport !== 'http' || !vetted.endpoint) return null;

  const catalogId = catalog['id'];
  if (typeof catalogId !== 'string' || !MCP_CATALOG_ID_RE.test(catalogId)) return null;
  const aliasesRaw = catalog['aliases'] ?? [];
  if (!Array.isArray(aliasesRaw) || aliasesRaw.length > MAX_ALIASES) return null;
  const aliases: string[] = [];
  for (const a of aliasesRaw) {
    if (typeof a !== 'string' || a.trim() === '' || a.length > MAX_ALIAS_CHARS) return null;
    aliases.push(a.trim());
  }
  if (typeof catalog['vendor_verified'] !== 'boolean') return null;
  const auth = parseAuth(catalog['auth']);
  if (!auth) return null;
  const signInMode = catalog['recommended_sign_in_mode'];
  if (signInMode !== 'service' && signInMode !== 'per_user') return null;
  const access = catalog['recommended_access'];
  if (access !== 'plugin_only' && access !== 'open') return null;
  const tools = record(catalog['tools']);
  if (!tools) return null;
  const read = toolList(tools['read'], true);
  const write = toolList(tools['write'], true);
  if (!read || !write || read.some((t) => write.includes(t))) return null;
  const testTools = toolList(catalog['test_tools'], true);
  // A test tool must be a reviewed reading tool: the test never writes.
  if (!testTools || testTools.some((t) => !read.includes(t))) return null;
  const plugin = catalog['plugin'];
  if (plugin !== undefined && plugin !== null && typeof plugin !== 'string') return null;

  return {
    catalogId,
    name: text(server['title']) ?? text(catalog['name']) ?? vetted.name,
    serverName: vetted.name,
    description: vetted.description,
    endpoint: vetted.endpoint,
    aliases,
    vendor: text(catalog['vendor']),
    vendorVerified: catalog['vendor_verified'] === true,
    auth,
    recommendedSignInMode: signInMode,
    recommendedAccess: access,
    tools: { read, write },
    testTools,
    plugin: typeof plugin === 'string' && plugin.trim() !== '' ? plugin.trim() : null,
    source,
  };
}

/** Thrown for a document this kernel does not read; the source counts as unavailable. */
export class CatalogFormatError extends Error {
  constructor(
    readonly code: 'bad_catalog_shape' | 'unsupported_catalog_version' | 'retired_catalog_key',
    message: string,
  ) {
    super(message);
    this.name = 'CatalogFormatError';
  }
}

/**
 * The key an entry's `catalog` object carried before the hard cut to
 * `recommended_sign_in_mode`. The kernel reads no alias: a document that
 * still uses it is refused by name, so a catalog that was not released with
 * this kernel shows as unavailable with the reason, never as an empty list.
 */
const RETIRED_SIGN_IN_MODE_KEY = ['recommended', 'delegation'].join('_');

function usesRetiredSignInModeKey(raw: unknown): boolean {
  const outer = record(raw);
  if (!outer) return false;
  const catalog = record(record(outer['server'])?.['catalog']) ?? record(outer['catalog']);
  return catalog !== null && Object.hasOwn(catalog, RETIRED_SIGN_IN_MODE_KEY);
}

/**
 * `{ catalog_version: 1, servers: [...] }` → entries; malformed entries are
 * dropped, ids deduped (first wins). A document without `catalog_version: 1`
 * is not read at all (ADR-0418): an older kernel never half-reads a newer format.
 */
export function parseCatalogDocument(
  doc: unknown,
  source: { registry: string; trusted: boolean },
): CuratedMcpEntry[] {
  const root = record(doc);
  if (root?.['catalog_version'] !== MCP_CATALOG_VERSION) {
    throw new CatalogFormatError('unsupported_catalog_version', 'catalog_version is missing or not 1');
  }
  const servers = root['servers'];
  if (!Array.isArray(servers)) throw new CatalogFormatError('bad_catalog_shape', 'catalog document has no servers array');
  if (servers.slice(0, MAX_ENTRIES).some(usesRetiredSignInModeKey)) {
    throw new CatalogFormatError(
      'retired_catalog_key',
      `a catalog entry still says ${RETIRED_SIGN_IN_MODE_KEY}, which is called recommended_sign_in_mode: the catalog must be released for this kernel`,
    );
  }
  const out: CuratedMcpEntry[] = [];
  for (const raw of servers.slice(0, MAX_ENTRIES)) {
    const entry = parseCatalogEntry(raw, source);
    if (entry && !out.some((e) => e.catalogId === entry.catalogId)) out.push(entry);
  }
  return out;
}

function fold(s: string): string {
  return s.trim().toLocaleLowerCase('en');
}

/** ADR-0418 — exact after trimming and case folding, never by similarity. */
export function entryMatches(entry: CuratedMcpEntry, query: string): boolean {
  const q = fold(query);
  if (q === '') return false;
  return [entry.catalogId, entry.name, ...entry.aliases].some((name) => fold(name) === q);
}

/** RFC 9728: the resource is the endpoint itself or the origin it lives under. */
function resourceMatches(resource: string, endpoint: string): boolean {
  const r = canonicalIssuer(resource);
  try {
    return r === canonicalIssuer(endpoint) || r === canonicalIssuer(new URL(endpoint).origin);
  } catch {
    return false;
  }
}

/**
 * The metadata check (ADR-0418). Reads RFC 9728 + RFC 8414 through the
 * discovery client (outbound rules for operator targets, nothing registered).
 * A non-trusted entry is never `verified`.
 */
export async function verifyCatalogEntry(
  entry: CuratedMcpEntry,
  discover: (endpoint: string) => Promise<DiscoveredAuth | null>,
): Promise<VerificationResult> {
  const checks: { check: VerificationCheck; ok: boolean; detail?: string }[] = [
    { check: 'trusted_source', ok: entry.source.trusted },
  ];
  if (!entry.source.trusted) return { verdict: 'mismatch', checks };
  let found: DiscoveredAuth | null;
  try {
    found = await discover(entry.endpoint);
  } catch (err) {
    const code = err instanceof McpAuthDiscoveryError ? err.code : 'discovery_failed';
    checks.push({ check: 'metadata_readable', ok: false, detail: code });
    return { verdict: code === DISCOVERY_UNAVAILABLE ? 'unavailable' : 'mismatch', checks };
  }
  if (entry.auth.kind === 'none') {
    checks.push({ check: 'no_auth_advertised', ok: found === null });
    return { verdict: found === null ? 'verified' : 'mismatch', checks };
  }
  if (found === null) {
    checks.push({ check: 'metadata_readable', ok: false, detail: 'no_protected_resource_metadata' });
    return { verdict: 'mismatch', checks };
  }
  checks.push({ check: 'metadata_readable', ok: true });
  const expected = entry.auth.issuer;
  checks.push({ check: 'resource_matches', ok: resourceMatches(found.resource.resource, entry.endpoint) });
  checks.push({
    check: 'issuer_matches',
    ok:
      sameIssuer(found.server.issuer, expected) &&
      found.resource.authorizationServers.some((as) => sameIssuer(as, expected)),
  });
  checks.push({ check: 'pkce_s256', ok: found.server.codeChallengeMethods.includes('S256') });
  const clientRegistration = found.server.clientIdMetadataDocumentSupported
    ? 'cimd'
    : found.server.registrationEndpoint !== null
      ? 'dcr'
      : undefined;
  checks.push({ check: 'client_obtainable', ok: clientRegistration !== undefined });
  const verified = checks.every((c) => c.ok);
  return {
    verdict: verified ? 'verified' : 'mismatch',
    checks,
    ...(verified && clientRegistration ? { clientRegistration } : {}),
  };
}

export interface McpCuratedCatalogDeps {
  /** The plugin registries the instance has configured (the "store sources"). */
  readonly listSources: () => Promise<readonly CatalogSource[]>;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly discovery?: Pick<McpAuthDiscovery, 'discover'>;
  readonly log?: (msg: string) => void;
  /** Outbound rule for the registry URL; default the operator-target rule. */
  readonly checkUrl?: (url: string) => Promise<{ readonly code: string } | null>;
}

type SourceFetch =
  | { readonly kind: 'entries'; readonly entries: readonly CuratedMcpEntry[] }
  | { readonly kind: 'unavailable'; readonly reason: string };

/** Reads, caches and searches the catalog of every configured registry. */
export class McpCuratedCatalog {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly discovery: Pick<McpAuthDiscovery, 'discover'>;
  private readonly log: (msg: string) => void;
  private readonly cache = new Map<string, { at: number; ttl: number; value: SourceFetch }>();

  constructor(private readonly deps: McpCuratedCatalogDeps) {
    // Connect-time SSRF guard: the address checked is the address connected to,
    // so a registry name that rebinds to a private address after the URL check
    // reaches nothing. A catalog on a private address is therefore unreadable;
    // only the public Hub can vouch for an entry anyway (ADR-0418).
    this.fetchImpl = deps.fetchImpl ?? guardedOutboundFetch;
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.discovery = deps.discovery ?? new McpAuthDiscovery();
    this.log = deps.log ?? ((m) => console.log(m));
  }

  /** Every entry of every configured registry, trusted ones first. */
  async list(): Promise<CatalogListing> {
    const sources = await this.deps.listSources();
    if (sources.length === 0) return { status: 'no_catalog_source' };
    const fetched = await Promise.all(sources.map(async (s) => ({ s, r: await this.fetchSource(s) })));
    const unavailable = fetched.filter((f) => f.r.kind === 'unavailable');
    if (unavailable.length === fetched.length) {
      const first = unavailable[0]?.r;
      return {
        status: 'catalog_unavailable',
        reason: first && first.kind === 'unavailable' ? first.reason : 'unavailable',
      };
    }
    const entries = fetched.flatMap((f) => (f.r.kind === 'entries' ? f.r.entries : []));
    return {
      status: 'ok',
      entries: [...entries.filter((e) => e.source.trusted), ...entries.filter((e) => !e.source.trusted)],
      unavailableSources: unavailable.map((f) => f.s.name),
    };
  }

  /** Entries whose id, name or alias equals the query (exact, case-folded). */
  async search(query: string): Promise<CatalogListing> {
    const listing = await this.list();
    if (listing.status !== 'ok') return listing;
    return { ...listing, entries: listing.entries.filter((e) => entryMatches(e, query)) };
  }

  /** The vouched entry with this id, or a typed reason why there is none. */
  async trustedEntry(
    catalogId: string,
  ): Promise<
    | { readonly status: 'ok'; readonly entry: CuratedMcpEntry }
    | { readonly status: 'not_found' }
    | Exclude<CatalogListing, { status: 'ok' }>
  > {
    const listing = await this.list();
    if (listing.status !== 'ok') return listing;
    const entry = listing.entries.find((e) => e.source.trusted && e.catalogId === catalogId);
    if (entry) return { status: 'ok', entry };
    // The Hub did not answer: absence of the entry says nothing (fail closed, not "unknown").
    const hubDown = listing.unavailableSources.length > 0;
    return hubDown ? { status: 'catalog_unavailable', reason: 'a catalog source did not answer' } : { status: 'not_found' };
  }

  verify(entry: CuratedMcpEntry): Promise<VerificationResult> {
    return verifyCatalogEntry(entry, (endpoint) => this.discovery.discover(endpoint));
  }

  /** Drop cached documents (operator "retry"). */
  invalidate(): void {
    this.cache.clear();
  }

  private async fetchSource(source: CatalogSource): Promise<SourceFetch> {
    const key = source.url;
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < cached.ttl) return cached.value;
    const value = await this.fetchUncached(source);
    this.cache.set(key, {
      at: Date.now(),
      ttl: value.kind === 'entries' ? CACHE_TTL_MS : FAILURE_TTL_MS,
      value,
    });
    return value;
  }

  private async fetchUncached(source: CatalogSource): Promise<SourceFetch> {
    const url = `${source.url.replace(/\/+$/, '')}${MCP_CATALOG_PATH}`;
    // Registry URLs are operator configuration: the operator outbound host rule applies.
    const refusal = await (this.deps.checkUrl ?? checkOperatorOutboundUrl)(url);
    if (refusal) return { kind: 'unavailable', reason: refusal.code };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(url, {
        headers: {
          accept: 'application/json',
          ...(source.token ? { authorization: `Bearer ${source.token}` } : {}),
        },
        signal: controller.signal,
        // A redirect could carry the token to a host nobody configured.
        redirect: 'error',
      });
      // The registry answered that it serves no catalog: no entries, not an outage.
      if (res.status === 404) return { kind: 'entries', entries: [] };
      if (!res.ok) return { kind: 'unavailable', reason: `http_${String(res.status)}` };
      const body = await readCapped(res);
      if (body === null) return { kind: 'unavailable', reason: 'catalog_too_large' };
      const entries = parseCatalogDocument(JSON.parse(body) as unknown, {
        registry: source.name,
        trusted: isTrustedCatalogSource(source.url),
      });
      this.log(`[mcpCatalog] "${source.name}": ${String(entries.length)} catalog entries`);
      return { kind: 'entries', entries };
    } catch (err) {
      if (err instanceof CatalogFormatError) this.log(`[mcpCatalog] "${source.name}" not read: ${err.message}`);
      const reason =
        err instanceof CatalogFormatError
          ? err.code
          : err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')
            ? 'timeout'
            : err instanceof SyntaxError
              ? 'bad_catalog_shape'
              : err instanceof BlockedOutboundAddressError
                ? 'blocked_host'
                : 'transport_failed';
      return { kind: 'unavailable', reason };
    } finally {
      clearTimeout(timer);
    }
  }
}

async function readCapped(res: Response): Promise<string | null> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_CATALOG_BYTES) return null;
  if (!res.body) {
    const t = await res.text();
    return Buffer.byteLength(t, 'utf8') > MAX_CATALOG_BYTES ? null : t;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_CATALOG_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
