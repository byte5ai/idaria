/**
 * The kernel's entry to the two address rules of a sign-in account. The rules
 * live in the graph package, whose `ChannelIdentity` schema reads stored
 * addresses with the looser one.
 *
 * `isValidNewLoginEmail`: an address that becomes an account (admin create
 * route, setup wizard, `ADMIN_BOOTSTRAP_EMAIL` seed).
 * `isValidLoginEmail`: an address an account may already have (login-failure
 * audit, graph identity).
 */
export {
  isValidLoginEmail,
  isValidNewLoginEmail,
  MAX_LOGIN_EMAIL_LENGTH,
} from '@idaria/knowledge-graph-neon/dist/accountEmail.js';
