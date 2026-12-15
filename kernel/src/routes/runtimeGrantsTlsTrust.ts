import { isNamedHttpHost } from '../platform/httpAccessor.js';
import { namedHttpHostsOf } from '../platform/pluginContext.js';
import {
  MAX_TLS_TRUST_ENTRIES,
  certificatesOf,
  normalizeTlsTrustHost,
  parseCaBundle,
  readStoredTlsTrust,
  type StoredTlsTrustEntry,
  type TlsTrustCertificateInfo,
} from '../platform/pluginTlsTrust.js';
import type { InstalledRegistry } from '../plugins/installedRegistry.js';
import type { PluginCatalog } from '../plugins/manifestLoader.js';

/**
 * ADR-0395 — the TLS trust part of the grants route (`runtimeGrants.ts`):
 * parsing `tls_trust`, the bound "only a host the plugin names", the write to
 * the installed-registry entry, and what the view and the audit row show.
 *
 * The route itself, its lock, the re-activation and the audit write stay in
 * `runtimeGrants.ts`; this module has no route of its own.
 */

interface TlsTrustDeps {
  readonly installedRegistry: InstalledRegistry;
  readonly catalog?: PluginCatalog;
}

/** Same shape as the grants route's error. */
interface TlsTrustRefusal {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

/** One host's TLS trust as the administrator sees it. `ca_pem` holds certificates
 *  only (public material), so a client can send the complete set back. */
export interface TlsTrustView {
  readonly host: string;
  readonly ca_pem: string;
  readonly certificates: readonly TlsTrustCertificateInfo[];
  readonly granted_by: string;
  readonly granted_at: string;
  /** `false` when the plugin no longer names the host: the entry is stored
   *  and has no effect. */
  readonly applies: boolean;
}

/** One requested entry, already checked by {@link parseTlsTrustBody}: host
 *  normalised, `caPem` certificates only. */
export interface TlsTrustRequestEntry {
  readonly host: string;
  readonly caPem: string;
}

/** A host and the SHA-256 fingerprints of its certificates, as the audit row
 *  records it. Never the certificates themselves. */
export interface TlsTrustSnapshotEntry {
  readonly host: string;
  readonly fingerprints: readonly string[];
}

/**
 * The hosts `ctx.http` names for a plugin. None without a catalog, and none
 * when the manifest cannot be read: the view must not fail over it, and "no
 * host" is the answer under which no trust is accepted or applied.
 */
export function namedHostsOf(deps: TlsTrustDeps, id: string): string[] {
  if (!deps.catalog) return [];
  try {
    return namedHttpHostsOf(id, deps.catalog, deps.installedRegistry);
  } catch (err) {
    console.warn(
      `[grants] could not resolve the ctx.http hosts of '${id}' — treating as none:`,
      err instanceof Error ? err.message : String(err),
    );
    return [];
  }
}

export function tlsTrustViewOf(
  deps: TlsTrustDeps,
  id: string,
  named: readonly string[],
): TlsTrustView[] {
  return readStoredTlsTrust(deps.installedRegistry.get(id)).map((entry) => ({
    host: entry.host,
    ca_pem: entry.ca_pem,
    certificates: certificatesOf(entry.ca_pem),
    granted_by: entry.granted_by,
    granted_at: entry.granted_at,
    applies: isNamedHttpHost(named, entry.host),
  }));
}

/**
 * `tls_trust: [{ host, ca_pem }]`. Everything that can be said about the
 * value without knowing the plugin is checked here: the shape, one exact host
 * per entry, certificates only. Whether the plugin names the host is
 * {@link checkTlsTrustRequest}'s question. Messages name the entry by its
 * position and host, never by the submitted PEM.
 */
export function parseTlsTrustBody(
  raw: unknown,
): { readonly entries: TlsTrustRequestEntry[] } | TlsTrustRefusal {
  const invalid = (message: string): TlsTrustRefusal => ({
    status: 400,
    code: 'runtime.invalid_tls_trust',
    message,
  });
  if (!Array.isArray(raw)) {
    return invalid('body.tls_trust must be an array of { host, ca_pem }');
  }
  if (raw.length > MAX_TLS_TRUST_ENTRIES) {
    return invalid(`body.tls_trust holds more than ${String(MAX_TLS_TRUST_ENTRIES)} hosts`);
  }
  const entries: TlsTrustRequestEntry[] = [];
  const hosts = new Set<string>();
  for (const [index, item] of raw.entries()) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      return invalid(`body.tls_trust[${String(index)}] must be an object { host, ca_pem }`);
    }
    const rec = item as { host?: unknown; ca_pem?: unknown };
    const host = normalizeTlsTrustHost(rec.host);
    if (!host) {
      return invalid(
        `body.tls_trust[${String(index)}].host must be one exact host name or IP address — no scheme, port, path or wildcard`,
      );
    }
    if (hosts.has(host)) {
      return invalid(`body.tls_trust names '${host}' more than once`);
    }
    hosts.add(host);
    const bundle = parseCaBundle(rec.ca_pem);
    if (!bundle.ok) {
      return invalid(`body.tls_trust[${String(index)}] (${host}): ${bundle.message}`);
    }
    entries.push({ host, caPem: bundle.pem });
  }
  return { entries };
}

/**
 * TRUST MAY NEVER EXCEED WHERE THE PLUGIN MAY GO: every requested host must
 * be one the plugin names. The empty set is always allowed, so trust for a
 * host that is no longer named can still be removed.
 */
export function checkTlsTrustRequest(
  deps: TlsTrustDeps,
  id: string,
  requested: readonly TlsTrustRequestEntry[],
): TlsTrustRefusal | null {
  if (requested.length === 0) return null;
  const named = namedHostsOf(deps, id);
  const foreign = requested.filter((entry) => !isNamedHttpHost(named, entry.host));
  if (foreign.length === 0) return null;
  return {
    status: 400,
    code: 'runtime.tls_trust_host_not_allowed',
    message:
      `agent '${id}' does not name ${foreign.map((e) => e.host).join(', ')} for ctx.http ` +
      '(permissions.network.outbound, its configured hosts) — TLS trust is set only for a host the plugin may reach',
  };
}

/**
 * Replace the stored TLS trust of one plugin.
 *
 * An entry whose host and certificates did not change keeps who set it and
 * when; a new or changed one is stamped with this actor. The registry entry
 * is read and written back whole with no await in between, the same
 * read-modify-write every other writer of the entry does; the grants route
 * allows one consent change per plugin at a time.
 */
export async function writeTlsTrust(
  deps: Pick<TlsTrustDeps, 'installedRegistry'>,
  id: string,
  requested: readonly TlsTrustRequestEntry[],
  actor: string,
): Promise<void> {
  const current = deps.installedRegistry.get(id);
  if (!current) return;
  const before = new Map(readStoredTlsTrust(current).map((entry) => [entry.host, entry]));
  const now = new Date().toISOString();
  const next: StoredTlsTrustEntry[] = requested.map((entry) => {
    const kept = before.get(entry.host);
    return kept && kept.ca_pem === entry.caPem
      ? kept
      : { host: entry.host, ca_pem: entry.caPem, granted_by: actor, granted_at: now };
  });
  const { http_tls_trust: _previous, ...rest } = current;
  await deps.installedRegistry.register(
    next.length > 0 ? { ...rest, http_tls_trust: next } : rest,
  );
}

/**
 * ADR 0482 — put back the TLS trust a failed consent step had already written.
 * The trust lives in the installed-registry file, outside the step's
 * transaction, so it is written before the step and undone here when the step
 * rolls back; no activation applied it in between (`holdTlsTrust`). Only `http_tls_trust` is restored; the rest of the entry stays
 * as it is now. `prior` is the entry the write was made on: when the plugin
 * was uninstalled and installed again meanwhile, the entry under this id is a
 * different installation and gets none of the earlier one's trust. Never
 * throws: a failure is logged, loud, because the trust then stands without
 * its audit row.
 */
export async function restoreTlsTrust(
  deps: Pick<TlsTrustDeps, 'installedRegistry'>,
  id: string,
  prior: { readonly installed_at: string; readonly http_tls_trust?: StoredTlsTrustEntry[] } | undefined,
): Promise<void> {
  try {
    const current = deps.installedRegistry.get(id);
    if (!current || !prior) return;
    if (current.installed_at !== prior.installed_at) {
      console.warn(
        `[grants] '${id}' was installed again while a consent change was failing; its TLS trust is left as the new installation has it`,
      );
      return;
    }
    const { http_tls_trust: _written, ...rest } = current;
    const previous = prior.http_tls_trust;
    await deps.installedRegistry.register(
      previous === undefined ? rest : { ...rest, http_tls_trust: previous },
    );
  } catch (err) {
    console.error(
      `[grants] could not undo the TLS trust of '${id}' after the consent change failed — it stands without an audit row:`,
      err instanceof Error ? err.message : String(err),
    );
  }
}

/** Hosts and fingerprints of a registry entry's TLS trust, sorted by host. */
export function tlsTrustSnapshotOf(
  entry: { readonly http_tls_trust?: unknown } | undefined,
): TlsTrustSnapshotEntry[] {
  return readStoredTlsTrust(entry)
    .map((stored) => ({
      host: stored.host,
      fingerprints: certificatesOf(stored.ca_pem)
        .map((cert) => cert.fingerprint_sha256)
        .sort(),
    }))
    .sort((a, b) => a.host.localeCompare(b.host));
}

/** Hosts whose trust was set or changed, and hosts whose trust was removed. */
export function tlsTrustChanges(
  before: readonly TlsTrustSnapshotEntry[] | undefined,
  after: readonly TlsTrustSnapshotEntry[] | undefined,
): { readonly set: string[]; readonly removed: string[] } {
  const key = (entries: readonly TlsTrustSnapshotEntry[] | undefined): Map<string, string> =>
    new Map((entries ?? []).map((entry) => [entry.host, entry.fingerprints.join(',')]));
  const prior = key(before);
  const next = key(after);
  return {
    set: [...next].filter(([host, fingerprints]) => prior.get(host) !== fingerprints).map(([host]) => host),
    removed: [...prior.keys()].filter((host) => !next.has(host)),
  };
}
