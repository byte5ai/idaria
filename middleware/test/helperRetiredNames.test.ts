/**
 * ADR 0462 — the former word for a helper is gone, and what still carries it
 * is refused by name, never aliased and never dropped silently:
 *
 *   - an old environment variable refuses boot and names the new one;
 *   - an old config key of the agent runtime refuses its activation;
 *   - a manifest that still declares the permission a plugin used to ask an
 *     agent with is rejected on load and on upload.
 */

import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  assertNoRetiredConfigKey,
  RETIRED_CONFIG_KEYS,
  RetiredConfigKeyError,
} from '../packages/harness-agent-runtime/src/retiredConfigKeys.js';
import { ConfigSchema } from '../src/config.js';
import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import { loadManifestFromPath, loadRetiredPermissionOf } from '../src/plugins/manifestLoader.js';
import { PackageUploadService } from '../src/plugins/packageUploadService.js';
import {
  RETIRED_CTX_ACCESSOR,
  RETIRED_PERMISSION_KEY,
  RETIRED_PERMISSION_PATH,
  retiredPermissionMessage,
  retiredPermissionOf,
} from '../src/plugins/retiredPluginPermissions.js';
import { RETIRED_HELPER_ENV, retiredHelperEnvIssues } from '../src/retiredHelperEnv.js';
import { buildZip, fakeCatalog, fakeStore } from './_helpers/pluginPackageZip.js';

const MIDDLEWARE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('ADR 0462 — a retired environment variable refuses boot', () => {
  it('lists the five variables, each with a successor the schema knows', () => {
    assert.deepEqual([...RETIRED_HELPER_ENV.values()].sort(), [
      'HELPER_EFFORT',
      'HELPER_MAX_ITERATIONS',
      'HELPER_MAX_TOKENS',
      'HELPER_MODEL',
      'LONG_RUNNING_HELPER_TOOLS',
    ]);
    for (const [retired, successor] of RETIRED_HELPER_ENV) {
      assert.ok(successor in ConfigSchema.shape, `${successor} is not a config variable`);
      assert.ok(!(retired in ConfigSchema.shape), `${retired} is still a config variable`);
    }
  });

  it('names the old and the new variable, one issue per variable that is set', () => {
    assert.deepEqual(retiredHelperEnvIssues({ HELPER_MODEL: 'class:fast' }), []);
    for (const [retired, successor] of RETIRED_HELPER_ENV) {
      const issues = retiredHelperEnvIssues({ [retired]: 'x' });
      assert.equal(issues.length, 1);
      assert.match(issues[0]!, new RegExp(`${retired}: renamed to ${successor}\\b`));
    }
    // Set but empty is still set: it is in the deployment's configuration.
    assert.equal(retiredHelperEnvIssues({ [[...RETIRED_HELPER_ENV.keys()][0]!]: '' }).length, 1);
    const all = Object.fromEntries([...RETIRED_HELPER_ENV.keys()].map((k) => [k, '1']));
    assert.equal(retiredHelperEnvIssues(all).length, RETIRED_HELPER_ENV.size);
  });

  it('the kernel config does not load while one is set, and loads without it', () => {
    const load = (extra: Record<string, string>) =>
      spawnSync(process.execPath, ['--import', 'tsx', '-e', "await import('./src/config.ts')"], {
        cwd: MIDDLEWARE_ROOT,
        // An empty directory as cwd of dotenv is not needed: the retired
        // variable comes from the environment, which wins over any `.env`.
        env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', ...extra },
        encoding: 'utf8',
      });
    for (const [retired, successor] of RETIRED_HELPER_ENV) {
      const refused = load({ [retired]: 'class:fast' });
      assert.notEqual(refused.status, 0, `${retired} must refuse boot`);
      assert.match(refused.stderr, /Invalid configuration/);
      assert.match(refused.stderr, new RegExp(`${retired}: renamed to ${successor}\\b`));
    }
    const ok = load({ HELPER_MODEL: 'class:fast' });
    assert.equal(ok.status, 0, ok.stderr);
  });
});

describe('ADR 0462 — a retired config key refuses the agent runtime activation', () => {
  it('throws a named error that says which key to set instead', () => {
    assert.deepEqual([...RETIRED_CONFIG_KEYS.values()], ['helper_model']);
    const [retired] = [...RETIRED_CONFIG_KEYS.keys()];
    assert.doesNotThrow(() => assertNoRetiredConfigKey((key) => (key === 'helper_model' ? 'class:fast' : undefined)));
    assert.throws(
      () => assertNoRetiredConfigKey((key) => (key === retired ? 'class:fast' : undefined)),
      (err: unknown) => {
        assert.ok(err instanceof RetiredConfigKeyError);
        assert.equal(err.retiredKey, retired);
        assert.equal(err.successorKey, 'helper_model');
        assert.match(err.message, /renamed to 'helper_model'/);
        return true;
      },
    );
  });
});

function manifest(permissions: string): string {
  return `schema_version: "1"

identity:
  id: "@test/asks-an-agent"
  name: "Asks an agent"
  version: "1.0.0"
  kind: "tool"
  description: "Fixture plugin for the retired permission."

compat:
  core: ">=2.0 <3.0"

lifecycle:
  entry: "dist/plugin.js"

${permissions}`;
}

describe('ADR 0462 — a manifest that declares the retired permission is rejected', () => {
  const retiredBlock = `permissions:\n  ${RETIRED_PERMISSION_KEY}:\n    calls:\n      - "@idaria/agent-seo-analyst"\n`;
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'retired-permission-'));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('finds the key whatever its value, and nothing in a current manifest', () => {
    assert.equal(RETIRED_PERMISSION_PATH, `permissions.${RETIRED_PERMISSION_KEY}`);
    assert.equal(retiredPermissionOf({ permissions: { [RETIRED_PERMISSION_KEY]: { calls: ['x'] } } }), RETIRED_PERMISSION_PATH);
    assert.equal(retiredPermissionOf({ permissions: { [RETIRED_PERMISSION_KEY]: {} } }), RETIRED_PERMISSION_PATH);
    assert.equal(retiredPermissionOf({ permissions: { llm: { models_allowed: ['x'] } } }), undefined);
    assert.equal(retiredPermissionOf({}), undefined);
    assert.equal(retiredPermissionOf(null), undefined);
    const message = retiredPermissionMessage();
    for (const part of [RETIRED_PERMISSION_PATH, `ctx.${RETIRED_CTX_ACCESSOR}`, 'plugin-api 2.0.0', 'ADR 0462', 'Remove the key']) {
      assert.ok(message.includes(part), `${part} missing: ${message}`);
    }
  });

  it('load: the manifest is not a catalog entry and the log names the key', async () => {
    const file = path.join(dir, 'manifest.yaml');
    await fs.writeFile(file, manifest(retiredBlock));
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '));
    try {
      assert.equal(await loadManifestFromPath(file), null);
    } finally {
      console.warn = original;
    }
    assert.ok(
      warnings.some((w) => w.includes("manifest rejected: plugin '@test/asks-an-agent'") && w.includes(RETIRED_PERMISSION_PATH)),
      warnings.join('\n'),
    );
    assert.equal(await loadRetiredPermissionOf(file), RETIRED_PERMISSION_PATH);

    // The same manifest without the key loads.
    await fs.writeFile(file, manifest('permissions:\n  llm:\n    models_allowed:\n      - "claude-haiku-4-5*"\n'));
    assert.equal((await loadManifestFromPath(file))?.plugin.id, '@test/asks-an-agent');
    assert.equal(await loadRetiredPermissionOf(file), null);
  });

  it('upload: refused with package.retired_permission, not as an unreadable manifest', async () => {
    const service = new PackageUploadService({
      store: fakeStore(),
      catalog: fakeCatalog(),
      packagesDir: dir,
      limits: { maxBytes: 1024 * 1024, maxExtractedBytes: 4 * 1024 * 1024, maxEntries: 50 },
      hostDependencies: {},
      registry: new InMemoryInstalledRegistry(),
      log: () => undefined,
    });
    const original = console.warn;
    console.warn = () => undefined;
    let result: { ok: boolean; code?: string; message?: string; details?: unknown };
    try {
      result = (await service.ingest({
        fileBuffer: await buildZip({
          'manifest.yaml': manifest(retiredBlock),
          'dist/plugin.js': 'export async function activate() { return { close: async () => {} }; }\n',
        }),
        originalFilename: 'asks-an-agent.zip',
        uploadedBy: 'operator@example.com',
      })) as typeof result;
    } finally {
      console.warn = original;
    }
    assert.equal(result.ok, false);
    assert.equal(result.code, 'package.retired_permission');
    assert.deepEqual(result.details, { field: RETIRED_PERMISSION_PATH });
    assert.equal(result.message, retiredPermissionMessage());
  });
});
