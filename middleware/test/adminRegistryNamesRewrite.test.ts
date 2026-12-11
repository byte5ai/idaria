/**
 * The administrator is `admin` in code — the two names `installed.json`
 * stored under the former word are moved before the registry is loaded:
 * the install origin, and the config key of the administrator's own sentence
 * in the AI disclosure. Without the move the note would vanish from every
 * answer without a word, which is the failure this test is here to prevent.
 *
 * The old names are spelled here only to write a file in the old shape.
 */

import { strict as assert } from 'node:assert';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { resolveAiDisclosureSetup } from '@idaria/orchestrator';

import { FileInstalledRegistry } from '../src/plugins/fileInstalledRegistry.js';
import { loadManifestFromPath } from '../src/plugins/manifestLoader.js';
import { rewriteAdminNames, rewriteAdminNamesInInstalledRegistry } from '../src/plugins/retiredAdminRegistryNames.js';

const AGENT_RUNTIME = '@idaria/orchestrator';
const NOTE = 'Antworten können Fehler enthalten. Fragen an it@example.com.';
const MANIFEST = path.resolve(import.meta.dirname, '../packages/harness-agent-runtime/manifest.yaml');

function oldShape(): unknown {
  return {
    version: 1,
    agents: {
      [AGENT_RUNTIME]: {
        id: AGENT_RUNTIME,
        installed_version: '1.0.0',
        installed_at: '2026-11-01T00:00:00.000Z',
        status: 'active',
        origin: 'bundled',
        config: { ai_disclosure_level: 'standard', ai_disclosure_operator_note: NOTE },
      },
      '@acme/integration-crm': {
        id: '@acme/integration-crm',
        installed_version: '2.1.0',
        installed_at: '2026-11-02T00:00:00.000Z',
        status: 'active',
        origin: 'operator',
        // A plugin's own key of the same spelling is not the kernel's to move.
        config: { ai_disclosure_operator_note: 'theirs' },
      },
      '@acme/tool-before-origin': {
        id: '@acme/tool-before-origin',
        installed_version: '0.3.0',
        installed_at: '2026-06-01T00:00:00.000Z',
        status: 'inactive',
        config: {},
      },
    },
  };
}

describe('installed.json — the administrator names are moved before bootstrap', () => {
  let dir: string;
  let file: string;
  const logged: string[] = [];
  const log = (line: string): void => void logged.push(line);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'admin-registry-'));
    file = path.join(dir, 'installed.json');
    logged.length = 0;
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("the administrator's disclosure note survives the update and reaches the agent runtime", async () => {
    await fs.writeFile(file, JSON.stringify(oldShape(), null, 2));

    const result = await rewriteAdminNamesInInstalledRegistry(file, log);
    assert.deepEqual(result, { origins: 1, configKeys: 1 });

    // What the kernel does next at boot: load the registry, hand the plugin its config.
    const registry = new FileInstalledRegistry(file);
    await registry.load();
    const config = registry.get(AGENT_RUNTIME)?.config ?? {};
    assert.equal(config['ai_disclosure_admin_note'], NOTE);
    assert.ok(!('ai_disclosure_operator_note' in config), 'the old key is gone from the file');
    const setup = resolveAiDisclosureSetup((key) => config[key]);
    assert.equal(setup?.adminNote, NOTE, 'the plugin reads the note under the new key');
    assert.equal(setup?.level, 'standard', 'the other disclosure settings are untouched');
  });

  it('the setup field of the plugin is the key the note was moved to', async () => {
    const entry = await loadManifestFromPath(MANIFEST);
    const keys = (entry?.plugin.setup_fields ?? []).map((field) => field.key);
    assert.ok(keys.includes('ai_disclosure_admin_note'));
    assert.ok(!keys.includes('ai_disclosure_operator_note'));
  });

  it("an administrator's install keeps its origin under the new value", async () => {
    await fs.writeFile(file, JSON.stringify(oldShape(), null, 2));
    await rewriteAdminNamesInInstalledRegistry(file, log);
    const registry = new FileInstalledRegistry(file);
    await registry.load();
    assert.equal(registry.get('@acme/integration-crm')?.origin, 'admin');
    assert.equal(registry.get(AGENT_RUNTIME)?.origin, 'bundled');
    assert.equal(registry.get('@acme/tool-before-origin')?.origin, undefined, 'an unknown origin stays unknown');
    assert.deepEqual(
      registry.get('@acme/integration-crm')?.config,
      { ai_disclosure_operator_note: 'theirs' },
      "another plugin's config is not rewritten",
    );
    assert.match(logged.join('\n'), /1 install origin\(s\) to 'admin', 1 config key\(s\)/);
  });

  it('is idempotent: a second run finds nothing and does not write the file', async () => {
    await fs.writeFile(file, JSON.stringify(oldShape(), null, 2));
    await rewriteAdminNamesInInstalledRegistry(file, log);
    const after = await fs.readFile(file, 'utf8');
    const stamp = new Date('2026-01-01T00:00:00Z');
    await fs.utimes(file, stamp, stamp);

    assert.deepEqual(await rewriteAdminNamesInInstalledRegistry(file, log), { origins: 0, configKeys: 0 });
    assert.equal(await fs.readFile(file, 'utf8'), after);
    assert.equal((await fs.stat(file)).mtime.getTime(), stamp.getTime(), 'not written again');
    assert.deepEqual(await fs.readdir(dir), ['installed.json'], 'no temporary file is left behind');
  });

  it('a note already stored under the new key wins over a leftover old one', () => {
    const doc = {
      version: 1,
      agents: {
        [AGENT_RUNTIME]: { config: { ai_disclosure_admin_note: 'new', ai_disclosure_operator_note: 'old' } },
      },
    };
    assert.deepEqual(rewriteAdminNames(doc), { origins: 0, configKeys: 1 });
    assert.deepEqual(doc.agents[AGENT_RUNTIME].config, { ai_disclosure_admin_note: 'new' });
  });

  it('a fresh instance without the file, and a file that does not parse, are left alone', async () => {
    assert.deepEqual(await rewriteAdminNamesInInstalledRegistry(file, log), { origins: 0, configKeys: 0 });
    await assert.rejects(fs.access(file), 'no file is created');

    await fs.writeFile(file, '{ not json');
    assert.deepEqual(await rewriteAdminNamesInInstalledRegistry(file, log), { origins: 0, configKeys: 0 });
    assert.equal(await fs.readFile(file, 'utf8'), '{ not json', 'the registry reports it on load');
  });
});
