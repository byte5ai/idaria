/**
 * ADR 0424 — a registration that names an access scope must name one the
 * installed manifest declares; the route registry then checks it per request
 * (`test/accessScopes/routeAccess.test.ts`).
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { Router } from 'express';

import type { Plugin } from '../src/api/admin-v1.js';
import type { PluginCatalog, PluginCatalogEntry } from '../src/plugins/manifestLoader.js';
import { ServiceRegistry } from '../src/platform/serviceRegistry.js';
import { createPluginContext } from '../src/platform/pluginContext.js';
import { declaredRegistrationScope } from '../src/platform/accessScopeRegistration.js';
import { installAccessScopeAnswers } from '../src/accessScopes/facade.js';
import { createAccessScopeResolver } from '../src/accessScopes/accessScopeResolver.js';
import { InMemoryAccessScopeGrantStore } from '../src/accessScopes/accessScopeGrantStore.js';

type CtxOpts = Parameters<typeof createPluginContext>[0];

const PLUGIN_ID = 'acme';
const PUBLIC_PREFIX = '/p/acme/teams';

function makeCatalog(): PluginCatalog {
  const plugin = {
    id: PLUGIN_ID,
    kind: 'integration',
    name: PLUGIN_ID,
    version: '0.1.0',
    domain: 'test',
    setup_fields: [],
    permissions_summary: {
      memory_reads: [],
      memory_writes: [],
      graph_reads: [],
      graph_writes: [],
      network_outbound: [],
      public_paths: [PUBLIC_PREFIX],
      access_scopes: [{ id: 'hr.absences', label: { en: 'Absences' }, reason: { en: 'r' } }],
    },
    depends_on: [],
    provides: [],
    requires: [],
  } as unknown as Plugin;
  const entry = {
    plugin,
    manifest: {},
    source_path: `/abs/${PLUGIN_ID}/manifest.yaml`,
    source_kind: 'manifest-v1',
    origin: 'installed',
  } as unknown as PluginCatalogEntry;
  return {
    list: () => [entry],
    get: (q: string) => (q === PLUGIN_ID ? entry : undefined),
  } as unknown as PluginCatalog;
}

function makeCtx() {
  const routes: Array<string | [string, unknown]> = [];
  const tools: Array<string | [string, unknown]> = [];
  const ctx = createPluginContext({
    agentId: PLUGIN_ID,
    vault: { get: async () => undefined, listKeys: async () => [] },
    registry: { has: () => true, list: () => [], get: () => undefined },
    catalog: makeCatalog(),
    serviceRegistry: new ServiceRegistry(),
    nativeToolRegistry: {
      register: (name: string, options?: { accessScope?: string }) => {
        tools.push(options?.accessScope !== undefined ? [name, options.accessScope] : name);
        return () => {};
      },
      registerHandler: (name: string, options?: { accessScope?: string }) => {
        tools.push(options?.accessScope !== undefined ? [name, options.accessScope] : name);
        return () => {};
      },
    },
    routeRegistry: {
      register: (prefix: string, _router: unknown, _source: string, options?: { scope?: string }) => {
        routes.push(options?.scope !== undefined ? [prefix, options.scope] : prefix);
        return () => undefined;
      },
      list: () => [],
      disposeBySource: () => 0,
    },
    jobScheduler: { register: () => () => {}, stopForPlugin: () => {} },
    logger: () => {},
  } as unknown as CtxOpts);
  return { ctx, routes, tools };
}

const spec = (name: string) => ({
  name,
  description: 'test tool',
  input_schema: { type: 'object' as const, properties: {} },
});

describe('ADR 0424 — scope registrations', () => {
  it('publishes ctx.accessScopes only on a kernel that installed its answers, for a declaring plugin', () => {
    assert.equal(makeCtx().ctx.accessScopes, undefined);
    installAccessScopeAnswers(
      createAccessScopeResolver({ catalog: () => makeCatalog(), store: new InMemoryAccessScopeGrantStore(), log: () => undefined }),
    );
    try {
      assert.deepEqual(Object.keys(makeCtx().ctx.accessScopes ?? {}).sort(), ['routeCallerHolds', 'turnAudienceHolds']);
    } finally {
      installAccessScopeAnswers(undefined);
    }
  });

  it('hands a declared route scope to the route registry, which checks it per request', () => {
    const { ctx, routes } = makeCtx();
    ctx.routes.register('/p/acme/admin', Router(), { scope: 'hr.absences' });
    ctx.routes.register(PUBLIC_PREFIX, Router(), { auth: 'teams-sso', scope: 'hr.absences' });
    assert.deepEqual(routes, [
      ['/p/acme/admin', 'hr.absences'],
      [PUBLIC_PREFIX, 'hr.absences'],
    ]);
  });

  it('refuses a route scope the manifest does not declare, or a malformed one, and mounts nothing', () => {
    const { ctx, routes } = makeCtx();
    for (const scope of ['hr.salaries', '', '*', 7]) {
      assert.throws(
        () => ctx.routes.register('/p/acme/admin', Router(), { scope: scope as string }),
        /does not declare in permissions.access_scopes \(ADR 0424\)/,
      );
    }
    assert.deepEqual(routes, []);
  });

  it('hands a declared tool scope to the registry, by spec and by handler', () => {
    const { ctx, tools } = makeCtx();
    ctx.tools.register(spec('acme_absences'), async () => 'x', { accessScope: 'hr.absences' });
    ctx.tools.registerHandler('acme_raw', async () => 'x', { accessScope: 'hr.absences' });
    assert.deepEqual(tools, [
      ['acme_absences', 'hr.absences'],
      ['acme_raw', 'hr.absences'],
    ]);
  });

  it('refuses a tool scope the manifest does not declare, an empty or malformed one included', () => {
    const { ctx, tools } = makeCtx();
    for (const value of ['hr.salaries', '', '*', 7]) {
      assert.throws(() => ctx.tools.register(spec('acme_x'), async () => 'x', { accessScope: value as string }), /does not declare/);
      assert.throws(() => declaredRegistrationScope(PLUGIN_ID, 'tool', 'acme_tool', value, ['hr.absences']));
    }
    assert.deepEqual(tools, []);
  });

  it('leaves registrations without the options as they were', () => {
    const { ctx, routes, tools } = makeCtx();
    ctx.routes.register('/p/acme/admin', Router());
    ctx.routes.register(PUBLIC_PREFIX, Router(), { auth: 'teams-sso' });
    ctx.tools.register(spec('acme_open'), async () => 'x', { promptDoc: 'doc' });
    ctx.tools.registerHandler('acme_handler', async () => 'x');
    assert.deepEqual(routes, ['/p/acme/admin', PUBLIC_PREFIX]);
    assert.deepEqual(tools, ['acme_open', 'acme_handler']);
    assert.equal(declaredRegistrationScope(PLUGIN_ID, 'route', '/p/acme', undefined, []), undefined);
  });
});
