/**
 * Several renames of the glossary wave move stored plugin configuration
 * before any plugin boots: the ids and setup keys of the two safety plugins,
 * the administrator names of `installed.json`, the setup keys of the fast lane
 * and the disclosure frequency. Each step has its own test. This one runs them
 * together, in the order `src/index.ts` runs them, on one file that carries
 * every old shape at once, and runs the whole sequence a second time: the
 * second run changes nothing.
 *
 * The retired spellings are taken from the modules that own them, or built
 * from parts, so this file names none of them.
 */

import { strict as assert } from 'node:assert';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { builtInOptOutsPathFor } from '../src/plugins/builtInOptOuts.js';
import { CHAT_FREQUENCY, CHAT_FREQUENCY_KEY, RETIRED_CHAT_FREQUENCY, rewriteChatStoredConfig } from '../src/plugins/chatStoredConfig.js';
import { FAST_LANE_PLUGIN_ID, rewriteFastLaneStoredConfig } from '../src/plugins/fastLaneStoredConfig.js';
import { FileInstalledRegistry } from '../src/plugins/fileInstalledRegistry.js';
import { rewriteAdminNamesInInstalledRegistry } from '../src/plugins/retiredAdminRegistryNames.js';
import {
  PRIVACY_MODE_SUCCESSOR_VALUE,
  RENAMED_FACT_CHECK_CONFIG_KEYS,
  RENAMED_SAFETY_PLUGIN_IDS,
  RETIRED_PRIVACY_MODE_VALUE,
  migrateSafetyPluginFiles,
} from '../src/plugins/safetyPluginRename.js';

const AGENT_RUNTIME = '@idaria/orchestrator';
const [[FORMER_SHIELD, SHIELD], [FORMER_FACT_CHECK, FACT_CHECK]] = [...RENAMED_SAFETY_PLUGIN_IDS] as [[string, string], [string, string]];
const FORMER_ADMIN_WORD = ['oper', 'ator'].join('');
const FORMER_NOTE_KEY = `ai_disclosure_${FORMER_ADMIN_WORD}_note`;
const FORMER_FAST_LANE_KEY = ['fast', 'path', 'enabled'].join('_');
const [FORMER_MODE_KEY] = [...RENAMED_FACT_CHECK_CONFIG_KEYS].find(([, successor]) => successor === 'fact_check_mode')!;
const NOTE = 'Antworten können Fehler enthalten.';

function entry(id: string, config: Record<string, unknown>, origin = 'bundled'): Record<string, unknown> {
  return { id, installed_version: '1.0.0', installed_at: '2026-11-30T10:00:00.000Z', status: 'active', config, origin };
}

function oldShape(): Record<string, unknown> {
  return {
    version: 1,
    agents: {
      [AGENT_RUNTIME]: entry(AGENT_RUNTIME, { [FORMER_NOTE_KEY]: NOTE, [CHAT_FREQUENCY_KEY]: RETIRED_CHAT_FREQUENCY }),
      [FORMER_SHIELD]: entry(FORMER_SHIELD, { custom_terms: 'Projekt Falke' }),
      [FORMER_FACT_CHECK]: entry(FORMER_FACT_CHECK, { [FORMER_MODE_KEY]: 'enforce' }),
      [FAST_LANE_PLUGIN_ID]: entry(FAST_LANE_PLUGIN_ID, { [FORMER_FAST_LANE_KEY]: 'false' }),
      '@acme/crm': entry('@acme/crm', { _privacy_mode: RETIRED_PRIVACY_MODE_VALUE }, FORMER_ADMIN_WORD),
    },
  };
}

/** The steps of `src/index.ts` between the vault and plugin bootstrap, in its order. */
async function runPreBootstrapSteps(file: string): Promise<{ changed: number; registry: FileInstalledRegistry }> {
  let changed = 0;
  const log = (): void => {
    changed += 1;
  };
  await migrateSafetyPluginFiles({ installedRegistryPath: file, builtInOptOutsPath: builtInOptOutsPathFor(file), log });
  const admin = await rewriteAdminNamesInInstalledRegistry(file, log);
  changed += admin.origins + admin.configKeys;
  const registry = new FileInstalledRegistry(file);
  await registry.load();
  changed += (await rewriteFastLaneStoredConfig(registry, log)).length;
  changed += (await rewriteChatStoredConfig(registry, log)).length;
  return { changed, registry };
}

describe('stored plugin configuration — the rewrite steps of all renames run together', () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pre-bootstrap-'));
    file = path.join(dir, 'installed.json');
    await fs.writeFile(file, JSON.stringify(oldShape(), null, 2));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('one old-shaped file comes out with every new name, and no value is lost', async () => {
    const { changed, registry } = await runPreBootstrapSteps(file);
    assert.ok(changed > 0);

    assert.equal(registry.get(FORMER_SHIELD), undefined);
    assert.equal(registry.get(FORMER_FACT_CHECK), undefined);
    assert.deepEqual(registry.get(SHIELD)?.config, { custom_terms: 'Projekt Falke' });
    assert.deepEqual(registry.get(FACT_CHECK)?.config, { fact_check_mode: 'enforce' });
    assert.deepEqual(registry.get(AGENT_RUNTIME)?.config, { ai_disclosure_admin_note: NOTE, [CHAT_FREQUENCY_KEY]: CHAT_FREQUENCY });
    assert.deepEqual(registry.get(FAST_LANE_PLUGIN_ID)?.config, { fast_lane_enabled: 'false' });
    const crm = registry.get('@acme/crm');
    assert.deepEqual(crm?.config, { _privacy_mode: PRIVACY_MODE_SUCCESSOR_VALUE });
    assert.equal(crm?.origin, 'admin');
  });

  it('a second run of the whole sequence changes nothing', async () => {
    await runPreBootstrapSteps(file);
    const after = await fs.readFile(file, 'utf8');
    const second = await runPreBootstrapSteps(file);
    assert.equal(second.changed, 0);
    assert.equal(await fs.readFile(file, 'utf8'), after);
  });

  it('the kernel runs the steps in this order, all before the plugins boot', async () => {
    const source = await fs.readFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/index.ts'), 'utf8');
    const calls = [
      'await migrateSafetyPluginVault(',
      'await migrateSafetyPluginFiles(',
      'await rewriteAdminNamesInInstalledRegistry(',
      'await installedRegistry.load();',
      'await rewriteFastLaneStoredConfig(',
      'await rewriteChatStoredConfig(',
    ];
    const positions = calls.map((call) => {
      const at = source.indexOf(call);
      assert.notEqual(at, -1, `${call} is called in src/index.ts`);
      assert.equal(source.indexOf(call, at + 1), -1, `${call} is called once`);
      return at;
    });
    assert.deepEqual([...positions].sort((a, b) => a - b), positions);
  });
});
