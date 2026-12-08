import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, describe, it } from 'node:test';

import cookieParser from 'cookie-parser';
import express from 'express';

import { createRequireAuth, evaluateSessionToken, SESSION_COOKIE } from '../../src/auth/requireAuth.js';
import { signSession } from '../../src/auth/sessionJwt.js';
import { EmailWhitelist, passesAllowList } from '../../src/auth/whitelist.js';
import { listenLoopback } from '../_helpers/listenLoopback.js';

/**
 * #2653 — the allow-list gates every sign-in provider but `local`. A provider
 * added later (a generic OIDC one, say) fails closed on admin and operator
 * routes until its people are on `ADMIN_ALLOWED_EMAILS`.
 */

const KEY = new TextEncoder().encode('a'.repeat(64));
const LISTED = 'listed@example.com';
const UNLISTED = 'unlisted@example.com';
const WHITELIST = new EmailWhitelist(LISTED);

async function cookieFor(provider: string, email: string): Promise<string> {
  return signSession({ sub: `${provider}-${email}`, email, display_name: 'X', role: 'admin', provider }, KEY, '1h');
}

describe('passesAllowList', () => {
  const isAllowed = (email: string): boolean => WHITELIST.isAllowed(email);

  it('exempts only local accounts', () => {
    assert.equal(passesAllowList(isAllowed, 'local', UNLISTED), true);
    for (const provider of ['entra', 'oidc', 'Local', '']) {
      assert.equal(passesAllowList(isAllowed, provider, UNLISTED), false, provider);
      assert.equal(passesAllowList(isAllowed, provider, LISTED), true, provider);
    }
  });
});

describe('requireAuth on an operator route, per provider', () => {
  const servers: Server[] = [];
  let base = '';

  after(() => {
    for (const s of servers) s.close();
  });

  async function app(): Promise<string> {
    if (base) return base;
    const a = express();
    a.use(cookieParser());
    a.use('/api', createRequireAuth({ signingKey: KEY, whitelist: WHITELIST }));
    a.get('/api/v1/operator/conductors', (_req, res) => {
      res.json({ ok: true });
    });
    const server = await listenLoopback(a);
    servers.push(server);
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    return base;
  }

  async function get(cookie: string): Promise<{ status: number; code?: string }> {
    const res = await fetch(`${await app()}/api/v1/operator/conductors`, {
      headers: { cookie: `${SESSION_COOKIE}=${cookie}` },
    });
    const body = (await res.json()) as { code?: string };
    return { status: res.status, ...(body.code ? { code: body.code } : {}) };
  }

  it('refuses a new provider whose address is not on the allow-list (403)', async () => {
    assert.deepEqual(await get(await cookieFor('oidc', UNLISTED)), { status: 403, code: 'auth.not_whitelisted' });
  });

  it('lets a new provider through once its address is on the allow-list', async () => {
    assert.deepEqual(await get(await cookieFor('oidc', LISTED)), { status: 200 });
  });

  it('keeps refusing an unlisted entra session and admitting a local one', async () => {
    assert.deepEqual(await get(await cookieFor('entra', UNLISTED)), { status: 403, code: 'auth.not_whitelisted' });
    assert.deepEqual(await get(await cookieFor('local', UNLISTED)), { status: 200 });
  });

  it('applies the same rule in evaluateSessionToken', async () => {
    const refused = await evaluateSessionToken(await cookieFor('oidc', UNLISTED), { signingKey: KEY, whitelist: WHITELIST });
    assert.equal(refused.ok ? 'ok' : refused.code, 'auth.not_whitelisted');
  });
});
