/**
 * ADR-0423 — a package upload (and a Hub install, the same ingest) whose new
 * version stops declaring a tool `conductor_only` is refused until confirmed;
 * the confirmation records the new declaration, so the activation after the
 * swap starts.
 */

import { strict as assert } from 'node:assert';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import type { DirectMessageGrantStore } from '../src/channels/operatorDirectSend/grantStore.js';
import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import type { PluginCatalog } from '../src/plugins/manifestLoader.js';
import { PackageUploadService } from '../src/plugins/packageUploadService.js';
import type { UploadedPackage, UploadedPackageStore } from '../src/plugins/uploadedPackageStore.js';
import { buildZip } from './_helpers/pluginPackageZip.js';

const ID = '@e2e/direct-messages';

/** Granted channel types per plugin; a removed row is absent. */
describe('ADR-0423 · removes_conductor_only across an ingest', () => {
  let packagesDir: string;
  beforeEach(async () => {
    packagesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'idaria-conductor-only-'));
  });
  afterEach(async () => {
    await fs.rm(packagesDir, { recursive: true, force: true });
  });

  const manifestOf = (version: string, conductorOnly: boolean) =>
    [
      'schema_version: "1"',
      'identity:',
      `  id: "${ID}"`,
      '  name: "Conductor-only fixture"',
      `  version: "${version}"`,
      '  kind: "tool"',
      '  domain: "e2e.co"',
      '  description:',
      '    en: "Fixture."',
      '    de: "Fixture."',
      'compat:',
      '  core: ">=1.66.0 <2.0"',
      'lifecycle:',
      '  entry: "dist/plugin.mjs"',
      'capabilities:',
      '  - id: "expenses_send"',
      '    deterministic_action: true',
      ...(conductorOnly ? ['    conductor_only: true'] : []),
      '',
    ].join('\n');

  async function setup() {
    const seedDir = path.join(packagesDir, ID, '1.0.0');
    await fs.mkdir(seedDir, { recursive: true });
    await fs.writeFile(path.join(seedDir, 'manifest.yaml'), manifestOf('1.0.0', true), 'utf-8');
    const seed = {
      id: ID,
      version: '1.0.0',
      path: seedDir,
      uploaded_at: '2026-12-01T00:00:00.000Z',
      uploaded_by: 'seed@example.test',
      sha256: 'a'.repeat(64),
      peers_missing: [],
      zip_bytes: 1,
      extracted_bytes: 1,
      file_count: 1,
    } as UploadedPackage;
    const packages = new Map<string, UploadedPackage>([[ID, seed]]);
    const store = {
      get: (id: string) => packages.get(id),
      has: (id: string) => packages.has(id),
      list: () => [...packages.values()],
      register: (pkg: UploadedPackage) => {
        packages.set(pkg.id, pkg);
        return Promise.resolve();
      },
    } as unknown as UploadedPackageStore;
    const catalog = {
      get: (id: string) =>
        id === ID
          ? { plugin: { id: ID, version: '1.0.0', kind: 'tool', permissions_summary: {}, conductor_only_tools: ['expenses_send'] } }
          : undefined,
      load: () => Promise.resolve(),
      list: () => [],
      isBundledId: () => false,
    } as unknown as PluginCatalog;
    const registry = new InMemoryInstalledRegistry();
    await registry.register({
      id: ID,
      installed_version: '1.0.0',
      installed_at: '2026-12-01T00:00:00.000Z',
      status: 'active',
      config: {},
      conductor_only_tools: ['expenses_send'],
    });
    const service = new PackageUploadService({
      store,
      catalog,
      packagesDir,
      limits: { maxBytes: 1024 * 1024, maxExtractedBytes: 4 * 1024 * 1024, maxEntries: 50 },
      hostDependencies: {},
      registry,
      agentsHoldingPlugin: () => Promise.resolve(['belegbert']),
      onPackageReady: () => Promise.resolve(),
      log: () => undefined,
    });
    const zip = await buildZip({
      'manifest.yaml': manifestOf('1.1.0', false),
      'dist/plugin.mjs': 'export function activate() {}\n',
    });
    const ingest = (confirm?: boolean) =>
      service.ingest({
        fileBuffer: zip,
        originalFilename: 'conductor-only-1.1.0.zip',
        uploadedBy: 'operator@example.test',
        ...(confirm ? { confirmArchetype: true } : {}),
      }) as Promise<{ ok: boolean; code?: string; message?: string; details?: Record<string, unknown> }>;
    return { ingest, packages, registry };
  }

  it('refuses with the tools and the agents that would gain them; confirming records the new declaration', async () => {
    const h = await setup();
    const refused = await h.ingest();
    assert.equal(refused.code, 'package.archetype_confirmation_required');
    assert.deepEqual(refused.details?.['reasons'], ['removes_conductor_only']);
    assert.deepEqual(refused.details?.['conductor_only_removed'], ['expenses_send']);
    assert.deepEqual(refused.details?.['agents_gaining_tools'], ['belegbert']);
    assert.equal(h.packages.get(ID)?.version, '1.0.0');
    assert.deepEqual(h.registry.get(ID)?.conductor_only_tools, ['expenses_send'], 'a refusal records nothing');

    const done = await h.ingest(true);
    assert.equal(done.ok, true, done.message ?? 'no message');
    assert.deepEqual(h.registry.get(ID)?.conductor_only_tools, [], 'the activation after the swap starts');
  });
});
