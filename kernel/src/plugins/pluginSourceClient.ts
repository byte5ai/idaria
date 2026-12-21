// ===========================================================================
// PluginSourceClient — OSS-Core consumer of remote plugin sources.
// ---------------------------------------------------------------------------
// Fetches `index.json` from one or more configured sources, merges them
// (first-source-wins on id collision), and downloads + sha256-verifies a
// specific ZIP artifact for installation. The downloaded buffer is handed
// straight to the EXISTING `PackageUploadService.ingest` pipeline — this
// client adds no validation/activation logic of its own.
//
// Trust model (MVP): sha256 pinned in the index + HTTPS/TLS. The artifact
// host is pinned to the source host (a tampered index cannot redirect the
// download to an arbitrary origin). No per-artifact signing yet.
//
// Multi-source from day one: `sources` is a list; private sources are
// consumed by attaching a bearer `token`.
//
// #1458 — one source must never hold the store hostage. Every index fetch
// runs under one deadline that covers the body too, the deadline stays below
// the web UI's server-side fetch budget, outcomes are cached (failures for a
// shorter time), and concurrent callers share one in-flight fetch.
// ===========================================================================

import { createHash } from 'node:crypto';

// #1482 — `err.message` plus its `cause`; a refused connection, a DNS miss or a
// refused redirect all reach us as a bare "fetch failed". The rendering moved to
// `platform/describeError.ts` when Conductor's webhook dispatcher needed the same
// thing (#1704).
import { describeError } from '../platform/describeError.js';

import type {
  PluginSourceConfigEntry,
  PluginSourceIndexV1,
  PluginSourceManifestSummary,
  PluginSourcePluginEntry,
  PluginSourceVersionEntry,
} from '../api/plugin-source-v1.js';
import { PLUGIN_KINDS } from '../api/admin-v1.js';
import type { PluginKind, PluginSourceStatus } from '../api/admin-v1.js';

const INDEX_PATH = '/registry/index.json';
/** #1458 — index deadline (headers AND body). The web UI aborts its
 *  server-side fetches after 10 s (`RSC_FETCH_TIMEOUT_MS`), and the store list
 *  waits for the slowest source, so this has to finish well before that. */
const DEFAULT_TIMEOUT_MS = 5_000;
/** Upper bound for a configured index deadline — see DEFAULT_TIMEOUT_MS. */
export const MAX_INDEX_TIMEOUT_MS = 8_000;
/** Artifact downloads are explicit administrator actions and up to 50 MiB, so they
 *  get their own, longer deadline (also covering the body). */
const DEFAULT_ARTIFACT_TIMEOUT_MS = 120_000;
/** Same budgets as the MCP source client: a good index is reused for five
 *  minutes, a failed one is retried after a minute. */
const DEFAULT_CACHE_TTL_MS = 5 * 60_000;
const DEFAULT_FAILURE_TTL_MS = 60_000;
const DEFAULT_MAX_INDEX_BYTES = 5 * 1024 * 1024; // 5 MiB
const DEFAULT_MAX_ARTIFACT_BYTES = 50 * 1024 * 1024; // 50 MiB

// The kinds this kernel can install (`PLUGIN_KINDS`); a source entry of
// any other kind is not offered.
const VALID_KINDS: ReadonlySet<string> = new Set(PLUGIN_KINDS);

export class PluginSourceError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'PluginSourceError';
    this.code = code;
  }
}

/** A plugin entry tagged with the config-name of the source it came from. */
export interface ResolvedSourcePlugin {
  source: string;
  entry: PluginSourcePluginEntry;
}

/** Non-fatal per-source failure surfaced by `listAll` for graceful degrade. */
export interface PluginSourceFetchError {
  source: string;
  code: string;
  message: string;
}

export interface PluginSourceListResult {
  plugins: ResolvedSourcePlugin[];
  errors: PluginSourceFetchError[];
  /** #1482 — one entry per configured source, in configured order. */
  sources: PluginSourceStatus[];
}

export interface PluginSourceClientDeps {
  sources: PluginSourceConfigEntry[];
  /** Injectable for tests; defaults to the global `fetch`. */
  fetchImpl?: typeof fetch;
  log?: (msg: string) => void;
  /** Index deadline; clamped to `MAX_INDEX_TIMEOUT_MS`. */
  timeoutMs?: number;
  artifactTimeoutMs?: number;
  /** How long a fetched index is reused. 0 disables the cache. */
  cacheTtlMs?: number;
  /** How long a failed fetch is reused before the source is asked again. */
  failureTtlMs?: number;
  /** Injectable clock for tests. */
  now?: () => number;
  maxIndexBytes?: number;
  maxArtifactBytes?: number;
}

/** The cached outcome of one source's index fetch. */
type IndexOutcome =
  | { ok: true; index: PluginSourceIndexV1; checkedAt: number; expiresAt: number }
  | { ok: false; error: PluginSourceFetchError; checkedAt: number; expiresAt: number };

export class PluginSourceClient {
  private sources: PluginSourceConfigEntry[];
  private readonly fetchImpl: typeof fetch;
  private readonly log: (msg: string) => void;
  private readonly timeoutMs: number;
  private readonly artifactTimeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly failureTtlMs: number;
  private readonly now: () => number;
  private readonly maxIndexBytes: number;
  private readonly maxArtifactBytes: number;
  /** source name → last outcome. Cleared by `setSources`. */
  private readonly cache = new Map<string, IndexOutcome>();
  /** source name → the fetch every concurrent caller waits on. */
  private readonly inflight = new Map<string, Promise<IndexOutcome>>();
  /** Bumped by `setSources`, so a fetch started against the old list can
   *  not write its outcome into the new cache. */
  private generation = 0;

  constructor(deps: PluginSourceClientDeps) {
    this.sources = deps.sources;
    this.fetchImpl = deps.fetchImpl ?? globalThis.fetch;
    this.log = deps.log ?? ((m) => console.log(m));
    const wanted = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (wanted > MAX_INDEX_TIMEOUT_MS) {
      this.log(
        `[plugin-source] index timeout ${wanted}ms exceeds the store budget — using ${MAX_INDEX_TIMEOUT_MS}ms`,
      );
    }
    this.timeoutMs = Math.min(wanted, MAX_INDEX_TIMEOUT_MS);
    this.artifactTimeoutMs = deps.artifactTimeoutMs ?? DEFAULT_ARTIFACT_TIMEOUT_MS;
    this.cacheTtlMs = deps.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.failureTtlMs = deps.failureTtlMs ?? DEFAULT_FAILURE_TTL_MS;
    this.now = deps.now ?? Date.now;
    this.maxIndexBytes = deps.maxIndexBytes ?? DEFAULT_MAX_INDEX_BYTES;
    this.maxArtifactBytes = deps.maxArtifactBytes ?? DEFAULT_MAX_ARTIFACT_BYTES;
  }

  hasSources(): boolean {
    return this.sources.length > 0;
  }

  /**
   * Replace the configured source list at runtime. Called at boot and after
   * every admin mutation of the `PluginSourceConfigStore`, so the client reflects
   * the current admin state without a process restart.
   */
  setSources(sources: PluginSourceConfigEntry[]): void {
    this.sources = sources;
    // A changed url or token must be fetched again, not served from the cache.
    this.generation++;
    this.cache.clear();
    this.inflight.clear();
  }

  /** Snapshot of the configured source names (display/diagnostics only). */
  sourceNames(): string[] {
    return this.sources.map((r) => r.name);
  }

  /** Lookup a configured source by its stable `name`. */
  getSource(name: string): PluginSourceConfigEntry | undefined {
    return this.sources.find((r) => r.name === name);
  }

  /**
   * Fetch + parse one source's `index.json`. Throws `PluginSourceError` on a
   * network/HTTP/parse failure. Callers that must degrade gracefully should
   * use `listAll` instead.
   */
  async fetchIndex(reg: PluginSourceConfigEntry): Promise<PluginSourceIndexV1> {
    const url = joinUrl(reg.url, INDEX_PATH);
    const buf = await this.request(url, reg.token, 'index', this.timeoutMs, (res) => {
      if (!res.ok) {
        void res.body?.cancel().catch(() => {});
        throw new PluginSourceError(
          'plugin_source.index_http',
          `${reg.name}: GET ${INDEX_PATH} → ${res.status}`,
        );
      }
      return this.readCapped(res, this.maxIndexBytes, 'index');
    });

    let raw: unknown;
    try {
      raw = JSON.parse(buf.toString('utf8'));
    } catch (err) {
      throw new PluginSourceError(
        'plugin_source.index_parse',
        `${reg.name}: index.json is not valid JSON (${errMsg(err)})`,
      );
    }
    return this.parseIndex(raw, reg.name);
  }

  /**
   * Fetch every configured source in parallel and merge. First source in
   * the configured order wins on plugin-id collision (the loser is dropped
   * with a warning). A source that fails is recorded in `errors` and
   * `sources`, not thrown — the store must still render the sources that
   * are reachable. Outcomes come from the cache when they are fresh enough.
   */
  async listAll(): Promise<PluginSourceListResult> {
    const configured = this.sources;
    const outcomes = await Promise.all(
      configured.map((reg) => this.indexOutcome(reg)),
    );

    const plugins: ResolvedSourcePlugin[] = [];
    const errors: PluginSourceFetchError[] = [];
    const sources: PluginSourceStatus[] = [];
    const seen = new Map<string, string>(); // plugin id → winning source name

    for (let i = 0; i < outcomes.length; i++) {
      const outcome = outcomes[i]!;
      const reg = configured[i]!;
      const checked_at = new Date(outcome.checkedAt).toISOString();
      if (!outcome.ok) {
        errors.push(outcome.error);
        sources.push({
          name: reg.name,
          ok: false,
          checked_at,
          error: { code: outcome.error.code, message: outcome.error.message },
        });
        continue;
      }
      sources.push({
        name: reg.name,
        ok: true,
        checked_at,
        plugin_count: outcome.index.plugins.length,
      });
      for (const entry of outcome.index.plugins) {
        const owner = seen.get(entry.id);
        if (owner) {
          this.log(
            `[plugin-source] id collision: '${entry.id}' from '${reg.name}' ignored (already provided by '${owner}')`,
          );
          continue;
        }
        seen.set(entry.id, reg.name);
        plugins.push({ source: reg.name, entry });
      }
    }

    return { plugins, errors, sources };
  }

  /** One source's index, from the cache, from a fetch already in flight,
   *  or freshly fetched. Never rejects: a failure is an outcome too. */
  private indexOutcome(reg: PluginSourceConfigEntry): Promise<IndexOutcome> {
    const cached = this.cache.get(reg.name);
    if (cached && cached.expiresAt > this.now()) return Promise.resolve(cached);
    const pending = this.inflight.get(reg.name);
    if (pending) return pending;

    const generation = this.generation;
    const fetched = this.fetchIndex(reg).then(
      (index): IndexOutcome => {
        const checkedAt = this.now();
        return { ok: true, index, checkedAt, expiresAt: checkedAt + this.cacheTtlMs };
      },
      (err: unknown): IndexOutcome => {
        const checkedAt = this.now();
        const code = err instanceof PluginSourceError ? err.code : 'plugin_source.fetch';
        const message = describeError(err);
        // Logged once per real fetch, not once per cached read.
        this.log(`[plugin-source] ${reg.name} unreachable: ${message}`);
        return {
          ok: false,
          error: { source: reg.name, code, message },
          checkedAt,
          expiresAt: checkedAt + this.failureTtlMs,
        };
      },
    );
    const settled = fetched.then((outcome) => {
      if (generation === this.generation) {
        this.inflight.delete(reg.name);
        this.cache.set(reg.name, outcome);
      }
      return outcome;
    });
    this.inflight.set(reg.name, settled);
    return settled;
  }

  /**
   * Download a specific artifact and verify its sha256 against the expected
   * value from the index. The download host is pinned to the source host.
   * Returns the verified buffer ready for `PackageUploadService.ingest`.
   */
  async fetchPackage(args: {
    source: string;
    downloadUrl: string;
    sha256: string;
  }): Promise<{ buffer: Buffer; sha256: string }> {
    const reg = this.getSource(args.source);
    if (!reg) {
      throw new PluginSourceError(
        'plugin_source.unknown',
        `no configured source named '${args.source}'`,
      );
    }

    this.assertHostPinned(reg, args.downloadUrl);

    try {
      return await this.downloadVerified(reg, args);
    } catch (err) {
      // The cached index pointed here; a missing or changed artifact means it
      // is out of date — the next lookup must fetch it again.
      this.invalidate(reg.name);
      throw err;
    }
  }

  /** Drop one source's cached outcome. */
  invalidate(name: string): void {
    this.cache.delete(name);
  }

  private async downloadVerified(
    reg: PluginSourceConfigEntry,
    args: { downloadUrl: string; sha256: string },
  ): Promise<{ buffer: Buffer; sha256: string }> {
    const buffer = await this.request(
      args.downloadUrl,
      reg.token,
      'artifact',
      this.artifactTimeoutMs,
      (res) => {
        if (!res.ok) {
          void res.body?.cancel().catch(() => {});
          throw new PluginSourceError(
            'plugin_source.artifact_http',
            `${reg.name}: GET ${args.downloadUrl} → ${res.status}`,
          );
        }
        return this.readCapped(res, this.maxArtifactBytes, 'artifact');
      },
    );
    const actual = createHash('sha256').update(buffer).digest('hex');
    if (actual.toLowerCase() !== args.sha256.toLowerCase()) {
      throw new PluginSourceError(
        'plugin_source.sha256_mismatch',
        `${reg.name}: artifact sha256 mismatch (expected ${args.sha256.slice(0, 12)}…, got ${actual.slice(0, 12)}…)`,
      );
    }
    return { buffer, sha256: actual };
  }

  // ----- internals --------------------------------------------------------

  /** Reject a download_url whose host differs from the source's host. */
  private assertHostPinned(reg: PluginSourceConfigEntry, downloadUrl: string): void {
    let regHost: string;
    let dlHost: string;
    try {
      regHost = new URL(reg.url).host;
      dlHost = new URL(downloadUrl).host;
    } catch {
      throw new PluginSourceError(
        'plugin_source.bad_url',
        `${reg.name}: malformed source or download URL`,
      );
    }
    if (regHost !== dlHost) {
      throw new PluginSourceError(
        'plugin_source.host_mismatch',
        `${reg.name}: download host '${dlHost}' does not match source host '${regHost}'`,
      );
    }
  }

  /**
   * GET `url` and hand the response to `read`, all under ONE deadline. The
   * timer used to stop at the response headers, so a source that sent
   * headers and then stalled the body held the request open (#1458).
   */
  private async request<T>(
    url: string,
    token: string | undefined,
    kind: 'index' | 'artifact',
    timeoutMs: number,
    read: (res: Response) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const fail = (err: unknown): PluginSourceError =>
      controller.signal.aborted
        ? new PluginSourceError('plugin_source.timeout', `${kind} fetch timed out after ${timeoutMs}ms`)
        : new PluginSourceError('plugin_source.network', `${kind} fetch failed: ${describeError(err)}`);
    try {
      const headers: Record<string, string> = {
        Accept:
          kind === 'index' ? 'application/json' : 'application/octet-stream',
      };
      if (token) headers['Authorization'] = `Bearer ${token}`;
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          method: 'GET',
          headers,
          signal: controller.signal,
          redirect: 'error',
        });
      } catch (err) {
        throw fail(err);
      }
      try {
        return await read(res);
      } catch (err) {
        if (err instanceof PluginSourceError) throw err;
        throw fail(err);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /** Read a response body, rejecting once it would exceed `cap` bytes. */
  private async readCapped(
    res: Response,
    cap: number,
    kind: 'index' | 'artifact',
  ): Promise<Buffer> {
    const declared = Number(res.headers.get('content-length') ?? '');
    if (Number.isFinite(declared) && declared > cap) {
      void res.body?.cancel().catch(() => {});
      throw new PluginSourceError(
        'plugin_source.too_large',
        `${kind} declares ${declared} bytes, exceeds cap ${cap}`,
      );
    }
    if (!res.body) return Buffer.alloc(0);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.byteLength;
      if (size > cap) {
        // Leaving the async iterator cancels the rest of the response.
        throw new PluginSourceError(
          'plugin_source.too_large',
          `${kind} exceeds cap ${cap} after ${size} bytes`,
        );
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
  }

  /**
   * Defensive parse of a raw index payload. The top-level shape is enforced
   * strictly; individual plugin/version entries that are malformed are
   * dropped with a warning so one bad entry cannot break the whole catalog.
   */
  private parseIndex(raw: unknown, sourceName: string): PluginSourceIndexV1 {
    if (!isObject(raw)) {
      throw new PluginSourceError(
        'plugin_source.index_shape',
        `${sourceName}: index is not an object`,
      );
    }
    if (raw['schema_version'] !== '1') {
      throw new PluginSourceError(
        'plugin_source.index_version',
        `${sourceName}: unsupported schema_version ${String(raw['schema_version'])}`,
      );
    }
    const reg = isObject(raw['registry']) ? raw['registry'] : {};
    const rawPlugins = Array.isArray(raw['plugins']) ? raw['plugins'] : [];

    const plugins: PluginSourcePluginEntry[] = [];
    let dropped = 0;
    for (const p of rawPlugins) {
      const entry = this.parsePluginEntry(p);
      if (entry) plugins.push(entry);
      else dropped++;
    }
    if (dropped > 0) {
      this.log(
        `[plugin-source] ${sourceName}: dropped ${dropped} malformed plugin entr${dropped === 1 ? 'y' : 'ies'}`,
      );
    }

    return {
      schema_version: '1',
      registry: {
        name: asString(reg['name'], sourceName),
        url: asString(reg['url'], ''),
      },
      generated_at: asString(raw['generated_at'], ''),
      plugins,
    };
  }

  private parsePluginEntry(raw: unknown): PluginSourcePluginEntry | null {
    if (!isObject(raw)) return null;
    const id = asString(raw['id'], '');
    const name = asString(raw['name'], '');
    const kind = asString(raw['kind'], '');
    if (!id || !name || !VALID_KINDS.has(kind)) return null;

    const versions: PluginSourceVersionEntry[] = [];
    const rawVersions = Array.isArray(raw['versions']) ? raw['versions'] : [];
    for (const v of rawVersions) {
      const parsed = this.parseVersionEntry(v);
      if (parsed) versions.push(parsed);
    }
    if (versions.length === 0) return null;

    const latest =
      asString(raw['latest_version'], '') ||
      versions[0]!.version;

    return {
      id,
      name,
      kind: kind as PluginKind,
      domain: asString(raw['domain'], `unknown.${id}`),
      description: asString(raw['description'], ''),
      ...(isObject(raw['description_localized'])
        ? {
            description_localized: Object.fromEntries(
              Object.entries(raw['description_localized'] as Record<string, unknown>)
                .filter(([, v]) => typeof v === 'string' && v.length > 0)
                .map(([k, v]) => [k, v as string]),
            ),
          }
        : {}),
      categories: asStringArray(raw['categories']),
      authors: parseAuthors(raw['authors']),
      license: asString(raw['license'], 'Unknown'),
      icon_url: typeof raw['icon_url'] === 'string' ? raw['icon_url'] : null,
      latest_version: latest,
      versions,
    };
  }

  private parseVersionEntry(raw: unknown): PluginSourceVersionEntry | null {
    if (!isObject(raw)) return null;
    const version = asString(raw['version'], '');
    const sha256 = asString(raw['sha256'], '');
    const download_url = asString(raw['download_url'], '');
    if (!version || !/^[0-9a-f]{64}$/i.test(sha256) || !download_url) {
      return null;
    }
    const summary = isObject(raw['manifest_summary'])
      ? (raw['manifest_summary'] as PluginSourceManifestSummary)
      : {};
    return {
      version,
      compat_core: asString(raw['compat_core'], '>=2.0 <3.0'),
      sha256,
      size_bytes: asNumber(raw['size_bytes'], 0),
      download_url,
      published_at: asString(raw['published_at'], ''),
      manifest_summary: summary,
    };
  }
}

// ----- small helpers -------------------------------------------------------

function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}${path}`;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asString(v: unknown, fallback: string): string {
  return typeof v === 'string' ? v : fallback;
}

function asNumber(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

function parseAuthors(
  v: unknown,
): Array<{ name: string; email?: string; url?: string }> {
  if (!Array.isArray(v)) return [];
  const out: Array<{ name: string; email?: string; url?: string }> = [];
  for (const a of v) {
    if (!isObject(a)) continue;
    const name = asString(a['name'], '');
    if (!name) continue;
    const author: { name: string; email?: string; url?: string } = { name };
    if (typeof a['email'] === 'string') author.email = a['email'];
    if (typeof a['url'] === 'string') author.url = a['url'];
    out.push(author);
  }
  return out;
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
