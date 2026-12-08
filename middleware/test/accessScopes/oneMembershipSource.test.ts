/**
 * ADR 0424 §3 — one membership source. The Conductor's role snapshot answers
 * availability, access-scope group bindings and the audience floor's roles,
 * all under the routing principal (`user:<e-mail>`) group holders are kept
 * in. A partial lookup confers no membership (ADR 0130).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { InMemoryGrantStore, RoleSourceRegistry, floorPermits, makePrincipal } from '@idaria/channel-sdk';
import { createAudienceFloorProvider } from '../../packages/harness-orchestrator/src/audienceFloorProvider.js';
import { participantRoutingPrincipal } from '../../packages/harness-orchestrator/src/turnReaders.js';
import type { ChatParticipant } from '../../packages/harness-orchestrator/src/chatParticipants.js';
import { RoleMembershipSnapshot } from '../../src/conductor/roleMembership.js';

const person = (over: Partial<ChatParticipant>): ChatParticipant => ({
  channelUserId: '29:bf-id',
  aadObjectId: null,
  displayName: 'x',
  email: null,
  userPrincipalName: null,
  ...over,
});

void describe('people present, in the routing form', () => {
  void it('names the sender as routed, others by verified e-mail, else by channel user kind and id', () => {
    const sender = { channelUserId: 'aad-erika', principal: 'user:erika.musterfrau@example.com' };
    assert.equal(
      participantRoutingPrincipal(person({ aadObjectId: 'AAD-Erika', email: 'other@example.com' }), 'teams', sender),
      'user:erika.musterfrau@example.com',
    );
    assert.equal(participantRoutingPrincipal(person({ email: 'Max@Example.com' }), 'teams', sender), 'user:max@example.com');
    assert.equal(participantRoutingPrincipal(person({ aadObjectId: 'AAD-1' }), 'teams'), 'user:teams-aad:aad-1');
    assert.equal(participantRoutingPrincipal(person({ channelUserId: '4711' }), 'telegram'), 'user:telegram-chat:4711');
    assert.equal(participantRoutingPrincipal(person({ channelUserId: 'x' }), 'imessage'), undefined);
  });
});

void describe('the Conductor role snapshot keeps "unknown" apart from "no"', () => {
  void it('answers unknown before the first load and for a partial role, member/not_member otherwise', async () => {
    const holders: Record<string, { holders: string[]; partial: boolean }> = {
      hr: { holders: ['Erika.Musterfrau@example.com'], partial: false },
      finance: { holders: [], partial: true },
    };
    const snapshot = new RoleMembershipSnapshot({
      listRoleKeys: async () => Object.keys(holders),
      resolveHolders: async (key) => ({ ...holders[key]!, bySource: [] }),
    });
    assert.equal(snapshot.membership('user:erika.musterfrau@example.com', 'hr'), 'unknown');
    await snapshot.refresh();
    assert.equal(snapshot.membership('user:erika.musterfrau@example.com', 'hr'), 'member');
    assert.equal(snapshot.membership('user:max@example.com', 'hr'), 'not_member');
    assert.equal(snapshot.membership('user:erika.musterfrau@example.com', 'finance'), 'unknown');
    assert.equal(snapshot.hasRole('user:erika.musterfrau@example.com', 'finance'), false);
    assert.deepEqual(snapshot.rolesOf('user:erika.musterfrau@example.com'), { roles: ['hr'], incomplete: ['finance'], partial: false });
    holders.finance = { holders: [], partial: false };
    await snapshot.refresh();
    assert.deepEqual(snapshot.rolesOf('user:erika.musterfrau@example.com'), { roles: ['hr'], incomplete: [], partial: false });
  });
});

void describe('the audience floor reads the Conductor groups under the routing principal', () => {
  const grants = new InMemoryGrantStore().grantToRole('hr', 'tool:hr_report');
  // The floor's own principal is the knowledge-graph cluster id.
  const byCluster = async (p: ChatParticipant) => makePrincipal('user', `cluster-${p.channelUserId}`);

  void it('gives a group grant to a member present, found by their e-mail, not their cluster id', async () => {
    const floor = await createAudienceFloorProvider({
      participants: async () => [person({ channelUserId: 'a', email: 'erika.musterfrau@example.com' })],
      resolvePrincipal: byCluster,
      roles: new RoleSourceRegistry(),
      grants,
      principalRoles: (subject) => ({ roles: subject === 'user:erika.musterfrau@example.com' ? ['hr'] : [], partial: false }),
      roleSubjectOf: (p) => participantRoutingPrincipal(p, 'teams'),
    })();
    assert.equal(floorPermits(floor, 'tool:hr_report'), true);
  });

  void it('stays open when an incomplete group has no floor grants or denials', async () => {
    const floor = await createAudienceFloorProvider({
      participants: async () => [person({ channelUserId: 'a', email: 'erika.musterfrau@example.com' })],
      resolvePrincipal: byCluster,
      roles: new RoleSourceRegistry(),
      grants,
      principalRoles: () => ({ roles: ['hr'], incomplete: ['finance'], partial: false }),
      roleSubjectOf: (p) => participantRoutingPrincipal(p, 'teams'),
    })();
    assert.equal(floorPermits(floor, 'tool:hr_report'), true);
  });

  void it('closes when an incomplete group has floor grants', async () => {
    const floor = await createAudienceFloorProvider({
      participants: async () => [person({ channelUserId: 'a', email: 'erika.musterfrau@example.com' })],
      resolvePrincipal: byCluster,
      roles: new RoleSourceRegistry(),
      grants,
      principalRoles: () => ({ roles: [], incomplete: ['hr'], partial: false }),
      roleSubjectOf: (p) => participantRoutingPrincipal(p, 'teams'),
    })();
    assert.equal(floor.outcome, 'closed');
  });

  void it('closes when the group lookup is partial', async () => {
    const floor = await createAudienceFloorProvider({
      participants: async () => [person({ channelUserId: 'a', email: 'erika.musterfrau@example.com' })],
      resolvePrincipal: byCluster,
      roles: new RoleSourceRegistry(),
      grants,
      principalRoles: () => ({ roles: ['hr'], partial: true }),
      roleSubjectOf: (p) => participantRoutingPrincipal(p, 'teams'),
    })();
    assert.equal(floor.outcome, 'closed');
  });

  void it('answers a one-reader room from the owner subject', async () => {
    const floor = await createAudienceFloorProvider({
      participants: undefined,
      resolvePrincipal: byCluster,
      roles: new RoleSourceRegistry(),
      grants,
      room: { kind: 'personal', owner: makePrincipal('user', 'cluster-owner') },
      principalRoles: (subject) => ({ roles: subject === 'user:erika.musterfrau@example.com' ? ['hr'] : [], partial: false }),
      ownerRoleSubject: 'user:erika.musterfrau@example.com',
    })();
    assert.equal(floorPermits(floor, 'tool:hr_report'), true);
  });
});
