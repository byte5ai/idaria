/**
 * #575 Phase 2 — grants: the mapping from a Principal to the capabilities the
 * audience floor intersects.
 *
 * The floor (`audienceFloor.ts`) intersects capability *sets*; this is where a
 * set comes from. Two independent ways to hold a capability, deliberately kept
 * separate:
 *
 *  - a **direct grant** to a `user:` principal, and
 *  - a **group grant**, held by everyone who is currently in that group.
 *
 * Group grants are why #333 had to land first. A principal's capabilities are
 * the union of their direct grants and the grants of every group they are in, and
 * "every group they are in" is exactly what `GroupSourceRegistry` answers.
 *
 * ## Union here, intersection there — and both are deliberate
 *
 * Within one principal, capabilities UNION: being in two groups gives you the
 * powers of both. Across the audience they INTERSECT: a room may only do what
 * everyone in it may do. Getting these backwards in either direction is a
 * privilege bug, so they live in separate modules with the reasoning stated in
 * both.
 *
 * ## A partial group lookup must not produce a capability set
 *
 * #333 phase 2 made "we could not read a group source" a distinct outcome rather
 * than an empty list. That distinction has to survive the trip here, because a
 * capability set built from partially-known groups is a LOWER BOUND — and the
 * floor cannot tell a lower bound from a real answer once it is just a `Set`.
 *
 * Reading it as a real answer fails in the direction that matters:
 *
 *  - too few capabilities for a member → the intersection is too small → the
 *    room is over-restricted. Annoying, and safe.
 *  - but the same shrunken set is indistinguishable from a deliberate policy,
 *    so an administrator sees "the floor forbids it" and never learns a directory
 *    was down.
 *
 * So {@link resolveCapabilities} refuses: a partial group lookup yields
 * `undefined`, which `resolveAudience` turns into an `unresolved` member, which
 * closes the floor with a reason an administrator can act on.
 */

import type { Capability, ResolvedAudienceMember } from './audienceFloor.js';
import { canonicalizePrincipalRef, principalRef, type Principal } from './principal.js';
import type { GroupSourceRegistry } from './groupSource.js';

/**
 * Where capability grants are read from.
 *
 * Intentionally two narrow lookups rather than one "give me everything" call:
 * the group side is fanned out over however many groups a principal is in, and a
 * store backed by SQL wants to see them as separate, cacheable questions.
 *
 * Implementations live outside this package. A store that cannot answer must
 * **throw** — {@link resolveCapabilities} converts that into a closed floor
 * rather than a silently smaller one.
 */
export interface GrantStore {
  /** Capabilities granted directly to this principal. */
  directGrants(principal: Principal): Promise<readonly Capability[]>;
  /** Capabilities granted to a group, held by whoever is currently in it. */
  groupGrants(groupKey: string): Promise<readonly Capability[]>;
  /**
   * Capabilities explicitly FORBIDDEN to this principal, whatever their grants
   * say. Unioned across the audience and subtracted from the intersection — see
   * `audienceFloor` for why the two directions differ.
   *
   * Optional so a store with no concept of prohibitions stays valid; **absent**
   * means this implementation has none. That is safe in a way a *failing*
   * lookup is not: absent is a static property of the implementation, whereas a
   * throw means the answer is unknown, and an unknown prohibition read as "none"
   * would widen the floor. A store that has denials must therefore throw rather
   * than return `[]` when it cannot read them — same rule as the grant side.
   */
  directDenials?(principal: Principal): Promise<readonly Capability[]>;
  /** Capabilities forbidden to everyone currently in this group. */
  groupDenials?(groupKey: string): Promise<readonly Capability[]>;
}

/**
 * Resolve one principal into the audience member the floor consumes.
 *
 * Returns `undefined` — meaning "unresolved", which closes the floor — when the
 * answer would be a lower bound rather than a fact:
 *
 *  - the principal's group lookup came back `partial` (a group source was down),
 *  - or the grant store threw.
 *
 * Both are outages, and an outage must not read as policy.
 *
 * A `group:` principal is not an audience member: rooms contain people, and
 * #333's registry already refuses to resolve groups-of-a-group. Passing one is a
 * caller error, so it resolves to `undefined` rather than being quietly
 * expanded into its members — expansion is `GroupMemberRegistry`'s job and doing
 * it here would hide which of the two happened.
 */
export async function resolveCapabilities(
  principal: Principal,
  groups: GroupSourceRegistry,
  grants: GrantStore,
): Promise<ResolvedAudienceMember | undefined> {
  if (principal.kind !== 'user') return undefined;

  try {
    const groupLookup = await groups.resolveGroups(principal);
    // A lower bound is not an answer. See the module header.
    if (groupLookup.partial) return undefined;

    const capabilities = new Set<Capability>();
    for (const capability of await grants.directGrants(principal)) {
      const trimmed = capability.trim();
      if (trimmed.length > 0) capabilities.add(trimmed);
    }

    // Prohibitions are collected alongside, never subtracted here: they must
    // reach the floor intact so it can UNION them across the audience. Applying
    // them per principal first would make a veto bind only the person carrying
    // it, which is the opposite of what a prohibition is for.
    const denials = new Set<Capability>();
    for (const capability of (await grants.directDenials?.(principal)) ?? []) {
      const trimmed = capability.trim();
      if (trimmed.length > 0) denials.add(trimmed);
    }

    // Group keys keep their case (#333 phase 1: `createGroup` writes them
    // verbatim), so they are canonicalized with the GROUP rule before lookup —
    // lowercasing here would miss every mixed-case grant row.
    const perGroup = await Promise.all(
      groupLookup.groups.map((group) => grants.groupGrants(canonicalizePrincipalRef('group', group))),
    );
    for (const granted of perGroup) {
      for (const capability of granted) {
        const trimmed = capability.trim();
        if (trimmed.length > 0) capabilities.add(trimmed);
      }
    }

    const perGroupDenials = await Promise.all(
      groupLookup.groups.map(
        (group) => grants.groupDenials?.(canonicalizePrincipalRef('group', group)) ?? [],
      ),
    );
    for (const forbidden of perGroupDenials) {
      for (const capability of forbidden) {
        const trimmed = capability.trim();
        if (trimmed.length > 0) denials.add(trimmed);
      }
    }

    return { principal, capabilities, denials };
  } catch {
    // Deliberately swallowed here and surfaced as `unresolved` by the caller:
    // the floor's `closed` reason is the administrator-facing signal, and letting
    // this reject would take down the turn instead of restricting it.
    return undefined;
  }
}

/**
 * An in-memory {@link GrantStore}, for tests and for deployments that configure
 * grants declaratively rather than in a database.
 *
 * Direct grants are keyed by the principal's canonical wire form so a
 * differently-cased id cannot miss its own grants; group grants are keyed by the
 * group key with its case intact, matching `conductor_groups`.
 */
export class InMemoryGrantStore implements GrantStore {
  private readonly direct = new Map<string, Set<Capability>>();
  private readonly byGroup = new Map<string, Set<Capability>>();
  private readonly directDenied = new Map<string, Set<Capability>>();
  private readonly groupDenied = new Map<string, Set<Capability>>();

  grantToPrincipal(principal: Principal, ...capabilities: Capability[]): this {
    const key = principalKey(principal);
    const set = this.direct.get(key) ?? new Set<Capability>();
    for (const c of capabilities) set.add(c);
    this.direct.set(key, set);
    return this;
  }

  grantToGroup(groupKey: string, ...capabilities: Capability[]): this {
    const key = canonicalizePrincipalRef('group', groupKey);
    const set = this.byGroup.get(key) ?? new Set<Capability>();
    for (const c of capabilities) set.add(c);
    this.byGroup.set(key, set);
    return this;
  }

  async directGrants(principal: Principal): Promise<readonly Capability[]> {
    return [...(this.direct.get(principalKey(principal)) ?? [])];
  }

  async groupGrants(groupKey: string): Promise<readonly Capability[]> {
    return [...(this.byGroup.get(canonicalizePrincipalRef('group', groupKey)) ?? [])];
  }

  /** Forbid a capability outright — beats any grant the principal holds. */
  denyToPrincipal(principal: Principal, ...capabilities: Capability[]): this {
    const key = principalKey(principal);
    const set = this.directDenied.get(key) ?? new Set<Capability>();
    for (const c of capabilities) set.add(c);
    this.directDenied.set(key, set);
    return this;
  }

  denyToGroup(groupKey: string, ...capabilities: Capability[]): this {
    const key = canonicalizePrincipalRef('group', groupKey);
    const set = this.groupDenied.get(key) ?? new Set<Capability>();
    for (const c of capabilities) set.add(c);
    this.groupDenied.set(key, set);
    return this;
  }

  async directDenials(principal: Principal): Promise<readonly Capability[]> {
    return [...(this.directDenied.get(principalKey(principal)) ?? [])];
  }

  async groupDenials(groupKey: string): Promise<readonly Capability[]> {
    return [...(this.groupDenied.get(canonicalizePrincipalRef('group', groupKey)) ?? [])];
  }
}

function principalKey(principal: Principal): string {
  return `${principal.kind}:${canonicalizePrincipalRef(principal.kind, principalRef(principal))}`;
}
