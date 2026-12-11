import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import express, { Router } from 'express';
import type { RequestHandler } from 'express';
import { readRouteCaller, requireRouteScope, type RouteCaller } from '@idaria/plugin-api';

import { PluginRouteRegistry } from '../../src/platform/pluginRouteRegistry.js';
import { createRouteAccess } from '../../src/accessScopes/routeAccess.js';
import { createAccessScopeResolver } from '../../src/accessScopes/accessScopeResolver.js';
import { InMemoryAccessScopeGrantStore } from '../../src/accessScopes/accessScopeGrantStore.js';
import type { AccessScopeIdentityDeps } from '../../src/accessScopes/callerIdentity.js';
import type { AdminUse } from '../../src/accessScopes/adminUseRecorder.js';
import { invoke } from '../_helpers/httpInvoke.js';
import { requestIdentity, signIn } from '../_helpers/requestIdentity.js';

/**
 * ADR 0424 §6/§7 — the caller on a plugin route and the scope check, in the
 * registry's real stack: guard → auth → caller + scope → body → router.
 */

const PLUGIN = '@test/hr';
const TENANT = '7a1b2c3d-0000-4000-8000-000000000001';
const ADMIN_OID = 'aaaaaaaa-0000-4000-8000-000000000001';
const MEMBER_OID = 'bbbbbbbb-0000-4000-8000-000000000002';

const catalog = {
  get: (id: string) =>
    id === PLUGIN
      ? {
          plugin: {
            permissions_summary: {
              access_scopes: [
                { id: 'hr.absences', label: { en: 'Absences' }, reason: { en: 'r' } },
                { id: 'hr.birthdays', label: { en: 'Birthdays' }, reason: { en: 'r' } },
              ],
            },
          },
        }
      : undefined,
};

function identity(overrides: Partial<AccessScopeIdentityDeps> = {}): AccessScopeIdentityDeps {
  return {
    entraSignInTenant: () => TENANT,
    findEntraAccount: async (oid) =>
      oid === ADMIN_OID ? { id: 'acc-1', email: 'admin@example.com', status: 'active' } : null,
    isAllowListed: (email) => email === 'admin@example.com',
    directoryHasSource: () => true,
    findDirectoryPerson: async (_tenant, oid) =>
      oid === ADMIN_OID
        ? { mail: 'admin@example.com', upn: 'admin@example.com', status: 'active' }
        : oid === MEMBER_OID
          ? { mail: 'Erika.Musterfrau@Example.com', upn: 'erika@example.com', status: 'active' }
          : null,
    log: () => undefined,
    ...overrides,
  };
}

function setup(opts: { identity?: AccessScopeIdentityDeps; membership?: 'member' | 'unknown' } = {}) {
  const store = new InMemoryAccessScopeGrantStore();
  const adminUses: AdminUse[] = [];
  const resolver = createAccessScopeResolver({
    catalog: () => catalog,
    store,
    membership: () => (_p, key) => (opts.membership ?? (key === 'hr' ? 'member' : 'not_member')),
    adminUse: { record: (use) => adminUses.push(use) },
    log: () => undefined,
  });
  const access = createRouteAccess({ resolver, identity: opts.identity ?? identity(), log: () => undefined });
  // Stand-ins for the kernel gates: they authenticate from a test header.
  const sessionAuth: RequestHandler = (req, res, next) => {
    const email = req.headers['x-test-session'];
    if (typeof email !== 'string') {
      res.status(401).json({ code: 'auth.missing' });
      return;
    }
    signIn(req, { email, uid: 'acc-session' });
    next();
  };
  const teamsAuth: RequestHandler = (req, res, next) => {
    const oid = req.headers['x-test-oid'];
    if (typeof oid !== 'string') {
      res.status(401).json({ code: 'auth.teams_sso_required' });
      return;
    }
    requestIdentity.teamsSsoUser(req, { oid, tenantId: TENANT, appId: 'app', upn: 'token-name@example.com' });
    next();
  };
  const registry = new PluginRouteRegistry({
    sessionAuth: () => sessionAuth,
    teamsSsoAuth: () => teamsAuth,
    routeAccess: () => access,
  });
  const app = express();
  // A forger upstream: tries to state a caller before the plugin stack runs.
  app.use((req, _res, next) => {
    if (req.headers['x-forge'] === '1') {
      Object.assign(req, { idariaCaller: { kind: 'session', administrator: true, scopes: [{ id: 'hr.absences', via: 'binding' }] } });
    }
    next();
  });
  return { store, adminUses, registry, app };
}

function echoCaller(): Router {
  const router = Router();
  router.get('/', (req, res) => {
    res.json({ caller: readRouteCaller(req) ?? null, frozen: Object.isFrozen(readRouteCaller(req) ?? {}) });
  });
  router.get('/guarded', (req, res) => {
    try {
      requireRouteScope(req, 'hr.birthdays');
      res.json({ ok: true });
    } catch {
      res.status(403).json({ code: 'access.scope_required' });
    }
  });
  return router;
}

async function get(app: express.Express, path: string, headers: Record<string, string>) {
  const result = await invoke(app, 'GET', path, { headers });
  return { status: result.status, body: JSON.parse(result.text || 'null') as { caller: RouteCaller | null; code?: string; frozen?: boolean } };
}

void describe('ADR 0424 — the caller on a session route', () => {
  void it('states a frozen caller: the account, an administrator, every declared scope via administrator', async () => {
    const { registry, app } = setup();
    registry.register('/p/hr/admin', echoCaller(), PLUGIN);
    registry.mountAll(app);
    const { status, body } = await get(app, '/p/hr/admin', { 'x-test-session': 'Admin@Example.com', 'x-forge': '1' });
    assert.equal(status, 200);
    assert.deepEqual(body.caller, {
      kind: 'session',
      principal: 'user:admin@example.com',
      administrator: true,
      scopes: [
        { id: 'hr.absences', via: 'administrator' },
        { id: 'hr.birthdays', via: 'administrator' },
      ],
    });
    assert.equal(body.frozen, true);
  });

  void it('reports a binding before administrator status, and records no use for listing', async () => {
    const { registry, app, store, adminUses } = setup();
    await store.bind(PLUGIN, 'hr.absences', 'user:admin@example.com', 'op');
    registry.register('/p/hr/admin', echoCaller(), PLUGIN);
    registry.mountAll(app);
    const { body } = await get(app, '/p/hr/admin', { 'x-test-session': 'admin@example.com' });
    assert.deepEqual(body.caller?.scopes[0], { id: 'hr.absences', via: 'binding' });
    assert.deepEqual(adminUses, []);
  });

  void it('a scoped session route admits every account and records the administrator use', async () => {
    const { registry, app, adminUses } = setup();
    registry.register('/p/hr/abs', echoCaller(), PLUGIN, { scope: 'hr.absences' });
    registry.mountAll(app);
    const { status } = await get(app, '/p/hr/abs', { 'x-test-session': 'admin@example.com' });
    assert.equal(status, 200);
    assert.deepEqual(
      adminUses.map((u) => [u.pluginId, u.scopeId, u.surface, u.account.email]),
      [[PLUGIN, 'hr.absences', 'route', 'admin@example.com']],
    );
  });
});

void describe('ADR 0424 — a teams-sso route with a scope', () => {
  function mount(opts: Parameters<typeof setup>[0] = {}) {
    const h = setup(opts);
    h.registry.register('/p/hr/tab', echoCaller(), PLUGIN, { auth: 'teams-sso', scope: 'hr.absences' });
    // `'teams-sso'` entries are reached through the public-path dispatch only.
    h.app.use((req, res, next) => {
      const dispatch = h.registry.resolvePublicDispatch(PLUGIN, req.path);
      if (dispatch) dispatch.handle(req, res, next);
      else next();
    });
    return h;
  }

  void it('refuses a tenant member who is not bound, with a body that names no scope', async () => {
    const { app } = mount();
    const res = await invoke(app, 'GET', '/p/hr/tab', { headers: { 'x-test-oid': MEMBER_OID } });
    assert.equal(res.status, 403);
    assert.deepEqual(JSON.parse(res.text), { code: 'access.scope_required', message: 'You do not have access to this.' });
    assert.doesNotMatch(res.text, /hr\./);
  });

  void it('admits a member the scope is bound to directly, under the directory mail address', async () => {
    const { app, store } = mount();
    await store.bind(PLUGIN, 'hr.absences', 'user:erika.musterfrau@example.com', 'op');
    const { status, body } = await get(app, '/p/hr/tab', { 'x-test-oid': MEMBER_OID });
    assert.equal(status, 200);
    assert.equal(body.caller?.principal, 'user:erika.musterfrau@example.com');
    assert.equal(body.caller?.administrator, false);
    assert.deepEqual(body.caller?.scopes, [{ id: 'hr.absences', via: 'binding' }]);
  });

  void it('admits a member of a bound group, and refuses while the group cannot be read', async () => {
    const bound = mount();
    await bound.store.bind(PLUGIN, 'hr.absences', 'group:hr', 'op');
    assert.equal((await get(bound.app, '/p/hr/tab', { 'x-test-oid': MEMBER_OID })).status, 200);

    const unknown = mount({ membership: 'unknown' });
    await unknown.store.bind(PLUGIN, 'hr.absences', 'group:hr', 'op');
    assert.equal((await get(unknown.app, '/p/hr/tab', { 'x-test-oid': MEMBER_OID })).status, 403);
  });

  void it('admits an administrator by Entra object id, and records the use', async () => {
    const { app, adminUses } = mount();
    const { status, body } = await get(app, '/p/hr/tab', { 'x-test-oid': ADMIN_OID });
    assert.equal(status, 200);
    assert.equal(body.caller?.administrator, true);
    assert.deepEqual(adminUses.map((u) => [u.account.id, u.surface]), [['acc-1', 'route']]);
  });

  for (const [name, overrides] of [
    ['no Entra sign-in on the instance', { entraSignInTenant: () => undefined }],
    ['another tenant', { entraSignInTenant: () => '7a1b2c3d-0000-4000-8000-0000000000ff' }],
    ['a disabled account', { findEntraAccount: async () => ({ id: 'acc-1', email: 'admin@example.com', status: 'disabled' }) }],
    ['an address off the allow-list', { isAllowListed: () => false }],
    ['a user store that cannot answer', { findEntraAccount: async () => Promise.reject(new Error('db down')) }],
  ] as const) {
    void it(`is not an administrator with ${name}`, async () => {
      const { app } = mount({ identity: identity(overrides as Partial<AccessScopeIdentityDeps>) });
      assert.equal((await get(app, '/p/hr/tab', { 'x-test-oid': ADMIN_OID })).status, 403);
    });
  }

  void it('names nobody the directory lists as deprovisioned, so no binding holds', async () => {
    const { app, store } = mount({
      identity: identity({ findDirectoryPerson: async () => ({ mail: 'erika.musterfrau@example.com', upn: null, status: 'deprovisioned' }) }),
    });
    await store.bind(PLUGIN, 'hr.absences', 'user:erika.musterfrau@example.com', 'op');
    assert.equal((await get(app, '/p/hr/tab', { 'x-test-oid': MEMBER_OID })).status, 403);
  });

  void it('never matches a binding against the token sign-in name: no directory source, no principal', async () => {
    const { app, store } = mount({ identity: identity({ directoryHasSource: () => false }) });
    await store.bind(PLUGIN, 'hr.absences', 'user:token-name@example.com', 'op');
    assert.equal((await get(app, '/p/hr/tab', { 'x-test-oid': MEMBER_OID })).status, 403);
    // An administrator still passes: that rests on the object id alone.
    assert.equal((await get(app, '/p/hr/tab', { 'x-test-oid': ADMIN_OID })).status, 200);
  });
});

void describe('ADR 0424 — registration rules of a scope', () => {
  void it('refuses scope on public and custom routes, and with body raw', () => {
    const { registry } = setup();
    assert.throws(() => registry.register('/p/hr/pub', Router(), PLUGIN, { auth: 'public', scope: 'hr.absences' }), /knows no caller/);
    assert.throws(() => registry.register('/p/hr/hook', Router(), PLUGIN, { auth: 'custom', scope: 'hr.absences' }), /knows no caller/);
    assert.throws(
      () => registry.register('/p/hr/raw', Router(), PLUGIN, { body: 'raw', scope: 'hr.absences' }),
      /read before the scope is checked/,
    );
  });

  void it('an entry registered before the access step is wired refuses (503) until it is, then checks', async () => {
    const wired = setup();
    let ready = false;
    const sessionAuth: RequestHandler = (req, _res, next) => {
      signIn(req, { email: 'admin@example.com', uid: 'acc-session' });
      next();
    };
    const resolvers: { access?: ReturnType<typeof createRouteAccess> } = {};
    const registry = new PluginRouteRegistry({
      sessionAuth: () => sessionAuth,
      routeAccess: () => (ready ? resolvers.access : undefined),
    });
    // Boot order: plugins register first ...
    registry.register('/p/hr/x', echoCaller(), PLUGIN, { scope: 'hr.absences' });
    registry.register('/p/hr/open', echoCaller(), PLUGIN);
    const app = express();
    registry.mountAll(app);
    assert.equal((await get(app, '/p/hr/x', {})).status, 503);
    assert.equal((await get(app, '/p/hr/open', { 'x-forge': '1' })).body.caller, null);
    // ... the kernel wires the step afterwards.
    resolvers.access = createRouteAccess({
      resolver: createAccessScopeResolver({ catalog: () => catalog, store: wired.store, log: () => undefined }),
      identity: identity(),
      log: () => undefined,
    });
    ready = true;
    const { status, body } = await get(app, '/p/hr/x', {});
    assert.equal(status, 200);
    assert.equal(body.caller?.principal, 'user:admin@example.com');
  });

  void it('removes a forged caller on a public route, so requireRouteScope refuses', async () => {
    const { registry, app } = setup();
    registry.register('/p/hr/pub', echoCaller(), PLUGIN, { auth: 'public' });
    app.use((req, res, next) => {
      const dispatch = registry.resolvePublicDispatch(PLUGIN, req.path);
      if (dispatch) dispatch.handle(req, res, next);
      else next();
    });
    const caller = await get(app, '/p/hr/pub', { 'x-forge': '1' });
    assert.equal(caller.body.caller, null);
    assert.equal((await get(app, '/p/hr/pub/guarded', { 'x-forge': '1' })).status, 403);
  });

  void it('refuses a request whose caller slot someone else defined non-configurably', async () => {
    const { registry, app } = setup();
    const forge = express();
    forge.use((req, _res, next) => {
      Object.defineProperty(req, 'idariaCaller', { value: { kind: 'session', administrator: true, scopes: [] }, configurable: false });
      next();
    });
    forge.use(app);
    registry.register('/p/hr/x', echoCaller(), PLUGIN);
    registry.mountAll(app);
    forge.use((_err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(500).json({ code: 'internal' });
    });
    const res = await invoke(forge, 'GET', '/p/hr/x', { headers: { 'x-test-session': 'admin@example.com' } });
    assert.equal(res.status, 500);
  });

  void it('refuses a scoped prefix beneath a broader one mounted earlier without the scope', () => {
    const { registry } = setup();
    registry.register('/p/hr', Router(), PLUGIN, { auth: 'session' });
    assert.throws(() => registry.register('/p/hr/abs', Router(), PLUGIN, { scope: 'hr.absences' }), /mounted earlier without that scope/);
  });

  void it('a request that falls through to a second entry of the plugin gets that entry\'s caller', async () => {
    const { registry, app } = setup();
    registry.register('/p/hr/abs', echoCaller(), PLUGIN, { scope: 'hr.absences' });
    registry.register('/p/hr', Router(), PLUGIN, { auth: 'session' });
    registry.mountAll(app);
    const { status, body } = await get(app, '/p/hr/abs', { 'x-test-session': 'admin@example.com' });
    assert.equal(status, 200);
    assert.equal(body.caller?.principal, 'user:admin@example.com');
  });

  void it('a stated caller cannot be replaced by assignment', async () => {
    const { registry, app } = setup();
    const router = Router();
    router.get('/', (req, res) => {
      let threw = false;
      try {
        (req as unknown as Record<string, unknown>)['idariaCaller'] = { kind: 'session', administrator: true, scopes: [] };
      } catch {
        threw = true;
      }
      res.json({ threw, principal: readRouteCaller(req)?.principal });
    });
    registry.register('/p/hr/x', router, PLUGIN);
    registry.mountAll(app);
    const res = await invoke(app, 'GET', '/p/hr/x', { headers: { 'x-test-session': 'admin@example.com' } });
    assert.deepEqual(JSON.parse(res.text), { threw: true, principal: 'user:admin@example.com' });
  });
});
