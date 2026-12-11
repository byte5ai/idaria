/**
 * ADR 0424 — the edges the reviews of the kernel part asked to pin: the
 * terminal mapping of an escaped refusal, the admin-use recorder, bindings
 * audit with an unknown prior state, a scope id that is an Object property
 * name, unreadable bindings at a route and in `/auth/me`, and the kernel's
 * own clean-up of bindings.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import express, { Router } from 'express';
import cookieParser from 'cookie-parser';
import { AccessScopeRequiredError, readRouteCaller, type RouteCaller } from '@idaria/plugin-api';

import { createTerminalHandler } from '../../src/http/terminalHandler.js';
import { createAdminUseRecorder } from '../../src/accessScopes/adminUseRecorder.js';
import { InMemoryAccessScopeGrantStore, cleanUpBindings } from '../../src/accessScopes/accessScopeGrantStore.js';
import { createAccessScopeResolver, listHeldScopes } from '../../src/accessScopes/accessScopeResolver.js';
import { createRouteAccess } from '../../src/accessScopes/routeAccess.js';
import { sessionCallerPerson } from '../../src/accessScopes/callerIdentity.js';
import { auditBindingChange, bindingsByScope, diffBindings } from '../../src/routes/runtimeGrantsAccessScopes.js';
import { PluginRouteRegistry } from '../../src/platform/pluginRouteRegistry.js';
import { createAuthRouter } from '../../src/routes/auth.js';
import { ProviderRegistry } from '../../src/auth/providerRegistry.js';
import { SESSION_COOKIE } from '../../src/auth/requireAuth.js';
import { signSession } from '../../src/auth/sessionJwt.js';
import type { AuditEntryInput } from '../../src/auth/adminAuditLog.js';
import { invoke } from '../_helpers/httpInvoke.js';
import { requestIdentity, signIn, signedInRequest } from '../_helpers/requestIdentity.js';

const PLUGIN = '@test/hr';
const catalog = {
  get: (id: string) =>
    id === PLUGIN
      ? { plugin: { permissions_summary: { access_scopes: [{ id: 'hr.absences', label: { en: 'A' }, reason: { en: 'r' } }] } } }
      : undefined,
};

void describe('ADR 0424 — an escaped refusal at the terminal handler', () => {
  void it('answers 403 access.scope_required and names no scope', async () => {
    const app = express();
    app.get('/x', () => {
      throw new AccessScopeRequiredError('hr.absences', 'not_held');
    });
    app.use((err: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) =>
      createTerminalHandler({ warn: () => undefined, error: () => undefined })(err, req, res),
    );
    const res = await invoke(app, 'GET', '/x');
    assert.equal(res.status, 403);
    assert.deepEqual(JSON.parse(res.text), { code: 'access.scope_required', message: 'You do not have access to this.' });
  });
});

void describe('ADR 0424 — the admin-use recorder', () => {
  const use = { account: { id: '5e4d3c2b-1a09-48f7-a6e5-d4c3b2a19087', email: 'a@example.com' }, pluginId: PLUGIN, scopeId: 'hr.absences', surface: 'route' as const };

  void it('writes once per account, scope and UTC day, again on the next day', async () => {
    const rows: AuditEntryInput[] = [];
    let now = new Date('2026-12-08T23:59:00Z');
    const rec = createAdminUseRecorder({ audit: () => ({ record: async (r) => void rows.push(r) }), now: () => now });
    rec.record(use);
    rec.record(use);
    now = new Date('2026-12-09T00:01:00Z');
    rec.record(use);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(rows.map((r) => [r.action, (r.after as { day: string }).day]), [
      ['access_scope.admin_use', '2026-12-08'],
      ['access_scope.admin_use', '2026-12-09'],
    ]);
  });

  void it('tries a failing store a few times a day, not on every use', async () => {
    let attempts = 0;
    const rec = createAdminUseRecorder({
      audit: () => ({ record: async () => { attempts += 1; throw new Error('down'); } }),
      log: () => undefined,
    });
    for (let i = 0; i < 10; i += 1) {
      rec.record(use);
      await new Promise((r) => setImmediate(r));
    }
    assert.equal(attempts, 3);
  });

  void it('writes nothing without a store and does not throw', () => {
    assert.doesNotThrow(() => createAdminUseRecorder({ audit: () => undefined }).record(use));
  });
});

void describe('ADR 0424 — bindings audit and odd scope ids', () => {
  void it('records one row with before "unknown" when the prior state could not be read', async () => {
    const store = new InMemoryAccessScopeGrantStore();
    await store.bind(PLUGIN, 'hr.absences', 'group:hr', 'op');
    await store.bind(PLUGIN, 'hr.absences', 'user:a@example.com', 'op');
    const rows: AuditEntryInput[] = [];
    const req = signedInRequest({ email: 'op@example.com' });
    await auditBindingChange({ accessScopeGrantStore: store, audit: { record: async (r) => void rows.push(r) }, log: () => undefined }, req, PLUGIN, undefined);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.before, 'unknown');
  });

  void it('handles a scope named like an Object property', () => {
    const grouped = bindingsByScope([
      { scopeId: 'constructor', principal: 'group:hr', grantedBy: 'op', grantedAt: new Date() },
      { scopeId: 'constructor', principal: 'group:it', grantedBy: 'op', grantedAt: new Date() },
    ]);
    assert.deepEqual(Object.entries(grouped), [['constructor', ['group:hr', 'group:it']]]);
    assert.deepEqual(diffBindings({}, grouped).added.length, 2);
    assert.deepEqual(diffBindings(grouped, grouped), { added: [], removed: [] });
  });
});

void describe('ADR 0424 — unreadable bindings', () => {
  void it('refuses a non-administrator at a scoped route and keeps the administrator', async () => {
    const store = new InMemoryAccessScopeGrantStore();
    store.failReads = true;
    const resolver = createAccessScopeResolver({ catalog: () => catalog, store, log: () => undefined });
    const access = createRouteAccess({
      resolver,
      identity: { entraSignInTenant: () => undefined, isAllowListed: () => false, log: () => undefined },
      log: () => undefined,
    });
    const registry = new PluginRouteRegistry({
      sessionAuth: () => (req, _res, next) => {
        signIn(req, { email: 'admin@example.com' });
        next();
      },
      teamsSsoAuth: () => (req, _res, next) => {
        requestIdentity.teamsSsoUser(req, { oid: 'o', tenantId: 't', appId: 'a' });
        next();
      },
      routeAccess: () => access,
    });
    const router = Router();
    router.get('/', (req, res) => res.json({ caller: readRouteCaller(req) ?? null }));
    registry.register('/p/hr/s', router, PLUGIN, { scope: 'hr.absences' });
    registry.register('/p/hr/t', router, PLUGIN, { auth: 'teams-sso', scope: 'hr.absences' });
    const app = express();
    registry.mountAll(app);
    app.use((req, res, next) => {
      const d = registry.resolvePublicDispatch(PLUGIN, req.path);
      if (d) d.handle(req, res, next);
      else next();
    });
    const session = await invoke(app, 'GET', '/p/hr/s');
    assert.equal(session.status, 200);
    assert.equal((JSON.parse(session.text) as { caller: RouteCaller }).caller.scopes[0]?.via, 'administrator');
    assert.equal((await invoke(app, 'GET', '/p/hr/t')).status, 403);
  });

  void it('leaves access_scopes out of /auth/me when they cannot be read', async () => {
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
        accessScopesOf: () => Promise.reject(new Error('down')),
      } as never),
    );
    const token = await signSession({ sub: 'a@example.com', email: 'a@example.com', display_name: 'A', provider: 'local', role: 'admin' }, key);
    const original = console.warn;
    console.warn = () => undefined;
    try {
      const res = await invoke(app, 'GET', '/api/v1/auth/me', { headers: { cookie: `${SESSION_COOKIE}=${token}` } });
      assert.equal(res.status, 200);
      assert.equal('access_scopes' in (JSON.parse(res.text) as object), false);
    } finally {
      console.warn = original;
    }
  });

  void it('names nobody and no administrator without a session; a non-uuid uid stays out of the actor', async () => {
    assert.deepEqual(sessionCallerPerson(undefined), { administrator: false });
    assert.deepEqual(sessionCallerPerson({ email: 'A@example.com', uid: 'not-a-uuid' }).account, { email: 'a@example.com' });
    const resolver = createAccessScopeResolver({ catalog: () => catalog, store: new InMemoryAccessScopeGrantStore(), log: () => undefined });
    assert.deepEqual(await listHeldScopes(resolver, [PLUGIN], sessionCallerPerson(undefined)), []);
  });
});

void describe('ADR 0424 — the kernel’s own clean-up of bindings', () => {
  void it('records what an update or uninstall removed with the kernel as actor', async () => {
    const store = new InMemoryAccessScopeGrantStore();
    await store.bind(PLUGIN, 'hr.absences', 'group:hr', 'op');
    await store.bind(PLUGIN, 'hr.birthdays', 'group:hr', 'op');
    const rows: AuditEntryInput[] = [];
    const audit = { record: async (r: AuditEntryInput) => void rows.push(r) };
    assert.equal(await cleanUpBindings(store, PLUGIN, ['hr.absences'], 'update', audit), 1);
    assert.equal(await cleanUpBindings(store, PLUGIN, [], 'uninstall', audit), 1);
    assert.equal(await cleanUpBindings(store, PLUGIN, [], 'install', audit), 0);
    assert.deepEqual(
      rows.map((r) => [r.action, r.actor.email, (r.after as { reason: string }).reason]),
      [
        ['access_scope.revoke', 'system:access-scope', 'update'],
        ['access_scope.revoke', 'system:access-scope', 'uninstall'],
      ],
    );
  });
});
