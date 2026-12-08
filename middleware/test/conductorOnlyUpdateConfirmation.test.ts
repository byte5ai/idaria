/**
 * ADR-0423 — a version that stops declaring a tool `conductor_only` does not
 * start until an operator confirmed it, whichever path changed the version
 * (here: a bundled reconcile or an inactive plugin, which ask no one).
 */

import { strict as assert } from 'node:assert';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, type TestContext } from 'node:test';

import { NativeToolRegistry } from '@idaria/orchestrator';

import { ServiceRegistry } from '../src/platform/serviceRegistry.js';
import { UiRouteCatalog } from '../src/platform/uiRouteCatalog.js';
import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import {
  adaptManifestV1,
  type PluginCatalog,
  type PluginCatalogEntry,
} from '../src/plugins/manifestLoader.js';
import {
  ToolPluginRuntime,
  type ToolPluginRuntimeDeps,
} from '../src/plugins/toolPluginRuntime.js';
import { newTestRouteRegistry } from './_helpers/routeRegistry.js';

const PLUGIN = '@acme/integration-expenses';
const RAN_FLAG = '__conductorOnlyConfirmRan';

async function harness(t: TestContext, declared: string[], accepted: string[] | undefined) {
  const root = await mkdtemp(join(tmpdir(), 'conductor-only-confirm-'));
  const flags = globalThis as unknown as Record<string, number>;
  flags[RAN_FLAG] = 0;
  t.after(async () => {
    delete flags[RAN_FLAG];
    await rm(root, { recursive: true, force: true });
  });
  const packagePath = join(root, 'plugin');
  await mkdir(packagePath);
  const manifest = {
    schema_version: '1',
    identity: { id: PLUGIN, name: PLUGIN, version: '1.0.0', kind: 'integration', domain: 'test.reference' },
    lifecycle: { entry: 'plugin.ts' },
    capabilities: [
      ...declared.map((id) => ({ id, deterministic_action: true, conductor_only: true })),
      { id: 'expenses_send', deterministic_action: true },
    ],
  };
  const plugin = adaptManifestV1(manifest);
  assert.ok(plugin);
  await writeFile(
    join(packagePath, 'plugin.ts'),
    `export async function activate(): Promise<{ close(): Promise<void> }> {
       (globalThis as unknown as Record<string, number>)['${RAN_FLAG}'] += 1;
       return { close: async (): Promise<void> => {} };
     }
    `,
    'utf8',
  );
  const registry = new InMemoryInstalledRegistry();
  await registry.register({
    id: PLUGIN,
    installed_version: '1.0.0',
    installed_at: '2026-11-01T00:00:00Z',
    status: 'active',
    config: {},
    ...(accepted !== undefined ? { conductor_only_tools: accepted } : {}),
  });
  const entry = { plugin, manifest, source_path: packagePath, source_kind: 'manifest-v1', origin: 'installed' } as unknown as PluginCatalogEntry;
  const stub = (): (() => void) => (): void => {};
  const deps = {
    catalog: { get: (id: string) => (id === PLUGIN ? entry : undefined), list: () => [entry] } as unknown as PluginCatalog,
    registry,
    vault: { get: async (): Promise<undefined> => undefined, listKeys: async (): Promise<string[]> => [] },
    uploadedStore: {
      get: (id: string) => (id === PLUGIN ? { id, path: packagePath } : undefined),
      list: () => [{ id: PLUGIN, path: packagePath }],
    },
    serviceRegistry: new ServiceRegistry(),
    nativeToolRegistry: new NativeToolRegistry(),
    pluginRouteRegistry: newTestRouteRegistry(),
    notificationRouter: { dispatch: (): void => {}, registerChannel: stub },
    uiRouteCatalog: new UiRouteCatalog(),
    jobScheduler: { register: stub, stopForPlugin: (): void => {} },
    log: (): void => {},
  } as unknown as ToolPluginRuntimeDeps;
  return { runtime: new ToolPluginRuntime(deps), registry, ran: () => flags[RAN_FLAG] ?? 0 };
}

describe('ADR-0423 · a dropped conductor_only flag waits for the operator', () => {
  it('is not activated, blocked with update_confirmation_required, and the plugin code never runs', async (t) => {
    const h = await harness(t, [], ['expenses_send']);
    await h.runtime.activateAllInstalled();
    assert.equal(h.ran(), 0);
    assert.equal(h.runtime.isActive(PLUGIN), false);
    const entry = h.registry.get(PLUGIN);
    assert.equal(entry?.status, 'errored');
    assert.equal(entry?.last_activation_error_code, 'update_confirmation_required');
    assert.match(entry?.last_activation_error ?? '', /expenses_send/);
  });

  it('starts once the declaration is accepted, and records what runs', async (t) => {
    const h = await harness(t, [], ['expenses_send']);
    await h.registry.acceptConductorOnlyTools(PLUGIN, []);
    await h.registry.clearActivationError(PLUGIN);
    await h.runtime.activate(PLUGIN);
    assert.equal(h.ran(), 1);
    assert.deepEqual(h.registry.get(PLUGIN)?.conductor_only_tools, []);
  });

  it('adding the flag, keeping it, or no record yet: starts and records the declaration', async (t) => {
    for (const [declared, accepted] of [
      [['expenses_read'], []],
      [['expenses_read'], ['expenses_read']],
      [['expenses_read'], undefined],
    ] as const) {
      const h = await harness(t, [...declared], accepted === undefined ? undefined : [...accepted]);
      await h.runtime.activate(PLUGIN);
      assert.deepEqual(h.registry.get(PLUGIN)?.conductor_only_tools, ['expenses_read']);
    }
  });
});

describe('ADR-0423 · POST /installed/:id/confirm-update', () => {
  it('records the declaration, clears the block and reactivates; 409 when nothing waits', async () => {
    const express = (await import('express')).default;
    const { createRuntimeRouter } = await import('../src/routes/runtime.js');
    const registry = new InMemoryInstalledRegistry();
    await registry.register({
      id: PLUGIN,
      installed_version: '2.0.0',
      installed_at: '2026-12-08T00:00:00Z',
      status: 'active',
      config: {},
      conductor_only_tools: ['expenses_send'],
    });
    await registry.markActivationBlocked(PLUGIN, 'waiting');
    const plugin = { id: PLUGIN, version: '2.0.0', conductor_only_tools: [] as string[] };
    const reactivated: string[] = [];
    const stubReg = { names: () => [], counts: () => ({ before_turn: 0, after_tool_call: 0, after_turn: 0 }) };
    const app = express();
    app.use(express.json());
    app.use(
      '/rt',
      createRuntimeRouter({
        installedRegistry: registry,
        serviceRegistry: stubReg as never,
        turnHookRegistry: stubReg as never,
        backgroundJobRegistry: stubReg as never,
        chatAgentWrapRegistry: { labels: () => [], count: () => 0 } as never,
        promptContributionRegistry: { labels: () => [], count: () => 0 } as never,
        catalog: { get: (id: string) => (id === PLUGIN ? { plugin } : undefined) } as never,
        reactivate: async (id: string) => {
          reactivated.push(id);
        },
      } as never),
    );
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const port = (server.address() as import('node:net').AddressInfo).port;
      const url = `http://127.0.0.1:${String(port)}/rt/installed/${encodeURIComponent(PLUGIN)}/confirm-update`;
      const first = await fetch(url, { method: 'POST' });
      assert.equal(first.status, 200);
      assert.deepEqual(await first.json(), { confirmed: true, conductor_only_removed: ['expenses_send'], to_version: '2.0.0' });
      assert.deepEqual(registry.get(PLUGIN)?.conductor_only_tools, []);
      assert.notEqual(registry.get(PLUGIN)?.status, 'errored');
      assert.deepEqual(reactivated, [PLUGIN]);
      const again = await fetch(url, { method: 'POST' });
      assert.equal(again.status, 409);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
