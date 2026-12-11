/**
 * The fast lane's setup keys follow the glossary (`fast_lane_*`). The plugin
 * keeps its id, so its stored configuration stays where it is and only the
 * keys move:
 *
 *   - the kernel rewrites them in `installed.json` before any plugin starts,
 *     so an instance that had switched the fast lane off keeps it off;
 *   - a configuration that still carries a retired key when the plugin starts
 *     refuses the activation by name (`config_key_retired`);
 *   - a blueprint manifest that still omits the feature under its old value
 *     is refused by name.
 *
 * The retired keys are read from the one module of the package that spells
 * them; this file adds the retired omission value, which a manifest spells.
 */

import { strict as assert } from 'node:assert';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { createLearnedPlanStore } from '../packages/harness-plugin-fast-lane/src/learnedPlanStore.js';
import { activate } from '../packages/harness-plugin-fast-lane/src/plugin.js';
import {
  assertNoRetiredConfigKey,
  RETIRED_CONFIG_KEYS,
  RetiredConfigKeyError,
} from '../packages/harness-plugin-fast-lane/src/retiredConfigKeys.js';
import { createFastLaneService, type FastLaneService } from '../packages/harness-plugin-fast-lane/src/service.js';
import { classifyActivationError, isAdministratorBlockedActivation } from '../src/plugins/activationFailure.js';
import { readBlueprintManifest } from '../src/plugins/blueprintManifest.js';
import {
  FAST_LANE_PLUGIN_ID,
  fastLaneConfigWithCurrentKeys,
  rewriteFastLaneStoredConfig,
} from '../src/plugins/fastLaneStoredConfig.js';
import { FileInstalledRegistry } from '../src/plugins/fileInstalledRegistry.js';
import { retiredManifestNameOf } from '../src/plugins/retiredManifestNames.js';
import { fakePluginContext } from './_helpers/fakePluginContext.js';

/** The retired spelling of a current setup key. */
function retiredKeyOf(current: string): string {
  const hit = [...RETIRED_CONFIG_KEYS].find(([, successor]) => successor === current);
  assert.ok(hit, `${current} has no retired spelling`);
  return hit[0];
}

const RETIRED_TOOLS = retiredKeyOf('fast_lane_tools');
const RETIRED_CHANNELS = retiredKeyOf('fast_lane_channels');
const RETIRED_GENERIC = retiredKeyOf('fast_lane_generic_tools');

function serviceOver(config: Readonly<Record<string, unknown>>): FastLaneService {
  return createFastLaneService({
    config: { get: <T>(key: string): T | undefined => config[key] as T | undefined },
    model: 'class:fast',
    privacyShield: () => undefined,
    privacyForced: () => false,
    log: () => undefined,
    plans: createLearnedPlanStore({ log: () => undefined }),
  });
}

describe('fast lane — stored setup keys are moved before plugin bootstrap', () => {
  let dir: string;
  let file: string;

  async function writeInstalled(config: Record<string, unknown>): Promise<void> {
    const entry = {
      id: FAST_LANE_PLUGIN_ID,
      installed_version: '0.7.0',
      installed_at: '2026-11-01T00:00:00.000Z',
      status: 'active',
      config,
    };
    await fs.writeFile(file, JSON.stringify({ version: 1, agents: { [FAST_LANE_PLUGIN_ID]: entry } }), 'utf8');
  }

  async function loaded(): Promise<FileInstalledRegistry> {
    const registry = new FileInstalledRegistry(file);
    await registry.load();
    return registry;
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fast-lane-config-'));
    file = path.join(dir, 'installed.json');
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('the plugin id is the frozen one, and every setup field of the manifest has a retired spelling', async () => {
    assert.equal(FAST_LANE_PLUGIN_ID, '@idaria/fast-path');
    const manifest = await fs.readFile(
      path.resolve(import.meta.dirname, '..', 'packages', 'harness-plugin-fast-lane', 'manifest.yaml'),
      'utf8',
    );
    const declared = [...manifest.matchAll(/^\s+- key: "([a-z_]+)"$/gm)].map((m) => m[1]!).sort();
    assert.deepEqual([...RETIRED_CONFIG_KEYS.values()].sort(), declared, 'a setup field without a retired spelling would not be refused');
    for (const key of declared) assert.match(key, /^fast_lane_/);
  });

  it('an instance that had emptied the tool list and set the channels to none keeps the fast lane off', async () => {
    await writeInstalled({ [RETIRED_TOOLS]: '', [RETIRED_CHANNELS]: 'none', [RETIRED_GENERIC]: false, unrelated: 'kept' });

    // What a kernel that only ignored the retired keys would run: the fast lane, switched on.
    const ignored = serviceOver({ unrelated: 'kept' });
    assert.equal(ignored.enabled, true, 'the default is on, which is why the keys have to be moved');

    const logs: string[] = [];
    const registry = await loaded();
    const moved = await rewriteFastLaneStoredConfig(registry, (m) => logs.push(m));
    assert.deepEqual(moved.sort(), [RETIRED_CHANNELS, RETIRED_GENERIC, RETIRED_TOOLS].sort());
    assert.equal(logs.length, 1);

    // Read back from disk, as the next boot does.
    const stored: Readonly<Record<string, unknown>> = (await loaded()).get(FAST_LANE_PLUGIN_ID)!.config;
    assert.deepEqual({ ...stored }, {
      unrelated: 'kept',
      fast_lane_tools: '',
      fast_lane_channels: 'none',
      fast_lane_generic_tools: false,
    });
    assert.doesNotThrow(() => assertNoRetiredConfigKey((key) => stored[key]));

    const service = serviceOver(stored);
    assert.equal(service.enabled, false, 'the emptied tool list is still the kill switch');
    assert.equal(service.genericToolsEnabled, false);
    for (const channel of ['web', 'teams', 'canvas']) assert.equal(service.channelEnabled(channel), false, channel);
  });

  it('the channel switch alone survives too', async () => {
    await writeInstalled({ [RETIRED_CHANNELS]: 'none' });
    await rewriteFastLaneStoredConfig(await loaded(), () => undefined);
    const service = serviceOver((await loaded()).get(FAST_LANE_PLUGIN_ID)!.config);
    assert.equal(service.enabled, true);
    assert.equal(service.channelEnabled('web'), false);
  });

  it('is idempotent, and leaves a record without retired keys and a missing record alone', async () => {
    await writeInstalled({ [RETIRED_TOOLS]: 'odoo_query' });
    const registry = await loaded();
    assert.equal((await rewriteFastLaneStoredConfig(registry, () => undefined)).length, 1);
    const before = await fs.readFile(file, 'utf8');
    assert.deepEqual(await rewriteFastLaneStoredConfig(registry, () => undefined), []);
    assert.deepEqual(await rewriteFastLaneStoredConfig(await loaded(), () => undefined), []);
    assert.equal(await fs.readFile(file, 'utf8'), before, 'nothing was written the second time');

    await fs.rm(file);
    assert.deepEqual(await rewriteFastLaneStoredConfig(await loaded(), () => undefined), []);
  });

  it('where both spellings are stored the current one wins and the retired one is dropped', () => {
    assert.deepEqual(
      fastLaneConfigWithCurrentKeys({ [RETIRED_TOOLS]: 'odoo_query', fast_lane_tools: '', other: 1 }),
      { fast_lane_tools: '', other: 1 },
    );
    assert.equal(fastLaneConfigWithCurrentKeys({ fast_lane_tools: '' }), undefined);
  });
});

describe('fast lane — a retired setup key refuses the activation by name', () => {
  it('every retired key names its successor', () => {
    assert.equal(RETIRED_CONFIG_KEYS.size, 9);
    for (const [retired, successor] of RETIRED_CONFIG_KEYS) {
      assert.throws(
        () => assertNoRetiredConfigKey((key) => (key === retired ? '' : undefined)),
        (err: unknown) => {
          assert.ok(err instanceof RetiredConfigKeyError);
          assert.equal(err.retiredKey, retired);
          assert.equal(err.successorKey, successor);
          assert.ok(err.message.includes(`'${retired}' was renamed to '${successor}'`));
          assert.ok(err.message.includes(`Set '${successor}' and remove '${retired}'`));
          return true;
        },
      );
    }
  });

  it('the real activate() refuses first and publishes nothing; the kernel classifies it as config_key_retired', async () => {
    const { ctx, provided } = fakePluginContext({ config: { [RETIRED_TOOLS]: '' }, services: {} });
    await assert.rejects(activate(ctx), (err: unknown) => {
      assert.ok(err instanceof RetiredConfigKeyError);
      assert.equal(classifyActivationError(err), 'config_key_retired');
      assert.equal(isAdministratorBlockedActivation(err), true);
      return true;
    });
    assert.equal(provided.size, 0, 'refused before the service was published');
  });

  it('the control: with the current key the same context is activated, switched off', async () => {
    const { ctx, provided } = fakePluginContext({ config: { fast_lane_tools: '' }, services: {} });
    const handle = await activate(ctx);
    const service = provided.get('fastLane') as FastLaneService | undefined;
    assert.ok(service, 'fastLane@1 is published under its new name');
    assert.equal(service.enabled, false);
    await handle.close();
  });
});

describe('fast lane — the retired omission value is refused by name', () => {
  // The value a blueprint manifest of the time before the rename spells.
  const RETIRED_OMISSION = ['fast', 'path'].join('_');

  it('omits naming the retired value says what to write', () => {
    const read = readBlueprintManifest({ id: 'coach', omits: ['memory', RETIRED_OMISSION] });
    assert.ok('error' in read);
    assert.match(read.error, new RegExp(`blueprint\\.omits names '${RETIRED_OMISSION}', which is called 'fast_lane'`));
    assert.match(read.error, /rename it in the manifest/);
  });

  it('omission_reasons keyed by the retired value is refused the same way', () => {
    const read = readBlueprintManifest({ id: 'coach', omits: ['fast_lane'], omission_reasons: { [RETIRED_OMISSION]: 'no lookups' } });
    assert.ok('error' in read);
    assert.match(read.error, new RegExp(`blueprint\\.omission_reasons names '${RETIRED_OMISSION}', which is called 'fast_lane'`));
  });

  it('upload, install and boot get the same named refusal', () => {
    const retired = retiredManifestNameOf({ identity: { kind: 'blueprint' }, blueprint: { id: 'coach', omits: [RETIRED_OMISSION] } });
    assert.equal(retired?.reason, 'retired_manifest_name');
    assert.equal(retired?.field, 'blueprint.omits');
    assert.equal(retired?.name, RETIRED_OMISSION);
    assert.equal(retired?.renamedTo, 'fast_lane');
  });

  it('the control: the current value is accepted', () => {
    const read = readBlueprintManifest({ id: 'coach', omits: ['fast_lane'] });
    assert.ok(!('error' in read), 'error' in read ? read.error : '');
  });
});
