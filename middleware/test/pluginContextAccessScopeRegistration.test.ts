/**
 * ADR 0424 — a registration that names an access scope is refused while the
 * kernel does not enforce scopes.
 *
 * plugin-api 1.124.0 added `RouteRegisterOptions.scope` and
 * `ToolRegistrationOptions.accessScope`. A kernel that took the options and
 * did nothing with them would serve the route, or run the tool, for everyone
 * the auth mode or the agent's grant admits. This suite pins the closed
 * direction: nothing reaches the route registry or the tool registry, and the
 * feature test plugins are told to use (`ctx.accessScopes`) reads absent.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { Router } from 'express';

import type { Plugin } from '../src/api/admin-v1.js';
import type { PluginCatalog, PluginCatalogEntry } from '../src/plugins/manifestLoader.js';
import { ServiceRegistry } from '../src/platform/serviceRegistry.js';
import { createPluginContext } from '../src/platform/pluginContext.js';
import { refuseUnenforcedAccessScope } from '../src/platform/accessScopeRegistration.js';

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
  const routes: string[] = [];
  const tools: string[] = [];
  const ctx = createPluginContext({
    agentId: PLUGIN_ID,
    vault: { get: async () => undefined, listKeys: async () => [] },
    registry: { has: () => true, list: () => [], get: () => undefined },
    catalog: makeCatalog(),
    serviceRegistry: new ServiceRegistry(),
    nativeToolRegistry: {
      register: (name: string) => {
        tools.push(name);
        return () => {};
      },
      registerHandler: (name: string) => {
        tools.push(name);
        return () => {};
      },
    },
    routeRegistry: {
      register: (prefix: string) => {
        routes.push(prefix);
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

describe('ADR 0424 — scope registrations before the kernel enforces scopes', () => {
  it('publishes no ctx.accessScopes, so the feature test reads absent', () => {
    assert.equal(makeCtx().ctx.accessScopes, undefined);
  });

  it("refuses a 'session' route registered with a scope and mounts nothing", () => {
    const { ctx, routes } = makeCtx();
    assert.throws(
      () => ctx.routes.register('/p/acme/admin', Router(), { scope: 'hr.absences' }),
      /does not enforce access scopes yet \(ADR 0424\)/,
    );
    assert.deepEqual(routes, []);
  });

  it("refuses a 'teams-sso' route registered with a scope and mounts nothing", () => {
    const { ctx, routes } = makeCtx();
    assert.throws(
      () => ctx.routes.register(PUBLIC_PREFIX, Router(), { auth: 'teams-sso', scope: 'hr.absences' }),
      /does not enforce access scopes yet/,
    );
    assert.deepEqual(routes, []);
  });

  it('refuses a tool registered with an access scope, by spec and by handler', () => {
    const { ctx, tools } = makeCtx();
    assert.throws(
      () => ctx.tools.register(spec('acme_absences'), async () => 'x', { accessScope: 'hr.absences' }),
      /does not enforce access scopes yet/,
    );
    assert.throws(
      () => ctx.tools.registerHandler('acme_absences', async () => 'x', { accessScope: 'hr.absences' }),
      /does not enforce access scopes yet/,
    );
    assert.deepEqual(tools, []);
  });

  it('refuses any stated value, an empty or malformed one included', () => {
    for (const value of ['', '*', null, 7]) {
      assert.throws(() => refuseUnenforcedAccessScope(PLUGIN_ID, 'route', '/p/acme', value));
      assert.throws(() => refuseUnenforcedAccessScope(PLUGIN_ID, 'tool', 'acme_tool', value));
    }
  });

  it('leaves registrations without the options as they were', () => {
    const { ctx, routes, tools } = makeCtx();
    ctx.routes.register('/p/acme/admin', Router());
    ctx.routes.register(PUBLIC_PREFIX, Router(), { auth: 'teams-sso' });
    ctx.tools.register(spec('acme_open'), async () => 'x', { promptDoc: 'doc' });
    ctx.tools.registerHandler('acme_handler', async () => 'x');
    assert.deepEqual(routes, ['/p/acme/admin', PUBLIC_PREFIX]);
    assert.deepEqual(tools, ['acme_open', 'acme_handler']);
    assert.doesNotThrow(() => refuseUnenforcedAccessScope(PLUGIN_ID, 'route', '/p/acme', undefined));
  });
});
