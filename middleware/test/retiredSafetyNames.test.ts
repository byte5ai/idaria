/**
 * The former names of the Privacy Shield clamp and the fact check are refused
 * by name, never aliased and never dropped silently:
 *
 *   - an old environment variable refuses boot and names the new one (an
 *     ignored clamp or an ignored `enforce` would switch protection off);
 *   - an old setup key refuses the activation of the fact check plugin with
 *     `config_key_retired`;
 *   - the former value of the per-plugin privacy mode is refused on write,
 *     with the value to send instead.
 *
 * The former names are spelled here because this file feeds them in.
 */

import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { PRIVACY_FORCE_SHIELDED_ENV_VAR, PRIVACY_MODE_VALUES, type PluginContext } from '@idaria/plugin-api';

import { activate } from '../packages/harness-fact-check/src/plugin.js';
import {
  assertNoRetiredConfigKey,
  RETIRED_CONFIG_KEYS,
  RetiredConfigKeyError,
} from '../packages/harness-fact-check/src/retiredConfigKeys.js';
import { ConfigSchema } from '../src/config.js';
import { classifyActivationError } from '../src/plugins/activationFailure.js';
import { checkPrivacyConfigValue } from '../src/plugins/privacyPosture.js';
import { RENAMED_FACT_CHECK_CONFIG_KEYS } from '../src/plugins/safetyPluginRename.js';
import { RETIRED_SAFETY_ENV, retiredSafetyEnvIssues } from '../src/retiredSafetyEnv.js';

const MIDDLEWARE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FORMER_CLAMP = 'IDARIA_PRIVACY_FORCE_GUARDED';

describe('a retired environment variable of a safety function refuses boot', () => {
  it('lists the clamp and the seven fact check variables, each with its successor', () => {
    assert.equal(RETIRED_SAFETY_ENV.get(FORMER_CLAMP), PRIVACY_FORCE_SHIELDED_ENV_VAR);
    assert.equal(PRIVACY_FORCE_SHIELDED_ENV_VAR, 'IDARIA_PRIVACY_FORCE_SHIELDED');
    const factCheck = [...RETIRED_SAFETY_ENV].filter(([retired]) => retired !== FORMER_CLAMP);
    assert.equal(factCheck.length, 7);
    for (const [retired, successor] of factCheck) {
      assert.equal(successor, retired.replace(/^VERIFIER_/, 'FACT_CHECK_'));
      assert.ok(successor in ConfigSchema.shape, `${successor} is not a config variable`);
      assert.ok(!(retired in ConfigSchema.shape), `${retired} is still a config variable`);
    }
    // Every FACT_CHECK_* variable the kernel reads has its former name on the list.
    const read = Object.keys(ConfigSchema.shape).filter((key) => key.startsWith('FACT_CHECK_')).sort();
    assert.deepEqual(factCheck.map(([, successor]) => successor).sort(), read);
  });

  it('names the old and the new variable, one issue per variable that is set', () => {
    assert.deepEqual(retiredSafetyEnvIssues({ [PRIVACY_FORCE_SHIELDED_ENV_VAR]: 'true', FACT_CHECK_MODE: 'enforce' }), []);
    for (const [retired, successor] of RETIRED_SAFETY_ENV) {
      const issues = retiredSafetyEnvIssues({ [retired]: 'true' });
      assert.equal(issues.length, 1);
      assert.match(issues[0]!, new RegExp(`${retired}: renamed to ${successor}\\b`));
    }
    // Set but empty is still set: it is in the deployment's configuration.
    assert.equal(retiredSafetyEnvIssues({ [FORMER_CLAMP]: '' }).length, 1);
    const all = Object.fromEntries([...RETIRED_SAFETY_ENV.keys()].map((k) => [k, '1']));
    assert.equal(retiredSafetyEnvIssues(all).length, RETIRED_SAFETY_ENV.size);
  });

  it('the kernel config does not load while one is set, and loads with the new names', () => {
    const load = (extra: Record<string, string>) =>
      spawnSync(process.execPath, ['--import', 'tsx', '-e', "await import('./src/config.ts')"], {
        cwd: MIDDLEWARE_ROOT,
        env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', ...extra },
        encoding: 'utf8',
      });
    for (const [retired, successor] of [
      [FORMER_CLAMP, PRIVACY_FORCE_SHIELDED_ENV_VAR],
      ['VERIFIER_ENABLED', 'FACT_CHECK_ENABLED'],
      ['VERIFIER_MODE', 'FACT_CHECK_MODE'],
    ] as const) {
      const refused = load({ [retired]: 'true' });
      assert.notEqual(refused.status, 0, `${retired} must refuse boot`);
      assert.match(refused.stderr, /Invalid configuration/);
      assert.match(refused.stderr, new RegExp(`${retired}: renamed to ${successor}\\b`));
    }
    const ok = load({ [PRIVACY_FORCE_SHIELDED_ENV_VAR]: 'true', FACT_CHECK_ENABLED: 'true', FACT_CHECK_MODE: 'enforce' });
    assert.equal(ok.status, 0, ok.stderr);
  });
});

describe('a retired setup key refuses the activation of the fact check', () => {
  it('lists the same keys the stored configuration is moved from', () => {
    assert.deepEqual([...RETIRED_CONFIG_KEYS.entries()], [...RENAMED_FACT_CHECK_CONFIG_KEYS.entries()]);
  });

  it('throws a named error that says which key to set instead', () => {
    assert.doesNotThrow(() => assertNoRetiredConfigKey((key) => (key === 'fact_check_mode' ? 'enforce' : undefined)));
    for (const [retired, successor] of RETIRED_CONFIG_KEYS) {
      assert.throws(
        () => assertNoRetiredConfigKey((key) => (key === retired ? 'x' : undefined)),
        (err: unknown) => {
          assert.ok(err instanceof RetiredConfigKeyError);
          assert.equal(err.retiredKey, retired);
          assert.equal(err.successorKey, successor);
          assert.match(err.message, new RegExp(`renamed to '${successor}'`));
          return true;
        },
      );
    }
  });

  it('the plugin does not start on a stored configuration that still carries one', async () => {
    const config: Record<string, unknown> = { verifier_enabled: 'true', verifier_mode: 'enforce' };
    const provided: string[] = [];
    const ctx = {
      agentId: '@idaria/fact-check',
      config: { get: (key: string) => config[key] },
      secrets: { get: async () => 'sk-test' },
      services: {
        get: () => undefined,
        getOptional: () => undefined,
        provide: (name: string) => {
          provided.push(name);
          return () => {};
        },
      },
      log: () => undefined,
    } as unknown as PluginContext;
    await assert.rejects(activate(ctx), (err: unknown) => {
      assert.equal(classifyActivationError(err), 'config_key_retired');
      assert.match((err as Error).message, /'verifier_enabled' was renamed to 'fact_check_enabled'/);
      return true;
    });
    assert.deepEqual(provided, [], 'nothing is published: the plugin is errored, not silently off');
  });
});

describe('the former value of the per-plugin privacy mode', () => {
  it('is no mode any more, and a write of it is refused with the value to send', () => {
    assert.deepEqual([...PRIVACY_MODE_VALUES], ['shielded', 'bypass', 'per_tool']);
    const refused = checkPrivacyConfigValue('_privacy_mode', 'guarded');
    assert.equal(refused.ok, false);
    assert.match(refused.ok ? '' : refused.message, /'guarded' was renamed to 'shielded'/);
    assert.deepEqual(checkPrivacyConfigValue('_privacy_mode', 'shielded'), { ok: true, value: 'shielded' });
  });
});
