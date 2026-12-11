/**
 * ADR 0457 — the manifest kind `archetype` is gone; the kind is `blueprint`.
 *
 * The cut was hard: the kernel does not read the former kind as its
 * successor. A package that still declares it is refused BY NAME at every
 * door, with the kind to declare instead:
 *
 *   upload   `422 package.retired_kind`
 *   install  `422 install.retired_kind`
 *   load     no catalog entry; the log names the kind
 *   boot     an installed plugin is recorded `errored` with `kind_retired`
 *            and keeps its configuration for the corrected version
 *
 * The former kind is spelled here only to prove it is refused. The former
 * block `archetype:` and the former blueprint id are covered by
 * `retiredManifestNames.test.ts`.
 */

import { strict as assert } from 'node:assert';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import yazl from 'yazl';

import { PLUGIN_KINDS } from '../src/api/admin-v1.js';
import { activationResultOf, classifyActivationError } from '../src/plugins/activationFailure.js';
import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import { InstallError, InstallService } from '../src/plugins/installService.js';
import { PluginCatalog } from '../src/plugins/manifestLoader.js';
import { PackageUploadService } from '../src/plugins/packageUploadService.js';
import { pluginRuntimeOf } from '../src/plugins/pluginRuntimeOf.js';
import { blockRetiredAgentPlugins, noRuntimeError } from '../src/plugins/retiredAgentPlugins.js';
import { retiredManifestKind } from '../src/plugins/retiredPluginKinds.js';
import type { UploadedPackage, UploadedPackageStore } from '../src/plugins/uploadedPackageStore.js';

const ID = '@test/former-kind';
const FORMER_KIND = 'archetype';
const ENTRY = 'export async function activate() { return { close: async () => {} }; }\n';

/** The manifest of a blueprint plugin as it was written before the cut. */
function manifest(kind: string, block: string): string {
  return `schema_version: "1"

identity:
  id: "${ID}"
  name: "Former kind"
  version: "1.0.0"
  kind: "${kind}"
  description: "Fixture."

compat:
  core: ">=2.0 <3.0"

lifecycle:
  entry: "dist/plugin.js"

${block}:
  id: "coach"
  omits: [memory]
`;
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

function memoryStore(): UploadedPackageStore {
  const packages = new Map<string, UploadedPackage>();
  return {
    get: (id: string) => packages.get(id),
    has: (id: string) => packages.has(id),
    list: () => [...packages.values()],
    register: async (pkg: UploadedPackage) => void packages.set(pkg.id, pkg),
    remove: async (id: string) => packages.delete(id),
  } as unknown as UploadedPackageStore;
}

describe('ADR 0457 — a package of the former kind `archetype`', () => {
  let root: string;
  let warn: typeof console.warn;
  let warnings: string[];

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'former-blueprint-kind-'));
    warn = console.warn;
    warnings = [];
    console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '));
  });
  afterEach(async () => {
    console.warn = warn;
    await fs.rm(root, { recursive: true, force: true });
  });

  async function catalogOver(manifestText: string): Promise<PluginCatalog> {
    const dir = path.join(root, 'pkg');
    await fs.mkdir(path.join(dir, 'dist'), { recursive: true });
    await fs.writeFile(path.join(dir, 'manifest.yaml'), manifestText);
    await fs.writeFile(path.join(dir, 'dist', 'plugin.js'), ENTRY);
    const catalog = new PluginCatalog({
      manifestDir: path.join(root, 'none'),
      extraSources: () => [{ packageRoot: dir }],
    });
    await catalog.load();
    return catalog;
  }

  it('the kind is in no list of kinds, only in the table of retired ones, with its successor', () => {
    assert.ok(!(PLUGIN_KINDS as readonly string[]).includes(FORMER_KIND));
    assert.ok((PLUGIN_KINDS as readonly string[]).includes('blueprint'));
    assert.deepEqual(retiredManifestKind(FORMER_KIND)?.successors, ['blueprint']);
  });

  it('the control: the same package under kind and block `blueprint` loads', async () => {
    const catalog = await catalogOver(manifest('blueprint', 'blueprint'));
    assert.equal(catalog.get(ID)?.plugin.kind, 'blueprint', warnings.join('\n'));
    assert.equal(catalog.get(ID)?.plugin.blueprint?.id, 'coach');
    assert.equal(catalog.retiredKindOf(ID), undefined);
  });

  it('upload: refused with package.retired_kind and the kind to declare', async () => {
    const service = new PackageUploadService({
      store: memoryStore(),
      catalog: new PluginCatalog({ manifestDir: path.join(root, 'none') }),
      packagesDir: path.join(root, 'packages'),
      limits: { maxBytes: 1024 * 1024, maxExtractedBytes: 4 * 1024 * 1024, maxEntries: 50 },
      hostDependencies: {},
      registry: new InMemoryInstalledRegistry(),
      log: () => undefined,
    });
    const result = (await service.ingest({
      fileBuffer: await buildZip({ 'manifest.yaml': manifest(FORMER_KIND, FORMER_KIND), 'dist/plugin.js': ENTRY }),
      originalFilename: 'former-kind.zip',
      uploadedBy: 'admin@example.com',
    })) as { ok: boolean; code?: string; message?: string; params?: unknown };

    assert.equal(result.ok, false);
    assert.equal(result.code, 'package.retired_kind', 'the named code, not package.manifest_invalid');
    assert.deepEqual(result.params, { pluginId: ID, kind: FORMER_KIND });
    assert.match(result.message ?? '', /kind 'archetype' is retired.*declare 'blueprint' instead \(ADR 0457\)/);
  });

  it('load: no catalog entry, never read as a blueprint plugin; the log names the kind', async () => {
    const catalog = await catalogOver(manifest(FORMER_KIND, FORMER_KIND));
    assert.equal(catalog.get(ID), undefined);
    const retired = catalog.retiredKindOf(ID);
    assert.equal(retired?.kind, FORMER_KIND);
    assert.deepEqual(retired?.successors, ['blueprint']);
    assert.equal(pluginRuntimeOf(catalog.get(ID)?.plugin.kind), 'none');
    assert.ok(warnings.some((w) => w.includes("retired kind 'archetype'") && w.includes(ID)), warnings.join('\n'));
  });

  it('install: refused with install.retired_kind, not as an unknown plugin', async () => {
    const catalog = await catalogOver(manifest(FORMER_KIND, FORMER_KIND));
    const service = new InstallService({ catalog, registry: new InMemoryInstalledRegistry(), vault: {} as never });
    for (const attempt of [() => service.assertInstallable(ID), () => service.create(ID)]) {
      assert.throws(attempt, (err: unknown) => {
        assert.ok(err instanceof InstallError);
        assert.equal(err.code, 'install.retired_kind');
        assert.equal(err.status, 422);
        assert.deepEqual(err.details, { kind: FORMER_KIND });
        assert.match(err.message, /install a version that declares 'blueprint'/);
        return true;
      });
    }
  });

  it('boot: an installed one is recorded errored with kind_retired and keeps its configuration', async () => {
    const catalog = await catalogOver(manifest(FORMER_KIND, FORMER_KIND));
    const registry = new InMemoryInstalledRegistry();
    await registry.register({
      id: ID,
      installed_version: '1.0.0',
      installed_at: '2026-11-01T00:00:00.000Z',
      status: 'active',
      config: { region: 'eu' },
    });
    const blocked = await blockRetiredAgentPlugins({ registry, catalog, log: () => undefined });

    assert.deepEqual(blocked, [ID]);
    const result = activationResultOf(registry.get(ID));
    assert.equal(result?.state, 'errored');
    assert.equal(result?.error_code, 'kind_retired');
    assert.match(result?.error ?? '', /retired kind 'archetype'.*update it to a version of kind 'blueprint', or uninstall it/);
    assert.deepEqual(registry.get(ID)?.config, { region: 'eu' });

    const reactivation = noRuntimeError(ID, catalog.get(ID)?.plugin.kind ?? catalog.retiredKindOf(ID)?.kind);
    assert.equal(classifyActivationError(reactivation), 'kind_retired');
  });
});
