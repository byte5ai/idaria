/**
 * Issue-body sanitizer.
 *
 * Runs over the rendered body of a builder-generated GitHub issue before
 * the administrator approves submission. Three responsibilities:
 *
 *   1. Secrets scanner — replace known credential patterns with
 *      `[REDACTED:<kind>]`. Anthropic / OpenAI keys, AWS keys, GitHub PATs,
 *      Slack tokens, JWTs, generic `Authorization: Bearer …`,
 *      `key=` / `token=` / `password=` values (the key stays, #1783), email
 *      addresses, IBANs, and absolute home-directory paths.
 *   2. URL redactor — replace URLs of any scheme on non-public hosts
 *      (single-label names like `localhost` or a compose service, internal
 *      suffixes like `*.internal` / `*.intern`, private, loopback and
 *      link-local IPs, every IPv6 literal) with `[REDACTED:internal-url]`;
 *      a public URL keeps its host but loses its userinfo (#3364).
 *   3. Hard size limit — truncate at 64 KB and append a marker so the
 *      administrator never silently ships a 200 KB body they did not preview.
 *
 * The output is the body the administrator sees in the approval modal
 * alongside a "I have reviewed this body and confirm no confidential
 * data is included" checkbox. The sanitizer reduces the surface area of
 * what the administrator has to catch by eye; it does NOT replace administrator
 * review.
 *
 * Patterns are intentionally conservative — a false positive (over-
 * redaction) only mangles the bug report, while a false negative
 * (leaked secret) leaks data into a public repo. When in doubt,
 * redact.
 */

export type SecretKind =
  | 'anthropic-key'
  | 'openai-key'
  | 'jwt'
  | 'secret-value'
  | 'home-path'
  | 'aws-access-key'
  | 'github-pat'
  | 'slack-token'
  | 'bearer-token'
  | 'email'
  | 'iban'
  | 'internal-url';

export interface Redaction {
  kind: SecretKind;
  /** Character offset of the original match in the raw input. */
  index: number;
  length: number;
}

export interface SanitizeResult {
  body: string;
  redactions: Redaction[];
  truncated: boolean;
  truncatedBytes: number;
}

export interface SanitizerOptions {
  /** Maximum body size in bytes. Default 64 KB. */
  maxBytes?: number;
}

const DEFAULT_MAX_BYTES = 64 * 1024;

interface Pattern {
  kind: SecretKind;
  regex: RegExp;
}

// Order matters: more specific patterns first so a generic "bearer-token"
// regex does not eat a longer "github-pat" match.
const PATTERNS: Pattern[] = [
  // Anthropic keys (`sk-ant-api03-…`, `sk-ant-admin01-…`) before the
  // generic OpenAI-style `sk-` form.
  { kind: 'anthropic-key', regex: /\bsk-ant-[A-Za-z0-9_-]{16,}/g },
  // OpenAI keys: `sk-…`, `sk-proj-…`, `sk-svcacct-…`.
  { kind: 'openai-key', regex: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g },
  // JWTs: three base64url segments, the first one a JSON header (`eyJ`).
  {
    kind: 'jwt',
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  },
  // AWS access key id: `AKIA` + 16 uppercase/digit chars.
  { kind: 'aws-access-key', regex: /\bAKIA[0-9A-Z]{16}\b/g },
  // GitHub PATs — both classic and fine-grained.
  {
    kind: 'github-pat',
    regex: /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g,
  },
  // Slack tokens (bot, user, refresh, app, etc.).
  {
    kind: 'slack-token',
    regex: /\bxox[abprsoe]-[A-Za-z0-9-]{10,}\b/g,
  },
  // Generic `Authorization: Bearer <token>` — case-insensitive header form.
  {
    kind: 'bearer-token',
    regex: /\bAuthorization:\s*Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  },
  // Email addresses. We intentionally redact ALL emails — administrator notes
  // often include customer emails or "send to alice@…" patterns.
  {
    kind: 'email',
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
  // IBANs — 2-letter country + 2 check digits + 11-30 alphanumerics. Allow
  // spaces in groups of four for the printed form. Anchored on word boundary.
  {
    kind: 'iban',
    regex: /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}\s?[A-Z0-9]{1,4}\b/g,
  },
];

// `api_key=…`, `token: …`, `password=…` — only the value goes; the key
// stays so the report still says which setting was involved (#1783).
const SECRET_VALUE_REGEX =
  /\b((?:[A-Za-z0-9]+[_-])*(?:api[_-]?key|apikey|access[_-]?key|secret(?:[_-]?key)?|client[_-]?secret|token|access[_-]?token|refresh[_-]?token|password|passwd|pwd)\b["']?\s*[=:]\s*)(["']?)(?!\[REDACTED:)([^\s"'&,;)\]}]{4,})\2/gi;

// Absolute home-directory paths name the administrator's account and machine
// layout: `/Users/<name>/…`, `/home/<name>/…`, `/root/…`, `C:\Users\<name>\…`.
const HOME_PATH_REGEX =
  /(?:\/(?:Users|home)\/[^\s/"'`]+|\/root(?=\/)|\b[A-Za-z]:\\Users\\[^\s\\"'`]+)/g;

// Internal-URL redaction runs first, before the e-mail pattern can eat a
// `user@host` userinfo. An internal URL goes whole: scheme, port, path and
// query. Groups: userinfo, host, rest.
const URL_REGEX =
  /\b[A-Za-z][A-Za-z0-9+.-]*:\/\/(?:([^\s/?#"'<>()[\]@]*)@)?(\[[0-9A-Za-z:.%]+\]|[^\s/?#"'<>()[\]@:]+)((?::\d*)?(?:[/?#][^\s"'<>)]*)?)/g;

// #3364 — suffixes that never resolve publicly (RFC 6761/6762/8375, common
// corporate, Docker and Kubernetes names). When in doubt, redact.
const INTERNAL_SUFFIX_REGEX =
  /\.(?:internal|intern|local|localdomain|localhost|lan|home|intranet|corp|private|svc|cluster|docker|test|invalid|example|arpa)$/;

const PRIVATE_IPV4_REGEX =
  /^(?:0|10|127)\.|^169\.254\.|^172\.(?:1[6-9]|2\d|3[01])\.|^192\.168\.|^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./;

/** A host that names the administrator's own network, not the internet. */
function isInternalHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/\.$/, '');
  // IPv6 literals: rare in public reports, so every one goes.
  if (host.startsWith('[')) return true;
  // Single label: `localhost`, a compose or Kubernetes service, a LAN machine.
  if (!host.includes('.')) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return PRIVATE_IPV4_REGEX.test(host);
  return INTERNAL_SUFFIX_REGEX.test(host);
}

const LINK_LOCAL_IP_REGEX = /\b169\.254\.\d{1,3}\.\d{1,3}\b/g;

const TRUNCATION_MARKER_TEMPLATE = (bytes: number) =>
  `\n\n[…] ${String(bytes)} bytes truncated by sanitizer. Re-run the report ` +
  `with a smaller spec snapshot if the missing context matters.`;

/**
 * Sanitize an issue body. Always succeeds; sanitization failures
 * (malformed regex, etc.) would surface as redaction misses, not
 * exceptions.
 */
export function sanitizeIssueBody(
  raw: string,
  opts: SanitizerOptions = {},
): SanitizeResult {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const redactions: Redaction[] = [];
  let body = raw ?? '';

  body = body.replace(
    URL_REGEX,
    (match: string, userinfo: string | undefined, host: string, rest: string, offset: number) => {
      if (isInternalHost(host)) {
        redactions.push({ kind: 'internal-url', index: offset, length: match.length });
        return `[REDACTED:internal-url]`;
      }
      if (userinfo === undefined) return match;
      const schemeEnd = match.indexOf('://') + 3;
      redactions.push({ kind: 'secret-value', index: offset + schemeEnd, length: userinfo.length });
      return `${match.slice(0, schemeEnd)}[REDACTED:secret-value]@${host}${rest}`;
    },
  );

  for (const { kind, regex } of PATTERNS) {
    body = body.replace(regex, (match, offset: number) => {
      redactions.push({ kind, index: offset, length: match.length });
      return `[REDACTED:${kind}]`;
    });
  }

  body = body.replace(
    SECRET_VALUE_REGEX,
    (match: string, key: string, quote: string, value: string, offset: number) => {
      redactions.push({ kind: 'secret-value', index: offset + key.length + quote.length, length: value.length });
      return `${key}${quote}[REDACTED:secret-value]${quote}`;
    },
  );

  // A bare link-local / cloud-metadata address outside a URL.
  body = body.replace(LINK_LOCAL_IP_REGEX, (match, offset: number) => {
    redactions.push({ kind: 'internal-url', index: offset, length: match.length });
    return `[REDACTED:internal-url]`;
  });

  body = body.replace(HOME_PATH_REGEX, (match, offset: number) => {
    redactions.push({ kind: 'home-path', index: offset, length: match.length });
    return `[REDACTED:home-path]`;
  });

  const encoder = new TextEncoder();
  const encoded = encoder.encode(body);
  let truncated = false;
  let truncatedBytes = 0;
  if (encoded.length > maxBytes) {
    truncatedBytes = encoded.length - maxBytes;
    // Decode the first `maxBytes` bytes back to a string. Use a
    // `fatal: false` decoder so we tolerate splitting a multi-byte char.
    const decoder = new TextDecoder('utf-8', { fatal: false });
    body = decoder.decode(encoded.slice(0, maxBytes));
    body = body + TRUNCATION_MARKER_TEMPLATE(truncatedBytes);
    truncated = true;
  }

  return { body, redactions, truncated, truncatedBytes };
}

/**
 * Convenience helper: returns true when the sanitizer made at least one
 * redaction OR truncated the body. Used by the approval modal to nudge
 * the administrator to re-read the preview.
 */
export function hasSensitiveContent(result: SanitizeResult): boolean {
  return result.redactions.length > 0 || result.truncated;
}

/** GitHub caps issue titles at 256 characters. */
const MAX_TITLE_CHARS = 256;

/**
 * #1783 — the title goes to the same public repo as the body (confirm card,
 * `issues/new?title=…`, the create-issue route), so it gets the same
 * redaction, on one line and within GitHub's length cap.
 */
export function sanitizeIssueTitle(raw: string): { title: string; redactions: Redaction[] } {
  const oneLine = (raw ?? '').replace(/\s+/g, ' ').trim();
  const { body, redactions } = sanitizeIssueBody(oneLine);
  return { title: body.slice(0, MAX_TITLE_CHARS), redactions };
}
