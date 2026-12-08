/**
 * Email whitelist — only people in here can mint a session.
 *
 * Source is the `ADMIN_ALLOWED_EMAILS` Fly secret (comma-separated). We
 * keep it out of the vault on purpose: the vault key that decrypts creds is
 * itself a Fly secret, so storing the whitelist alongside would make a
 * misplaced VAULT_KEY a self-lockout if decryption ever failed at boot. The
 * secret-layer is orthogonal to the access-layer.
 */

export class EmailWhitelist {
  private readonly allowed: Set<string>;

  constructor(raw: string | undefined) {
    const entries = (raw ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.length > 0 && s.includes('@'));
    this.allowed = new Set(entries);
  }

  isEmpty(): boolean {
    return this.allowed.size === 0;
  }

  isAllowed(email: string): boolean {
    return this.allowed.has(email.toLowerCase());
  }

  size(): number {
    return this.allowed.size;
  }
}

/**
 * The one sign-in provider the allow-list does not gate: `local` accounts are
 * governed by their `users` row (status, password, session version), which an
 * admin creates by hand (ADR 0113). Every other provider, `entra` and any
 * provider added later, is gated, so a new provider fails closed until its
 * people are on `ADMIN_ALLOWED_EMAILS` (#2653).
 */
export const ALLOW_LIST_EXEMPT_PROVIDER = 'local';

/**
 * Whether an account of `provider` with `email` passes the allow-list. The
 * single rule behind the session gate (`requireAuth.ts`) and the tool-access
 * authority (`accessScopes/toolAuthority.ts`), so they cannot disagree on
 * which providers it covers.
 */
export function passesAllowList(
  isAllowed: (email: string) => boolean,
  provider: string,
  email: string,
): boolean {
  return provider === ALLOW_LIST_EXEMPT_PROVIDER || isAllowed(email);
}
