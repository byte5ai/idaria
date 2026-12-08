/**
 * ADR-0416 — an update that newly declares `permissions.directory` is refused
 * until the operator confirms it (reason `adds_directory`), and the refusal
 * names what the new version declares (`directory_resolve`).
 */
import { strict as assert } from 'node:assert';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import type { PluginCatalog } from '../src/plugins/manifestLoader.js';
import { PackageUploadService } from '../src/plugins/packageUploadService.js';
import type { UploadedPackage, UploadedPackageStore } from '../src/plugins/uploadedPackageStore.js';
import { buildZip } from './_helpers/pluginPackageZip.js';

const ID = '@e2e/directory-resolve';

const manifestOf = (version: string, declares: boolean): string =>
  [
    'schema_version: "1"',
    'identity:',
    `  id: "${ID}"`,
    '  name: "Directory fixture"',
    `  version: "${version}"`,
    '  kind: "integration"',
    '  domain: "e2e.directory"',
    '  description:',
    '    en: "Fixture."',
    '    de: "Fixture."',
    'compat:',
    '  core: ">=1.66.0 <2.0"',
    'lifecycle:',
    '  entry: "dist/plugin.mjs"',
    ...(declares ? ['permissions:', '  directory:', '    resolve:', '      - "email"'] : []),
    '',
  ].join('\n');

describe('ADR-0416 · the ingest of an update that declares permissions.directory', () => {
  let packagesDir: string;
  beforeEach(async () => {
    packagesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'idaria-directory-'));
  });
  afterEach(async () => {
    await fs.rm(packagesDir, { recursive: true, force: true });
  });

  async function setup(installedDeclares: boolean, nextDeclares: boolean) {
    const seedDir = path.join(packagesDir, ID, '1.0.0');
    await fs.mkdir(seedDir, { recursive: true });
    await fs.writeFile(path.join(seedDir, 'manifest.yaml'), manifestOf('1.0.0', installedDeclares), 'utf-8');
    const seed: UploadedPackage = {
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
    };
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
          ? {
              plugin: {
                id: ID,
                version: '1.0.0',
                kind: 'integration',
                permissions_summary: { directory_resolve: installedDeclares ? ['email'] : [] },
              },
            }
          : undefined,
      load: () => Promise.resolve(),
      list: () => [],
      isBundledId: () => false,
    } as unknown as PluginCatalog;
    const registry = new InMemoryInstalledRegistry();
    await registry.register({ id: ID, installed_version: '1.0.0', installed_at: '2026-12-01T00:00:00.000Z', status: 'active', config: {} });
    const service = new PackageUploadService({
      store,
      catalog,
      packagesDir,
      limits: { maxBytes: 1024 * 1024, maxExtractedBytes: 4 * 1024 * 1024, maxEntries: 50 },
      hostDependencies: {},
      registry,
      onPackageReady: () => Promise.resolve(),
      log: () => undefined,
    });
    const zip = await buildZip({
      'manifest.yaml': manifestOf('1.1.0', nextDeclares),
      'dist/plugin.mjs': 'export function activate() {}\n',
    });
    const ingest = (confirm?: boolean) =>
      service.ingest({
        fileBuffer: zip,
        originalFilename: 'directory-1.1.0.zip',
        uploadedBy: 'operator@example.test',
        ...(confirm ? { confirmArchetype: true } : {}),
      }) as Promise<{ ok: boolean; code?: string; message?: string; details?: Record<string, unknown> }>;
    return { ingest, packages };
  }

  it('is refused until confirmed and names the declaration', async () => {
    const h = await setup(false, true);
    const refused = await h.ingest();
    assert.equal(refused.code, 'package.archetype_confirmation_required');
    assert.deepEqual(refused.details?.['reasons'], ['adds_directory']);
    assert.deepEqual(refused.details?.['directory_resolve'], ['email']);
    assert.equal(h.packages.get(ID)?.version, '1.0.0');
    const done = await h.ingest(true);
    assert.equal(done.ok, true, done.message ?? 'no message');
  });

  it('a version that keeps the declaration needs no confirmation', async () => {
    const h = await setup(true, true);
    const done = await h.ingest();
    assert.equal(done.ok, true, done.message ?? 'no message');
  });
});
