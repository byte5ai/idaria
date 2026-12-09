/**
 * #1321 / #2618 — the ONE rule for an address that belongs to a sign-in account.
 *
 * It lives here, in the graph package, because the graph's `ChannelIdentity`
 * schema has to accept every address the kernel lets an account sign in with
 * (a stricter graph check left such accounts without an identity: 401 on every
 * identity-bound route). The kernel's admin create route, setup wizard,
 * `ADMIN_BOOTSTRAP_EMAIL` seed and login-failure audit use the same function
 * through `src/auth/loginEmail.ts`, so the two sides cannot disagree.
 */

/** RFC 5321's limit on a forward path; longer is not an address anyone receives mail at. */
export const MAX_LOGIN_EMAIL_LENGTH = 254;

// Whitespace, C0/C1 controls and the invisible format characters (zero-width,
// bidi overrides, BOM) that would let an address look like a different one.
// eslint-disable-next-line no-control-regex -- the point is to refuse control characters
const WHITESPACE_OR_CONTROL = /[\s\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/;

/**
 * Deliberately structural, not RFC 5322: exactly one `@`, a non-empty local
 * part, a non-empty domain, no whitespace, control or invisible format
 * characters, at most 254 characters. That refuses `a@`, `@b`, `a@@b` and
 * `a b@c`, and keeps every address a real mail system accepts — including a
 * dotless intranet domain (`admin@localhost`), which the browser's
 * `type="email"` accepts too, and non-ASCII (internationalised) addresses.
 * Callers pass the trimmed value.
 */
export function isValidLoginEmail(email: string): boolean {
  if (email.length === 0 || email.length > MAX_LOGIN_EMAIL_LENGTH) return false;
  if (WHITESPACE_OR_CONTROL.test(email)) return false;
  const at = email.indexOf('@');
  if (at <= 0 || at !== email.lastIndexOf('@')) return false;
  return at < email.length - 1;
}
