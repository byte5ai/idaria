import { X509Certificate } from 'node:crypto';
import { isIP } from 'node:net';

/**
 * ADR-0395 — administrator-set TLS trust for one host of one plugin.
 *
 * `ctx.http` verifies TLS against Node's default trust store. A host inside
 * the administrator's network often presents a certificate from a private CA, or
 * a self-signed one. The administrator may add that certificate for exactly one
 * host of one installed plugin; verification stays on, and only connections
 * to that host see the extra certificate (`tlsTrustDispatcher.ts`).
 *
 * This module is the data side: what a trust entry is, how a submitted host
 * and PEM are checked, and how stored entries are read back. The entries
 * live on the plugin's installed-registry entry, OUTSIDE its `config`, so
 * neither `ctx.config` nor a setup field can read or write them.
 */

/** Hosts with their own trust per plugin. */
export const MAX_TLS_TRUST_ENTRIES = 8;
/** Certificates per host: a root, and room for a rotation overlap. */
export const MAX_TLS_TRUST_CERTIFICATES = 4;
/** Characters of PEM accepted per host. */
export const MAX_TLS_TRUST_PEM_CHARS = 32_768;

/** One entry as stored on the installed-registry entry. */
export interface StoredTlsTrustEntry {
  readonly host: string;
  /** Certificates only, re-serialised by the kernel. */
  readonly ca_pem: string;
  readonly granted_by: string;
  readonly granted_at: string;
}

/** What the administrator sees of one certificate. */
export interface TlsTrustCertificateInfo {
  readonly subject: string;
  readonly issuer: string;
  readonly fingerprint_sha256: string;
  readonly not_before: string;
  readonly not_after: string;
  readonly self_signed: boolean;
}

export type TlsTrustRefusalCode =
  | 'invalid_host'
  | 'invalid_pem'
  | 'not_a_certificate'
  | 'too_many_certificates'
  | 'expired';

export type CaBundleResult =
  | { readonly ok: true; readonly pem: string; readonly certificates: readonly TlsTrustCertificateInfo[] }
  | { readonly ok: false; readonly code: TlsTrustRefusalCode; readonly message: string };

/** An underscore is not a valid DNS label character, but Compose service names carry it. */
const HOST_LABEL = /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/;
const MAX_HOST_LENGTH = 253;

/**
 * The exact host a trust entry names, lower-cased, or `undefined` when the
 * value is not one host: no scheme, port, path or wildcard. An IP literal is
 * allowed (a certificate can carry an IP subject alternative name).
 */
export function normalizeTlsTrustHost(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().toLowerCase();
  const host = trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;
  if (host.length === 0 || host.length > MAX_HOST_LENGTH) return undefined;
  const family = isIP(host);
  if (family === 4) return host;
  if (family === 6) {
    // The canonical spelling, the one a request URL's host has. A form a URL
    // cannot carry (a zone id) names no host a request could reach.
    try {
      return new URL(`http://[${host}]`).hostname.slice(1, -1);
    } catch {
      return undefined;
    }
  }
  const labels = host.split('.');
  return labels.every((label) => HOST_LABEL.test(label)) ? host : undefined;
}

const PEM_BEGIN = '-----BEGIN ';
const PEM_DASHES = '-----';
const MAX_PEM_LABEL_CHARS = 64;

interface PemBlock {
  readonly label: string;
  readonly text: string;
}

/**
 * The PEM blocks of a text, in order, or `undefined` when a block is opened
 * and not closed. A plain scan: the cost is linear in the text, whatever it
 * contains.
 */
function pemBlocks(text: string): PemBlock[] | undefined {
  const blocks: PemBlock[] = [];
  let from = 0;
  for (;;) {
    const begin = text.indexOf(PEM_BEGIN, from);
    if (begin === -1) return blocks;
    const labelStart = begin + PEM_BEGIN.length;
    const labelEnd = text.indexOf(PEM_DASHES, labelStart);
    if (labelEnd === -1 || labelEnd - labelStart > MAX_PEM_LABEL_CHARS) return undefined;
    const label = text.slice(labelStart, labelEnd);
    const closing = `-----END ${label}-----`;
    const end = text.indexOf(closing, labelEnd + PEM_DASHES.length);
    if (end === -1) return undefined;
    from = end + closing.length;
    blocks.push({ label, text: text.slice(begin, from) });
  }
}

/**
 * Check a submitted PEM and reduce it to its certificates.
 *
 * Any block that is not a certificate refuses the whole value, and so does a
 * block that is opened and not closed, so a private key pasted by mistake is
 * never stored. Text outside the blocks (the attribute lines some export
 * tools write) is dropped. Messages never quote the submitted material.
 */
export function parseCaBundle(raw: unknown, now: Date = new Date()): CaBundleResult {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return { ok: false, code: 'invalid_pem', message: 'ca_pem must be a PEM certificate' };
  }
  if (raw.length > MAX_TLS_TRUST_PEM_CHARS) {
    return {
      ok: false,
      code: 'invalid_pem',
      message: `ca_pem is longer than ${String(MAX_TLS_TRUST_PEM_CHARS)} characters`,
    };
  }
  const blocks = pemBlocks(raw);
  if (!blocks || blocks.length === 0) {
    return { ok: false, code: 'invalid_pem', message: 'ca_pem holds no complete PEM block' };
  }
  if (blocks.some((block) => block.label !== 'CERTIFICATE')) {
    return {
      ok: false,
      code: 'not_a_certificate',
      message: 'ca_pem may hold certificates only; it holds a PEM block of another kind',
    };
  }
  if (blocks.length > MAX_TLS_TRUST_CERTIFICATES) {
    return {
      ok: false,
      code: 'too_many_certificates',
      message: `ca_pem holds more than ${String(MAX_TLS_TRUST_CERTIFICATES)} certificates`,
    };
  }

  const parsed: X509Certificate[] = [];
  for (const block of blocks) {
    try {
      parsed.push(new X509Certificate(block.text));
    } catch {
      return { ok: false, code: 'invalid_pem', message: 'ca_pem holds a certificate that cannot be read' };
    }
  }
  const expired = parsed.find((cert) => new Date(cert.validTo).getTime() < now.getTime());
  if (expired) {
    return {
      ok: false,
      code: 'expired',
      message: `a certificate in ca_pem expired on ${new Date(expired.validTo).toISOString()}`,
    };
  }
  // Same certificate twice says nothing new; keep the first.
  const seen = new Set<string>();
  const unique = parsed.filter((cert) => {
    if (seen.has(cert.fingerprint256)) return false;
    seen.add(cert.fingerprint256);
    return true;
  });
  return {
    ok: true,
    pem: unique.map((cert) => cert.toString().trim()).join('\n') + '\n',
    certificates: unique.map(describeCertificate),
  };
}

function describeCertificate(cert: X509Certificate): TlsTrustCertificateInfo {
  return {
    subject: oneLine(cert.subject),
    issuer: oneLine(cert.issuer),
    fingerprint_sha256: cert.fingerprint256,
    not_before: new Date(cert.validFrom).toISOString(),
    not_after: new Date(cert.validTo).toISOString(),
    self_signed: cert.subject === cert.issuer,
  };
}

/** Node prints a distinguished name one attribute per line. */
function oneLine(name: string): string {
  return name.split('\n').filter((part) => part.length > 0).join(', ');
}

/**
 * The certificates of a stored entry, for the administrator view and the audit
 * row. Empty when the stored PEM can no longer be read.
 */
export function certificatesOf(pem: string): readonly TlsTrustCertificateInfo[] {
  const out: TlsTrustCertificateInfo[] = [];
  for (const block of pemBlocks(pem) ?? []) {
    if (block.label !== 'CERTIFICATE') continue;
    try {
      out.push(describeCertificate(new X509Certificate(block.text)));
    } catch {
      // A stored value the kernel wrote itself; an unreadable block is skipped.
    }
  }
  return out;
}

/**
 * Stored entries of an installed-registry entry. The registry is a JSON file
 * an administrator can edit; anything that is not a well-formed entry is dropped,
 * which leaves that host on the default trust store.
 */
export function readStoredTlsTrust(
  entry: { readonly http_tls_trust?: unknown } | undefined,
  /** Called once per stored item that is dropped, with its position. The
   *  activation passes a logger; the views read silently. */
  onDropped?: (index: number) => void,
): readonly StoredTlsTrustEntry[] {
  const raw = entry?.http_tls_trust;
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    onDropped?.(0);
    return [];
  }
  const out: StoredTlsTrustEntry[] = [];
  const hosts = new Set<string>();
  for (const [index, item] of raw.entries()) {
    if (index >= MAX_TLS_TRUST_ENTRIES || item === null || typeof item !== 'object') {
      onDropped?.(index);
      continue;
    }
    const rec = item as Record<string, unknown>;
    const host = normalizeTlsTrustHost(rec['host']);
    const pem = rec['ca_pem'];
    if (!host || hosts.has(host) || typeof pem !== 'string' || certificatesOf(pem).length === 0) {
      onDropped?.(index);
      continue;
    }
    hosts.add(host);
    out.push({
      host,
      ca_pem: pem,
      granted_by: typeof rec['granted_by'] === 'string' ? rec['granted_by'] : 'unknown',
      granted_at: typeof rec['granted_at'] === 'string' ? rec['granted_at'] : '',
    });
  }
  return out;
}

/** The part of the installed registry the trust in effect is read from. */
interface TlsTrustRegistry {
  get(id: string): { readonly installed_at?: string; readonly http_tls_trust?: unknown } | undefined;
}

interface HeldTlsTrust {
  readonly installedAt: string | undefined;
  readonly entries: readonly StoredTlsTrustEntry[];
}

/** Per registry: plugin id → the trust that stays in effect while a consent change is open. */
const heldTlsTrust = new WeakMap<TlsTrustRegistry, Map<string, HeldTlsTrust>>();

/**
 * Keep the plugin's TLS trust as the registry holds it right now in effect
 * until the returned function is called. The grants route writes new trust
 * into the registry before the transaction that records it, and that
 * transaction may still roll back: an activation in between must not build
 * its HTTP client with trust that has no committed consent. The hold takes no
 * trust from the caller, so it can only keep what the registry already held.
 */
export function holdTlsTrust(registry: TlsTrustRegistry, id: string): () => void {
  const entry = registry.get(id);
  const held: HeldTlsTrust = { installedAt: entry?.installed_at, entries: readStoredTlsTrust(entry) };
  let byPlugin = heldTlsTrust.get(registry);
  if (!byPlugin) {
    byPlugin = new Map();
    heldTlsTrust.set(registry, byPlugin);
  }
  byPlugin.set(id, held);
  return () => {
    if (byPlugin.get(id) === held) byPlugin.delete(id);
  };
}

/**
 * The TLS trust an activation applies: the stored entries, or the held ones
 * while a consent change of this installation is open ({@link holdTlsTrust}).
 * An entry installed again meanwhile is another installation and reads its own.
 */
export function tlsTrustInEffect(
  registry: TlsTrustRegistry,
  id: string,
  onDropped?: (index: number) => void,
): readonly StoredTlsTrustEntry[] {
  const entry = registry.get(id);
  const held = heldTlsTrust.get(registry)?.get(id);
  if (held && entry && held.installedAt === entry.installed_at) return held.entries;
  return readStoredTlsTrust(entry, onDropped);
}
