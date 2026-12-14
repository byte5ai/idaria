import {
  makePrincipal,
  parseSessionScope,
  resolveCapabilities,
  type Capability,
  type GrantStore,
  type Principal,
  type GroupSourceRegistry,
} from '@idaria/channel-sdk';
import type { PublishStore } from '@idaria/publish';

/**
 * Issue #581 P3 — publish sharing = a grant over `GrantStore` (#575): this
 * module never touches `grants.ts`'s body, only its exported
 * `GrantStore`/`resolveCapabilities` contract. Two access kinds, matching the
 * issue text exactly: `read` = use a shared app, `write` = redeploy/rollback
 * it. Only `write` is checked today (`publishGrantedTools.ts`): apps have no
 * route that serves them, so nothing asks for `read` (#2955).
 *
 * ## Ownership needs no grant lookup at all
 *
 * An app's OWNER is the scope key that published its version 1 —
 * `PublishVersionRecord.sourceScopeKey`, already recorded by P1, nothing
 * new to store. Checking ownership is therefore plain scope-key equality,
 * with two consequences that make the design simpler, not just cheaper:
 *
 *  - the owner's own apps are always usable/redeployable/rollback-able by
 *    the owner, EVEN IF the owner's scope can't be turned into a `Principal`
 *    at all (see below) — sharing cannot lock out the owner, by
 *    construction, not by a special-cased bypass.
 *  - an app that has never been published yet has no owner: the very first
 *    `publish` call for a fresh `appId` is what ESTABLISHES ownership, so
 *    it is allowed unconditionally (`reason: 'unpublished'`) rather than
 *    requiring a grant for a resource that does not exist yet.
 *
 * ## Fail CLOSED
 *
 * An unresolved grant lookup that read as "granted" would let
 * an unrelated scope redeploy or roll back someone else's app. So a
 * `Principal` that cannot be derived, or a `resolveCapabilities` outcome of
 * `undefined` ("unresolved" — a partial group lookup or a throwing store),
 * both deny. Same posture `executeTool.ts` takes for its command-policy
 * resolver: "throwing is FAIL-CLOSED".
 *
 * ## Principal resolution is scope-derived, not roster-derived — a known v1 gap
 *
 * `audienceFloorProvider.ts` resolves a `Principal` per chat participant via
 * a knowledge-graph join (`resolveOrCreateChannelIdentity`). Publish tools
 * have no roster — they run against a single calling turn's session scope.
 * A `personal:<userId>` scope's `userId` IS the same idaria-user-id space
 * `resolveOrCreateChannelIdentity` returns (#575/#333), so it is safe to
 * build a `Principal` directly from it (`makePrincipal('user', userId)`)
 * without a roster join. Every OTHER scope kind (`chat`, `group`,
 * `org`, `system`, `unscoped`) has no single owning individual to resolve —
 * a non-owner caller on one of those scopes cannot hold a publish grant in
 * this version, full stop (denied, not silently treated as ungranted-but-
 * maybe-fine). Widening this to resolve a `Principal` for those scope kinds
 * too is future work, not a gap this module hides.
 */

export type PublishCapabilityKind = 'read' | 'write';

const PUBLISH_CAPABILITY_PREFIX: Readonly<Record<PublishCapabilityKind, string>> = {
  read: 'publish:read:',
  write: 'publish:write:',
};

/** The `Capability` string a grant records to share `appId` with its holder. */
export function publishCapability(kind: PublishCapabilityKind, appId: string): Capability {
  return `${PUBLISH_CAPABILITY_PREFIX[kind]}${appId}`;
}

export interface PublishSharingDeps {
  readonly grants: GrantStore;
  readonly groups: GroupSourceRegistry;
}

export interface CheckPublishAccessArgs {
  readonly appId: string;
  /** The calling turn's session scope key (e.g. `personal:u1`), the same
   *  string `resolveSandboxScopeKey()` (`sandboxScopeKey.ts`) provisions a sandbox
   *  under. */
  readonly callerScopeKey: string;
  readonly capability: PublishCapabilityKind;
}

export type PublishAccessDecision =
  | { readonly allowed: true; readonly reason: 'owner' | 'unpublished' | 'granted' }
  | {
      readonly allowed: false;
      readonly reason: 'no_grant' | 'denied' | 'principal_unresolvable' | 'grant_lookup_unresolved';
    };

/**
 * Without sharing deps (#2521: a deployment with no `GrantStore`) there is no
 * share to hold, so only the owner and the first publish of a fresh `appId`
 * pass; every other scope is refused with `no_grant`.
 */
export async function checkPublishAccess(
  deps: { readonly store: Pick<PublishStore, 'getVersion'> } & Partial<PublishSharingDeps>,
  args: CheckPublishAccessArgs,
): Promise<PublishAccessDecision> {
  const v1 = await deps.store.getVersion(args.appId, 1);
  if (!v1) return { allowed: true, reason: 'unpublished' };
  if (v1.sourceScopeKey === args.callerScopeKey) return { allowed: true, reason: 'owner' };
  if (deps.grants === undefined || deps.groups === undefined) return { allowed: false, reason: 'no_grant' };

  const principal = principalForScope(args.callerScopeKey);
  if (!principal) return { allowed: false, reason: 'principal_unresolvable' };

  const resolved = await resolveCapabilities(principal, deps.groups, deps.grants);
  if (!resolved) return { allowed: false, reason: 'grant_lookup_unresolved' };

  const capability = publishCapability(args.capability, args.appId);
  // Denials win — same rule `audienceFloor.ts` applies: a
  // capability granted AND denied is denied.
  if (resolved.denials.has(capability)) return { allowed: false, reason: 'denied' };
  if (resolved.capabilities.has(capability)) return { allowed: true, reason: 'granted' };
  return { allowed: false, reason: 'no_grant' };
}

function principalForScope(scopeKey: string): Principal | undefined {
  const scope = parseSessionScope(scopeKey);
  if (scope.kind !== 'personal') return undefined;
  return makePrincipal('user', scope.userId);
}
