/**
 * #1321 — the ONE server-side rule for an address that becomes a sign-in
 * account: the admin create route, the setup wizard and the
 * `ADMIN_BOOTSTRAP_EMAIL` seed all call it, so the three cannot disagree.
 *
 * #2618 — the rule itself lives in the graph package, whose `ChannelIdentity`
 * schema checks the same addresses; a stricter graph check had left accounts
 * with a dotless or non-ASCII address without an identity.
 */
export { isValidLoginEmail, MAX_LOGIN_EMAIL_LENGTH } from '@idaria/knowledge-graph-neon/dist/accountEmail.js';
