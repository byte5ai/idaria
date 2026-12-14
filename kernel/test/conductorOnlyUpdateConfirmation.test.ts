/**
 * ADR-0423 — a version that stops declaring a tool `conductor_only` does not
 * start until an administrator confirmed it, whichever path changed the version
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
import { CHANGE_FAILED_TEXT } from '../src/routes/internalErrorAnswer.js';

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

describe('ADR-0423 · a dropped conductor_only flag waits for the admin', () => {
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
  async function routeHarness(opts: { status?: 'active' | 'inactive'; reactivate?: 'ok' | 'throws' | 'absent' } = {}) {
    const express = (await import('express')).default;
    const { createRuntimeRouter } = await import('../src/routes/runtime.js');
    const registry = new InMemoryInstalledRegistry();
    await registry.register({
      id: PLUGIN,
      installed_version: '2.0.0',
      installed_at: '2026-12-08T00:00:00Z',
      status: opts.status ?? 'active',
      config: {},
      conductor_only_tools: ['expenses_send'],
    });
    if ((opts.status ?? 'active') === 'active') await registry.markActivationBlocked(PLUGIN, 'waiting');
    const plugin = { id: PLUGIN, version: '2.0.0', conductor_only_tools: [] as string[] };
    const reactivated: string[] = [];
    const audits: unknown[] = [];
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
        audit: () => ({ record: async (row: unknown) => void audits.push(row) }) as never,
        ...(opts.reactivate === 'absent'
          ? {}
          : {
              reactivate: async (id: string) => {
                if (opts.reactivate === 'throws') throw new Error('boom');
                reactivated.push(id);
              },
            }),
      } as never),
    );
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (server.address() as import('node:net').AddressInfo).port;
    const url = `http://127.0.0.1:${String(port)}/rt/installed/${encodeURIComponent(PLUGIN)}/confirm-update`;
    const post = (body: unknown) =>
      fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { registry, reactivated, post, close: () => new Promise<void>((r) => server.close(() => r())) };
  }

  it('confirms the version that waits, records, lifts the block, reactivates; 409 afterwards', async () => {
    const h = await routeHarness();
    try {
      const wrong = await h.post({ to_version: '1.9.0' });
      assert.equal(wrong.status, 409);
      assert.equal(((await wrong.json()) as { code: string }).code, 'runtime.version_mismatch');
      assert.deepEqual(h.registry.get(PLUGIN)?.conductor_only_tools, ['expenses_send'], 'nothing confirmed');
      const ok = await h.post({ to_version: '2.0.0' });
      assert.equal(ok.status, 200);
      assert.deepEqual(await ok.json(), { confirmed: true, conductor_only_removed: ['expenses_send'], to_version: '2.0.0', activated: true });
      assert.deepEqual(h.registry.get(PLUGIN)?.conductor_only_tools, []);
      assert.notEqual(h.registry.get(PLUGIN)?.status, 'errored');
      assert.deepEqual(h.reactivated, [PLUGIN]);
      assert.equal((await h.post({ to_version: '2.0.0' })).status, 409);
    } finally {
      await h.close();
    }
  });

  it('an inactive plugin stays inactive; no reactivate → restart pending; a failing reactivate → 502', async () => {
    const inactive = await routeHarness({ status: 'inactive' });
    try {
      const res = await inactive.post({ to_version: '2.0.0' });
      assert.equal(((await res.json()) as { activated: boolean }).activated, false);
      assert.equal(inactive.registry.get(PLUGIN)?.status, 'inactive');
      assert.deepEqual(inactive.reactivated, []);
    } finally {
      await inactive.close();
    }
    const absent = await routeHarness({ reactivate: 'absent' });
    try {
      assert.equal(((await (await absent.post({ to_version: '2.0.0' })).json()) as { restart_pending: boolean }).restart_pending, true);
    } finally {
      await absent.close();
    }
    const throws = await routeHarness({ reactivate: 'throws' });
    try {
      const res = await throws.post({ to_version: '2.0.0' });
      assert.equal(res.status, 502);
      const { code, message } = (await res.json()) as { code: string; message: string };
      assert.deepEqual([code, message], ['runtime.reactivate_failed', CHANGE_FAILED_TEXT]);
    } finally {
      await throws.close();
    }
  });
});

describe('ADR-0423 · the record survives a reload of installed.json', () => {
  it('FileInstalledRegistry persists conductor_only_tools', async () => {
    const { FileInstalledRegistry } = await import('../src/plugins/fileInstalledRegistry.js');
    const dir = await mkdtemp(join(tmpdir(), 'co-registry-'));
    try {
      const file = join(dir, 'installed.json');
      const first = new FileInstalledRegistry(file);
      await first.load();
      await first.register({ id: PLUGIN, installed_version: '1.0.0', installed_at: '2026-12-08T00:00:00Z', status: 'active', config: {} });
      await first.acceptConductorOnlyTools(PLUGIN, ['b', 'a']);
      const second = new FileInstalledRegistry(file);
      await second.load();
      assert.deepEqual(second.get(PLUGIN)?.conductor_only_tools, ['a', 'b']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
