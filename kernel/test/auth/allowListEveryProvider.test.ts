import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, describe, it } from 'node:test';

import cookieParser from 'cookie-parser';
import express from 'express';

import type { AuthResult, OidcProvider } from '../../src/auth/providers/AuthProvider.js';
import { ProviderRegistry } from '../../src/auth/providerRegistry.js';
import { createRequireAuth, evaluateSessionToken, SESSION_COOKIE } from '../../src/auth/requireAuth.js';
import type { UserRecord, UserStore } from '../../src/auth/userStore.js';
import { createAuthRouter } from '../../src/routes/auth.js';
import { signSession } from '../../src/auth/sessionJwt.js';
import { EmailWhitelist, passesAllowList } from '../../src/auth/whitelist.js';
import { listenLoopback } from '../_helpers/listenLoopback.js';
import { requestIdentity } from '../_helpers/requestIdentity.js';

/**
 * #2653 — the allow-list gates every sign-in provider but `local`. A provider
 * added later (a generic OIDC one, say) fails closed on admin and administrator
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

describe('requireAuth on an administrator route, per provider', () => {
  const servers: Server[] = [];
  let base = '';

  after(() => {
    for (const s of servers) s.close();
  });

  async function app(): Promise<string> {
    if (base) return base;
    const a = express();
    a.use(cookieParser());
    a.use('/api', createRequireAuth({ identity: requestIdentity, signingKey: KEY, whitelist: WHITELIST }));
    a.get('/api/v1/admin/conductors', (_req, res) => {
      res.json({ ok: true });
    });
    const server = await listenLoopback(a);
    servers.push(server);
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    return base;
  }

  async function get(cookie: string): Promise<{ status: number; code?: string }> {
    const res = await fetch(`${await app()}/api/v1/admin/conductors`, {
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

describe('OIDC callback, per provider', () => {
  const servers: Server[] = [];
  after(() => {
    for (const s of servers) s.close();
  });

  function stubOidc(result: AuthResult): OidcProvider {
    return {
      id: 'oidc',
      displayName: 'OIDC',
      kind: 'oidc',
      beginLogin: () => Promise.resolve({ redirectUrl: 'http://idp.invalid', pendingState: '{}' }),
      handleCallback: () => Promise.resolve(result),
      revalidateSession: () => Promise.resolve({ outcome: 'ok' }),
      logoutUrl: () => null,
    };
  }

  async function callback(result: AuthResult): Promise<{ status: number; body: string; setCookie: string; upserts: number }> {
    let upserts = 0;
    const now = new Date();
    const userStore = {
      upsertOidcIdentity: async (input: { email: string; providerUserId: string }): Promise<UserRecord> => {
        upserts += 1;
        return {
          id: 'row-oidc-1',
          email: input.email,
          provider: 'oidc',
          providerUserId: input.providerUserId,
          displayName: 'X',
          role: 'admin',
          status: 'active',
          createdAt: now,
          updatedAt: now,
          lastLoginAt: null,
          sessionVersion: 0,
        };
      },
      markLoginNow: async () => undefined,
    } as unknown as UserStore;
    const registry = new ProviderRegistry();
    registry.replaceActive([stubOidc(result)]);
    const a = express();
    a.use(cookieParser());
    a.use(
      '/api/v1/auth',
      createAuthRouter({
        registry,
        userStore,
        signingKey: KEY,
        whitelist: WHITELIST,
        publicBaseUrl: 'http://localhost',
        defaultReturnPath: '/',
        setupAllowed: false,
      }),
    );
    const server = await listenLoopback(a);
    servers.push(server);
    const port = String((server.address() as AddressInfo).port);
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/auth/login/oidc/cb?code=c&state=s`, {
      headers: { cookie: `harness_auth_pkce_oidc=${Buffer.from('{}').toString('base64url')}` },
      redirect: 'manual',
    });
    return { status: res.status, body: await res.text(), setCookie: res.headers.get('set-cookie') ?? '', upserts };
  }

  const success = (email: string): AuthResult => ({ outcome: 'success', providerUserId: 'sub-1', email, displayName: 'X' });

  it('writes no users row and mints no session for an address off the allow-list', async () => {
    const r = await callback(success(UNLISTED));
    assert.equal(r.status, 401);
    assert.equal(r.body, 'auth.unknown_user');
    assert.equal(r.upserts, 0);
    assert.ok(!r.setCookie.includes(`${SESSION_COOKIE}=`));
  });

  it('signs in an address on the allow-list', async () => {
    const r = await callback(success(LISTED));
    assert.equal(r.status, 302);
    assert.equal(r.upserts, 1);
    assert.ok(r.setCookie.includes(`${SESSION_COOKIE}=`));
  });

  it('answers a provider refusal with its code only, never its message', async () => {
    const r = await callback({ outcome: 'error', code: 'unknown_user', message: `email ${UNLISTED} is not on the list` });
    assert.equal(r.status, 401);
    assert.equal(r.body, 'auth.unknown_user');
  });
});

describe('GET /api/v1/auth/me runs the same allow-list gate (#2837)', () => {
  const servers: Server[] = [];
  let base = '';

  after(() => {
    for (const s of servers) s.close();
  });

  async function me(cookie: string): Promise<{ status: number; code?: string }> {
    if (!base) {
      const a = express();
      a.use(cookieParser());
      a.use(
        '/api/v1/auth',
        createAuthRouter({
          registry: new ProviderRegistry(),
          userStore: {} as UserStore,
          signingKey: KEY,
          whitelist: WHITELIST,
          publicBaseUrl: 'http://localhost',
          defaultReturnPath: '/',
          setupAllowed: false,
        }),
      );
      const server = await listenLoopback(a);
      servers.push(server);
      base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    }
    const res = await fetch(`${base}/api/v1/auth/me`, { headers: { cookie: `${SESSION_COOKIE}=${cookie}` } });
    const body = (await res.json()) as { code?: string };
    return { status: res.status, ...(body.code ? { code: body.code } : {}) };
  }

  it('answers 403 auth.not_whitelisted for an Entra session off the allow-list', async () => {
    assert.deepEqual(await me(await cookieFor('entra', UNLISTED)), { status: 403, code: 'auth.not_whitelisted' });
  });

  it('answers 200 for a listed Entra session and for a local account', async () => {
    assert.equal((await me(await cookieFor('entra', LISTED))).status, 200);
    assert.equal((await me(await cookieFor('local', UNLISTED))).status, 200);
  });
});
