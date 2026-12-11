/**
 * What the store is fed from is a plugin source. Names stored outside SQL
 * while it was called a registry are moved before they are read, and what
 * cannot be moved is refused by name:
 *
 *   - `uploaded_by` of downloaded packages in the upload index;
 *   - the settings key of the administrator's source list, before the
 *     first-boot seed looks for it;
 *   - the two environment variables, which refuse boot.
 *
 * The names that stay on purpose are pinned at the end.
 */

import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ConfigSchema } from '../src/config.js';
import { PluginSourceClient } from '../src/plugins/pluginSourceClient.js';
import {
  DEFAULT_PLUGIN_SOURCE,
  InMemoryPluginSourceSettings,
  PLUGIN_SOURCE_VAULT_OWNER,
  seedPluginSourcesOnFirstBoot,
  SETTING_PLUGIN_SOURCE_LIST,
  VaultBackedPluginSourceConfigStore,
} from '../src/plugins/pluginSourceConfigStore.js';
import {
  movePluginSourceListSetting,
  rewriteUploadedBySourcePrefix,
  SOURCE_UPLOADED_BY_PREFIX,
  uploadedBySource,
} from '../src/plugins/pluginSourceStoredNames.js';
import { UploadedPackageStore, type UploadedPackage } from '../src/plugins/uploadedPackageStore.js';
import { RETIRED_PLUGIN_SOURCE_ENV, retiredPluginSourceEnvIssues } from '../src/retiredPluginSourceEnv.js';
import { InMemorySecretVault } from '../src/secrets/vault.js';
import { MCP_CATALOG_PATH, TRUSTED_CATALOG_ORIGIN } from '../src/services/mcpCuratedCatalog.js';

const MIDDLEWARE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The spellings of the time before the rename, as old-shaped stored data carries them.
const RETIRED_UPLOADED_BY = (name: string): string => `registry:${name}`;
const RETIRED_LIST_KEY = 'registry.list';

function pkg(id: string, uploadedBy: string, root: string): UploadedPackage {
  return {
    id,
    version: '1.0.0',
    path: path.join(root, id, '1.0.0'),
    uploaded_at: '2026-11-01T00:00:00.000Z',
    uploaded_by: uploadedBy,
    sha256: 'a'.repeat(64),
    peers_missing: [],
    zip_bytes: 1,
    extracted_bytes: 1,
    file_count: 1,
  };
}

describe('plugin source — provenance of downloaded packages is rewritten before the catalog is built', () => {
  let dir: string;
  let index: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-source-names-'));
    index = path.join(dir, 'index.json');
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function loaded(): Promise<UploadedPackageStore> {
    const store = new UploadedPackageStore(index, dir, () => undefined);
    await store.load();
    return store;
  }

  it('an old-shaped index keeps its downloads attributed to their source; uploads are untouched', async () => {
    const packages = {
      '@x/from-hub': pkg('@x/from-hub', RETIRED_UPLOADED_BY('idaria-public'), dir),
      '@x/from-private': pkg('@x/from-private', RETIRED_UPLOADED_BY('corp'), dir),
      '@x/uploaded': pkg('@x/uploaded', 'admin@example.test', dir),
    };
    await fs.writeFile(index, JSON.stringify({ version: 1, packages }), 'utf8');

    const logs: string[] = [];
    const rewritten = await rewriteUploadedBySourcePrefix(await loaded(), (m) => logs.push(m));
    assert.deepEqual(rewritten.sort(), ['@x/from-hub', '@x/from-private']);
    assert.equal(logs.length, 1);

    // Read back from disk, as the next boot does.
    const store = await loaded();
    assert.equal(store.get('@x/from-hub')?.uploaded_by, uploadedBySource('idaria-public'));
    assert.equal(store.get('@x/from-private')?.uploaded_by, 'source:corp');
    assert.equal(store.get('@x/uploaded')?.uploaded_by, 'admin@example.test');
    assert.equal(SOURCE_UPLOADED_BY_PREFIX, 'source:');

    const before = await fs.readFile(index, 'utf8');
    assert.deepEqual(await rewriteUploadedBySourcePrefix(store, () => undefined), [], 'idempotent');
    assert.equal(await fs.readFile(index, 'utf8'), before);
  });

  it('an instance without an index has nothing to rewrite', async () => {
    assert.deepEqual(await rewriteUploadedBySourcePrefix(await loaded(), () => undefined), []);
  });
});

/** In-memory settings with the `delete` the platform settings store has. */
class DeletableSettings extends InMemoryPluginSourceSettings {
  readonly deleted: string[] = [];
  async delete(key: string): Promise<void> {
    this.deleted.push(key);
    await this.set(key, null);
  }
}

describe('plugin source — the stored source list moves to its settings key before the seed', () => {
  const PRIVATE = [{ name: 'corp', url: 'https://plugins.corp.example', has_token: true }];

  it('an old-shaped list is found by the store, and the seed does not replace it with the public default', async () => {
    const settings = new DeletableSettings();
    await settings.set(RETIRED_LIST_KEY, PRIVATE);

    assert.equal(await movePluginSourceListSetting(settings, () => undefined), true);
    assert.deepEqual(await settings.get(SETTING_PLUGIN_SOURCE_LIST), PRIVATE);
    assert.deepEqual(settings.deleted, [RETIRED_LIST_KEY]);
    assert.equal(SETTING_PLUGIN_SOURCE_LIST, 'plugin_source.list');

    const vault = new InMemorySecretVault();
    await vault.set(PLUGIN_SOURCE_VAULT_OWNER, 'corp', 'corp-token');
    const store = new VaultBackedPluginSourceConfigStore({ settings, vault });
    await seedPluginSourcesOnFirstBoot(store, undefined, () => undefined);
    assert.deepEqual(await store.list(), [{ name: 'corp', url: 'https://plugins.corp.example', token: 'corp-token' }]);
  });

  it('a deliberately emptied list stays empty', async () => {
    const settings = new DeletableSettings();
    await settings.set(RETIRED_LIST_KEY, []);
    await movePluginSourceListSetting(settings, () => undefined);
    const store = new VaultBackedPluginSourceConfigStore({ settings, vault: new InMemorySecretVault() });
    await seedPluginSourcesOnFirstBoot(store, undefined, () => undefined);
    assert.deepEqual(await store.list(), []);
  });

  it('a list under the current key wins; nothing to move is a no-op', async () => {
    const settings = new DeletableSettings();
    assert.equal(await movePluginSourceListSetting(settings, () => undefined), false);
    assert.deepEqual(settings.deleted, []);

    await settings.set(SETTING_PLUGIN_SOURCE_LIST, PRIVATE);
    await settings.set(RETIRED_LIST_KEY, [{ name: 'stale', url: 'https://stale.example', has_token: false }]);
    assert.equal(await movePluginSourceListSetting(settings, () => undefined), false);
    assert.deepEqual(await settings.get(SETTING_PLUGIN_SOURCE_LIST), PRIVATE);
    assert.deepEqual(settings.deleted, [RETIRED_LIST_KEY]);
  });
});

describe('plugin source — a retired environment variable refuses boot', () => {
  it('lists the two variables, each with a successor the schema knows', () => {
    assert.deepEqual([...RETIRED_PLUGIN_SOURCE_ENV.values()].sort(), ['PLUGIN_SOURCES', 'PLUGIN_SOURCE_FETCH_TIMEOUT_MS']);
    for (const [retired, successor] of RETIRED_PLUGIN_SOURCE_ENV) {
      assert.ok(successor in ConfigSchema.shape, `${successor} is not a config variable`);
      assert.ok(!(retired in ConfigSchema.shape), `${retired} is still a config variable`);
    }
  });

  it('names the old and the new variable, one issue per variable that is set', () => {
    assert.deepEqual(retiredPluginSourceEnvIssues({ PLUGIN_SOURCES: '[]' }), []);
    for (const [retired, successor] of RETIRED_PLUGIN_SOURCE_ENV) {
      const issues = retiredPluginSourceEnvIssues({ [retired]: 'x' });
      assert.equal(issues.length, 1);
      assert.match(issues[0]!, new RegExp(`${retired}: renamed to ${successor}\\b`));
      // Set but empty is still set: it is in the deployment's configuration.
      assert.equal(retiredPluginSourceEnvIssues({ [retired]: '' }).length, 1);
    }
  });

  it('the kernel config does not load while one is set, and loads without it', () => {
    const load = (extra: Record<string, string>) =>
      spawnSync(process.execPath, ['--import', 'tsx', '-e', "await import('./src/config.ts')"], {
        cwd: MIDDLEWARE_ROOT,
        env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', ...extra },
        encoding: 'utf8',
      });
    for (const [retired, successor] of RETIRED_PLUGIN_SOURCE_ENV) {
      const refused = load({ [retired]: '[]' });
      assert.notEqual(refused.status, 0, `${retired} must refuse boot`);
      assert.match(refused.stderr, /Invalid configuration/);
      assert.match(refused.stderr, new RegExp(`${retired}: renamed to ${successor}\\b`));
    }
    const fine = load({ PLUGIN_SOURCES: '[]', PLUGIN_SOURCE_FETCH_TIMEOUT_MS: '4000' });
    assert.equal(fine.status, 0, fine.stderr);
  });
});

describe('plugin source — names that stay, each for its reason', () => {
  it('the vault owner keys the stored tokens of private sources', () => {
    assert.equal(PLUGIN_SOURCE_VAULT_OWNER, '__registries__');
  });

  it('the public default is the idaria Hub at its registered host, under its stored name', () => {
    assert.deepEqual(DEFAULT_PLUGIN_SOURCE, { name: 'idaria-public', url: 'https://registry.idaria.ai' });
    assert.equal(TRUSTED_CATALOG_ORIGIN, 'https://registry.idaria.ai');
  });

  it('the hub wire format: the index path, its top-level key and the catalog path', async () => {
    assert.equal(MCP_CATALOG_PATH, '/registry/mcp-catalog.json');
    const asked: string[] = [];
    const client = new PluginSourceClient({
      sources: [{ name: 'corp', url: 'https://plugins.corp.example' }],
      log: () => undefined,
      fetchImpl: (async (input: string | URL | Request) => {
        asked.push(String(input));
        return new Response(
          JSON.stringify({
            schema_version: '1',
            registry: { name: 'Corp Hub', url: 'https://plugins.corp.example' },
            generated_at: '2026-12-01T00:00:00.000Z',
            plugins: [],
          }),
        );
      }) as typeof fetch,
    });
    const index = await client.fetchIndex({ name: 'corp', url: 'https://plugins.corp.example' });
    assert.deepEqual(asked, ['https://plugins.corp.example/registry/index.json']);
    assert.deepEqual(index.registry, { name: 'Corp Hub', url: 'https://plugins.corp.example' });
  });
});
