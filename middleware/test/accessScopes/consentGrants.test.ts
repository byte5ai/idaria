import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

import express from 'express';
import type { Express, NextFunction, Request, Response } from 'express';

import { createRuntimeRouter } from '../../src/routes/runtime.js';
import { InMemoryInstalledRegistry } from '../../src/plugins/installedRegistry.js';
import type { PluginCatalog, PluginCatalogEntry } from '../../src/plugins/manifestLoader.js';
import { InMemoryAccessScopeGrantStore } from '../../src/accessScopes/accessScopeGrantStore.js';
import { extractPermissions } from '../../src/plugins/manifestLoader.js';
import type { AuditEntryInput } from '../../src/auth/adminAuditLog.js';
import { signIn } from '../_helpers/requestIdentity.js';

/**
 * ADR 0424 §2 — binding a plugin's access scopes on its one consent surface.
 * Consent never exceeds the declaration, `access_scopes` is the complete set,
 * who bound it comes from the session, and every change is one audit row.
 */

type FetchResponse = Awaited<ReturnType<typeof fetch>>;

const PLUGIN = '@test/scoped';
const OPERATOR = 'operator@example.com';
const OPERATOR_UID = '5e4d3c2b-1a09-48f7-a6e5-d4c3b2a19087';

const DECLARED = extractPermissions(
  {
    access_scopes: [
      { id: 'hr.absences', label: { en: 'Absences', de: 'Abwesenheiten' }, reason: 'Shows who is absent.' },
      { id: 'hr.birthdays', label: 'Birthdays', reason: 'Shows birthdays.' },
    ],
  },
  PLUGIN,
);

interface Harness {
  readonly url: string;
  readonly store: InMemoryAccessScopeGrantStore;
  readonly auditRows: AuditEntryInput[];
  readonly reactivations: string[];
  close(): Promise<void>;
}

async function makeHarness(opts: { store?: InMemoryAccessScopeGrantStore | null } = {}): Promise<Harness> {
  const entry = {
    plugin: { id: PLUGIN, name: 'Scoped', version: '0.1.0', optional_requires: [], depends_on: [], permissions_summary: DECLARED },
    manifest: {},
    source_path: '<test>',
    source_kind: 'manifest-v1',
    origin: 'installed',
  } as unknown as PluginCatalogEntry;
  const catalog = {
    get: (id: string) => (id === PLUGIN ? entry : undefined),
    list: () => [entry],
  } as unknown as PluginCatalog;
  const registry = new InMemoryInstalledRegistry();
  await registry.register({ id: PLUGIN, installed_version: '0.1.0', installed_at: new Date().toISOString(), status: 'active', config: {} } as never);
  const store = opts.store === null ? undefined : (opts.store ?? new InMemoryAccessScopeGrantStore());
  const auditRows: AuditEntryInput[] = [];
  const reactivations: string[] = [];
  const app: Express = express();
  app.use(express.json());
  app.use((req: Request, _res: Response, next: NextFunction) => {
    signIn(req, { email: OPERATOR, uid: OPERATOR_UID });
    next();
  });
  const stub = { names: () => [], counts: () => ({}) };
  app.use(
    '/api/v1/admin/runtime',
    createRuntimeRouter({
      installedRegistry: registry,
      verifyConnection: async () => undefined,
      serviceRegistry: stub as never,
      turnHookRegistry: stub as never,
      backgroundJobRegistry: stub as never,
      chatAgentWrapRegistry: { labels: () => [], count: () => 0 } as never,
      promptContributionRegistry: { labels: () => [], count: () => 0 } as never,
      catalog,
      ...(store ? { accessScopeGrantStore: store } : {}),
      reactivate: async (id) => {
        reactivations.push(id);
      },
      audit: {
        record: (row: AuditEntryInput) => {
          auditRows.push(row);
          return Promise.resolve();
        },
      },
    }),
  );
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}/api/v1/admin/runtime/installed/${encodeURIComponent(PLUGIN)}/grants`,
    store: store ?? new InMemoryAccessScopeGrantStore(),
    auditRows,
    reactivations,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function put(h: Harness, body: unknown): Promise<FetchResponse> {
  return fetch(h.url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

interface ViewBody {
  declared: { access_scopes: Array<{ id: string; label: Record<string, string> }> };
  granted: { access_scopes: Array<{ scope: string; principals: string[] }> };
  orphaned_access_scopes: Array<{ scope: string; principals: string[] }>;
  access_scopes_unreadable?: boolean;
  access_scopes_unavailable?: boolean;
  revision: string | null;
}

void describe('ADR 0424 — access scopes on the consent surface', () => {
  void it('lists the declaration with every declared scope, bound or not', async () => {
    const h = await makeHarness();
    try {
      const body = (await (await fetch(h.url)).json()) as ViewBody;
      assert.deepEqual(body.declared.access_scopes.map((s) => s.id), ['hr.absences', 'hr.birthdays']);
      assert.deepEqual(body.declared.access_scopes[0]?.label, { en: 'Absences', de: 'Abwesenheiten' });
      assert.deepEqual(body.granted.access_scopes, [
        { scope: 'hr.absences', principals: [] },
        { scope: 'hr.birthdays', principals: [] },
      ]);
      assert.deepEqual(body.orphaned_access_scopes, []);
    } finally {
      await h.close();
    }
  });

  void it('binds people and groups, canonical, with the session as granted_by and one audit row each', async () => {
    const h = await makeHarness();
    try {
      const res = await put(h, { access_scopes: { 'hr.absences': [' user:Erika.Musterfrau@Example.com ', 'group:HR'] } });
      assert.equal(res.status, 200);
      const body = (await res.json()) as ViewBody;
      assert.deepEqual(body.granted.access_scopes[0], {
        scope: 'hr.absences',
        principals: ['group:HR', 'user:erika.musterfrau@example.com'],
      });
      const rows = await h.store.listForPlugin(PLUGIN);
      assert.ok(rows.every((row) => row.grantedBy === OPERATOR));
      assert.deepEqual(
        h.auditRows.map((r) => [r.action, r.target, r.after]),
        [
          ['access_scope.grant', `plugin:${PLUGIN}`, { plugin: PLUGIN, scope: 'hr.absences', principal: 'group:HR' }],
          ['access_scope.grant', `plugin:${PLUGIN}`, { plugin: PLUGIN, scope: 'hr.absences', principal: 'user:erika.musterfrau@example.com' }],
        ],
      );
      assert.equal(h.auditRows[0]?.actor.email, OPERATOR);
      assert.deepEqual(h.reactivations, [], 'a change of bindings alone does not re-activate the plugin');
    } finally {
      await h.close();
    }
  });

  void it('treats access_scopes as the complete set: an omitted scope loses its bindings', async () => {
    const h = await makeHarness();
    try {
      await h.store.bind(PLUGIN, 'hr.absences', 'user:a@example.com', 'x');
      await h.store.bind(PLUGIN, 'hr.birthdays', 'user:b@example.com', 'x');
      const res = await put(h, { access_scopes: { 'hr.birthdays': ['user:b@example.com'] } });
      assert.equal(res.status, 200);
      const rows = await h.store.listForPlugin(PLUGIN);
      assert.deepEqual(rows.map((r) => [r.scopeId, r.principal]), [['hr.birthdays', 'user:b@example.com']]);
      assert.deepEqual(h.auditRows.map((r) => [r.action, r.before]), [
        ['access_scope.revoke', { plugin: PLUGIN, scope: 'hr.absences', principal: 'user:a@example.com' }],
      ]);
    } finally {
      await h.close();
    }
  });

  void it('refuses a scope the manifest does not declare, and writes nothing', async () => {
    const h = await makeHarness();
    try {
      const res = await put(h, { access_scopes: { 'hr.salaries': ['user:a@example.com'] } });
      assert.equal(res.status, 400);
      assert.equal(((await res.json()) as { code: string }).code, 'runtime.access_scope_not_declared');
      assert.equal((await h.store.listForPlugin(PLUGIN)).length, 0);
    } finally {
      await h.close();
    }
  });

  void it('refuses an API key, an agent-like id and a malformed principal', async () => {
    const h = await makeHarness();
    try {
      for (const principal of ['user:custom:key:7c1f', 'agent:assistent', 'erika@example.com', 42]) {
        const res = await put(h, { access_scopes: { 'hr.absences': [principal] } });
        assert.equal(res.status, 400, JSON.stringify(principal));
        assert.equal(((await res.json()) as { code: string }).code, 'runtime.invalid_access_scope_principal');
      }
    } finally {
      await h.close();
    }
  });

  void it('shows bindings of a scope no longer declared as orphaned, and saving drops them', async () => {
    const h = await makeHarness();
    try {
      await h.store.bind(PLUGIN, 'hr.salaries', 'user:a@example.com', 'x');
      const view = (await (await fetch(h.url)).json()) as ViewBody;
      assert.deepEqual(view.orphaned_access_scopes, [{ scope: 'hr.salaries', principals: ['user:a@example.com'] }]);
      assert.ok(view.granted.access_scopes.every((s) => s.principals.length === 0));
      const res = await put(h, { access_scopes: {} });
      assert.equal(res.status, 200);
      assert.equal((await h.store.listForPlugin(PLUGIN)).length, 0);
    } finally {
      await h.close();
    }
  });

  void it('is revision-checked: a save on a stale view is refused', async () => {
    const h = await makeHarness();
    try {
      const view = (await (await fetch(h.url)).json()) as ViewBody;
      assert.ok(view.revision);
      await h.store.bind(PLUGIN, 'hr.absences', 'user:someone@example.com', 'other tab');
      const res = await put(h, { access_scopes: { 'hr.absences': [] }, expected_revision: view.revision });
      assert.equal(res.status, 409);
      assert.equal(((await res.json()) as { code: string }).code, 'runtime.grants_revision_conflict');
      assert.equal((await h.store.listForPlugin(PLUGIN)).length, 1, 'the binding made elsewhere stays');
    } finally {
      await h.close();
    }
  });

  void it('says when the bindings cannot be read, instead of showing them as unbound', async () => {
    const store = new InMemoryAccessScopeGrantStore();
    store.failReads = true;
    const h = await makeHarness({ store });
    try {
      const view = (await (await fetch(h.url)).json()) as ViewBody;
      assert.equal(view.access_scopes_unreadable, true);
      assert.equal(view.revision, null);
    } finally {
      await h.close();
    }
  });

  void it('says the bindings are unavailable without a database, and answers 503', async () => {
    const withoutDatabase = Object.assign(new InMemoryAccessScopeGrantStore(), { hasDatabase: () => false });
    for (const store of [null, withoutDatabase]) {
      const h = await makeHarness({ store });
      try {
        const view = (await (await fetch(h.url)).json()) as ViewBody;
        assert.equal(view.access_scopes_unavailable, true, 'the panel locks editing');
        assert.equal(view.access_scopes_unreadable, undefined);
        assert.ok(view.granted.access_scopes.every((entry) => entry.principals.length === 0), 'nothing is bound');
        const res = await put(h, { access_scopes: { 'hr.absences': ['group:hr'] } });
        assert.equal(res.status, 503);
        assert.equal(((await res.json()) as { code: string }).code, 'runtime.access_scopes_unavailable');
      } finally {
        await h.close();
      }
    }
    const h = await makeHarness();
    try {
      assert.equal(((await (await fetch(h.url)).json()) as ViewBody).access_scopes_unavailable, undefined);
    } finally {
      await h.close();
    }
  });
});

void describe('ADR 0424 — the manifest declaration', () => {
  void it('reads access_scopes and drops an invalid entry with a warning', () => {
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (line: string) => warnings.push(line);
    try {
      const summary = extractPermissions(
        { access_scopes: [{ id: 'Bad Id', label: 'x', reason: 'y' }, { id: 'ok', label: 'x', reason: 'y' }] },
        '@test/declared',
      );
      assert.deepEqual(summary.access_scopes?.map((s) => s.id), ['ok']);
      assert.ok(warnings.some((w) => w.includes('access_scopes') && w.includes('invalid id')));
    } finally {
      console.warn = original;
    }
  });
});
