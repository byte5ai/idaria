import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { isValidLoginEmail, isValidNewLoginEmail, MAX_LOGIN_EMAIL_LENGTH } from '../../src/auth/loginEmail.js';

describe('isValidLoginEmail (#1321)', () => {
  it('accepts local@domain, including a dotless intranet domain', () => {
    for (const email of ['a@b', 'admin@example.com', 'first.last+tag@sub.example.de', 'admin@localhost']) {
      assert.equal(isValidLoginEmail(email), true, email);
    }
  });

  it('refuses an empty local part or domain, extra @, whitespace and control characters', () => {
    for (const email of ['', '@', 'a@', '@b', 'a@@b', 'a@b@c', 'a b@c.de', 'a@b\n', 'a\u0000@b', 'a‮@b', 'a​@b']) {
      assert.equal(isValidLoginEmail(email), false, JSON.stringify(email));
    }
  });

  it('refuses addresses longer than the RFC 5321 limit', () => {
    const local = 'a'.repeat(64);
    const domain = `${'d'.repeat(MAX_LOGIN_EMAIL_LENGTH - local.length - 1)}`;
    assert.equal(isValidLoginEmail(`${local}@${domain}`), true);
    assert.equal(isValidLoginEmail(`${local}@${domain}x`), false);
  });
});

describe('isValidNewLoginEmail', () => {
  it('accepts an address whose domain has at least two labels, also an internationalised one', () => {
    for (const email of [
      'user@example.com',
      'jörg@bücher.example',
      'a@sub.example.co.uk',
      'first.last+tag@sub.example.de',
      'a@xn--bcher-kva.example',
      'a@b-c.example',
      'a@1.example',
    ]) {
      assert.equal(isValidNewLoginEmail(email), true, email);
    }
  });

  it('refuses a dotless domain, which the rule for stored addresses keeps', () => {
    for (const email of ['user@intranet', 'admin@localhost', 'a@b']) {
      assert.equal(isValidNewLoginEmail(email), false, email);
      assert.equal(isValidLoginEmail(email), true, email);
    }
  });

  it('refuses an empty label, a hyphen at a label edge and a one-character last label', () => {
    for (const email of ['a@b.', 'a@.b', 'a@b..c', 'a@.example.com', 'a@-b.com', 'a@b-.com', 'a@b.-com', 'a@b.c']) {
      assert.equal(isValidNewLoginEmail(email), false, email);
    }
  });

  it('refuses a bare IP address, an IP literal and characters outside letters, digits and hyphens', () => {
    for (const email of ['a@10.0.0.1', 'a@10.0.0.11', 'a@[10.0.0.1]', 'a@[IPv6:2001:db8::1]', 'a@ex_ample.com', 'a@example.c0m/x']) {
      assert.equal(isValidNewLoginEmail(email), false, email);
    }
  });

  it('refuses a label longer than 63 characters', () => {
    assert.equal(isValidNewLoginEmail(`a@${'d'.repeat(63)}.example`), true);
    assert.equal(isValidNewLoginEmail(`a@${'d'.repeat(64)}.example`), false);
  });

  it('refuses whatever the rule for stored addresses refuses', () => {
    for (const email of ['', '@', 'a@', '@example.com', 'a@@example.com', 'a b@example.com', 'a@example.com\n', 'a\u0000@example.com']) {
      assert.equal(isValidNewLoginEmail(email), false, JSON.stringify(email));
    }
    assert.equal(isValidNewLoginEmail(`${'a'.repeat(MAX_LOGIN_EMAIL_LENGTH)}@example.com`), false);
  });
});
