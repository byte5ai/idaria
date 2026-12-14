/**
 * The Privacy Shield plugin and the fact check plugin got new ids. An instance
 * that was configured before the rename must come up with the same protection:
 * the step that runs before the registry loads moves `installed.json`, the
 * uninstall marks and the vault scopes (`src/plugins/safetyPluginRename.ts`).
 *
 * The failure this file guards against is silent: built-ins are seeded by id,
 * so without the step both plugins would start as fresh installs — no
 * deny-list, no cleared fields, and an `enforce` fact check back to "off".
 *
 * The former names are spelled here because this file builds the old world.
 */

import { strict as assert } from 'node:assert';
import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { resolveEffectivePrivacyMode, type PluginContext } from '@idaria/plugin-api';

import { activate, type FactCheckBundle } from '../packages/harness-fact-check/src/plugin.js';
import type { Config } from '../src/config.js';
import { bootstrapFactCheckFromEnv } from '../src/plugins/bootstrap.js';
import { builtInOptOutsPathFor, FileBuiltInOptOutStore } from '../src/plugins/builtInOptOuts.js';
import { FileInstalledRegistry } from '../src/plugins/fileInstalledRegistry.js';
import type { PluginCatalog } from '../src/plugins/manifestLoader.js';
import {
  migrateSafetyPluginFiles,
  migrateSafetyPluginVault,
  renameInstalledAgents,
  RENAMED_FACT_CHECK_CONFIG_KEYS,
  RENAMED_SAFETY_PLUGIN_IDS,
} from '../src/plugins/safetyPluginRename.js';
import { FileSecretVault } from '../src/secrets/fileVault.js';
import { useBuiltinProviders } from './_helpers/builtinProviders.js';

useBuiltinProviders();

const FORMER_SHIELD = '@idaria/plugin-privacy-guard';
const FORMER_FACT_CHECK = '@idaria/verifier';
const SHIELD = '@idaria/plugin-privacy-shield';
const FACT_CHECK = '@idaria/fact-check';

const SHIELD_CONFIG = {
  custom_terms: 'Projekt Falke; Müller GmbH',
  custom_patterns: 'KD-\\d{6}',
  non_personal_fields: 'odoo_execute:product.template:list_price',
  mask_user_prompt: 'on',
  auto_approve_non_personal: 'false',
  c1_detector_url: 'http://pii-detector:8812',
};

function installedEntry(id: string, config: Record<string, unknown>): Record<string, unknown> {
  return { id, installed_version: '1.0.0', installed_at: '2026-11-30T10:00:00.000Z', status: 'active', config, origin: 'bundled' };
}

function oldInstalledFile(): Record<string, unknown> {
  return {
    version: 1,
    agents: {
      '@idaria/orchestrator': installedEntry('@idaria/orchestrator', { helper_model: 'class:fast' }),
      [FORMER_SHIELD]: installedEntry(FORMER_SHIELD, SHIELD_CONFIG),
      [FORMER_FACT_CHECK]: installedEntry(FORMER_FACT_CHECK, {
        verifier_enabled: 'true',
        verifier_mode: 'enforce',
        verifier_model: 'class:fast',
        verifier_max_claims: 12,
        verifier_resample_on_borderline: 'false',
        graph_tenant_id: 'tenant-1',
      }),
      '@acme/crm': installedEntry('@acme/crm', { _privacy_mode: 'guarded', url: 'https://crm.invalid' }),
      '@acme/wiki': installedEntry('@acme/wiki', { _privacy_mode: 'bypass' }),
      '@acme/mail': installedEntry('@acme/mail', { _privacy_mode: 'per_tool', _privacy_bypass_scopes: ['mail_list'] }),
    },
  };
}

/** The config a fresh install would get: the check off, in shadow mode. */
const DEFAULT_ENV_CONFIG = {
  FACT_CHECK_ENABLED: false,
  FACT_CHECK_MODE: 'shadow',
  FACT_CHECK_MODEL: 'claude-haiku-4-5-20251001',
  FACT_CHECK_MAX_CLAIMS: 20,
  FACT_CHECK_AMOUNT_TOLERANCE: 0.01,
  FACT_CHECK_MAX_RETRIES: 1,
  FACT_CHECK_RESAMPLE_ON_BORDERLINE: true,
} as unknown as Config;

const CATALOG = {
  get: (id: string) => (id === FACT_CHECK || id === SHIELD ? { plugin: { id, version: '1.0.0' } } : undefined),
  list: () => [],
} as unknown as PluginCatalog;

async function publishedBundle(config: Record<string, unknown>): Promise<FactCheckBundle | undefined> {
  let bundle: FactCheckBundle | undefined;
  const ctx = {
    agentId: FACT_CHECK,
    config: { get: (key: string) => config[key] },
    secrets: { get: async () => 'sk-test' },
    services: {
      get: (name: string) => (name === 'knowledgeGraph' ? {} : undefined),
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

describe('an instance configured before the rename comes up with the same protection', () => {
  let dir: string;
  let installedPath: string;
  let optOutsPath: string;
  let vault: FileSecretVault;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'safety-rename-'));
    installedPath = path.join(dir, 'installed.json');
    optOutsPath = builtInOptOutsPathFor(installedPath);
    await fs.writeFile(installedPath, JSON.stringify(oldInstalledFile(), null, 2));
    vault = new FileSecretVault(path.join(dir, 'vault.enc.json'), crypto.randomBytes(32));
    await vault.load();
    await vault.setMany(FORMER_FACT_CHECK, { anthropic_api_key: 'sk-ant-kept' });
    await vault.setMany(FORMER_SHIELD, { c1_detector_token: 'detector-secret' });
    await vault.setMany('@idaria/orchestrator', { anthropic_api_key: 'sk-ant-other' });
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  /** The boot order of `index.ts`: vault, files, then the stores load. */
  async function boot(): Promise<{ registry: FileInstalledRegistry; optOuts: FileBuiltInOptOutStore }> {
    await migrateSafetyPluginVault(vault);
    await migrateSafetyPluginFiles({ installedRegistryPath: installedPath, builtInOptOutsPath: optOutsPath });
    const registry = new FileInstalledRegistry(installedPath);
    await registry.load();
    const optOuts = new FileBuiltInOptOutStore(optOutsPath);
    await optOuts.load();
    return { registry, optOuts };
  }

  it('the shield keeps its deny-list, cleared fields and mask switch under the new id', async () => {
    const { registry } = await boot();
    assert.equal(registry.has(FORMER_SHIELD), false);
    const shield = registry.get(SHIELD);
    assert.equal(shield?.id, SHIELD);
    assert.equal(shield?.status, 'active');
    assert.equal(shield?.installed_at, '2026-11-30T10:00:00.000Z', 'the entry is moved, not seeded anew');
    assert.deepEqual(shield?.config, SHIELD_CONFIG);
  });

  it('an enforcing fact check still enforces: the seeder does not replace it and the plugin publishes enforce', async () => {
    const { registry } = await boot();
    assert.equal(registry.has(FORMER_FACT_CHECK), false);
    // The seeder runs with the environment of a fresh install (check off).
    await bootstrapFactCheckFromEnv({ registry, catalog: CATALOG, vault, config: DEFAULT_ENV_CONFIG, log: () => undefined });
    const entry = registry.get(FACT_CHECK);
    assert.deepEqual(entry?.config, {
      fact_check_enabled: 'true',
      fact_check_mode: 'enforce',
      fact_check_model: 'class:fast',
      fact_check_max_claims: 12,
      fact_check_resample_on_borderline: 'false',
      graph_tenant_id: 'tenant-1',
    });
    const bundle = await publishedBundle(entry!.config);
    assert.ok(bundle, 'factCheck@1 is published: the check is on');
    assert.equal(bundle.mode, 'enforce');
    assert.equal(bundle.resampleOnBorderline, false);
  });

  it('a stored privacy mode keeps its meaning for every plugin', async () => {
    const { registry } = await boot();
    const effective = (id: string, toolName: string): string =>
      resolveEffectivePrivacyMode({
        storedMode: registry.get(id)?.config['_privacy_mode'],
        storedScopes: registry.get(id)?.config['_privacy_bypass_scopes'],
        toolName,
        env: {},
      });
    assert.equal(registry.get('@acme/crm')?.config['_privacy_mode'], 'shielded');
    assert.equal(effective('@acme/crm', 'crm_search'), 'shielded');
    assert.equal(effective('@acme/wiki', 'wiki_get'), 'bypass');
    assert.equal(effective('@acme/mail', 'mail_list'), 'bypass');
    assert.equal(effective('@acme/mail', 'mail_read'), 'shielded');
    assert.deepEqual(registry.get('@idaria/orchestrator')?.config, { helper_model: 'class:fast' });
  });

  it('the vault scopes follow the ids, values intact, other scopes untouched', async () => {
    await boot();
    assert.equal(await vault.get(FACT_CHECK, 'anthropic_api_key'), 'sk-ant-kept');
    assert.equal(await vault.get(SHIELD, 'c1_detector_token'), 'detector-secret');
    assert.deepEqual(await vault.listKeys(FORMER_FACT_CHECK), []);
    assert.deepEqual(await vault.listKeys(FORMER_SHIELD), []);
    assert.equal(await vault.get('@idaria/orchestrator', 'anthropic_api_key'), 'sk-ant-other');
    // Survives a restart: the moved scopes are what the file holds.
    const reopened = new FileSecretVault(path.join(dir, 'vault.enc.json'), (vault as unknown as { masterKey: Buffer }).masterKey);
    await reopened.load();
    assert.equal(await reopened.get(FACT_CHECK, 'anthropic_api_key'), 'sk-ant-kept');
    assert.deepEqual(await reopened.listKeys(FORMER_FACT_CHECK), []);
  });

  it('a second boot changes nothing', async () => {
    await boot();
    const installedAfterFirst = await fs.readFile(installedPath, 'utf8');
    const vaultAfterFirst = await fs.readFile(path.join(dir, 'vault.enc.json'), 'utf8');
    const second = await migrateSafetyPluginFiles({ installedRegistryPath: installedPath, builtInOptOutsPath: optOutsPath });
    assert.deepEqual(second, { installed: [], optOuts: [] });
    assert.deepEqual(await migrateSafetyPluginVault(vault), []);
    assert.equal(await fs.readFile(installedPath, 'utf8'), installedAfterFirst);
    assert.equal(await fs.readFile(path.join(dir, 'vault.enc.json'), 'utf8'), vaultAfterFirst);
  });

  it('a plugin the administrator uninstalled is not seeded again under its new id', async () => {
    const file = oldInstalledFile();
    delete (file['agents'] as Record<string, unknown>)[FORMER_FACT_CHECK];
    await fs.writeFile(installedPath, JSON.stringify(file));
    await fs.writeFile(optOutsPath, JSON.stringify({ version: 1, uninstalled: { [FORMER_FACT_CHECK]: '2026-12-01T00:00:00.000Z' } }));
    const { registry, optOuts } = await boot();
    assert.equal(optOuts.has(FACT_CHECK), true);
    assert.equal(optOuts.has(FORMER_FACT_CHECK), false);
    await bootstrapFactCheckFromEnv({
      registry,
      catalog: CATALOG,
      vault,
      config: DEFAULT_ENV_CONFIG,
      builtInOptOuts: optOuts,
      log: () => undefined,
    });
    assert.equal(registry.has(FACT_CHECK), false, 'the uninstall mark holds under the new id');
  });

  it('an instance without the files, or without the two plugins, is left alone', async () => {
    await fs.rm(installedPath);
    assert.deepEqual(await migrateSafetyPluginFiles({ installedRegistryPath: installedPath, builtInOptOutsPath: optOutsPath }), {
      installed: [],
      optOuts: [],
    });
    await assert.rejects(fs.access(installedPath), 'no file is created');
    const plain = { version: 1, agents: { '@acme/wiki': installedEntry('@acme/wiki', { _privacy_mode: 'bypass' }) } };
    await fs.writeFile(installedPath, JSON.stringify(plain));
    await migrateSafetyPluginFiles({ installedRegistryPath: installedPath, builtInOptOutsPath: optOutsPath });
    assert.deepEqual(JSON.parse(await fs.readFile(installedPath, 'utf8')), plain);
  });

  it('an unreadable registry stops the boot instead of starting with fresh installs', async () => {
    await fs.writeFile(installedPath, '{ "version": 1, "agents": ');
    await assert.rejects(migrateSafetyPluginFiles({ installedRegistryPath: installedPath, builtInOptOutsPath: optOutsPath }));
  });
});

describe('the rename tables', () => {
  it('cover both plugins and every setup key the fact check declares', async () => {
    assert.deepEqual([...RENAMED_SAFETY_PLUGIN_IDS.entries()], [
      [FORMER_SHIELD, SHIELD],
      [FORMER_FACT_CHECK, FACT_CHECK],
    ]);
    const manifest = await fs.readFile(
      path.resolve(import.meta.dirname, '..', 'packages', 'harness-fact-check', 'manifest.yaml'),
      'utf8',
    );
    const declared = [...manifest.matchAll(/- key: "(fact_check_[a-z_]+)"/g)].map((m) => m[1]!).sort();
    assert.ok(declared.length >= 8);
    assert.deepEqual([...RENAMED_FACT_CHECK_CONFIG_KEYS.values()].sort(), declared);
  });

  it('when both ids are stored, the entry under the new id takes the configured values', () => {
    const { agents, changes } = renameInstalledAgents({
      [FORMER_SHIELD]: installedEntry(FORMER_SHIELD, { custom_terms: 'Falke' }),
      [SHIELD]: installedEntry(SHIELD, { mask_user_prompt: 'off' }),
    });
    assert.deepEqual(Object.keys(agents), [SHIELD]);
    assert.deepEqual((agents[SHIELD] as { config: unknown }).config, { mask_user_prompt: 'off', custom_terms: 'Falke' });
    assert.deepEqual(changes, [`${FORMER_SHIELD} -> ${SHIELD}`]);
  });
});
