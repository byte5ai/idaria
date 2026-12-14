/**
 * #2618 — every address an account can sign in with gets a graph identity.
 *
 * The graph's `ChannelIdentity` schema used zod's `.email()`, which needs a dot
 * in the domain and ASCII only, while the account rule (`isValidLoginEmail`)
 * keeps dotless intranet domains and non-ASCII addresses. Such an account
 * signed in but got no identity, and every identity-bound route answered 401.
 * Both now use one rule. Addresses are fictional.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { isValidLoginEmail as graphRule } from '@idaria/knowledge-graph-neon/dist/accountEmail.js';
import { validateNodeProps } from '../packages/harness-knowledge-graph-neon/src/schema.js';
import { isValidLoginEmail, isValidNewLoginEmail } from '../src/auth/loginEmail.js';

const SEEN = { firstSeenAt: '2026-12-08T10:00:00.000Z', lastSeenAt: '2026-12-08T10:00:00.000Z' };
const identity = (email: string): Record<string, unknown> => ({
  channelKind: 'web',
  channelUserId: 'account-1',
  email,
  ...SEEN,
});

describe('graph identity email follows the account rule (#2618)', () => {
  it('accepts a dotless intranet domain and a non-ASCII local part', () => {
    for (const email of ['x-dl@localhost', 'x-é@example.com', 'jürgen.beispiel@example.de']) {
      assert.equal(isValidLoginEmail(email), true, email);
      assert.doesNotThrow(() => validateNodeProps('ChannelIdentity', identity(email)), email);
    }
  });

  it('keeps the identity of a stored address that a new account could not get', () => {
    for (const email of ['admin@localhost', 'user@intranet']) {
      assert.equal(isValidNewLoginEmail(email), false, email);
      assert.doesNotThrow(() => validateNodeProps('ChannelIdentity', identity(email)), email);
    }
  });

  it('still refuses what the account rule refuses', () => {
    for (const email of ['', 'a@', '@b', 'a@@b', 'a b@c.de', 'a\u0000@b']) {
      assert.equal(isValidLoginEmail(email), false, JSON.stringify(email));
      assert.throws(() => validateNodeProps('ChannelIdentity', identity(email)), JSON.stringify(email));
    }
  });

  it('an identity without an email stays valid', () => {
    assert.doesNotThrow(() => validateNodeProps('ChannelIdentity', { channelKind: 'web', channelUserId: 'account-1', ...SEEN }));
  });

  it('loginEmail re-exports the graph rule (one function, not a copy)', () => {
    assert.equal(isValidLoginEmail, graphRule);
  });

  it('accepts a mixed-case address as the resolver stores it (trimmed, lower-cased)', () => {
    const stored = ' X-DL@LOCALHOST '.trim().toLowerCase();
    assert.doesNotThrow(() => validateNodeProps('ChannelIdentity', identity(stored)));
  });
});
