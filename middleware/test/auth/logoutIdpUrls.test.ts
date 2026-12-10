import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it } from 'node:test';

import cookieParser from 'cookie-parser';
import express from 'express';

import type { AuthProvider, OidcProvider } from '../../src/auth/providers/AuthProvider.js';
import { ProviderRegistry } from '../../src/auth/providerRegistry.js';
import { SESSION_COOKIE } from '../../src/auth/requireAuth.js';
import { signSession } from '../../src/auth/sessionJwt.js';
import type { UserRecord, UserStore } from '../../src/auth/userStore.js';
import { createAuthRouter } from '../../src/routes/auth.js';
import { listenLoopback } from '../_helpers/listenLoopback.js';

/**
 * `POST /logout` names an IdP sign-out URL only for the provider the
 * presented session came from (#2621). A request without a usable session
 * gets none, so a password user whose session expired lands on idaria's
 * sign-in page, not on the sign-out page of an IdP they never used.
 */

const KEY = new TextEncoder().encode('U'.repeat(64));
const LOCAL_EMAIL = 'operator@example.com';
const ENTRA_SUB = 'aad-oid-9';
const ENTRA_EMAIL = 'entra-op@example.com';
const IDP_LOGOUT = 'https://idp.invalid/logout';

function row(overrides: Partial<UserRecord>): UserRecord {
  const now = new Date();
  return {
    id: 'row-local-1',
    email: LOCAL_EMAIL,
    provider: 'local',
    providerUserId: LOCAL_EMAIL,
    displayName: 'Operator',
    role: 'admin',
    status: 'active',
    createdAt: now,
    updatedAt: now,
    lastLoginAt: null,
    sessionVersion: 0,
    ...overrides,
  };
}

function stubLocal(): AuthProvider {
  return { id: 'local', displayName: 'Local', kind: 'password' } as unknown as AuthProvider;
}

function stubEntra(logoutUrl: string | null = IDP_LOGOUT): OidcProvider {
  return {
    id: 'entra',
    displayName: 'Entra',
    kind: 'oidc',
    beginLogin: () => Promise.resolve({ redirectUrl: 'http://idp.invalid', pendingState: '{}' }),
    handleCallback: () => Promise.reject(new Error('not used')),
    revalidateSession: () => Promise.resolve({ outcome: 'ok' }),
    logoutUrl: () => logoutUrl,
  };
}

let servers: Server[] = [];

afterEach(async () => {
  const open = servers;
  servers = [];
  await Promise.all(open.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
});

async function start(
  opts: { providers?: AuthProvider[]; entraVersion?: number } = {},
): Promise<string> {
  const rows = [
    row({}),
    row({
      id: 'row-entra-1',
      email: ENTRA_EMAIL,
      provider: 'entra',
      providerUserId: ENTRA_SUB,
      sessionVersion: opts.entraVersion ?? 0,
    }),
  ];
  const userStore = {
    findByProviderUserId: async (provider: string, sub: string) =>
      rows.find((r) => r.provider === provider && r.providerUserId === sub) ?? null,
    update: async (id: string) => rows.find((r) => r.id === id) ?? null,
  } as unknown as UserStore;

  const registry = new ProviderRegistry();
  registry.replaceActive(opts.providers ?? [stubLocal(), stubEntra()]);

  const app = express();
  app.use(cookieParser());
  app.use(
    '/api/v1/auth',
    createAuthRouter({
      whitelist: { isAllowed: () => false },
      registry,
      userStore,
      signingKey: KEY,
      publicBaseUrl: 'http://localhost',
      defaultReturnPath: '/',
      setupAllowed: false,
    }),
  );
  const server = await listenLoopback(app);
  servers.push(server);
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
}

async function logout(base: string, token?: string): Promise<unknown> {
  const res = await fetch(`${base}/api/v1/auth/logout`, {
    method: 'POST',
    headers: token === undefined ? {} : { cookie: `${SESSION_COOKIE}=${token}` },
  });
  assert.equal(res.status, 200);
  return res.json();
}

function session(
  provider: 'local' | 'entra',
  expiresAt?: number,
  key: Uint8Array = KEY,
): Promise<string> {
  const local = provider === 'local';
  return signSession(
    {
      sub: local ? LOCAL_EMAIL : ENTRA_SUB,
      email: local ? LOCAL_EMAIL : ENTRA_EMAIL,
      display_name: 'Operator',
      role: 'admin',
      provider,
      sv: 0,
      uid: local ? 'row-local-1' : 'row-entra-1',
    },
    key,
    expiresAt,
  );
}

describe('POST /api/v1/auth/logout — IdP sign-out URLs (#2621)', () => {
  it('names none without a cookie', async () => {
    const base = await start();
    assert.deepEqual(await logout(base), { ok: true, logout_urls: [] });
  });

  it('names none for a cookie that does not verify', async () => {
    const base = await start();
    assert.deepEqual(await logout(base, 'garbage'), { ok: true, logout_urls: [] });
  });

  it('names none for an expired session, even one from the IdP', async () => {
    const base = await start();
    const expired = await session('entra', Math.floor(Date.now() / 1000) - 60);
    assert.deepEqual(await logout(base, expired), { ok: true, logout_urls: [] });
  });

  it('names none for a password session', async () => {
    const base = await start();
    assert.deepEqual(await logout(base, await session('local')), { ok: true, logout_urls: [] });
  });

  it('names none for a token signed with another key that claims the IdP', async () => {
    const base = await start();
    const forged = await session('entra', undefined, new TextEncoder().encode('F'.repeat(64)));
    assert.deepEqual(await logout(base, forged), { ok: true, logout_urls: [] });
  });

  it('names none when the IdP is no longer an active sign-in method', async () => {
    const base = await start({ providers: [stubLocal()] });
    assert.deepEqual(await logout(base, await session('entra')), { ok: true, logout_urls: [] });
  });

  it('names none when the IdP has no sign-out URL to offer', async () => {
    const base = await start({ providers: [stubLocal(), stubEntra(null)] });
    assert.deepEqual(await logout(base, await session('entra')), { ok: true, logout_urls: [] });
  });

  it("names the IdP's URL for a revoked but signed session from it (this browser used the IdP)", async () => {
    const base = await start({ entraVersion: 1 });
    assert.deepEqual(await logout(base, await session('entra')), {
      ok: true,
      logout_urls: [{ provider: 'entra', url: IDP_LOGOUT }],
    });
  });

  it("names the IdP's URL for a session that came from it", async () => {
    const base = await start();
    assert.deepEqual(await logout(base, await session('entra')), {
      ok: true,
      logout_urls: [{ provider: 'entra', url: IDP_LOGOUT }],
    });
  });
});
