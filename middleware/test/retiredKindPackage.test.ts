/**
 * ADR 0458 — an installed package of a kind that is gone, after the kernel
 * update:
 *
 *   - its code is never imported, also when a built-in package has its id;
 *   - the store lists it with `kind_retired` instead of dropping it;
 *   - installing the current version starts the plugin without a restart
 *     and keeps the grants both versions declare.
 */

import { strict as assert } from 'node:assert';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, it } from 'node:test';

import express from 'express';
import yazl from 'yazl';
import { NativeToolRegistry } from '@idaria/orchestrator';

import type { Plugin, PluginKind } from '../src/api/admin-v1.js';
import { legacyServiceGrantsFor } from '../src/platform/pluginServiceGrants.js';
import { ServiceRegistry } from '../src/platform/serviceRegistry.js';
import { UiRouteCatalog } from '../src/platform/uiRouteCatalog.js';
import { activationResultOf } from '../src/plugins/activationFailure.js';
import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import { PluginCatalog } from '../src/plugins/manifestLoader.js';
import { PackageUploadService } from '../src/plugins/packageUploadService.js';
import { blockRetiredAgentPlugins } from '../src/plugins/retiredAgentPlugins.js';
import { ToolPluginRuntime, type ToolPluginRuntimeDeps } from '../src/plugins/toolPluginRuntime.js';
import type { UploadedPackage, UploadedPackageStore } from '../src/plugins/uploadedPackageStore.js';
import { createStoreRouter } from '../src/routes/store.js';
import { newTestRouteRegistry } from './_helpers/routeRegistry.js';

/**
 * The kinds that are gone, each with a kind its current version declares.
 * Named only to prove they are refused: `extension` (ADR 0458) and
 * `system-module`, which became `system-function` (ADR 0459).
 */
const GONE_KINDS: ReadonlyArray<readonly [gone: string, current: PluginKind]> = [
  ['extension', 'model'],
  ['system-module', 'system-function'],
];
const IMPORTED = '__retiredKindPackageImported';

function manifest(input: { id: string; kind: string; version: string; capabilities?: readonly string[] }): string {
  return `schema_version: "1"

identity:
  id: "${input.id}"
  name: "Fixture ${input.id}"
  version: "${input.version}"
  kind: "${input.kind}"
  domain: "test.retired"
  description: "Fixture."

compat:
  core: ">=2.0 <3.0"

lifecycle:
  entry: "plugin.ts"
${
  input.capabilities && input.capabilities.length > 0
    ? `\npermissions:\n  kernel_capabilities:\n${input.capabilities.map((c) => `    - "${c}"`).join('\n')}\n`
    : ''
}`;
}

/** An entry file that records every import of it under `label`. */
function entryFile(label: string): string {
  return `const seen = ((globalThis as unknown as Record<string, string[]>)['${IMPORTED}'] ??= []);
seen.push('${label}');
export async function activate(): Promise<{ close(): Promise<void> }> {
  seen.push('${label}:activate');
  return { close: async (): Promise<void> => {} };
}
`;
}

function imported(): string[] {
  return (globalThis as unknown as Record<string, string[] | undefined>)[IMPORTED] ?? [];
}

async function writePackage(
  dir: string,
  input: { id: string; kind: string; version: string; capabilities?: readonly string[] },
  label: string,
): Promise<string> {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'manifest.yaml'), manifest(input));
  await fs.writeFile(path.join(dir, 'plugin.ts'), entryFile(label));
  return dir;
}

function buildZip(files: Record<string, string>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile();
    const chunks: Buffer[] = [];
    zip.outputStream.on('data', (c: Buffer) => chunks.push(c));
    zip.outputStream.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    zip.outputStream.on('error', reject);
    for (const [name, content] of Object.entries(files)) {
      zip.addBuffer(Buffer.from(content, 'utf-8'), name, { mtime: new Date(0) });
    }
    zip.end();
  });
}

function memoryStore(): UploadedPackageStore & { seed(id: string, version: string, dir: string): Promise<void> } {
  const packages = new Map<string, UploadedPackage>();
  const store = {
    get: (id: string) => packages.get(id),
    has: (id: string) => packages.has(id),
    list: () => [...packages.values()],
    register: async (pkg: UploadedPackage) => void packages.set(pkg.id, pkg),
    remove: async (id: string) => packages.delete(id),
    seed: async (id: string, version: string, dir: string) => {
      packages.set(id, {
        id,
        version,
        path: dir,
        uploaded_at: '2026-11-01T00:00:00.000Z',
        uploaded_by: 'seed@example.com',
        sha256: 'a'.repeat(64),
        peers_missing: [],
        zip_bytes: 1,
        extracted_bytes: 1,
        file_count: 1,
      });
    },
  };
  return store as unknown as UploadedPackageStore & { seed(id: string, version: string, dir: string): Promise<void> };
}

function toolRuntime(input: {
  catalog: PluginCatalog;
  registry: InMemoryInstalledRegistry;
  uploaded: readonly { id: string; path: string }[];
  builtIn?: readonly { id: string; path: string }[];
}): ToolPluginRuntime {
  const storeOf = (packages: readonly { id: string; path: string }[]) => ({
    get: (id: string) => packages.find((p) => p.id === id),
    list: () => [...packages],
  });
  const stub = (): (() => void) => (): void => {};
  return new ToolPluginRuntime({
    catalog: input.catalog,
    registry: input.registry,
    vault: { get: async (): Promise<undefined> => undefined, listKeys: async (): Promise<string[]> => [] },
    uploadedStore: storeOf(input.uploaded),
    ...(input.builtIn ? { builtInStore: storeOf(input.builtIn) } : {}),
    serviceRegistry: new ServiceRegistry(),
    nativeToolRegistry: new NativeToolRegistry(),
    pluginRouteRegistry: newTestRouteRegistry(),
    notificationRouter: { dispatch: (): void => {}, registerChannel: stub },
    uiRouteCatalog: new UiRouteCatalog(),
    jobScheduler: { register: stub, stopForPlugin: (): void => {} },
    log: (): void => {},
  } as unknown as ToolPluginRuntimeDeps);
}

async function installed(registry: InMemoryInstalledRegistry, id: string, version: string): Promise<void> {
  await registry.register({
    id,
    installed_version: version,
    installed_at: '2026-11-01T00:00:00.000Z',
    status: 'active',
    config: { region: 'eu' },
  });
}

// prettier-ignore
for (const [GONE_KIND, CURRENT_KIND] of GONE_KINDS) describe(`ADR 0458, ADR 0459 — an installed package of the retired kind '${GONE_KIND}'`, () => {
  let root: string;
  let warn: typeof console.warn;
  let log: typeof console.log;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'retired-kind-package-'));
    warn = console.warn;
    log = console.log;
    console.warn = (): void => {};
    console.log = (): void => {};
    delete (globalThis as unknown as Record<string, unknown>)[IMPORTED];
  });
  afterEach(async () => {
    console.warn = warn;
    console.log = log;
    delete (globalThis as unknown as Record<string, unknown>)[IMPORTED];
    await fs.rm(root, { recursive: true, force: true });
  });

  describe('never activates', () => {
    it('the tool runtime imports nothing of it, at boot or on a direct activation', async () => {
      const ID = '@test/gone';
      const gone = await writePackage(path.join(root, 'gone'), { id: ID, kind: GONE_KIND, version: '1.0.0' }, 'gone');
      const live = await writePackage(
        path.join(root, 'live'),
        { id: '@test/live', kind: 'tool', version: '1.0.0' },
        'live',
      );
      const catalog = new PluginCatalog({
        manifestDir: path.join(root, 'none'),
        extraSources: () => [{ packageRoot: gone }, { packageRoot: live }],
      });
      await catalog.load();
      const registry = new InMemoryInstalledRegistry();
      await installed(registry, ID, '1.0.0');
      await installed(registry, '@test/live', '1.0.0');
      const runtime = toolRuntime({
        catalog,
        registry,
        uploaded: [
          { id: ID, path: gone },
          { id: '@test/live', path: live },
        ],
      });

      await runtime.activateAllInstalled();
      // The control: the runtime does import and start a package of a live kind.
      assert.deepEqual(imported(), ['live', 'live:activate']);
      assert.equal(runtime.isActive('@test/live'), true);
      assert.equal(runtime.isActive(ID), false);

      await assert.rejects(runtime.activate(ID), /not in plugin catalog/);
      assert.deepEqual(imported(), ['live', 'live:activate'], 'no code of the retired package was imported');
    });

    it('under the id of a built-in package: neither package runs, and the id holds no built-in right', async () => {
      // `@idaria/orchestrator` has a row in the dated legacy service grants.
      const ID = '@idaria/orchestrator';
      const builtIn = await writePackage(
        path.join(root, 'built-in'),
        { id: ID, kind: 'system-function', version: '2.0.0' },
        'built-in',
      );
      const uploaded = await writePackage(
        path.join(root, 'uploaded'),
        { id: ID, kind: GONE_KIND, version: '1.0.0' },
        'uploaded',
      );
      const registry = new InMemoryInstalledRegistry();
      await installed(registry, ID, '1.0.0');

      // Without the uploaded package the built-in one is what the kernel runs.
      const alone = new PluginCatalog({
        manifestDir: path.join(root, 'none'),
        extraSources: () => [{ packageRoot: builtIn, origin: 'bundled' }],
      });
      await alone.load();
      assert.equal(alone.get(ID)?.origin, 'bundled');
      assert.ok(legacyServiceGrantsFor(ID, alone).length > 0, 'the fixture id carries legacy grants when bundled');

      const catalog = new PluginCatalog({
        manifestDir: path.join(root, 'none'),
        extraSources: () => [{ packageRoot: builtIn, origin: 'bundled' }, { packageRoot: uploaded }],
      });
      await catalog.load();

      assert.equal(catalog.get(ID), undefined, 'the built-in entry does not stand in for the rejected package');
      assert.equal(catalog.retiredKindOf(ID)?.kind, GONE_KIND);
      assert.equal(catalog.isBundledId(ID), true);
      assert.deepEqual(legacyServiceGrantsFor(ID, catalog), []);

      const runtime = toolRuntime({
        catalog,
        registry,
        uploaded: [{ id: ID, path: uploaded }],
        builtIn: [{ id: ID, path: builtIn }],
      });
      await runtime.activateAllInstalled();
      await assert.rejects(runtime.activate(ID), /not in plugin catalog/);
      assert.deepEqual(imported(), [], 'no code was imported under the id');
      assert.equal(runtime.isActive(ID), false);

      assert.deepEqual(await blockRetiredAgentPlugins({ registry, catalog, log: () => undefined }), [ID]);
      assert.equal(activationResultOf(registry.get(ID))?.error_code, 'kind_retired');
    });

    it('the order of the sources does not matter', async () => {
      const ID = '@test/both';
      const gone = await writePackage(path.join(root, 'gone'), { id: ID, kind: GONE_KIND, version: '1.0.0' }, 'gone');
      const live = await writePackage(path.join(root, 'live'), { id: ID, kind: 'tool', version: '2.0.0' }, 'live');
      const catalog = new PluginCatalog({
        manifestDir: path.join(root, 'none'),
        extraSources: () => [{ packageRoot: gone }, { packageRoot: live }],
      });
      await catalog.load();
      assert.equal(catalog.get(ID), undefined);
      assert.equal(catalog.retiredKindOf(ID)?.kind, GONE_KIND);
    });
  });

  describe('the store', () => {
    async function serve(
      catalog: PluginCatalog,
      registry: InMemoryInstalledRegistry,
      uploaded: Pick<UploadedPackageStore, 'get'>,
    ): Promise<{ base: string; close(): Promise<void> }> {
      const app = express();
      app.use('/store', createStoreRouter({ catalog, registry, uploadedPackages: uploaded }));
      const server = app.listen(0, '127.0.0.1');
      await new Promise((resolve) => server.once('listening', resolve));
      return {
        base: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/store`,
        close: () =>
          new Promise((resolve) => {
            server.close(() => {
              resolve();
            });
          }),
      };
    }

    it('lists an installed one with kind_retired and answers its page; an uninstalled one is removable', async () => {
      const INSTALLED = '@acme/legacy-installed';
      const LEFT = '@acme/legacy-left';
      const TOOL = '@acme/tool';
      const store = memoryStore();
      for (const [id, kind] of [
        [INSTALLED, GONE_KIND],
        [LEFT, GONE_KIND],
        [TOOL, 'tool'],
      ] as const) {
        const dir = await writePackage(path.join(root, id), { id, kind, version: '1.0.0' }, id);
        await store.seed(id, '1.0.0', dir);
      }
      const catalog = new PluginCatalog({
        manifestDir: path.join(root, 'none'),
        extraSources: () => store.list().map((p) => ({ packageRoot: p.path })),
      });
      await catalog.load();
      const registry = new InMemoryInstalledRegistry();
      await installed(registry, INSTALLED, '1.0.0');
      await installed(registry, TOOL, '1.0.0');
      await blockRetiredAgentPlugins({ registry, catalog, log: () => undefined });

      // Still no catalog entry: nothing but the store reads the record.
      assert.deepEqual(
        catalog.list().map((e) => e.plugin.id),
        [TOOL],
      );

      const http = await serve(catalog, registry, store);
      try {
        const list = (await (await fetch(http.base)).json()) as { items: Plugin[] };
        const byId = new Map(list.items.map((p) => [p.id, p]));
        assert.deepEqual([...byId.keys()].sort(), [INSTALLED, LEFT, TOOL]);

        const shown = byId.get(INSTALLED);
        assert.equal(shown?.install_state, 'installed');
        assert.equal(shown?.retired_kind, GONE_KIND);
        assert.equal(shown?.name, `Fixture ${INSTALLED}`);
        assert.equal(shown?.readiness?.state, 'errored');
        assert.equal(shown?.readiness?.error_code, 'kind_retired');
        assert.match(shown?.readiness?.error_detail ?? '', new RegExp(`update it to a version of kind .*'${CURRENT_KIND}'`));
        assert.notEqual(shown?.kind as string, GONE_KIND, 'the response never carries the kind as `kind`');

        const left = byId.get(LEFT);
        assert.equal(left?.install_state, 'incompatible');
        assert.equal(left?.removable_package, true);
        assert.match((left?.incompatibility_reasons ?? []).join(' '), new RegExp(`kind '${GONE_KIND}' is retired`));

        assert.equal(byId.get(TOOL)?.retired_kind, undefined);

        const page = await fetch(`${http.base}/${encodeURIComponent(INSTALLED)}`);
        assert.equal(page.status, 200);
        const body = (await page.json()) as { plugin: Plugin; install_available: boolean };
        assert.equal(body.plugin.install_state, 'installed');
        assert.equal(body.plugin.retired_kind, GONE_KIND);
        assert.equal(body.plugin.readiness?.error_code, 'kind_retired');
        assert.equal(body.install_available, false);

        const leftPage = await fetch(`${http.base}/${encodeURIComponent(LEFT)}`);
        assert.equal(leftPage.status, 200);
        assert.equal(((await leftPage.json()) as { install_available: boolean }).install_available, false);
      } finally {
        await http.close();
      }
    });
  });

  describe('installing the current version after the kernel update', () => {
    const ID = '@test/llm-legacy';

    async function updated(input: {
      oldCapabilities: readonly string[];
      newCapabilities: readonly string[];
      /** The old package's kind; the kind that is gone unless a test controls with a live one. */
      oldKind?: string;
      /** The registry status before the kernel update. */
      status?: 'active' | 'inactive';
      /** A block of another cause the entry carries before the kernel update. */
      blockedBy?: 'provider_conflict';
    }) {
      const packagesDir = path.join(root, 'packages');
      const store = memoryStore();
      const oldDir = await writePackage(
        path.join(packagesDir, ID, '0.9.0'),
        { id: ID, kind: input.oldKind ?? GONE_KIND, version: '0.9.0', capabilities: input.oldCapabilities },
        'old',
      );
      await store.seed(ID, '0.9.0', oldDir);
      const registry = new InMemoryInstalledRegistry();
      await installed(registry, ID, '0.9.0');
      const before = registry.get(ID);
      if (input.status === 'inactive' && before) await registry.register({ ...before, status: 'inactive' });
      if (input.blockedBy) {
        await registry.markActivationBlocked(ID, { message: 'another provider is active', code: input.blockedBy });
      }
      const catalog = new PluginCatalog({
        manifestDir: path.join(root, 'none'),
        extraSources: () => store.list().map((p) => ({ packageRoot: p.path })),
      });
      await catalog.load();
      const blocked = await blockRetiredAgentPlugins({ registry, catalog, log: () => undefined });
      if (input.status !== 'inactive' && input.oldKind === undefined && input.blockedBy === undefined) {
        assert.equal(activationResultOf(registry.get(ID))?.error_code, 'kind_retired');
      }

      const started: string[] = [];
      const kept: string[][] = [];
      const service = new PackageUploadService({
        store,
        catalog,
        packagesDir,
        limits: { maxBytes: 1024 * 1024, maxExtractedBytes: 4 * 1024 * 1024, maxEntries: 50 },
        hostDependencies: {},
        registry,
        log: () => undefined,
        onPackageReady: async (id: string) => {
          // What the host does: only a plugin the catalog holds is started.
          assert.ok(catalog.get(id), 'the host starts a plugin of the catalog');
          started.push(id);
        },
        kernelCapabilityGrantStore: {
          revokeAllExcept: async (_id: string, keep: readonly string[]) => {
            kept.push([...keep]);
            return [];
          },
        },
      } as unknown as ConstructorParameters<typeof PackageUploadService>[0]);
      const zip = await buildZip({
        'manifest.yaml': manifest({ id: ID, kind: CURRENT_KIND, version: '1.0.0', capabilities: input.newCapabilities }),
        'plugin.ts': entryFile('new'),
      });
      const run = (confirmBlueprint?: boolean) =>
        service.ingest({
          fileBuffer: zip,
          originalFilename: 'current.zip',
          uploadedBy: 'operator@example.com',
          ...(confirmBlueprint === undefined ? {} : { confirmBlueprint }),
        });
      return { registry, catalog, started, kept, run, blocked, store };
    }

    it('starts the plugin without a restart and lifts kind_retired', async () => {
      const h = await updated({ oldCapabilities: [], newCapabilities: [] });
      const result = await h.run();
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.deepEqual(h.started, [ID]);
      assert.equal(h.catalog.get(ID)?.plugin.kind, CURRENT_KIND);
      assert.equal(h.catalog.retiredKindOf(ID), undefined);
      const entry = h.registry.get(ID);
      assert.equal(entry?.status, 'active');
      assert.equal(entry?.installed_version, '1.0.0');
      assert.notEqual(activationResultOf(entry)?.error_code, 'kind_retired');
      assert.equal(entry?.last_activation_error ?? null, null);
      assert.deepEqual(entry?.config, { region: 'eu' }, 'the stored configuration is taken over');
    });

    it('a plugin that was inactive stays inactive and is not started by the update', async () => {
      // The control: the same update over an old package of a live kind.
      const control = await updated({ oldCapabilities: [], newCapabilities: [], oldKind: CURRENT_KIND, status: 'inactive' });
      assert.equal((await control.run()).ok, true);
      assert.deepEqual(control.started, []);
      assert.equal(control.registry.get(ID)?.status, 'inactive');

      const h = await updated({ oldCapabilities: [], newCapabilities: [], status: 'inactive' });
      assert.deepEqual(h.blocked, [], 'the boot does not turn a stood-down plugin into a blocked one');
      assert.equal(h.registry.get(ID)?.status, 'inactive');
      assert.equal(h.registry.get(ID)?.last_activation_error ?? null, null);

      // Still shown as a plugin of the retired kind, not as ready.
      const app = express();
      app.use('/store', createStoreRouter({ catalog: h.catalog, registry: h.registry, uploadedPackages: h.store }));
      const server = app.listen(0, '127.0.0.1');
      await new Promise((resolve) => server.once('listening', resolve));
      try {
        const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/store`;
        const list = (await (await fetch(base)).json()) as { items: Plugin[] };
        const shown = list.items.find((p) => p.id === ID);
        assert.equal(shown?.install_state, 'installed');
        assert.equal(shown?.retired_kind, GONE_KIND);
        assert.equal(shown?.readiness?.state, 'errored');
        assert.equal(shown?.readiness?.error_code, 'kind_retired');
        assert.match(shown?.readiness?.error_detail ?? '', new RegExp(`retired kind '${GONE_KIND}'`));
      } finally {
        await new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        });
      }

      const result = await h.run();
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(h.catalog.get(ID)?.plugin.kind, CURRENT_KIND);
      assert.deepEqual(h.started, [], 'the update starts nothing the administrator stood down');
      const entry = h.registry.get(ID);
      assert.equal(entry?.status, 'inactive');
      assert.equal(entry?.installed_version, '1.0.0');
      assert.deepEqual(entry?.config, { region: 'eu' });
    });

    it('a plugin blocked for another reason keeps that block and is not started by the update', async () => {
      // The control: the same update over an old package of a live kind.
      const control = await updated({
        oldCapabilities: [],
        newCapabilities: [],
        oldKind: CURRENT_KIND,
        blockedBy: 'provider_conflict',
      });
      assert.equal((await control.run()).ok, true);
      assert.deepEqual(control.started, []);
      assert.equal(activationResultOf(control.registry.get(ID))?.error_code, 'provider_conflict');

      const h = await updated({ oldCapabilities: [], newCapabilities: [], blockedBy: 'provider_conflict' });
      assert.deepEqual(h.blocked, [], 'the boot does not write over a block of another cause');
      assert.equal(activationResultOf(h.registry.get(ID))?.error_code, 'provider_conflict');

      const result = await h.run();
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(h.catalog.get(ID)?.plugin.kind, CURRENT_KIND);
      assert.deepEqual(h.started, [], 'the update does not walk around the other block');
      const entry = h.registry.get(ID);
      assert.equal(entry?.status, 'errored');
      assert.equal(entry?.installed_version, '1.0.0');
      assert.equal(activationResultOf(entry)?.error_code, 'provider_conflict');
      assert.equal(activationResultOf(entry)?.error, 'another provider is active');
    });

    it('keeps the kernel-capability grants both versions declare', async () => {
      const h = await updated({
        oldCapabilities: ['kernel:sandbox'],
        newCapabilities: ['kernel:sandbox'],
      });
      const result = await h.run();
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.deepEqual(h.kept, [['kernel:sandbox']]);
    });

    it('asks for confirmation when the current version declares a capability the old one did not', async () => {
      const h = await updated({ oldCapabilities: [], newCapabilities: ['kernel:sandbox'] });
      const refused = await h.run();
      assert.equal(refused.ok, false);
      assert.equal(refused.ok === false ? refused.code : undefined, 'package.blueprint_confirmation_required');
      assert.deepEqual(h.started, []);

      const confirmed = await h.run(true);
      assert.equal(confirmed.ok, true, JSON.stringify(confirmed));
      // Newly declared: asked anew, a leftover row does not answer it.
      assert.deepEqual(h.kept, [[]]);
      assert.deepEqual(h.started, [ID]);
    });
  });
});
