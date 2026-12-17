import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import express from 'express';

import { PluginSourceClient, type PluginSourceClientDeps } from '../src/plugins/pluginSourceClient.js';
import { createPluginSourceInstallRouter } from '../src/routes/pluginSourceInstall.js';
import type { PluginCatalog } from '../src/plugins/manifestLoader.js';
import type { InstalledRegistry } from '../src/plugins/installedRegistry.js';
import type { UploadedPackageStore } from '../src/plugins/uploadedPackageStore.js';
import type {
  IngestInput,
  IngestResult,
  PackageUploadService,
} from '../src/plugins/packageUploadService.js';
import type { AuditEntryInput } from '../src/auth/adminAuditLog.js';
import { listenLoopback } from './_helpers/listenLoopback.js';
import { signIn } from './_helpers/requestIdentity.js';

// AUT-107: a package that the plugin-source install puts into the store is an
// administrator change like a ZIP upload, so it leaves `plugin.package_upload`
// with the signed-in actor, for the target and for each depends_on parent.

const HUB = 'https://hub.test';
const TARGET = '@idaria/plugin-office';
const PARENT = '@idaria/integration-parent';
const TARGET_ZIP = Buffer.from('PK\x03\x04 office plugin zip');
const PARENT_ZIP = Buffer.from('PK\x03\x04 parent plugin zip');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

const ACTOR = { id: '11111111-2222-4333-8444-555555555555', email: 'admin@example.com' };

function entry(id: string, zip: Buffer, versions: string[]): unknown {
  return {
    id,
    name: id,
    kind: 'tool',
    domain: 'x.y',
    description: '',
    categories: [],
    authors: [{ name: 'byte5' }],
    license: 'MIT',
    icon_url: null,
    latest_version: versions[0],
    versions: versions.map((version) => ({
      version,
      compat_core: '>=2.0 <3.0',
      sha256: sha(zip),
      size_bytes: zip.byteLength,
      download_url: `${HUB}/pkg/${encodeURIComponent(id)}/${version}.zip`,
      published_at: '2026-05-29T11:00:00Z',
      manifest_summary: { provides: [], requires: [] },
    })),
  };
}

function client(): PluginSourceClient {
  const index = JSON.stringify({
    schema_version: '1',
    registry: { name: 'idaria-public', url: HUB },
    generated_at: '2026-05-29T12:00:00Z',
    plugins: [entry(TARGET, TARGET_ZIP, ['0.2.0', '0.1.0']), entry(PARENT, PARENT_ZIP, ['0.3.0'])],
  });
  const fetchImpl: PluginSourceClientDeps['fetchImpl'] = async (input) => {
    const url = typeof input === 'string' ? input : String(input);
    if (url === `${HUB}/registry/index.json`) return new Response(index);
    if (url.includes(encodeURIComponent(TARGET))) return new Response(TARGET_ZIP);
    if (url.includes(encodeURIComponent(PARENT))) return new Response(PARENT_ZIP);
    return new Response('nf', { status: 404 });
  };
  return new PluginSourceClient({ sources: [{ name: 'idaria-public', url: HUB }], log: () => {}, fetchImpl });
}

function catalog(dependsOn: Record<string, string[]>): PluginCatalog {
  return {
    get: (id: string) =>
      id in dependsOn ? { plugin: { id, depends_on: dependsOn[id] }, manifest: {} } : undefined,
  } as unknown as PluginCatalog;
}

const registry = { has: () => false } as unknown as InstalledRegistry;

async function run(opts: {
  path: string;
  ingest: (input: IngestInput) => IngestResult;
  dependsOn?: Record<string, string[]>;
  store?: Pick<UploadedPackageStore, 'get'>;
}): Promise<{ status: number; audited: AuditEntryInput[]; body: Record<string, unknown> }> {
  const audited: AuditEntryInput[] = [];
  const app = express();
  app.use((req, _res, next) => {
    signIn(req, { uid: ACTOR.id, email: ACTOR.email });
    next();
  });
  app.use(
    '/install/source',
    createPluginSourceInstallRouter({
      client: client(),
      packageUpload: { ingest: async (i: IngestInput) => opts.ingest(i) } as unknown as PackageUploadService,
      catalog: catalog(opts.dependsOn ?? {}),
      registry,
      ...(opts.store ? { store: opts.store } : {}),
      audit: { record: async (e) => void audited.push(e) },
    }),
  );
  const server = await listenLoopback(app);
  try {
    const port = String((server.address() as AddressInfo).port);
    const res = await fetch(`http://127.0.0.1:${port}/install/source/${opts.path}`, { method: 'POST' });
    return { status: res.status, audited, body: (await res.json()) as Record<string, unknown> };
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

describe('source install router · admin audit', () => {
  it('a downgrade of a running plugin records the actor, both versions and the source', async () => {
    const { status, audited } = await run({
      path: `${encodeURIComponent(TARGET)}?version=0.1.0&allow_downgrade=1`,
      ingest: () => ({
        ok: true,
        plugin_id: TARGET,
        version: '0.1.0',
        direction: 'downgrade',
        replaced_version: '0.2.0',
        package: {} as never,
      }),
    });
    assert.equal(status, 201);
    assert.deepEqual(audited, [
      {
        actor: ACTOR,
        action: 'plugin.package_upload',
        target: `plugin:${TARGET}`,
        before: { version: '0.2.0' },
        after: { version: '0.1.0', source: 'plugin_source', plugin_source: 'idaria-public' },
      },
    ]);
  });

  it('records each ingested package', async () => {
    const { status, audited } = await run({
      path: encodeURIComponent(TARGET),
      dependsOn: { [TARGET]: [PARENT] },
      ingest: (i) =>
        i.fileBuffer.equals(TARGET_ZIP)
          ? { ok: true, plugin_id: TARGET, version: '0.2.0', package: {} as never }
          : { ok: true, plugin_id: PARENT, version: '0.3.0', package: {} as never },
    });
    assert.equal(status, 201);
    assert.deepEqual(audited, [
      {
        actor: ACTOR,
        action: 'plugin.package_upload',
        target: `plugin:${TARGET}`,
        before: null,
        after: { version: '0.2.0', source: 'plugin_source', plugin_source: 'idaria-public' },
      },
      {
        actor: ACTOR,
        action: 'plugin.package_upload',
        target: `plugin:${PARENT}`,
        before: null,
        after: {
          version: '0.3.0',
          source: 'plugin_source',
          plugin_source: 'idaria-public',
          dependency_of: TARGET,
        },
      },
    ]);
  });

  it('a package already present answers 200 and records nothing', async () => {
    const { status, audited, body } = await run({
      path: encodeURIComponent(TARGET),
      store: { get: () => ({ version: '0.2.0', sha256: sha(TARGET_ZIP) }) } as unknown as Pick<UploadedPackageStore, 'get'>,
      ingest: () => assert.fail('no ingest for a package already present'),
    });
    assert.equal(status, 200);
    assert.equal(body['already_present'], true);
    assert.deepEqual(audited, []);
  });

  it('a refused ingest records nothing', async () => {
    const { status, audited } = await run({
      path: `${encodeURIComponent(TARGET)}?version=0.1.0`,
      ingest: () => ({ ok: false, code: 'package.downgrade_blocked', message: 'older' }),
    });
    assert.equal(status, 409);
    assert.deepEqual(audited, []);
  });
});
