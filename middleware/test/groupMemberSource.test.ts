/**
 * #333 Phase 3 — group → members from pluggable sources.
 *
 * The registry tests mirror phase 2's; the ones that earn their keep are at the
 * bottom, where a partial member list meets Conductor's two decisions that fail
 * OPEN on one:
 *
 *   - `quorum='all'` completing with too few approvals, and
 *   - "group has no member → take the fallback" skipping the human step.
 *
 * Both were unreachable while members came only from the local table. This
 * phase makes them reachable, so it also has to make them safe.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  GroupMemberCatalog,
  GroupMemberRegistry,
  type MemberLookup,
  type GroupMemberSource,
} from '../packages/harness-channel-sdk/src/groupMemberSource.js';
import {
  LOCAL_GROUP_MEMBER_SOURCE_ID,
  buildGroupMemberRegistry,
  membersOnly,
} from '../src/conductor/groupMemberResolver.js';

function source(id: string, lookup: MemberLookup | (() => Promise<MemberLookup>)): GroupMemberSource {
  return {
    id,
    displayName: id,
    membersFor: typeof lookup === 'function' ? lookup : async () => lookup,
  };
}

const resolved = (...members: string[]): MemberLookup => ({ outcome: 'resolved', members });
const down = (): MemberLookup => ({
  outcome: 'unavailable',
  code: 'source_error',
  message: 'entra unreachable',
});

describe('a partial member list is never mistaken for the truth', () => {
  it('a source that knows the group and reports nobody is NOT partial', async () => {
    const reg = new GroupMemberRegistry();
    reg.register(source('local', resolved()));
    const out = await reg.resolveMembers('approver');
    assert.deepEqual(out.members, []);
    assert.equal(out.partial, false);
  });

  it('a source that cannot answer IS partial — with an identical empty list', async () => {
    // The two cases are indistinguishable by `members` alone. That is the whole
    // reason `partial` exists: one legitimately triggers Conductor's fallback,
    // the other must never be allowed to.
    const reg = new GroupMemberRegistry();
    reg.register(source('entra', down()));
    const out = await reg.resolveMembers('approver');
    assert.deepEqual(out.members, []);
    assert.equal(out.partial, true);
  });

  it('a plausible NON-empty list is still flagged when a source dropped out', async () => {
    // The dangerous shape: two members come back, so nothing looks wrong, while
    // whoever the unreachable directory knows about is silently missing.
    const reg = new GroupMemberRegistry();
    reg.register(source('local', resolved('ada', 'grace')));
    reg.register(source('entra', down()));
    const out = await reg.resolveMembers('approver');
    assert.deepEqual(out.members, ['ada', 'grace']);
    assert.equal(out.partial, true);
  });
});

describe('union semantics', () => {
  it('unions across sources, de-duplicates and sorts', async () => {
    const reg = new GroupMemberRegistry();
    reg.register(source('local', resolved('grace', 'ada')));
    reg.register(source('entra', resolved('ada', 'linus')));
    const out = await reg.resolveMembers('approver');
    assert.deepEqual(out.members, ['ada', 'grace', 'linus']);
    assert.equal(out.partial, false);
  });

  it('canonicalizes member ids with the USER rule — trim AND lowercase', async () => {
    // Member ids are user principals, matched by a case-sensitive `=` in the
    // binding store. Group KEYS keep their case; member ids must not, or an
    // administrator-typed `Jane@Co.com` never matches the stored `jane@co.com`.
    const reg = new GroupMemberRegistry();
    reg.register(source('local', resolved('  Jane@Co.COM ', 'jane@co.com')));
    const out = await reg.resolveMembers('approver');
    assert.deepEqual(out.members, ['jane@co.com']);
  });

  it('drops blank member ids rather than admitting an unmatchable one', async () => {
    const reg = new GroupMemberRegistry();
    reg.register(source('local', resolved('', '  ', 'ada')));
    assert.deepEqual((await reg.resolveMembers('approver')).members, ['ada']);
  });

  it('no active sources is a complete answer, not a partial one', async () => {
    const out = await new GroupMemberRegistry().resolveMembers('approver');
    assert.deepEqual(out, { members: [], partial: false, bySource: [] });
  });
});

describe('a throwing source cannot take down a run', () => {
  it('becomes unavailable, stays visible, and does not suppress its peers', async () => {
    const reg = new GroupMemberRegistry();
    reg.register(
      source('entra', async () => {
        throw new Error('ECONNRESET');
      }),
    );
    reg.register(source('local', resolved('ada')));
    const out = await reg.resolveMembers('approver');
    assert.deepEqual(out.members, ['ada']);
    assert.equal(out.partial, true);
    const entra = out.bySource.find((s) => s.sourceId === 'entra')?.lookup;
    assert.equal(entra?.outcome, 'unavailable');
    assert.match(entra?.outcome === 'unavailable' ? entra.message : '', /ECONNRESET/);
  });
});

describe('the catalog gate', () => {
  it('refuses an uncatalogued id and admits a catalogued one idempotently', () => {
    const catalog = new GroupMemberCatalog();
    const reg = new GroupMemberRegistry();
    assert.equal(reg.activate(catalog, 'entra'), false);
    catalog.add(source('entra', resolved()));
    assert.equal(reg.activate(catalog, 'entra'), true);
    assert.equal(reg.activate(catalog, 'entra'), true);
    assert.equal(reg.size(), 1);
  });
});

describe('Conductor composition', () => {
  const fakeStore = (members: string[]) =>
    ({ resolve: async () => members }) as unknown as Parameters<typeof buildGroupMemberRegistry>[0];

  it('registers the local assignment table as an ordinary source', async () => {
    const reg = buildGroupMemberRegistry(fakeStore(['ada']));
    assert.equal(reg.has(LOCAL_GROUP_MEMBER_SOURCE_ID), true);
    const out = await reg.resolveMembers('approver');
    assert.deepEqual(out.members, ['ada']);
    assert.equal(out.partial, false);
  });

  it('local-only is never partial — today’s behaviour is unchanged', async () => {
    const out = await buildGroupMemberRegistry(fakeStore([])).resolveMembers('approver');
    assert.equal(out.partial, false);
  });

  it('an external source may not shadow the local one', () => {
    // Claiming `conductor-local` would substitute an attacker's approver list
    // for the assignment table. The id collision makes that a boot failure.
    assert.throws(
      () => buildGroupMemberRegistry(fakeStore(['ada']), [source(LOCAL_GROUP_MEMBER_SOURCE_ID, resolved('mallory'))]),
      /collision/,
    );
  });

  it('a failing LOCAL store surfaces as partial, not as "no members"', async () => {
    const broken = {
      resolve: async () => {
        throw new Error('pool exhausted');
      },
    } as unknown as Parameters<typeof buildGroupMemberRegistry>[0];
    const out = await buildGroupMemberRegistry(broken).resolveMembers('approver');
    assert.deepEqual(out.members, []);
    assert.equal(out.partial, true);
  });

  it('membersOnly flattens for the consumers that may degrade', async () => {
    const reg = buildGroupMemberRegistry(fakeStore(['ada', 'grace']));
    assert.deepEqual(await membersOnly((k) => reg.resolveMembers(k))('approver'), ['ada', 'grace']);
  });
});
