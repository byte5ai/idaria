/**
 * #2292 / #2293 — a user purge reaches everything that hangs off the person's
 * `User` cluster in ONE run:
 *
 *   - the per-channel context trees of every linked channel identity
 *     (`/memories/contexts/<agent>/user/<kind>~<id>`), not only the identity
 *     the selector named (#2293);
 *   - the open web sessions of the person's accounts (`web:<users.id>`
 *     identities), so nobody keeps writing under the deleted idaria user id
 *     until the next sign-in (#2292).
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { memoryContextKey } from '@idaria/channel-sdk';

import { codes, makeHarness, preview, previewAndPurge } from './_helpers/memoryPurgeHarness.js';

const ACCOUNT = '3c7d1e00-0000-4000-8000-0000000acc01';
const TELEGRAM_ID = '4242';
const SLACK_ID = 'U-carla';
const EMAIL = 'carla@example.com';

async function linkCarla(h: Awaited<ReturnType<typeof makeHarness>>): Promise<string> {
  // A verified e-mail joins the identities into one cluster.
  const { idariaUserId } = await h.kg.resolveOrCreateChannelIdentity({
    channelKind: 'web',
    channelUserId: ACCOUNT,
    email: EMAIL,
    emailVerified: true,
  });
  for (const [channelKind, channelUserId] of [
    ['telegram', TELEGRAM_ID],
    ['slack', SLACK_ID],
  ] as const) {
    const linked = await h.kg.resolveOrCreateChannelIdentity({
      channelKind,
      channelUserId,
      email: EMAIL,
      emailVerified: true,
    });
    assert.equal(linked.idariaUserId, idariaUserId, `${channelKind} joined the cluster`);
  }
  await h.store.createFile(
    `/memories/contexts/a/user/${memoryContextKey('telegram', TELEGRAM_ID)}/n.md`,
    'telegram dm note',
  );
  await h.store.createFile(
    `/memories/contexts/b/user/${memoryContextKey('slack', SLACK_ID)}/n.md`,
    'slack dm note',
  );
  return idariaUserId;
}

describe('#2293 — a user purge covers every linked channel identity', () => {
  for (const [label, selectorOf] of [
    ['idaria user id', (id: string) => id],
    ['account id', () => ACCOUNT],
    ['one channel identity', () => `telegram~${TELEGRAM_ID}`],
  ] as const) {
    it(`by ${label}: removes the context trees of all identities`, async () => {
      const h = await makeHarness();
      try {
        const idariaUserId = await linkCarla(h);
        const r = await previewAndPurge(h, { axis: 'user', selector: selectorOf(idariaUserId) });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body['scratchDeleted'], r.preview['scratchCount']);
        for (const path of [
          `/memories/contexts/a/user/${memoryContextKey('telegram', TELEGRAM_ID)}`,
          `/memories/contexts/b/user/${memoryContextKey('slack', SLACK_ID)}`,
        ]) {
          assert.equal(await h.store.directoryExists(path), false, `${path} survived`);
        }
        // Someone else's context tree stays.
        assert.equal(await h.store.directoryExists('/memories/contexts/a/user/teams~u-1'), true);
      } finally {
        await h.close();
      }
    });
  }
});

describe('#2292 — a user purge ends the person’s open web sessions', () => {
  it('revokes the sessions of the linked account and counts it', async () => {
    const revoked: string[][] = [];
    const h = await makeHarness({
      revokeAccountSessions: (ids) => {
        revoked.push([...ids]);
        return Promise.resolve(ids.length);
      },
    });
    try {
      const idariaUserId = await linkCarla(h);
      const r = await previewAndPurge(h, { axis: 'user', selector: idariaUserId });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.preview['sessionAccountCount'], 1);
      assert.equal(r.body['sessionsRevoked'], 1);
      assert.deepEqual(revoked, [[ACCOUNT]]);
    } finally {
      await h.close();
    }
  });

  it('warns when sessions cannot be revoked on this boot', async () => {
    const h = await makeHarness();
    try {
      const idariaUserId = await linkCarla(h);
      const p = await preview(h, { axis: 'user', selector: idariaUserId });
      assert.ok(codes(p.body).includes('sessions_not_revoked'), JSON.stringify(p.body));
    } finally {
      await h.close();
    }
  });

  it('warns when the revoker is wired but cannot reach any account yet (#2873)', async () => {
    // The kernel wires the revoker on every boot; its user store is bound late
    // and the revoker returns 0 while it is unset.
    for (const revocable of [false, true]) {
      const h = await makeHarness({
        revokeAccountSessions: () => Promise.resolve(0),
        sessionsRevocable: () => revocable,
      });
      try {
        const idariaUserId = await linkCarla(h);
        const p = await preview(h, { axis: 'user', selector: idariaUserId });
        assert.equal(codes(p.body).includes('sessions_not_revoked'), !revocable, JSON.stringify(p.body));
      } finally {
        await h.close();
      }
    }
  });

  it('revokes nothing for a person without an account', async () => {
    let called = false;
    const h = await makeHarness({
      revokeAccountSessions: () => {
        called = true;
        return Promise.resolve(0);
      },
    });
    try {
      const { idariaUserId } = await h.kg.resolveOrCreateChannelIdentity({
        channelKind: 'telegram',
        channelUserId: '99',
      });
      const r = await previewAndPurge(h, { axis: 'user', selector: idariaUserId });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body['sessionsRevoked'], 0);
      assert.equal(called, false);
    } finally {
      await h.close();
    }
  });
});

describe('ADR 0417 — a user purge clears the person’s entries in typed workflow results', () => {
  it('passes the account e-mail and every address-shaped identity, and reports both counters', async () => {
    const asked: string[][] = [];
    const h = await makeHarness({
      accountEmails: (ids) => Promise.resolve(ids.includes(ACCOUNT) ? ['Carla.Work@Example.com'] : []),
      workflowResults: () => ({
        count: (emails) => {
          asked.push([...emails]);
          return Promise.resolve({ positions: 2, messages: 1 });
        },
        purge: (emails) => {
          asked.push([...emails]);
          return Promise.resolve({ positions: 2, messages: 3 });
        },
      }),
    });
    try {
      const idariaUserId = await linkCarla(h);
      await h.kg.resolveOrCreateChannelIdentity({
        channelKind: 'email',
        channelUserId: EMAIL,
        email: EMAIL,
        emailVerified: true,
      });
      const r = await previewAndPurge(h, { axis: 'user', selector: idariaUserId });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.preview['workflowPositionCount'], 2);
      assert.equal(r.preview['workflowMessageCount'], 1);
      assert.equal(r.body['workflowPositionsCleared'], 2);
      assert.equal(r.body['workflowMessagesCleared'], 3);
      for (const emails of asked) {
        assert.ok(emails.includes('carla.work@example.com'), `account e-mail missing in ${JSON.stringify(emails)}`);
        assert.ok(emails.includes(EMAIL), `e-mail identity missing in ${JSON.stringify(emails)}`);
        assert.equal(emails.some((e) => !e.includes('@')), false, 'only addresses are passed');
      }
    } finally {
      await h.close();
    }
  });

  it('reports zero and asks nothing for another axis', async () => {
    let called = false;
    const h = await makeHarness({
      workflowResults: () => ({
        count: () => {
          called = true;
          return Promise.resolve({ positions: 9, messages: 9 });
        },
        purge: () => {
          called = true;
          return Promise.resolve({ positions: 9, messages: 9 });
        },
      }),
    });
    try {
      const p = await preview(h, { axis: 'agent', selector: 'a' });
      assert.equal(p.body['workflowPositionCount'], 0);
      assert.equal(called, false);
    } finally {
      await h.close();
    }
  });
});
