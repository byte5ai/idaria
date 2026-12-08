/**
 * ADR 0424 §4 and §7 — who the caller is, and whether they are an
 * administrator, by keys the kernel holds itself.
 *
 *  - A `session` caller is their account: `user:<e-mail>`, an administrator
 *    (every account is one, ADR-0113, and the session gate has just evaluated
 *    it).
 *  - A `teams-sso` caller (and a Teams participant of a turn) is an
 *    administrator only when the token's tenant is the tenant the instance's
 *    Entra sign-in is configured for, AND `users` holds an active
 *    `provider = 'entra'` row whose `provider_user_id` is the token's `oid`,
 *    AND that account's stored address passes the allow-list the session gate
 *    checks on every request. Every missing or doubtful part — no Entra
 *    sign-in, another tenant, no row, a disabled account, an address off the
 *    list, a store that cannot answer — is "not an administrator".
 *  - A `teams-sso` caller's principal is the directory person behind the
 *    `oid` in the token's tenant (ADR-0300): their mail address, else their
 *    sign-in name. A person the directory does not list, or lists as
 *    deprovisioned, has none. Without a directory source for the tenant there
 *    is none either: a token's sign-in name is a claim its issuer documents
 *    as changeable and not meant for authorisation, so no binding is ever
 *    matched against it. Administrator status rests on the `oid` alone.
 */

import { formatPrincipal, makePrincipal } from '@idaria/channel-sdk';
import type { TeamsSsoUser } from '@idaria/plugin-api';

import type { AuditActor } from '../auth/adminAuditLog.js';
import type { ScopePerson } from './accessScopeResolver.js';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface EntraAccount {
  readonly id: string;
  readonly email: string;
  readonly status: string;
}

export interface DirectoryPersonLike {
  readonly mail: string | null;
  readonly upn: string | null;
  readonly status: string;
}

export interface AccessScopeIdentityDeps {
  /** The tenant id the instance's Entra sign-in is configured for; absent
   *  when the instance has no Entra sign-in. */
  readonly entraSignInTenant: () => string | undefined;
  /** The `users` row with `provider = 'entra'` and this `oid`. Absent: no
   *  user store (no database). */
  readonly findEntraAccount?: (oid: string) => Promise<EntraAccount | null>;
  /** The allow-list the session gate checks for an Entra session. */
  readonly isAllowListed: (email: string) => boolean;
  /** Whether a directory source is registered for the tenant (ADR-0300). */
  readonly directoryHasSource?: (tenantId: string) => boolean;
  /** The directory person of `oid` in `tenantId`, deprovisioned included. */
  readonly findDirectoryPerson?: (tenantId: string, oid: string) => Promise<DirectoryPersonLike | null>;
  readonly log?: (line: string) => void;
}

/** A user principal from an address or sign-in name, or `undefined`. */
export function userPrincipalOf(ref: string | null | undefined): string | undefined {
  if (typeof ref !== 'string' || ref.trim() === '') return undefined;
  const principal = makePrincipal('user', ref);
  return principal ? formatPrincipal(principal) : undefined;
}

/**
 * The account behind an Entra object id when every condition of ADR 0424 §4
 * holds for `tenantId`; `undefined` otherwise (not an administrator).
 */
export async function entraAdministratorAccount(
  deps: AccessScopeIdentityDeps,
  tenantId: string | undefined,
  oid: string | undefined,
): Promise<AuditActor | undefined> {
  const signInTenant = deps.entraSignInTenant()?.trim().toLowerCase();
  if (!signInTenant || !GUID.test(signInTenant)) return undefined;
  if (!tenantId || tenantId.trim().toLowerCase() !== signInTenant) return undefined;
  if (!oid || oid.trim() === '' || !deps.findEntraAccount) return undefined;
  let account: EntraAccount | null;
  try {
    account = await deps.findEntraAccount(oid.trim().toLowerCase());
  } catch (err) {
    (deps.log ?? console.warn)(
      `[access-scopes] account lookup for an Entra object id failed — not an administrator: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return undefined;
  }
  if (!account || account.status !== 'active') return undefined;
  if (!deps.isAllowListed(account.email)) return undefined;
  return { id: account.id, email: account.email };
}

/** The caller of a `session` route (ADR 0424 §7). */
export function sessionCallerPerson(session: { readonly email?: string; readonly uid?: string } | undefined): ScopePerson {
  // No session: nobody, and no administrator.
  if (!session) return { administrator: false };
  const principal = userPrincipalOf(session.email);
  // The actor rule of `auditActorFromRequest` (ADR-0100): `uid` only when it
  // is the account's uuid, else the address alone.
  const account: AuditActor = {
    ...(typeof session.uid === 'string' && UUID.test(session.uid) ? { id: session.uid } : {}),
    ...(session.email ? { email: session.email.toLowerCase() } : {}),
  };
  return { ...(principal ? { principal } : {}), administrator: true, account };
}

/** The principal of a Teams user named by `oid` in `tenantId` (ADR 0424 §7):
 *  the directory person's mail address, else their directory sign-in name. */
export async function teamsPrincipal(
  deps: AccessScopeIdentityDeps,
  tenantId: string,
  oid: string,
): Promise<string | undefined> {
  try {
    if (!deps.directoryHasSource?.(tenantId)) return undefined;
    const person = await deps.findDirectoryPerson?.(tenantId, oid);
    if (!person || person.status !== 'active') return undefined;
    return userPrincipalOf(person.mail) ?? userPrincipalOf(person.upn);
  } catch (err) {
    (deps.log ?? console.warn)(
      `[access-scopes] directory lookup failed — the caller has no principal: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return undefined;
  }
}

/** The caller of a `teams-sso` route (ADR 0424 §4, §7). */
export async function teamsCallerPerson(deps: AccessScopeIdentityDeps, user: TeamsSsoUser): Promise<ScopePerson> {
  const [principal, account] = await Promise.all([
    teamsPrincipal(deps, user.tenantId, user.oid),
    entraAdministratorAccount(deps, user.tenantId, user.oid),
  ]);
  return {
    ...(principal ? { principal } : {}),
    administrator: account !== undefined,
    ...(account ? { account } : {}),
  };
}
