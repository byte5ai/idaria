/**
 * `fact_check_resample_on_borderline` — the administrator's switch for the borderline
 * resample in `enforce` mode.
 *
 * The resample doubles the model cost of a borderline turn and re-enters it.
 * It used to be hard-wired on: `FactCheckService` defaulted
 * `resampleOnBorderline` to true and nothing in the fact check bundle could
 * change that. The setup field (seeded on first boot from
 * `FACT_CHECK_RESAMPLE_ON_BORDERLINE`) now reaches the bundle the kernel builds
 * the service from; on by default, off only for an explicit `false`.
 * (`factCheckServiceWriteSafety.test.ts` shows the service then runs the turn
 * once.)
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { PluginContext } from '@idaria/plugin-api';

import { activate, type FactCheckBundle } from '../packages/harness-fact-check/src/plugin.js';
import type { Config } from '../src/config.js';
import { bootstrapFactCheckFromEnv } from '../src/plugins/bootstrap.js';
import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import type { PluginCatalog } from '../src/plugins/manifestLoader.js';
import type { SecretVault } from '../src/secrets/vault.js';
import { useBuiltinProviders } from './_helpers/builtinProviders.js';

useBuiltinProviders();

async function publishedBundle(config: Record<string, string>): Promise<FactCheckBundle | undefined> {
  let bundle: FactCheckBundle | undefined;
  const ctx = {
    agentId: '@idaria/fact-check',
    config: { get: (key: string) => config[key] },
    secrets: { get: async () => 'sk-test' },
    services: {
      get: (name: string) => (name === 'knowledgeGraph' ? {} : undefined),
      // No kernel pool: the fact check reads its own scope (legacy host path).
      getOptional: () => undefined,
      provide: (name: string, value: unknown) => {
        if (name === 'factCheck') bundle = value as FactCheckBundle;
        return () => {};
      },
    },
    log: () => undefined,
  } as unknown as PluginContext;
  await activate(ctx);
  return bundle;
}

describe('fact_check_resample_on_borderline reaches the fact check bundle', () => {
  it('on by default, off only for an explicit false', async () => {
    const cases: Array<[string | undefined, boolean]> = [
      [undefined, true],
      ['true', true],
      ['', true],
      ['false', false],
      [' FALSE ', false],
    ];
    for (const [value, expected] of cases) {
      const bundle = await publishedBundle({
        fact_check_enabled: 'true',
        fact_check_mode: 'enforce',
        ...(value !== undefined ? { fact_check_resample_on_borderline: value } : {}),
      });
      assert.ok(bundle, 'factCheck@1 published');
      assert.equal(bundle.resampleOnBorderline, expected, `field value ${JSON.stringify(value)}`);
    }
  });
});

describe('first boot seeds fact_check_resample_on_borderline from the environment', () => {
  function deps(resample: boolean) {
    const registry = new InMemoryInstalledRegistry();
    const catalog = {
      get: (id: string) =>
        id === '@idaria/fact-check' ? { plugin: { id, version: '0.1.0' } } : undefined,
      list: () => [],
    } as unknown as PluginCatalog;
    const vault = new Proxy({} as Record<string, unknown>, {
      get: () => () => Promise.resolve(undefined),
    }) as unknown as SecretVault;
    const config = {
      FACT_CHECK_ENABLED: true,
      FACT_CHECK_MODE: 'enforce',
      FACT_CHECK_MODEL: 'claude-haiku-4-5-20251001',
      FACT_CHECK_MAX_CLAIMS: 20,
      FACT_CHECK_AMOUNT_TOLERANCE: 0.01,
      FACT_CHECK_MAX_RETRIES: 1,
      FACT_CHECK_RESAMPLE_ON_BORDERLINE: resample,
    } as unknown as Config;
    return { registry, catalog, vault, config, log: () => undefined };
  }

  it('writes the env value into the plugin config', async () => {
    for (const resample of [true, false]) {
      const d = deps(resample);
      await bootstrapFactCheckFromEnv(d);
      const entry = d.registry.get('@idaria/fact-check');
      assert.equal(
        entry?.config['fact_check_resample_on_borderline'],
        resample ? 'true' : 'false',
      );
    }
  });
});
