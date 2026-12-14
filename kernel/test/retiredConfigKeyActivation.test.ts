/**
 * ADR 0462 — what a stored retired config key of the agent runtime does at
 * boot, on the real path.
 *
 * The key is not an environment variable, so `loadConfig` does not see it: it
 * sits in the stored configuration of `@idaria/orchestrator` and is read at
 * that plugin's activation. A failed activation does not stop the kernel
 * (ADR 0046). The outcome is therefore explicit and named instead:
 *
 *   - the real `activate()` refuses first, before it builds or publishes
 *     anything, with an error that names the key to set
 *     (`retiredConfigKeyActivate.test.ts`; its own file, because the plugin
 *     source and the built `@idaria/orchestrator` cannot load in one process);
 *   - the tool runtime records the plugin as blocked AT ONCE with the code
 *     `config_key_retired` (not after three boots, during which the entry
 *     would read `active`), and goes on with the other plugins;
 *   - the next boot checks again, so removing the key is all it takes.
 *
 * The retired key is never spelled here; it is read from the one module that
 * spells it.
 */

import { strict as assert } from 'node:assert';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { NativeToolRegistry } from '@idaria/orchestrator';

import { RETIRED_CONFIG_KEYS } from '../packages/harness-agent-runtime/src/retiredConfigKeys.js';
import { ServiceRegistry } from '../src/platform/serviceRegistry.js';
import { UiRouteCatalog } from '../src/platform/uiRouteCatalog.js';
import { activationResultOf } from '../src/plugins/activationFailure.js';
import { retryErroredPlugins } from '../src/plugins/bootstrap.js';
import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import { PluginCatalog } from '../src/plugins/manifestLoader.js';
import { ToolPluginRuntime, type ToolPluginRuntimeDeps } from '../src/plugins/toolPluginRuntime.js';
import { newTestRouteRegistry } from './_helpers/routeRegistry.js';

const [RETIRED_KEY, SUCCESSOR_KEY] = [...RETIRED_CONFIG_KEYS.entries()][0] as [string, string];
const RETIRED_KEYS_MODULE = pathToFileURL(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '../packages/harness-agent-runtime/src/retiredConfigKeys.ts'),
).href;
const STARTED = '__retiredConfigKeyStarted';

function started(): string[] {
  return (globalThis as unknown as Record<string, string[] | undefined>)[STARTED] ?? [];
}

function manifest(id: string): string {
  return `schema_version: "1"

identity:
  id: "${id}"
  name: "Fixture ${id}"
  version: "1.0.0"
  kind: "tool"
  domain: "test.retired-config"
  description: "Fixture."

compat:
  core: ">=2.0 <3.0"

lifecycle:
  entry: "plugin.ts"
`;
}

/** A plugin that guards its activation the way the agent runtime does. */
function guardedEntry(label: string): string {
  return `import { assertNoRetiredConfigKey } from '${RETIRED_KEYS_MODULE}';
export async function activate(ctx: { config: { get(key: string): unknown } }): Promise<{ close(): Promise<void> }> {
  assertNoRetiredConfigKey((key) => ctx.config.get(key));
  ((globalThis as unknown as Record<string, string[]>)['${STARTED}'] ??= []).push('${label}');
  return { close: async (): Promise<void> => {} };
}
`;
}

describe('ADR 0462 — a stored retired config key of the agent runtime', () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'retired-config-key-'));
    (globalThis as unknown as Record<string, string[]>)[STARTED] = [];
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  async function boot(config: Record<string, unknown>, registry = new InMemoryInstalledRegistry()) {
    const packages: Array<{ id: string; path: string }> = [];
    for (const id of ['@test/guarded', '@test/other']) {
      const dir = path.join(root, id.replace(/[@/]/g, '_'));
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'manifest.yaml'), manifest(id));
      await fs.writeFile(path.join(dir, 'plugin.ts'), guardedEntry(id));
      packages.push({ id, path: dir });
      if (!registry.get(id)) {
        await registry.register({
          id,
          installed_version: '1.0.0',
          installed_at: '2026-11-01T00:00:00.000Z',
          status: 'active',
          config: id === '@test/guarded' ? config : {},
        });
      }
    }
    const catalog = new PluginCatalog({
      manifestDir: path.join(root, 'none'),
      extraSources: () => packages.map((p) => ({ packageRoot: p.path })),
    });
    await catalog.load();
    // As the boot does: retry what may be retried, then start the plugins.
    await retryErroredPlugins({ catalog, registry, log: () => undefined });
    const stub = (): (() => void) => (): void => {};
    const runtime = new ToolPluginRuntime({
      catalog,
      registry,
      vault: { get: async (): Promise<undefined> => undefined, listKeys: async (): Promise<string[]> => [] },
      uploadedStore: { get: (id: string) => packages.find((p) => p.id === id), list: () => [...packages] },
      serviceRegistry: new ServiceRegistry(),
      nativeToolRegistry: new NativeToolRegistry(),
      pluginRouteRegistry: newTestRouteRegistry(),
      notificationRouter: { dispatch: (): void => {}, registerChannel: stub },
      uiRouteCatalog: new UiRouteCatalog(),
      jobScheduler: { register: stub, stopForPlugin: (): void => {} },
      log: (): void => {},
    } as unknown as ToolPluginRuntimeDeps);
    await runtime.activateAllInstalled();
    return { registry, runtime };
  }

  it('boot: the plugin is blocked at once with config_key_retired and the message; the boot goes on', async () => {
    const { registry, runtime } = await boot({ [RETIRED_KEY]: 'class:fast' });

    assert.deepEqual(started(), ['@test/other'], 'the other plugin starts, the kernel boots');
    assert.equal(runtime.isActive('@test/guarded'), false);
    const result = activationResultOf(registry.get('@test/guarded'));
    assert.equal(result?.state, 'errored', 'named after the first boot, not after three');
    assert.equal(result?.error_code, 'config_key_retired');
    assert.match(result?.error ?? '', new RegExp(`config key '${RETIRED_KEY}' was renamed to '${SUCCESSOR_KEY}' \\(ADR 0462\\)`));
    assert.equal(activationResultOf(registry.get('@test/other'))?.state, 'active');
  });

  it('the next boot checks again: still blocked while the key is stored, running once it is gone', async () => {
    const { registry } = await boot({ [RETIRED_KEY]: 'class:fast' });

    // Second boot, key still there: blocked again, never silently active.
    (globalThis as unknown as Record<string, string[]>)[STARTED] = [];
    const second = await boot({}, registry);
    assert.equal(second.runtime.isActive('@test/guarded'), false);
    assert.equal(activationResultOf(registry.get('@test/guarded'))?.error_code, 'config_key_retired');

    // The administrator sets the successor and removes the retired key.
    const entry = registry.get('@test/guarded');
    assert.ok(entry);
    await registry.register({ ...entry, config: { [SUCCESSOR_KEY]: 'class:fast' } });
    (globalThis as unknown as Record<string, string[]>)[STARTED] = [];
    const third = await boot({}, registry);
    assert.equal(third.runtime.isActive('@test/guarded'), true);
    assert.ok(started().includes('@test/guarded'));
    const healed = registry.get('@test/guarded');
    assert.equal(healed?.status, 'active');
    assert.equal(healed?.last_activation_error ?? null, null);
  });
});
