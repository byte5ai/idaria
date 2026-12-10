/**
 * ADR-0420 — the direct-message grant across a package ingest: an update that
 * newly declares `direct_messages` (or a channel for it) is refused until
 * confirmed and names the new channels; the grant narrows to what both
 * versions declare, ends with the declaration, and a failed clean-up fails
 * the ingest.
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
function memoryGrants(initial: readonly string[] | undefined) {
  let channels: string[] | undefined = initial ? [...initial] : undefined;
  const store: DirectMessageGrantStore = {
    get: () => Promise.resolve(undefined),
    put: () => Promise.resolve(),
    revoke: () => {
      const had = channels !== undefined;
      channels = undefined;
      return Promise.resolve(had);
    },
    narrowChannels: (_id, keep) => {
      const before = channels ?? [];
      channels = channels?.filter((type) => keep.includes(type));
      return Promise.resolve(before.filter((type) => !keep.includes(type)).sort());
    },
  };
  return { store, channels: () => channels };
}

describe('ADR-0420 · the direct-message grant across an ingest', () => {
  let packagesDir: string;
  beforeEach(async () => {
    packagesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'idaria-direct-messages-'));
  });
  afterEach(async () => {
    await fs.rm(packagesDir, { recursive: true, force: true });
  });

  const manifestOf = (version: string, channels: readonly string[]) =>
    [
      'schema_version: "1"',
      'identity:',
      `  id: "${ID}"`,
      '  name: "Direct messages fixture"',
      `  version: "${version}"`,
      '  kind: "tool"',
      '  domain: "e2e.dm"',
      '  description:',
      '    en: "Fixture."',
      '    de: "Fixture."',
      'compat:',
      '  core: ">=1.66.0 <2.0"',
      'lifecycle:',
      '  entry: "dist/plugin.mjs"',
      ...(channels.length > 0
        ? [
            'permissions:',
            '  direct_messages:',
            '    reason: "Belege nachfordern"',
            '    channels:',
            ...channels.map((c) => `      - "${c}"`),
          ]
        : []),
      '',
    ].join('\n');

  async function setup(opts: {
    installedChannels: string[];
    nextChannels: string[];
    granted: string[] | undefined;
    installed?: boolean;
    brokenStore?: boolean;
  }) {
    const seedDir = path.join(packagesDir, ID, '1.0.0');
    await fs.mkdir(seedDir, { recursive: true });
    await fs.writeFile(path.join(seedDir, 'manifest.yaml'), manifestOf('1.0.0', opts.installedChannels), 'utf-8');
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
    const declared =
      opts.installedChannels.length > 0 ? { channels: opts.installedChannels, reason: 'Belege nachfordern' } : null;
    const catalog = {
      get: (id: string) =>
        id === ID
          ? { plugin: { id: ID, version: '1.0.0', kind: 'tool', permissions_summary: { direct_messages: declared } } }
          : undefined,
      load: () => Promise.resolve(),
      list: () => [],
      isBundledId: () => false,
    } as unknown as PluginCatalog;
    const registry = new InMemoryInstalledRegistry();
    if (opts.installed !== false) {
      await registry.register({ id: ID, installed_version: '1.0.0', installed_at: '2026-12-01T00:00:00.000Z', status: 'active', config: {} });
    }
    const grants = memoryGrants(opts.granted);
    if (opts.brokenStore) {
      grants.store.narrowChannels = () => Promise.reject(new Error('database down'));
      grants.store.revoke = () => Promise.reject(new Error('database down'));
    }
    const service = new PackageUploadService({
      store,
      catalog,
      packagesDir,
      limits: { maxBytes: 1024 * 1024, maxExtractedBytes: 4 * 1024 * 1024, maxEntries: 50 },
      hostDependencies: {},
      registry,
      directMessageGrantStore: grants.store,
      onPackageReady: () => Promise.resolve(),
      log: () => undefined,
    });
    const zip = await buildZip({
      'manifest.yaml': manifestOf('1.1.0', opts.nextChannels),
      'dist/plugin.mjs': 'export function activate() {}\n',
    });
    const ingest = (confirm?: boolean) =>
      service.ingest({
        fileBuffer: zip,
        originalFilename: 'direct-messages-1.1.0.zip',
        uploadedBy: 'operator@example.test',
        ...(confirm ? { confirmArchetype: true } : {}),
      }) as Promise<{ ok: boolean; code?: string; message?: string; details?: Record<string, unknown> }>;
    return { ingest, packages, grants };
  }

  it('refuses a newly declared channel with 409 details until confirmed; confirming grants nothing', async () => {
    const h = await setup({ installedChannels: ['teams'], nextChannels: ['teams', 'slack'], granted: ['teams'] });
    const refused = await h.ingest();
    assert.equal(refused.code, 'package.archetype_confirmation_required');
    assert.deepEqual(refused.details?.['reasons'], ['adds_direct_messages']);
    assert.deepEqual(refused.details?.['direct_message_channels'], ['slack']);
    assert.equal(h.packages.get(ID)?.version, '1.0.0');

    const done = await h.ingest(true);
    assert.equal(done.ok, true, done.message ?? 'no message');
    assert.deepEqual(h.grants.channels(), ['teams'], 'the new channel starts ungranted');
  });

  it('narrows the grant to the channels both versions declare', async () => {
    const h = await setup({ installedChannels: ['teams', 'slack'], nextChannels: ['teams'], granted: ['teams', 'slack'] });
    const done = await h.ingest();
    assert.equal(done.ok, true, done.message ?? 'no message');
    assert.deepEqual(h.grants.channels(), ['teams']);
  });

  it('ends the grant with the declaration, and a package of a plugin not installed keeps none', async () => {
    const dropped = await setup({ installedChannels: ['teams'], nextChannels: [], granted: ['teams'] });
    assert.equal((await dropped.ingest()).ok, true);
    assert.equal(dropped.grants.channels(), undefined);

    const fresh = await setup({ installedChannels: ['teams'], nextChannels: ['teams'], granted: ['teams'], installed: false });
    assert.equal((await fresh.ingest()).ok, true);
    assert.equal(fresh.grants.channels(), undefined);
  });

  it('fails the ingest when the clean-up fails, and keeps the installed version', async () => {
    const h = await setup({ installedChannels: ['teams', 'slack'], nextChannels: ['teams'], granted: ['teams', 'slack'], brokenStore: true });
    const refused = await h.ingest();
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'package.grant_cleanup_failed');
    assert.equal(h.packages.get(ID)?.version, '1.0.0');
  });
});
