/**
 * Spec 2042 §5.3 — the group-membership snapshot behind availability entries
 * `group:<key>`: synchronous, canonical, and fail closed (a partial lookup
 * admits nobody, a failed refresh keeps the last snapshot).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { AggregateMemberLookup } from '@idaria/channel-sdk';

import { GroupMembershipSnapshot } from '../../src/conductor/groupMembership.js';

function lookup(members: string[], partial = false): AggregateMemberLookup {
  return { members, partial, bySource: [] };
}

describe('group membership snapshot', () => {
  it('answers from the snapshot, canonically; nobody before the first refresh', async () => {
    const snapshot = new GroupMembershipSnapshot({
      listGroupKeys: async () => ['HR-Team'],
      resolveMembers: async () => lookup(['jane@co.com']),
    });
    assert.equal(snapshot.inGroup('user:jane@co.com', 'HR-Team'), false);
    await snapshot.refresh();
    assert.equal(snapshot.inGroup('user:Jane@Co.com ', 'HR-Team'), true);
    assert.equal(snapshot.inGroup('user:jane@co.com', 'hr-team'), false, 'group keys keep their case');
    assert.equal(snapshot.inGroup('user:bob@co.com', 'HR-Team'), false);
    assert.equal(snapshot.inGroup('group:HR-Team', 'HR-Team'), false);
    assert.equal(snapshot.inGroup('garbage', 'HR-Team'), false);
  });

  it('a partial lookup admits nobody; a failed refresh keeps the last snapshot', async () => {
    let partial = false;
    let failList = false;
    const snapshot = new GroupMembershipSnapshot({
      listGroupKeys: async () => {
        if (failList) throw new Error('db down');
        return ['sales'];
      },
      resolveMembers: async () => lookup(['ann'], partial),
    });
    await snapshot.refresh();
    assert.equal(snapshot.inGroup('user:ann', 'sales'), true);
    failList = true;
    await snapshot.refresh();
    assert.equal(snapshot.inGroup('user:ann', 'sales'), true);
    failList = false;
    partial = true;
    await snapshot.refresh();
    assert.equal(snapshot.inGroup('user:ann', 'sales'), false);
  });

  it('refreshes during a running refresh coalesce into one more run, so the last change is seen', async () => {
    let members = ['ann'];
    let reads = 0;
    const snapshot = new GroupMembershipSnapshot({
      listGroupKeys: async () => {
        reads += 1;
        await new Promise((resolve) => setImmediate(resolve));
        return ['sales'];
      },
      resolveMembers: async () => lookup(members),
    });
    const first = snapshot.refresh();
    members = ['bob'];
    void snapshot.refresh();
    void snapshot.refresh();
    await first;
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(reads, 2);
    assert.equal(snapshot.inGroup('user:bob', 'sales'), true);
  });
});
