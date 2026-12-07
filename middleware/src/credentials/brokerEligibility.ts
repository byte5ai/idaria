/**
 * #2383 / ADR-0394 — which credentials the broker may serve at all, and which
 * grants count for a `personal` one. Shared by the broker (at use) and the
 * ask rules (at create and at approve), so an approval never records a grant
 * the broker would then refuse.
 *
 * A credential needs an egress declaration, whatever its kind. A `personal`
 * credential adds two owner rules, both read from stored facts and never from
 * a caller:
 *
 *  - **the declaration is the owner's.** A credential is written once and
 *    never updated, so "who set the declaration" is "who created the
 *    credential": `createdBy` must be the owning user's id. Where a personal
 *    secret may be sent is not for anyone else to choose.
 *  - **the grant is the owner's.** `grantedBy` must be the owning user's id.
 *    The owner-only approval of an ask (ADR-0102) writes exactly that; a
 *    grant from any other path is not honoured.
 *
 * Both compare the bare user id, canonicalised like every `user` principal
 * reference: the form the asks route records in `resolved_by`
 * (`idaria_user_id`).
 */

import { canonicalizePrincipalRef, type Credential, type CredentialGrant } from '@idaria/channel-sdk';

/** The stored facts the rules read. A full {@link Credential} satisfies it. */
export type EgressFacts = Pick<Credential, 'kind' | 'owner' | 'createdBy'> & {
  /** Only its presence matters here; the broker validates the content. */
  readonly broker?: Pick<NonNullable<Credential['broker']>, 'host'>;
};

export type EgressIneligibility = 'no-egress-declaration' | 'declaration-not-by-owner';

function isOwningUser(facts: Pick<Credential, 'owner'>, userId: string): boolean {
  const owner = facts.owner;
  if (owner?.kind !== 'user') return false;
  const canonical = canonicalizePrincipalRef('user', userId);
  return canonical.length > 0 && canonical === canonicalizePrincipalRef('user', owner.userId);
}

/**
 * Whether the owner rules apply. Everything that is not exactly `service`:
 * a kind this code does not know must get the stricter treatment, not the
 * administrative one.
 */
export function isOwnerDecided(facts: Pick<Credential, 'kind'>): boolean {
  return facts.kind !== 'service';
}

/** Why the broker may not serve this credential, or `undefined` when it may. */
export function egressIneligibility(facts: EgressFacts): EgressIneligibility | undefined {
  if (!facts.broker) return 'no-egress-declaration';
  if (isOwnerDecided(facts) && !isOwningUser(facts, facts.createdBy)) return 'declaration-not-by-owner';
  return undefined;
}

/** Whether `grant` on a `personal` credential was given by its owner. */
export function isGrantedByOwner(facts: Pick<Credential, 'owner'>, grant: Pick<CredentialGrant, 'grantedBy'>): boolean {
  return isOwningUser(facts, grant.grantedBy);
}
