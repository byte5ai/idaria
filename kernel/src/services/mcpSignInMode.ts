/**
 * Which identity an MCP call acts as (W0-1, D2) — the confused-deputy fix.
 *
 * Before this, both the administrator router and the runtime McpManager resolved the
 * OAuth user key as `<something> ?? 'operator'`. That fallback is the bug: a
 * Teams or Telegram turn whose user has no mapped identity would silently reach
 * the customer's MCP server holding the ADMINISTRATOR's token — full administrator
 * authority, granted to whoever happened to be typing in a channel.
 *
 * Resolution is now explicit and per server:
 *
 *   sign_in_mode = 'service'   one shared identity, deliberately opted into. The
 *                            key stays `operator`, so servers grandfathered by
 *                            migration 0031 keep the token they already have.
 *
 *   sign_in_mode = 'per_user'  the caller's own identity or nothing. An
 *                            unresolvable identity yields `null`, the caller
 *                            gets no token, and the call fails closed through
 *                            the existing `onAuthFailure` path.
 *
 * There is deliberately no third branch. Every path that needs a user key goes
 * through `resolveMcpUserKey`, so the fallback cannot reappear by accident.
 */

import type { McpSignInMode, McpServerRow } from '@idaria/orchestrator';

/** The shared key used when a server opts into the shared sign-in (`service`). Matches
 *  the historical literal so pre-0031 stored tokens keep resolving. */
export const SERVICE_USER_KEY = 'operator';

/** Recorded in the audit trail when a `per_user` server had no identity to act
 *  as. A row that simply said nothing would hide exactly the case administrators
 *  need to find. */
export const UNRESOLVED_IDENTITY = 'unresolved';

/** Just the sign-in-relevant slice of a server row, so callers (and tests)
 *  need not build a whole `McpServerRow`. */
export interface SignInModeTarget {
  readonly signInMode: McpSignInMode;
}

/**
 * The identity this call acts as, or `null` when a `per_user` server has no
 * resolvable caller.
 *
 * @param server     the target server (its `signInMode` decides).
 * @param candidate  the caller's own identity — a session `sub`/`email`, or the
 *                   turn context's `mcpUserKey`. Blank/whitespace counts as
 *                   absent.
 * @param serviceKey the shared key for the shared sign-in (`service`). Defaults to the
 *                   historical `operator` literal so grandfathered tokens keep
 *                   resolving; only override it in tests.
 */
export function resolveMcpUserKey(
  server: SignInModeTarget,
  candidate: string | null | undefined,
  serviceKey: string = SERVICE_USER_KEY,
): string | null {
  if (server.signInMode === 'service') return serviceKey;
  const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
  return trimmed === '' ? null : trimmed;
}

/** The identity to write to `mcp_call_log`. Never null-by-omission: an
 *  unattributable call is recorded AS unattributable. */
export function auditIdentity(
  server: SignInModeTarget,
  candidate: string | null | undefined,
  serviceKey: string = SERVICE_USER_KEY,
): string {
  return resolveMcpUserKey(server, candidate, serviceKey) ?? UNRESOLVED_IDENTITY;
}

/** Administrator-facing explanation when a `per_user` server has no caller identity.
 *  Returned through the auth provider's `blockedReason` before anything is
 *  sent (#1906), so the turn fails closed with a reason instead of silently
 *  borrowing the administrator's authority. */
export function signInBlockedMessage(serverName: string): string {
  return (
    `🔒 The MCP server "${serverName}" is set to sign in as the user, but this chat has no ` +
    `mapped user identity, so there is no one to act as. Nothing was sent to the server. ` +
    `Either sign in through a channel that maps your identity, or have an administrator switch this ` +
    `server to a shared service identity in the MCP Control Center.`
  );
}

/**
 * ADR-0206 — the same refusal for an unattended run (routine, trigger,
 * workflow). Telling a signed-in owner to "sign in through a channel" is
 * wrong there (#1907): the run has no channel, and only a routine created
 * after the owner identity was recorded carries one.
 */
export function signInBlockedUnattendedMessage(serverName: string): string {
  return (
    `🔒 The MCP server "${serverName}" is set to sign in as the user, but this call (a routine, ` +
    `trigger, workflow or API-key call) has no user identity to act as. Nothing was sent to the server. ` +
    `A routine runs as its owner only when it was created from a signed-in chat: delete it and create ` +
    `it again there. Otherwise have an administrator switch this server to a shared service identity in ` +
    `the MCP Control Center.`
  );
}

/**
 * The body field the routes read before the hard cut to `signInMode`. No
 * alias is read. A request that still sends it is refused by name: on the
 * grants route the old field would otherwise be ignored and the grant saved
 * with the mode the caller did not ask for.
 */
export const RETIRED_SIGN_IN_MODE_FIELD = 'delegation';

/** The `400` answer for a body that still carries the retired field, or undefined. */
export function retiredSignInModeFieldRefusal(
  body: unknown,
): { error: 'retired_field'; field: string; renamed_to: 'signInMode'; message: string } | undefined {
  if (body === null || typeof body !== 'object' || !Object.hasOwn(body, RETIRED_SIGN_IN_MODE_FIELD)) return undefined;
  return {
    error: 'retired_field',
    field: RETIRED_SIGN_IN_MODE_FIELD,
    renamed_to: 'signInMode',
    message: `the field '${RETIRED_SIGN_IN_MODE_FIELD}' is called 'signInMode': rename it in the request`,
  };
}

/** Narrow an untrusted string to a sign-in mode. */
export function parseSignInMode(value: unknown): McpSignInMode | null {
  return value === 'per_user' || value === 'service' ? value : null;
}

/** Convenience for callers that hold a full row. */
export function serverSignInMode(server: Pick<McpServerRow, 'signInMode'>): McpSignInMode {
  return server.signInMode;
}
