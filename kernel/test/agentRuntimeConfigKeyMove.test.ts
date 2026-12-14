/**
 * The stored configuration of the agent runtime plugin on an instance that was
 * set up before the runtime's keys lost their prefix: the first boot seeded
 * the three keys under their old names on every instance, so every instance
 * has them. Before the plugin is activated the kernel moves them, and what
 * the administrator had chosen survives: the pinned model, the token budget,
 * and above all per-turn routing that was switched off.
 *
 * The retired keys are never spelled here; they are read from the one module
 * that spells them.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  assertNoRetiredConfigKey,
  RETIRED_AGENT_RUNTIME_CONFIG_KEYS,
} from '../packages/harness-agent-runtime/src/retiredConfigKeys.js';
import { moveRetiredAgentRuntimeConfigKeys } from '../src/plugins/agentRuntimeConfigKeys.js';
import { AGENT_RUNTIME_PLUGIN_ID } from '../src/plugins/capabilityPlugins.js';
import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';

const [[OLD_MODEL], [OLD_MAX_TOKENS], [OLD_ROUTING]] = [...RETIRED_AGENT_RUNTIME_CONFIG_KEYS.entries()] as [
  [string, string],
  [string, string],
  [string, string],
];

async function registryWith(config: Record<string, unknown>): Promise<InMemoryInstalledRegistry> {
  const registry = new InMemoryInstalledRegistry();
  await registry.register({
    id: AGENT_RUNTIME_PLUGIN_ID,
    installed_version: '0.1.0',
    installed_at: '2026-01-01T00:00:00.000Z',
    status: 'active',
    origin: 'bundled',
    config,
  });
  return registry;
}

describe('stored config keys of the agent runtime are moved before activation', () => {
  it('an old-shaped configuration keeps every value under the new key, and the old keys are gone', async () => {
    const registry = await registryWith({
      [OLD_MODEL]: 'class:balanced',
      [OLD_MAX_TOKENS]: '48000',
      [OLD_ROUTING]: 'false',
      max_tool_iterations: '12',
      model_routing_simple_model: 'haiku',
    });
    const log: string[] = [];
    const moved = await moveRetiredAgentRuntimeConfigKeys(registry, (m) => log.push(m));
    assert.equal(moved.length, 3);
    assert.deepEqual(registry.get(AGENT_RUNTIME_PLUGIN_ID)?.config, {
      model: 'class:balanced',
      max_tokens: '48000',
      model_routing: 'false',
      max_tool_iterations: '12',
      model_routing_simple_model: 'haiku',
    });
    assert.equal(log.length, 1);
    // The plugin's own check, which would refuse activation, now passes.
    const config = registry.get(AGENT_RUNTIME_PLUGIN_ID)!.config!;
    assert.doesNotThrow(() => assertNoRetiredConfigKey((key) => config[key]));
  });

  it('is idempotent: a second run changes nothing and logs nothing', async () => {
    const registry = await registryWith({ [OLD_ROUTING]: 'false' });
    await moveRetiredAgentRuntimeConfigKeys(registry);
    const after = registry.get(AGENT_RUNTIME_PLUGIN_ID)?.config;
    const log: string[] = [];
    assert.deepEqual(await moveRetiredAgentRuntimeConfigKeys(registry, (m) => log.push(m)), []);
    assert.deepEqual(registry.get(AGENT_RUNTIME_PLUGIN_ID)?.config, after);
    assert.deepEqual(log, []);
  });

  it('a value already stored under the new key wins; the old key is dropped', async () => {
    const registry = await registryWith({ [OLD_MODEL]: 'class:fast', model: 'class:frontier' });
    await moveRetiredAgentRuntimeConfigKeys(registry);
    assert.deepEqual(registry.get(AGENT_RUNTIME_PLUGIN_ID)?.config, { model: 'class:frontier' });
  });

  it('leaves a current configuration and an instance without the plugin alone', async () => {
    const current = await registryWith({ model: 'class:frontier', model_routing: 'true' });
    assert.deepEqual(await moveRetiredAgentRuntimeConfigKeys(current), []);
    assert.deepEqual(current.get(AGENT_RUNTIME_PLUGIN_ID)?.config, { model: 'class:frontier', model_routing: 'true' });
    assert.deepEqual(await moveRetiredAgentRuntimeConfigKeys(new InMemoryInstalledRegistry()), []);
  });
});
