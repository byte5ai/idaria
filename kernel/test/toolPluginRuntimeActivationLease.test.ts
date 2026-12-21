/**
 * #2733 / ADR 0448 — the tool runtime's side of the revocable activation.
 *
 * Two activations of the same id do not run in parallel (the second joins
 * the first); a call through the context of a timed-out activation registers
 * nothing while the retry keeps what it registered; a hot swap during a
 * running activation waits for it; a notification handler goes with the
 * plugin.
 *
 * Real on-disk package, real `NativeToolRegistry`, `ServiceRegistry` and
 * `NotificationRouter`: the defects are in what the kernel keeps between
 * calls. The plugin hands its context to a hook the test sets.
 */

import { strict as assert } from 'node:assert';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, type TestContext } from 'node:test';

import { NativeToolRegistry } from '@idaria/orchestrator';
import type { PluginContext } from '@idaria/plugin-api';

import { classifyActivationError } from '../src/plugins/activationFailure.js';
import { NotificationRouter } from '../src/platform/notificationRouter.js';
import { ServiceRegistry } from '../src/platform/serviceRegistry.js';
import { UiRouteCatalog } from '../src/platform/uiRouteCatalog.js';
import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import { InstallService } from '../src/plugins/installService.js';
import { JobScheduler } from '../src/plugins/jobScheduler.js';
import { adaptManifestV1, type PluginCatalog, type PluginCatalogEntry } from '../src/plugins/manifestLoader.js';
import { ToolPluginRuntime, type ToolPluginRuntimeDeps } from '../src/plugins/toolPluginRuntime.js';
import type { SecretVault } from '../src/secrets/vault.js';
import { newTestRouteRegistry } from './_helpers/routeRegistry.js';

const PLUGIN = '@test/tool-lease';
const HOOK = '__toolLeaseHook';
const TIMEOUT_MS = 30;
/** For the cases that are not about the time bound: no timeout under load. */
const RELAXED_TIMEOUT_MS = 5_000;

interface TestHandle {
  close: () => Promise<void>;
}
type Hook = (ctx: PluginContext) => Promise<TestHandle>;

interface Harness {
  runtime: ToolPluginRuntime;
  registry: InMemoryInstalledRegistry;
  catalog: PluginCatalog;
  tools: NativeToolRegistry;
  services: ServiceRegistry;
  notifications: NotificationRouter;
  logs: string[];
}

async function makeHarness(
  t: TestContext,
  hook: Hook,
  timeoutMs = RELAXED_TIMEOUT_MS,
  overrides: Partial<ToolPluginRuntimeDeps> = {},
): Promise<Harness> {
  const root = await mkdtemp(join(tmpdir(), 'tool-lease-'));
  const globals = globalThis as unknown as Record<string, Hook | undefined>;
  globals[HOOK] = hook;
  t.after(async () => {
    delete globals[HOOK];
    await rm(root, { recursive: true, force: true });
  });
  const packagePath = join(root, 'plugin');
  await mkdir(packagePath);
  const manifest = {
    schema_version: '1',
    identity: { id: PLUGIN, name: PLUGIN, version: '1.0.0', kind: 'tool', domain: 'test.lease' },
    lifecycle: { entry: 'plugin.ts' },
  };
  const plugin = adaptManifestV1(manifest);
  assert.ok(plugin, 'fixture manifest must adapt');
  await writeFile(
    join(packagePath, 'plugin.ts'),
    `export async function activate(ctx: unknown): Promise<unknown> {
       return (globalThis as unknown as Record<string, (c: unknown) => Promise<unknown>>)['${HOOK}'](ctx);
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
  });
  const entry = {
    plugin,
    manifest,
    source_path: packagePath,
    source_kind: 'manifest-v1',
    origin: 'installed',
  } as unknown as PluginCatalogEntry;
  const tools = new NativeToolRegistry();
  const services = new ServiceRegistry();
  const notifications = new NotificationRouter();
  const logs: string[] = [];
  const stub = (): (() => void) => (): void => {};
  const catalog = {
    get: (id: string) => (id === PLUGIN ? entry : undefined),
    list: () => [entry],
  } as unknown as PluginCatalog;
  const deps = {
    catalog,
    registry,
    vault: {
      get: async (): Promise<undefined> => undefined,
      listKeys: async (): Promise<string[]> => [],
    },
    uploadedStore: {
      get: (id: string) => (id === PLUGIN ? { id, path: packagePath } : undefined),
      list: () => [{ id: PLUGIN, path: packagePath }],
    },
    serviceRegistry: services,
    nativeToolRegistry: tools,
    pluginRouteRegistry: newTestRouteRegistry(),
    notificationRouter: notifications,
    uiRouteCatalog: new UiRouteCatalog(),
    jobScheduler: { register: stub, stopForPlugin: (): void => {} },
    activateTimeoutMs: timeoutMs,
    log: (m: string): void => {
      logs.push(m);
    },
    ...overrides,
  } as unknown as ToolPluginRuntimeDeps;
  return { runtime: new ToolPluginRuntime(deps), registry, catalog, tools, services, notifications, logs };
}

function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
}

function registerTool(ctx: PluginContext, name: string): () => void {
  return ctx.tools.register(
    { name, description: 'probe', input_schema: { type: 'object', properties: {} } },
    async () => 'ok',
  );
}

function outcome(call: () => unknown): string {
  try {
    call();
    return 'registered';
  } catch (err) {
    return err instanceof Error ? err.name : String(err);
  }
}

describe('ToolPluginRuntime — revocable activation (ADR 0448, #2733)', () => {
  it('two activations of the same id run once; the second joins the first', async (t) => {
    let calls = 0;
    const h = await makeHarness(t, async (ctx) => {
      calls += 1;
      registerTool(ctx, 'lease_probe_tool');
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { close: async () => undefined };
    });

    await Promise.all([h.runtime.activate(PLUGIN), h.runtime.activate(PLUGIN)]);

    assert.equal(calls, 1, 'activate() ran once, no "duplicate native-tool name"');
    assert.equal(h.runtime.isActive(PLUGIN), true);
    assert.equal(h.tools.has('lease_probe_tool'), true);
  });

  it('a timed-out activation registers nothing later; the retry keeps its tool and service', async (t) => {
    const late = gate();
    const lateDone = gate();
    let attempt = 0;
    let firstClosed = 0;
    const lateOutcomes: Record<string, string> = {};
    const h = await makeHarness(t, async (ctx) => {
      attempt += 1;
      registerTool(ctx, 'lease_probe_tool');
      ctx.services.provide('toolLeaseProbe', { attempt });
      if (attempt === 1) {
        await late.wait;
        lateOutcomes['tools.register'] = outcome(() => registerTool(ctx, 'lease_late_tool'));
        lateOutcomes['services.provide'] = outcome(() => ctx.services.provide('toolLeaseLate', {}));
        lateOutcomes['jobs.register'] = outcome(() =>
          ctx.jobs.register({ name: 'late', schedule: { intervalMs: 60_000 } } as never, async () => undefined),
        );
        lateDone.open();
        return {
          close: async () => {
            firstClosed += 1;
          },
        };
      }
      return { close: async () => undefined };
    }, TIMEOUT_MS);

    await assert.rejects(h.runtime.activate(PLUGIN), (err: Error) => {
      assert.match(err.message, /timed out/);
      assert.equal(classifyActivationError(err), 'activation_timed_out');
      return true;
    });
    assert.equal(h.tools.has('lease_probe_tool'), false, 'rolled back');

    await h.runtime.activate(PLUGIN);
    late.open();
    await lateDone.wait;
    await settle();

    assert.deepEqual(lateOutcomes, {
      'tools.register': 'ActivationRevokedError',
      'services.provide': 'ActivationRevokedError',
      'jobs.register': 'ActivationRevokedError',
    });
    assert.equal(h.tools.has('lease_late_tool'), false);
    assert.equal(h.services.has('toolLeaseLate'), false);
    assert.equal(h.tools.get('lease_probe_tool')?.agentId, PLUGIN, 'the retry keeps its tool');
    assert.deepEqual(h.services.get<{ attempt: number }>('toolLeaseProbe'), { attempt: 2 });
    assert.equal(firstClosed, 0, 'the late handle stays open while the retry is active');
    assert.ok(h.logs.some((l) => l.includes('left open because a newer activation holds the plugin')));
  });

  it('a hot swap during a running activation waits for it and leaves the new instance active', async (t) => {
    const running = gate();
    let attempt = 0;
    const closed: number[] = [];
    const h = await makeHarness(t, async (ctx) => {
      attempt += 1;
      const mine = attempt;
      ctx.services.provide('toolLeaseProbe', { attempt: mine });
      if (mine === 1) await running.wait;
      return {
        close: async () => {
          closed.push(mine);
        },
      };
    });

    const first = h.runtime.activate(PLUGIN);
    const swap = (async () => {
      await h.runtime.deactivate(PLUGIN);
      await h.runtime.activate(PLUGIN);
    })();
    await settle();
    running.open();
    await Promise.all([first, swap]);

    assert.deepEqual(closed, [1]);
    assert.equal(h.runtime.isActive(PLUGIN), true);
    assert.deepEqual(h.services.get<{ attempt: number }>('toolLeaseProbe'), { attempt: 2 });
  });

  // Before, an activate() during a running deactivate() read "already active"
  // (the entry stays until close() returned) and the plugin ended up down.
  it('an activation during a running deactivation waits for it and comes up', async (t) => {
    const closing = gate();
    let attempt = 0;
    const h = await makeHarness(t, async (ctx) => {
      attempt += 1;
      const mine = attempt;
      registerTool(ctx, 'lease_probe_tool');
      return {
        close: async () => {
          if (mine === 1) await closing.wait;
        },
      };
    });
    await h.runtime.activate(PLUGIN);

    const deactivation = h.runtime.deactivate(PLUGIN);
    const reactivation = h.runtime.activate(PLUGIN);
    await settle();
    closing.open();
    const [deactivated] = await Promise.all([deactivation, reactivation]);

    assert.equal(deactivated, true);
    assert.equal(attempt, 2, 'the plugin was activated again');
    assert.equal(h.runtime.isActive(PLUGIN), true);
    assert.equal(h.tools.get('lease_probe_tool')?.agentId, PLUGIN, 'its tool stands');
  });

  it('a late dispose of a timed-out activation leaves what the retry registered', async (t) => {
    const late = gate();
    const lateDone = gate();
    const jobs = new JobScheduler({ log: () => undefined });
    t.after(() => jobs.stopForPlugin(PLUGIN));
    const handler = async (): Promise<void> => undefined;
    const service = { shared: true };
    let attempt = 0;
    const h = await makeHarness(
      t,
      async (ctx) => {
        attempt += 1;
        const mine = attempt;
        // Same names, and the same handler and service object, as the retry.
        const disposers = [
          registerTool(ctx, 'lease_probe_tool'),
          ctx.tools.registerHandler('lease_probe_handler', async () => 'ok'),
          ctx.jobs.register({ name: 'lease-job', schedule: { intervalMs: 3_600_000 } } as never, handler),
          ctx.services.provide('toolLeaseProbe', service),
          ctx.notifications.registerChannel('lease-chat', handler),
        ];
        if (mine === 1) {
          await late.wait;
          for (const dispose of disposers) dispose();
          lateDone.open();
          throw new Error('late failure');
        }
        return {
          close: async () => {
            for (const dispose of disposers) dispose();
          },
        };
      },
      TIMEOUT_MS,
      { jobScheduler: jobs },
    );

    await assert.rejects(h.runtime.activate(PLUGIN), /timed out/);
    await h.runtime.activate(PLUGIN);
    late.open();
    await lateDone.wait;
    await settle();

    assert.equal(h.tools.has('lease_probe_tool'), true);
    assert.equal(h.tools.has('lease_probe_handler'), true);
    assert.deepEqual(jobs.list().map((j) => j.name), ['lease-job']);
    assert.equal(h.services.has('toolLeaseProbe'), true);
    assert.deepEqual(h.notifications.list(), ['lease-chat']);

    await h.runtime.deactivate(PLUGIN);
    assert.equal(h.tools.has('lease_probe_tool'), false);
    assert.deepEqual(jobs.list(), []);
  });

  it('a hanging close() or database release does not wedge the id', async (t) => {
    const never = (): Promise<void> => new Promise<void>(() => undefined);
    let attempt = 0;
    const h = await makeHarness(
      t,
      async () => {
        attempt += 1;
        return { close: never };
      },
      RELAXED_TIMEOUT_MS,
      { closeTimeoutMs: TIMEOUT_MS, blueprintDatabase: { release: never } as never },
    );
    await h.runtime.activate(PLUGIN);

    await Promise.all([h.runtime.deactivate(PLUGIN), h.runtime.activate(PLUGIN)]);

    assert.equal(attempt, 2);
    assert.equal(h.runtime.isActive(PLUGIN), true);
    assert.ok(h.logs.some((l) => l.includes('close FAILED') && l.includes('timed out')));
    assert.ok(h.logs.some((l) => l.includes('releasing the database') && l.includes('timed out')));
  });

  // The administrator saves a setting (restart) and uninstalls while the old
  // instance still closes, wired as in index.ts: real install service.
  for (const overtakenAt of ['while the old instance closes', 'between its two steps'] as const) {
    it(`a restart overtaken by an uninstall ${overtakenAt} leaves the plugin down`, async (t) => {
      const closing = gate();
      const between = gate();
      const purging = gate();
      let attempt = 0;
      let installs = 0;
      const ref: { service?: InstallService } = {};
      const h = await makeHarness(
        t,
        async (ctx) => {
          attempt += 1;
          registerTool(ctx, 'lease_probe_tool');
          return { close: () => closing.wait };
        },
        RELAXED_TIMEOUT_MS,
        { mayActivate: (id) => ref.service!.mayActivate(id) },
      );
      const service = new InstallService({
        catalog: h.catalog,
        registry: h.registry,
        vault: { purge: () => purging.wait } as unknown as SecretVault,
        onInstalled: async (id) => {
          installs += 1;
          await h.runtime.activate(id);
        },
        onUninstall: async (id, reason) => {
          await h.runtime.deactivate(id);
          if (reason === 'reactivate' && overtakenAt === 'between its two steps') await between.wait;
        },
      });
      ref.service = service;
      await h.runtime.activate(PLUGIN);

      const restart = service.reactivate(PLUGIN);
      await settle();
      if (overtakenAt === 'between its two steps') {
        closing.open();
        await settle();
      }
      const uninstall = service.uninstall(PLUGIN);
      await settle();
      closing.open();
      between.open();
      await settle();
      await assert.rejects(h.runtime.activate(PLUGIN), { code: 'activation_not_allowed' }, 'refused while the uninstall runs');
      purging.open();
      const [status] = await Promise.all([restart, uninstall]);

      assert.equal(status, undefined, 'the restart reports: not installed');
      assert.equal(installs, 0, 'the install hook did not run again');
      assert.equal(attempt, 1);
      assert.equal(h.runtime.isActive(PLUGIN), false);
      assert.equal(h.tools.has('lease_probe_tool'), false);
      assert.equal(h.registry.has(PLUGIN), false);
      await assert.rejects(h.runtime.activate(PLUGIN), { code: 'activation_not_allowed' }, 'refused once it is gone');
    });
  }

  it('a failed uninstall lifts the refusal again', async (t) => {
    const ref: { service?: InstallService } = {};
    const h = await makeHarness(
      t,
      async () => ({ close: async () => undefined }),
      RELAXED_TIMEOUT_MS,
      { mayActivate: (id) => ref.service!.mayActivate(id) },
    );
    ref.service = new InstallService({
      catalog: h.catalog,
      registry: h.registry,
      vault: { purge: async () => undefined } as unknown as SecretVault,
      onUninstall: async (id) => {
        await h.runtime.deactivate(id);
      },
    });
    await h.runtime.activate(PLUGIN);
    t.mock.method(h.registry, 'remove', async () => {
      throw new Error('sentinel: registry write failed');
    });

    await assert.rejects(ref.service.uninstall(PLUGIN), { code: 'install.registry_write_failed' });
    await h.runtime.activate(PLUGIN);
    assert.equal(h.runtime.isActive(PLUGIN), true);
  });

  it('a notification handler goes with a failed activation and with a deactivation', async (t) => {
    let fail = true;
    const h = await makeHarness(t, async (ctx) => {
      ctx.notifications.registerChannel('lease-chat', async () => undefined);
      if (fail) throw new Error('sentinel: after the handler');
      return { close: async () => undefined };
    });

    await assert.rejects(h.runtime.activate(PLUGIN), /sentinel: after the handler/);
    assert.deepEqual(h.notifications.list(), []);

    fail = false;
    await h.runtime.activate(PLUGIN);
    assert.deepEqual(h.notifications.list(), ['lease-chat']);
    await h.runtime.deactivate(PLUGIN);
    assert.deepEqual(h.notifications.list(), [], 'released by plugin id although close() forgot it');
  });
});
