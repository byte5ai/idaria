/**
 * The two rules for the address of a sign-in account.
 *
 * `isValidLoginEmail` is the address an account may already have: the graph's
 * `ChannelIdentity` schema and the login-failure audit read stored addresses
 * with it. It is deliberately the looser one. An instance can hold accounts
 * with a dotless domain (`admin@localhost`), and a reader stricter than the
 * stored data leaves such an account without a graph identity, which is a 401
 * on every identity-bound route.
 *
 * `isValidNewLoginEmail` is the address a new account may get: the admin
 * create route, the setup wizard and the `ADMIN_BOOTSTRAP_EMAIL` seed call it.
 * It adds a domain made of dot-separated labels.
 *
 * Both live in the graph package because its schema needs the first one; the
 * kernel reaches them through `src/auth/loginEmail.ts`.
 */

/** RFC 5321's limit on a forward path; longer is not an address anyone receives mail at. */
export const MAX_LOGIN_EMAIL_LENGTH = 254;

// Whitespace, C0/C1 controls and the invisible format characters (zero-width,
// bidi overrides, BOM) that would let an address look like a different one.
// eslint-disable-next-line no-control-regex -- the point is to refuse control characters
const WHITESPACE_OR_CONTROL = /[\s\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/;

/**
 * Structural, not RFC 5322: exactly one `@`, a non-empty local part, a
 * non-empty domain, no whitespace, control or invisible format characters, at
 * most 254 characters. That refuses `a@`, `@b`, `a@@b` and `a b@c`, and keeps a
 * dotless domain and non-ASCII (internationalised) addresses. Callers pass the
 * trimmed value.
 */
export function isValidLoginEmail(email: string): boolean {
  if (email.length === 0 || email.length > MAX_LOGIN_EMAIL_LENGTH) return false;
  if (WHITESPACE_OR_CONTROL.test(email)) return false;
  const at = email.indexOf('@');
  if (at <= 0 || at !== email.lastIndexOf('@')) return false;
  return at < email.length - 1;
}

/** RFC 1035's limit on one label of a domain name. */
const MAX_DOMAIN_LABEL_LENGTH = 63;

// Letters of any script with their combining marks, so an internationalised
// domain passes in its Unicode form as well as in its `xn--` form.
const DOMAIN_LABEL = /^[\p{L}\p{M}\p{Nd}-]+$/u;
const ALL_DIGITS = /^\p{Nd}+$/u;

/**
 * A domain of at least two dot-separated labels. Each label is 1 to 63
 * characters of letters, digits and hyphens and neither starts nor ends with a
 * hyphen; the last one has at least two characters and is not a number. That
 * refuses a single-label host (`intranet`, `localhost`), an empty label
 * (`b.`, `.b`, `b..c`), a bare IP address and an IP literal (`[10.0.0.1]`).
 */
function isValidEmailDomain(domain: string): boolean {
  const labels = domain.split('.');
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (label.length === 0 || label.length > MAX_DOMAIN_LABEL_LENGTH) return false;
    if (!DOMAIN_LABEL.test(label)) return false;
    if (label.startsWith('-') || label.endsWith('-')) return false;
  }
  const last = labels[labels.length - 1] ?? '';
  return last.length >= 2 && !ALL_DIGITS.test(last);
}

/**
 * `isValidLoginEmail` plus a valid domain. Only for an address that is about
 * to become an account; never for one read back from storage.
 */
export function isValidNewLoginEmail(email: string): boolean {
  if (!isValidLoginEmail(email)) return false;
  return isValidEmailDomain(email.slice(email.indexOf('@') + 1));
}
