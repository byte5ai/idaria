/**
 * ADR 0424 §13 — what the UI may show: navigation leaves out entries whose
 * route needs a scope the caller lacks, and `GET /api/v1/auth/me` lists the
 * caller's scopes. Both are convenience; the route check is the boundary.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import cookieParser from 'cookie-parser';
import express from 'express';
import type { ResolvedUiNavEntry } from '@idaria/plugin-api';

import { createUiNavigationRouter } from '../../src/routes/uiNavigation.js';
import { createAuthRouter } from '../../src/routes/auth.js';
import { ProviderRegistry } from '../../src/auth/providerRegistry.js';
import { SESSION_COOKIE } from '../../src/auth/requireAuth.js';
import { signSession, type SessionClaims } from '../../src/auth/sessionJwt.js';
import { createAccessScopeResolver, listHeldScopes } from '../../src/accessScopes/accessScopeResolver.js';
import { InMemoryAccessScopeGrantStore } from '../../src/accessScopes/accessScopeGrantStore.js';
import { sessionCallerPerson } from '../../src/accessScopes/callerIdentity.js';
import { invoke } from '../_helpers/httpInvoke.js';

const entry = (pluginId: string, navId: string): ResolvedUiNavEntry => ({
  pluginId,
  navId,
  href: `/plugin-ui/${pluginId}`,
  order: 1,
  label: navId,
  pluginUi: true,
});

void describe('ADR 0424 — navigation is filtered by the caller’s scopes', () => {
  void it('leaves out an entry the caller may not see, and one whose check throws', async () => {
    const app = express();
    app.use(
      '/api',
      createUiNavigationRouter({
        catalog: { listNav: () => [entry('open', 'a'), entry('hr', 'b'), entry('broken', 'c')] },
        supportedLocales: ['en'],
        defaultLocale: 'en',
        isVisible: async (_req, e) => {
          if (e.pluginId === 'broken') throw new Error('store down');
          return e.pluginId !== 'hr';
        },
      }),
    );
    const res = await invoke(app, 'GET', '/api/v1/ui/navigation');
    assert.deepEqual(
      (JSON.parse(res.text) as { entries: ResolvedUiNavEntry[] }).entries.map((e) => e.pluginId),
      ['open'],
    );
  });
});

void describe('ADR 0424 — /auth/me lists the caller’s scopes', () => {
  const catalog = {
    get: (id: string) =>
      id === '@test/hr'
        ? { plugin: { permissions_summary: { access_scopes: [{ id: 'hr.absences', label: { en: 'A' }, reason: { en: 'r' } }] } } }
        : undefined,
  };

  void it('lists every declared scope of installed plugins with how it is held', async () => {
    const store = new InMemoryAccessScopeGrantStore();
    await store.bind('@test/hr', 'hr.absences', 'user:erika.musterfrau@example.com', 'op');
    const resolver = createAccessScopeResolver({ catalog: () => catalog, store, log: () => undefined });
    const key = new TextEncoder().encode('K'.repeat(64));
    const app = express();
    app.use(cookieParser());
    app.use(
      '/api/v1/auth',
      createAuthRouter({
        whitelist: { isAllowed: () => false },
        registry: new ProviderRegistry(),
        userStore: {} as never,
        signingKey: key,
        publicBaseUrl: 'http://localhost',
        defaultReturnPath: '/',
        setupAllowed: false,
        accessScopesOf: (session: SessionClaims) => listHeldScopes(resolver, ['@test/hr', '@test/other'], sessionCallerPerson(session)),
      } as never),
    );
    const token = await signSession(
      { sub: 'erika.musterfrau@example.com', email: 'erika.musterfrau@example.com', display_name: 'Erika', provider: 'local', role: 'admin' },
      key,
    );
    const res = await invoke(app, 'GET', '/api/v1/auth/me', { headers: { cookie: `${SESSION_COOKIE}=${token}` } });
    assert.equal(res.status, 200, res.text);
    assert.deepEqual((JSON.parse(res.text) as { access_scopes: unknown }).access_scopes, [
      { plugin: '@test/hr', scope: 'hr.absences', via: 'binding' },
    ]);
  });
});
