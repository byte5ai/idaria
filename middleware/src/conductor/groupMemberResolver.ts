import {
  GroupMemberRegistry,
  type AggregateMemberLookup,
  type MemberLookup,
  type GroupMemberSource,
} from '@idaria/channel-sdk';

import type { ConductorGroupStore } from './groupStore.js';

/**
 * #333 Phase 3 — wires Conductor's group→member resolution onto the pluggable
 * registry that `groupStore.ts:22` has been calling "a follow-up" since US5.
 *
 * The local assignment table is registered as an ordinary `GroupMemberSource`
 * rather than being special-cased ahead of the others. That is deliberate: with
 * one code path, the local store gets the same throw-becomes-`unavailable`
 * handling as any remote directory, and there is no second merge routine that
 * could drift from the first.
 *
 * ## The id is load-bearing for the administrator gate
 *
 * `'conductor-local'` is reserved for this source. An external source claiming
 * that id would collide at registration (the registry throws) rather than
 * silently shadowing the assignment table — which would be a way to substitute
 * one's own approver list.
 */
export const LOCAL_GROUP_MEMBER_SOURCE_ID = 'conductor-local';

/**
 * The `conductor_group_members` table as a member source.
 *
 * A database error surfaces as `unavailable`, NOT as "no members". Before this
 * the distinction did not exist: `groupStore.resolve()` rejected, and the
 * rejection propagated. Now the caller sees a partial result and can refuse to
 * conclude from it — which is the entire point of the phase.
 */
export function localGroupMemberSource(groupStore: ConductorGroupStore): GroupMemberSource {
  return {
    id: LOCAL_GROUP_MEMBER_SOURCE_ID,
    displayName: 'Conductor group assignments',
    async membersFor(groupKey: string): Promise<MemberLookup> {
      const members = await groupStore.resolve(groupKey);
      return { outcome: 'resolved', members };
    },
  };
}

/**
 * Builds the registry Conductor resolves through: the local table plus whatever
 * external sources the administrator activated.
 *
 * Passing no external sources reproduces today's behaviour exactly — one
 * source, never partial — so introducing this seam changes nothing until a
 * deployment opts in.
 */
export function buildGroupMemberRegistry(
  groupStore: ConductorGroupStore,
  externals: readonly GroupMemberSource[] = [],
): GroupMemberRegistry {
  const registry = new GroupMemberRegistry();
  registry.register(localGroupMemberSource(groupStore));
  for (const source of externals) registry.register(source);
  return registry;
}

/** The resolver shape Conductor's executor and workers consume. */
export type GroupMemberResolver = (groupKey: string) => Promise<AggregateMemberLookup>;

/**
 * Adapter for the call sites that legitimately only need a list — the administrator
 * inbox and the reminder nudger. Both degrade gracefully on a partial result:
 * they show or nudge whoever is known, and showing fewer people is not a
 * correctness failure the way completing a quorum with fewer people is.
 *
 * Deliberately NOT used by `RunExecutor`. Its two decisions
 * (`quorum='all'` completeness and "no member → take the fallback") fail OPEN on
 * a shrunken list, so they must see `partial` and are typed to receive it.
 */
export function membersOnly(resolver: GroupMemberResolver): (groupKey: string) => Promise<string[]> {
  return async (groupKey) => [...(await resolver(groupKey)).members];
}
