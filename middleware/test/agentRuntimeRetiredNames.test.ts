/**
 * The former word for the agent runtime is gone, and what still carries it is
 * refused by name, never aliased and never dropped silently:
 *
 *   - an old environment variable refuses boot and names the new one;
 *   - an old config key of the agent runtime refuses its activation, with the
 *     error the kernel classifies as `config_key_retired`;
 *   - a memory seed directory that still has the old per-agent folder refuses
 *     seeding and names the folder to rename.
 *
 * The retired names are never spelled here; they are read from the modules
 * that spell them.
 */

import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { activate } from '../packages/harness-agent-runtime/src/plugin.js';
import {
  assertNoRetiredConfigKey,
  RETIRED_AGENT_RUNTIME_CONFIG_KEYS,
  RetiredConfigKeyError,
} from '../packages/harness-agent-runtime/src/retiredConfigKeys.js';
import { InMemoryMemoryStore } from '../packages/harness-memory/src/inMemoryMemoryStore.js';
import { RETIRED_SEED_TREES, RetiredSeedTreeError } from '../packages/harness-memory/src/retiredSeedTrees.js';
import { MemorySeeder } from '../packages/harness-memory/src/seeder.js';
import { ConfigSchema } from '../src/config.js';
import { classifyActivationError, isAdministratorBlockedActivation } from '../src/plugins/activationFailure.js';
import { RETIRED_AGENT_RUNTIME_ENV, retiredAgentRuntimeEnvIssues } from '../src/retiredAgentRuntimeEnv.js';
import { fakePluginContext } from './_helpers/fakePluginContext.js';

const MIDDLEWARE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Read by the migrator package straight from the environment, not through the config schema. */
const OUTSIDE_SCHEMA = new Set(['CORE_MIGRATIONS_DIR']);

describe('a retired environment variable of the agent runtime refuses boot', () => {
  it('lists the variables, each with a successor the kernel reads', () => {
    assert.deepEqual([...RETIRED_AGENT_RUNTIME_ENV.values()].sort(), [
      'AGENT_RUNTIME_MAX_TOKENS',
      'AGENT_RUNTIME_MODEL',
      'AGENT_RUNTIME_MODEL_ROUTING',
      'CORE_MIGRATIONS_DIR',
    ]);
    for (const [retired, successor] of RETIRED_AGENT_RUNTIME_ENV) {
      if (!OUTSIDE_SCHEMA.has(successor)) assert.ok(successor in ConfigSchema.shape, `${successor} is not a config variable`);
      assert.ok(!(retired in ConfigSchema.shape), `${retired} is still a config variable`);
    }
  });

  it('names the old and the new variable, one issue per variable that is set', () => {
    assert.deepEqual(retiredAgentRuntimeEnvIssues({ AGENT_RUNTIME_MODEL: 'class:fast' }), []);
    for (const [retired, successor] of RETIRED_AGENT_RUNTIME_ENV) {
      const issues = retiredAgentRuntimeEnvIssues({ [retired]: 'x' });
      assert.equal(issues.length, 1);
      assert.match(issues[0]!, new RegExp(`${retired}: renamed to ${successor}\\b`));
    }
    // Set but empty is still set: it is in the deployment's configuration.
    assert.equal(retiredAgentRuntimeEnvIssues({ [[...RETIRED_AGENT_RUNTIME_ENV.keys()][0]!]: '' }).length, 1);
  });

  it('the kernel config does not load while one is set, and loads without it', () => {
    const load = (extra: Record<string, string>) =>
      spawnSync(process.execPath, ['--import', 'tsx', '-e', "await import('./src/config.ts')"], {
        cwd: MIDDLEWARE_ROOT,
        env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', ...extra },
        encoding: 'utf8',
      });
    for (const [retired, successor] of RETIRED_AGENT_RUNTIME_ENV) {
      const refused = load({ [retired]: 'class:fast' });
      assert.notEqual(refused.status, 0, `${retired} must refuse boot`);
      assert.match(refused.stderr, /Invalid configuration/);
      assert.match(refused.stderr, new RegExp(`${retired}: renamed to ${successor}\\b`));
    }
    const ok = load({ AGENT_RUNTIME_MODEL: 'class:fast', AGENT_RUNTIME_MAX_TOKENS: '1000', AGENT_RUNTIME_MODEL_ROUTING: 'false' });
    assert.equal(ok.status, 0, ok.stderr);
  });
});

describe('a retired config key of the agent runtime refuses its activation', () => {
  it('lists the three keys and what replaces them', () => {
    assert.deepEqual([...RETIRED_AGENT_RUNTIME_CONFIG_KEYS.values()], ['model', 'max_tokens', 'model_routing']);
  });

  it('throws a named error that says which key to set instead', () => {
    assert.doesNotThrow(() => assertNoRetiredConfigKey((key) => (key === 'model' ? 'class:fast' : undefined)));
    for (const [retired, successor] of RETIRED_AGENT_RUNTIME_CONFIG_KEYS) {
      assert.throws(
        () => assertNoRetiredConfigKey((key) => (key === retired ? 'x' : undefined)),
        (err: unknown) => {
          assert.ok(err instanceof RetiredConfigKeyError);
          assert.equal(err.retiredKey, retired);
          assert.equal(err.successorKey, successor);
          assert.match(err.message, new RegExp(`renamed to '${successor}'`));
          assert.ok(err.message.includes('configuration of @idaria/orchestrator'));
          return true;
        },
      );
    }
  });

  it('the real activate() refuses first, with the code the kernel shows an administrator, and publishes nothing', async () => {
    for (const [retired, successor] of RETIRED_AGENT_RUNTIME_CONFIG_KEYS) {
      const { ctx, provided } = fakePluginContext({
        config: { llm_provider: 'anthropic', [retired]: 'class:fast' },
        services: {},
      });
      await assert.rejects(activate(ctx), (err: unknown) => {
        assert.ok(err instanceof RetiredConfigKeyError);
        assert.equal(err.successorKey, successor);
        assert.equal(classifyActivationError(err), 'config_key_retired');
        assert.equal(isAdministratorBlockedActivation(err), true);
        return true;
      });
      assert.equal(provided.size, 0, 'refused before any service was published');
    }
  });
});

describe('a memory seed directory with the retired per-agent folder is refused', () => {
  async function seedDirWith(folder: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-seed-'));
    await fs.mkdir(path.join(dir, folder, 'mira'), { recursive: true });
    await fs.writeFile(path.join(dir, folder, 'mira', 'rules.md'), 'be kind');
    return dir;
  }

  it('names the folder to rename and writes nothing', async () => {
    for (const [retired, successor] of RETIRED_SEED_TREES) {
      const seedDir = await seedDirWith(retired);
      const store = new InMemoryMemoryStore();
      await assert.rejects(new MemorySeeder({ seedDir, store, mode: 'missing' }).run(), (err: unknown) => {
        assert.ok(err instanceof RetiredSeedTreeError);
        assert.equal(err.retiredTree, retired);
        assert.equal(err.successorTree, successor);
        assert.match(err.message, new RegExp(`Rename the folder to '${successor}'`));
        return true;
      });
      assert.equal(await store.fileExists(`/memories/${successor}/mira/rules.md`), false);
      await fs.rm(seedDir, { recursive: true, force: true });
    }
  });

  it('the control: the same files under the new folder are seeded', async () => {
    const seedDir = await seedDirWith('private');
    const store = new InMemoryMemoryStore();
    const result = await new MemorySeeder({ seedDir, store, mode: 'missing' }).run();
    assert.deepEqual(result.files, [{ virtualPath: '/memories/private/mira/rules.md', action: 'created' }]);
    await fs.rm(seedDir, { recursive: true, force: true });
  });
});
