/**
 * US5 / T023 — hot-reload acceptance tests.
 *
 * Drives a real `AgentRuntimeRegistry` against a mutable fake `ConfigStore`
 * and asserts:
 *
 *  1. SC-001 / SC-002 — adding/removing an Agent leaves the other Agents'
 *     `AgentRuntime` instances untouched (zero downtime).
 *  2. T020 — `diffSnapshots` emits the expected minimal action set for
 *     each mutation kind (add, remove, rebuild on an instructions edit,
 *     update on a binding change).
 *  3. T022 — a throw inside one diff action does not abort the rest of
 *     the diff (per-Agent isolation).
 *  4. Idempotent reload: a `reload()` against an unchanged snapshot yields
 *     zero actions.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import Anthropic from '@anthropic-ai/sdk';
import { InMemoryNudgeRegistry } from '@idaria/plugin-api';
import type {
  EntityRefBus,
  KnowledgeGraph,
  MemoryStore,
} from '@idaria/plugin-api';

import type { AgentRuntimeDeps } from '../packages/harness-agent-runtime/src/buildAgentRuntime.js';
import type { NativeToolRegistry } from '../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import { diffSnapshots } from '../packages/harness-agent-runtime/src/registry/applyDiff.js';
import {
  type AgentRow,
  type ConfigSnapshot,
  type ConfigStore,
} from '../packages/harness-agent-runtime/src/registry/configStore.js';
import {
  AgentRuntimeRegistry,
  type PluginCapabilityLookup,
} from '../packages/harness-agent-runtime/src/registry/index.js';

function fakeNativeToolRegistry(): NativeToolRegistry {
  const names = new Set<string>();
  return {
    has: (name: string) => names.has(name),
    register: (name: string) => {
      names.add(name);
      return () => names.delete(name);
    },
  } as unknown as NativeToolRegistry;
}

function deps(): AgentRuntimeDeps {
  return {
    client: new Anthropic({ apiKey: 'test-key' }),
    knowledgeGraph: {} as KnowledgeGraph,
    memoryStore: {} as MemoryStore,
    entityRefBus: {} as EntityRefBus,
    nativeToolRegistry: fakeNativeToolRegistry(),
    nudgeRegistry: new InMemoryNudgeRegistry(),
    responseGuard: () => undefined,
    privacyShield: () => undefined,
  };
}

function agent(slug: string, id: string, overrides: Partial<AgentRow> = {}): AgentRow {
  return {
    id,
    slug,
    name: slug,
    description: null,
    privacyProfile: 'default',
    status: 'enabled',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  };
}

class MutableFakeStore implements Pick<ConfigStore, 'loadSnapshot'> {
  private snapshot: ConfigSnapshot;

  constructor(initial: ConfigSnapshot) {
    this.snapshot = initial;
  }

  set(snap: ConfigSnapshot): void {
    this.snapshot = snap;
  }

  loadSnapshot(): Promise<ConfigSnapshot> {
    return Promise.resolve(this.snapshot);
  }
}

const baseSnapshot: ConfigSnapshot = {
  agents: [
    agent('public', '00000000-0000-0000-0000-000000000001'),
    agent('general', '00000000-0000-0000-0000-000000000002'),
  ],
  agentPlugins: [],
  channelBindings: [],
};

test('SC-001/SC-002: removing one Agent does NOT touch the other Agent\'s AgentRuntime', async () => {
  const store = new MutableFakeStore(baseSnapshot);
  const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
  });
  await registry.start();

  const publicBefore = registry.get('public')!.built.agentRuntime;
  const generalBefore = registry.get('general')!.built.agentRuntime;

  // Drop the `general` Agent in the next snapshot.
  store.set({
    ...baseSnapshot,
    agents: [agent('public', '00000000-0000-0000-0000-000000000001')],
  });
  const plan = await registry.reload();

  assert.equal(plan.actions.length, 1);
  assert.equal(plan.actions[0]!.kind, 'remove');
  assert.equal(
    registry.get('public')!.built.agentRuntime,
    publicBefore,
    'public AgentRuntime instance is unchanged after the diff',
  );
  assert.equal(registry.get('general'), undefined);
  // sanity — `general`'s previous AgentRuntime handle is unreachable from
  // the registry, but the reference we held is still a live JS object.
  assert.ok(generalBefore);
});

test('SC-001/SC-002: adding a new Agent leaves existing Agents instances untouched', async () => {
  const store = new MutableFakeStore({
    ...baseSnapshot,
    agents: [agent('public', '00000000-0000-0000-0000-000000000001')],
  });
  const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
  });
  await registry.start();

  const publicBefore = registry.get('public')!.built.agentRuntime;

  store.set(baseSnapshot);
  const plan = await registry.reload();

  assert.equal(plan.actions.length, 1);
  assert.equal(plan.actions[0]!.kind, 'add');
  assert.equal(
    registry.get('public')!.built.agentRuntime,
    publicBefore,
    'public AgentRuntime instance is unchanged after adding general',
  );
  assert.ok(registry.get('general'));
});

test('T020: an instructions edit emits a rebuild action and replaces the agent runtime', async () => {
  const store = new MutableFakeStore(baseSnapshot);
  const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
  });
  await registry.start();

  const publicBefore = registry.get('public')!.built.agentRuntime;

  store.set({
    ...baseSnapshot,
    agents: [
      agent('public', '00000000-0000-0000-0000-000000000001', {
        instructions: 'x',
      }),
      agent('general', '00000000-0000-0000-0000-000000000002'),
    ],
  });
  const plan = await registry.reload();

  const rebuilds = plan.actions.filter((a) => a.kind === 'rebuild');
  assert.equal(rebuilds.length, 1);
  assert.equal(rebuilds[0]!.kind === 'rebuild' && rebuilds[0]!.agent.slug, 'public');
  assert.notEqual(registry.get('public')!.built.agentRuntime, publicBefore);
});

const SEO_PLUGIN = '@idaria/agent-seo-analyst';

function pluginRow(agentId: string, pluginId: string, enabled = true) {
  return { agentId, pluginId, config: {}, enabled, createdAt: new Date(0) };
}

/**
 * A grant reaches the running Agent only through a BUILD.
 *
 * The granted plugin set is baked into the `AgentRuntime` twice: as the
 * `grantedPluginIds` its dispatch gate checks, and as the domain tools the
 * kernel hydrates from `onAgentBuilt` — which only `add`/`rebuild` fire. So a
 * metadata-only `update` left the administrator's change persisted, reported as
 * saved, and inert until the next process start.
 *
 * These two tests pin both directions, because only one of them is merely
 * annoying. Granting late means a capability arrives after a restart nobody
 * asked for; revoking late means a capability the administrator took away is still
 * live — the same privilege escalation as #984, just on a timer.
 */
test('granting a plugin rebuilds the agent runtime (the grant must not wait for a restart)', async () => {
  const store = new MutableFakeStore(baseSnapshot);
  const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
  });
  await registry.start();

  const publicBefore = registry.get('public')!.built.agentRuntime;

  store.set({
    ...baseSnapshot,
    agentPlugins: [pluginRow('00000000-0000-0000-0000-000000000001', SEO_PLUGIN)],
  });
  const plan = await registry.reload();

  assert.equal(plan.actions.length, 1);
  const action = plan.actions[0]!;
  assert.equal(action.kind, 'rebuild');
  assert.match(
    action.kind === 'rebuild' ? action.reason : '',
    /plugin_grants/,
    'the reason names the grant change, so the log says why the agent restarted',
  );
  assert.notEqual(
    registry.get('public')!.built.agentRuntime,
    publicBefore,
    'a fresh AgentRuntime is what carries the new grant + tool surface',
  );
  assert.deepEqual(
    registry.get('public')!.plugins.map((p) => p.pluginId),
    [SEO_PLUGIN],
    'plugin list is refreshed on the ActiveAgent metadata',
  );
});

test('revoking a plugin rebuilds too — a withdrawn capability must stop working now', async () => {
  const granted: ConfigSnapshot = {
    ...baseSnapshot,
    agentPlugins: [pluginRow('00000000-0000-0000-0000-000000000001', SEO_PLUGIN)],
  };
  const store = new MutableFakeStore(granted);
  const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
  });
  await registry.start();

  const publicBefore = registry.get('public')!.built.agentRuntime;

  store.set(baseSnapshot);
  const plan = await registry.reload();

  assert.equal(plan.actions.length, 1);
  assert.equal(plan.actions[0]!.kind, 'rebuild');
  assert.notEqual(registry.get('public')!.built.agentRuntime, publicBefore);
  assert.deepEqual(registry.get('public')!.plugins, []);
});

test('disabling a granted plugin counts as a revocation, not a metadata edit', async () => {
  // `enabled: false` is the UI's toggle. The diff groups on the ENABLED rows,
  // so a flip has to read as a set change and not as "same row, new column".
  const granted: ConfigSnapshot = {
    ...baseSnapshot,
    agentPlugins: [pluginRow('00000000-0000-0000-0000-000000000001', SEO_PLUGIN)],
  };
  const store = new MutableFakeStore(granted);
  const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
  });
  await registry.start();

  store.set({
    ...baseSnapshot,
    agentPlugins: [
      pluginRow('00000000-0000-0000-0000-000000000001', SEO_PLUGIN, false),
    ],
  });
  const plan = await registry.reload();

  assert.equal(plan.actions.length, 1);
  assert.equal(plan.actions[0]!.kind, 'rebuild');
});

test('T020: a binding-only change still emits a cheap update, not a rebuild', async () => {
  // The `update` path keeps its reason to exist: channel bindings decide WHERE
  // an agent is reachable, never WHAT it may do, so routing changes must not
  // cost every live session its agent runtime.
  const store = new MutableFakeStore(baseSnapshot);
  const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
  });
  await registry.start();

  const publicBefore = registry.get('public')!.built.agentRuntime;

  store.set({
    ...baseSnapshot,
    channelBindings: [
      {
        agentId: '00000000-0000-0000-0000-000000000001',
        channelType: 'teams',
        channelKey: '19:abc@thread.skype',
        createdAt: new Date(0),
      },
    ],
  });
  const plan = await registry.reload();

  assert.equal(plan.actions.length, 1);
  assert.equal(plan.actions[0]!.kind, 'update');
  assert.equal(
    registry.get('public')!.built.agentRuntime,
    publicBefore,
    'update should NOT replace the agent runtime instance',
  );
});

test('T020: an idempotent reload (no DB change) emits zero actions', async () => {
  const store = new MutableFakeStore(baseSnapshot);
  const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
  });
  await registry.start();

  const plan = await registry.reload();
  assert.equal(plan.actions.length, 0);
});

test('#2055: a default-agent entry change rebuilds nothing, yet routing follows it on reload', async () => {
  const store = new MutableFakeStore(baseSnapshot);
  const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
  });
  await registry.start();
  const publicBefore = registry.get('public')!.built.agentRuntime;
  assert.equal(registry.instanceDefaultSlug(), undefined);

  store.set({
    ...baseSnapshot,
    defaultEntries: [
      {
        id: 'entry-instance',
        principal: null,
        channelType: null,
        agentId: '00000000-0000-0000-0000-000000000002',
        updatedBy: null,
        updatedAt: new Date(1),
      },
    ],
  });
  const plan = await registry.reload();

  assert.equal(plan.actions.length, 0, 'routing tables are not agent config');
  assert.equal(registry.get('public')!.built.agentRuntime, publicBefore);
  assert.equal(registry.instanceDefaultSlug(), 'general');
  assert.equal(
    registry.routingView().defaultEntries()[0]?.agentId,
    '00000000-0000-0000-0000-000000000002',
  );
});

test('OM-95: consecutive reconciles quarantine the same dead binding only once', async () => {
  const binding = Object.freeze(pluginRow(baseSnapshot.agents[0]!.id, SEO_PLUGIN));
  const snapshot: ConfigSnapshot = Object.freeze({
    ...baseSnapshot,
    agentPlugins: Object.freeze([binding]),
  });
  const store = new MutableFakeStore(snapshot);
  const logged: Array<{ msg: string; fields?: Record<string, unknown> }> = [];
  const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
    pluginLookup: { isMultiInstance: () => true, isInstalled: () => false },
    log: (msg, fields) => logged.push({ msg, ...(fields ? { fields } : {}) }),
  });

  await registry.reload();
  const publicBefore = registry.get('public')!.built.agentRuntime;
  const logCount = logged.length;
  const plan = await registry.reload();

  assert.equal(plan.actions.length, 0);
  assert.equal(logged.length, logCount, 'an unchanged quarantine emits no log lines');
  assert.equal(registry.get('public')!.built.agentRuntime, publicBefore);
  assert.equal(binding.enabled, true, 'even repeated quarantine never mutates the DB snapshot');
  assert.equal(registry.get('public')!.plugins[0]!.enabled, false);
  assert.deepEqual(
    logged.filter((entry) => entry.msg === 'registry: plugin not installed — disabling binding'),
    [{ msg: 'registry: plugin not installed — disabling binding', fields: { agentId: binding.agentId, pluginId: SEO_PLUGIN } }],
  );
  assert.deepEqual(
    logged.filter((entry) => entry.msg === 'registry: quarantined unsatisfiable plugin binding(s)').map((entry) => entry.fields),
    [{ newlyQuarantined: 1, noLongerQuarantined: 0, totalQuarantined: 1 }],
  );
});

test('OM-95: a recovered plugin clears quarantine memory and a later disappearance logs again', async () => {
  const snapshot: ConfigSnapshot = {
    ...baseSnapshot,
    agentPlugins: [pluginRow(baseSnapshot.agents[0]!.id, SEO_PLUGIN)],
  };
  const store = new MutableFakeStore(snapshot);
  const logged: Array<{ msg: string; fields?: Record<string, unknown> }> = [];
  let installed = false;
  const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
    pluginLookup: { isMultiInstance: () => true, isInstalled: () => installed },
    log: (msg, fields) => logged.push({ msg, ...(fields ? { fields } : {}) }),
  });

  await registry.start();
  installed = true;
  await registry.reload();
  assert.equal(registry.get('public')!.plugins[0], snapshot.agentPlugins[0], 'recovery restores the untouched enabled row');
  const recoveredLogCount = logged.length;
  await registry.reload();
  assert.equal(logged.length, recoveredLogCount, 'stable recovery is silent too');
  installed = false;
  await registry.reload();

  assert.equal(registry.get('public')!.plugins[0]!.enabled, false);
  assert.equal(logged.filter((entry) => entry.msg === 'registry: plugin not installed — disabling binding').length, 2);
  assert.deepEqual(
    logged.filter((entry) => entry.msg === 'registry: quarantined unsatisfiable plugin binding(s)').map((entry) => entry.fields),
    [
      { newlyQuarantined: 1, noLongerQuarantined: 0, totalQuarantined: 1 },
      { newlyQuarantined: 0, noLongerQuarantined: 1, totalQuarantined: 0 },
      { newlyQuarantined: 1, noLongerQuarantined: 0, totalQuarantined: 1 },
    ],
  );
});

test('OM-95: removed and explicitly disabled bindings leave quarantine memory', async () => {
  for (const removed of [true, false]) {
    const binding = pluginRow(baseSnapshot.agents[0]!.id, SEO_PLUGIN);
    const snapshot: ConfigSnapshot = { ...baseSnapshot, agentPlugins: [binding] };
    const store = new MutableFakeStore(snapshot);
    const logged: Array<{ msg: string; fields?: Record<string, unknown> }> = [];
    const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
      defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
      pluginLookup: { isMultiInstance: () => true, isInstalled: () => false },
      log: (msg, fields) => logged.push({ msg, ...(fields ? { fields } : {}) }),
    });

    await registry.start();
    store.set({ ...snapshot, agentPlugins: removed ? [] : [{ ...binding, enabled: false }] });
    await registry.reload();
    const clearedLogCount = logged.length;
    await registry.reload();
    assert.equal(logged.length, clearedLogCount, 'empty quarantine remains silent');
    store.set(snapshot);
    await registry.reload();

    assert.equal(logged.filter((entry) => entry.msg === 'registry: plugin not installed — disabling binding').length, 2);
    assert.deepEqual(
      logged.filter((entry) => entry.msg === 'registry: quarantined unsatisfiable plugin binding(s)').map((entry) => entry.fields),
      [
        { newlyQuarantined: 1, noLongerQuarantined: 0, totalQuarantined: 1 },
        { newlyQuarantined: 0, noLongerQuarantined: 1, totalQuarantined: 0 },
        { newlyQuarantined: 1, noLongerQuarantined: 0, totalQuarantined: 1 },
      ],
    );
  }
});

test('OM-95: losing the installation lookup clears quarantine memory without altering the snapshot', async () => {
  for (const missingPluginLookup of [true, false]) {
    const snapshot: ConfigSnapshot = {
      ...baseSnapshot,
      agentPlugins: [pluginRow(baseSnapshot.agents[0]!.id, SEO_PLUGIN)],
    };
    const store = new MutableFakeStore(snapshot);
    const logged: string[] = [];
    let lookup: PluginCapabilityLookup | undefined = {
      isMultiInstance: () => true,
      isInstalled: () => false,
    };
    const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
      defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
      get pluginLookup() { return lookup; },
      log: (msg) => logged.push(msg),
    });

    await registry.start();
    lookup = missingPluginLookup ? undefined : { isMultiInstance: () => true };
    const quarantineLogCount = logged.filter((msg) => msg.includes('quarantined') || msg.includes('plugin not installed')).length;
    await registry.reload();
    assert.equal(registry.get('public')!.plugins[0], snapshot.agentPlugins[0]);
    assert.equal(
      logged.filter((msg) => msg.includes('quarantined') || msg.includes('plugin not installed')).length,
      quarantineLogCount,
      'missing lookup emits no quarantine logs',
    );
    lookup = { isMultiInstance: () => true, isInstalled: () => false };
    await registry.reload();
    assert.equal(logged.filter((msg) => msg === 'registry: plugin not installed — disabling binding').length, 2);
  }
});

test('OM-95: tuple keys cannot collide and replacing quarantine members logs a change at the same total', async () => {
  // These pairs collide with a NUL-delimited key despite being distinct bindings.
  const first = pluginRow('a\0b', 'c');
  const second = pluginRow('a', 'b\0c');
  const snapshot: ConfigSnapshot = {
    ...baseSnapshot,
    agents: [agent('public', first.agentId), agent('general', second.agentId)],
    agentPlugins: [first],
  };
  const store = new MutableFakeStore(snapshot);
  const logged: Array<{ msg: string; fields?: Record<string, unknown> }> = [];
  const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
    pluginLookup: { isMultiInstance: () => true, isInstalled: () => false },
    log: (msg, fields) => logged.push({ msg, ...(fields ? { fields } : {}) }),
  });

  await registry.start();
  store.set({ ...snapshot, agentPlugins: [second] });
  await registry.reload();

  assert.deepEqual(
    logged.filter((entry) => entry.msg === 'registry: plugin not installed — disabling binding').map((entry) => entry.fields),
    [
      { agentId: first.agentId, pluginId: first.pluginId },
      { agentId: second.agentId, pluginId: second.pluginId },
    ],
  );
  assert.deepEqual(
    logged.filter((entry) => entry.msg === 'registry: quarantined unsatisfiable plugin binding(s)').map((entry) => entry.fields),
    [
      { newlyQuarantined: 1, noLongerQuarantined: 0, totalQuarantined: 1 },
      { newlyQuarantined: 1, noLongerQuarantined: 1, totalQuarantined: 1 },
    ],
  );
});

test('OM-95: quarantine tracking belongs to each registry instance', async () => {
  const snapshot: ConfigSnapshot = {
    ...baseSnapshot,
    agentPlugins: [pluginRow(baseSnapshot.agents[0]!.id, SEO_PLUGIN)],
  };
  const store = new MutableFakeStore(snapshot);
  const firstLogs: string[] = [];
  const secondLogs: string[] = [];
  const options = {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
    pluginLookup: { isMultiInstance: () => true, isInstalled: () => false },
  };
  const first = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    ...options,
    log: (msg) => firstLogs.push(msg),
  });
  const second = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    ...options,
    log: (msg) => secondLogs.push(msg),
  });

  await first.start();
  await second.start();
  await first.reload();
  await second.reload();

  for (const logged of [firstLogs, secondLogs]) {
    assert.equal(logged.filter((msg) => msg === 'registry: plugin not installed — disabling binding').length, 1);
    assert.equal(logged.filter((msg) => msg === 'registry: quarantined unsatisfiable plugin binding(s)').length, 1);
  }
});

test('T022: a throw inside one Agent\'s rebuild does NOT abort the rest of the diff', async () => {
  // Track how many builds each Agent has had — the deps' nativeToolRegistry
  // throws on the FIRST register call for the second Agent we rebuild.
  let throwsLeft = 1;
  const flaky = (): NativeToolRegistry => {
    const names = new Set<string>();
    return {
      has: () => false,
      register: (name: string) => {
        if (throwsLeft > 0 && name === 'suggest_follow_ups') {
          throwsLeft -= 1;
          throw new Error('synthetic build failure');
        }
        names.add(name);
        return () => names.delete(name);
      },
    } as unknown as NativeToolRegistry;
  };

  const store = new MutableFakeStore(baseSnapshot);
  const flakyDeps: AgentRuntimeDeps = {
    ...deps(),
    nativeToolRegistry: flaky(),
  };
  // First Agent (public) is built fine because the throw is consumed on the
  // SECOND agent — but during start() both build sequentially. We expect the
  // first to throw + be skipped, the second to come up.
  const registry = new AgentRuntimeRegistry(
    store as unknown as ConfigStore,
    flakyDeps,
    {
      defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
      log: () => undefined,
    },
  );
  await registry.start();

  // Exactly one Agent survived; the throw was caught + isolated.
  assert.equal(
    registry.size(),
    1,
    'the diff must isolate the failing Agent, not abort the whole diff',
  );
});

test('T020: diffSnapshots is pure — exposes the action set without touching live state', () => {
  const oldSnap = baseSnapshot;
  const newSnap: ConfigSnapshot = {
    ...baseSnapshot,
    agents: [
      agent('public', '00000000-0000-0000-0000-000000000001', {
        instructions: 'x',
      }),
      agent('new-agent', '00000000-0000-0000-0000-000000000003'),
    ],
  };

  const plan = diffSnapshots(oldSnap, newSnap);

  const kinds = plan.actions.map((a) => a.kind).sort();
  assert.deepEqual(kinds, ['add', 'rebuild', 'remove']);
});

/**
 * #1918 — the post-build hook (helper/MCP tool hydration) reads
 * `currentSnapshot()` while the rebuild runs. It must see the snapshot the
 * agent is being built FROM, not the previous one: otherwise a just-enabled
 * MCP server's tools are missing and a re-scan's tool versions lag one
 * change behind until some unrelated edit forces another rebuild.
 */
test('a rebuild hook reads the snapshot the agent is built from (#1918)', async () => {
  const store = new MutableFakeStore(baseSnapshot);
  const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
  });
  await registry.start();
  const next: ConfigSnapshot = {
    ...baseSnapshot,
    agentPlugins: [pluginRow('00000000-0000-0000-0000-000000000001', SEO_PLUGIN)],
  };
  const seen: Array<ConfigSnapshot | undefined> = [];
  registry.setOnAgentBuilt(() => {
    seen.push(registry.currentSnapshot());
  });

  store.set(next);
  await registry.reload();

  assert.equal(seen.length, 1, 'one rebuild');
  assert.equal(seen[0], next, 'the hook saw the new snapshot, not the previous one');
  assert.equal(registry.currentSnapshot(), next);
});

/**
 * The post-build hook also reads state that is not in the snapshot (the
 * kernel's MCP grant policy). The row change that asks for the rebuild
 * commits before that state is refreshed, and a reload can start in between.
 * `setBeforeRebuild` is awaited after the snapshot was loaded and before any
 * build, so the build never sees state older than its rows.
 */
test('a reload refreshes outside state after loading the snapshot and before it rebuilds', async () => {
  const store = new MutableFakeStore(baseSnapshot);
  const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
  });
  await registry.start();
  // What the database holds, and what the last refresh published of it.
  let stored = 'old policy';
  let published = stored;
  let refreshes = 0;
  registry.setBeforeRebuild(async () => {
    refreshes += 1;
    await Promise.resolve();
    published = stored;
  });
  const builtWith: string[] = [];
  registry.setOnAgentBuilt(() => {
    builtWith.push(published);
  });

  await registry.reload();
  assert.equal(refreshes, 0, 'an unchanged snapshot refreshes nothing');

  // The commit: new rows and new policy data; nobody has refreshed yet.
  stored = 'new policy';
  store.set({
    ...baseSnapshot,
    agentPlugins: [pluginRow('00000000-0000-0000-0000-000000000001', SEO_PLUGIN)],
  });
  await registry.reload();

  assert.deepEqual(builtWith, ['new policy']);
  assert.equal(refreshes, 1);
});

test('two reloads that overlap on one snapshot rebuild the agent once', async () => {
  const store = new MutableFakeStore(baseSnapshot);
  const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
  });
  await registry.start();
  registry.setBeforeRebuild(() => new Promise((resolve) => setTimeout(resolve, 5)));
  let builds = 0;
  registry.setOnAgentBuilt(() => {
    builds += 1;
  });
  store.set({
    ...baseSnapshot,
    agentPlugins: [pluginRow('00000000-0000-0000-0000-000000000001', SEO_PLUGIN)],
  });
  await Promise.all([registry.reload(), registry.reload()]);
  assert.equal(builds, 1);
});

/**
 * A reload that loaded its snapshot and waits in the pre-rebuild callback
 * must not apply that snapshot after a later reload applied a newer one.
 */
test('a reload that waits before rebuilding does not replace the snapshot of a later reload', async () => {
  const store = new MutableFakeStore(baseSnapshot);
  const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
  });
  await registry.start();
  const id = '00000000-0000-0000-0000-000000000001';
  const older: ConfigSnapshot = { ...baseSnapshot, agents: [agent('public', id, { instructions: 'older' })] };
  const newer: ConfigSnapshot = { ...baseSnapshot, agents: [agent('public', id, { instructions: 'newer' })] };

  // Only the first refresh waits, so the second reload could finish first.
  let openGate: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    openGate = resolve;
  });
  let waiting: () => void = () => undefined;
  const firstIsWaiting = new Promise<void>((resolve) => {
    waiting = resolve;
  });
  let refreshes = 0;
  registry.setBeforeRebuild(async () => {
    refreshes += 1;
    if (refreshes > 1) return;
    waiting();
    await gate;
  });
  const builtFrom: Array<string | null | undefined> = [];
  registry.setOnAgentBuilt(() => {
    builtFrom.push(registry.get('public')?.agent.instructions);
  });

  store.set(older);
  const first = registry.reload();
  await firstIsWaiting;
  store.set(newer);
  const second = registry.reload();
  // Time for the second reload to load and apply, if nothing held it back.
  await new Promise((resolve) => setTimeout(resolve, 10));
  openGate();
  await Promise.all([first, second]);

  assert.equal(registry.currentSnapshot(), newer);
  assert.equal(registry.get('public')?.agent.instructions, 'newer');
  assert.equal(builtFrom.at(-1), 'newer', 'the last build is the newer snapshot');
});

test('reloads requested while one runs share one reload that loads after them', async () => {
  const store = new MutableFakeStore(baseSnapshot);
  const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
  });
  await registry.start();
  const id = '00000000-0000-0000-0000-000000000001';
  let openGate: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    openGate = resolve;
  });
  registry.setBeforeRebuild(() => gate);

  store.set({ ...baseSnapshot, agents: [agent('public', id, { instructions: 'one' })] });
  const first = registry.reload();
  await new Promise((resolve) => setTimeout(resolve, 0));
  store.set({ ...baseSnapshot, agents: [agent('public', id, { instructions: 'two' })] });
  const second = registry.reload();
  const last: ConfigSnapshot = { ...baseSnapshot, agents: [agent('public', id, { instructions: 'three' })] };
  store.set(last);
  const third = registry.reload();
  assert.equal(third, second, 'one queued reload serves both callers');
  openGate();
  await Promise.all([first, second, third]);

  assert.equal(registry.currentSnapshot(), last, 'the caller that committed last sees its own rows');
});

test('a refresh that fails does not stop the reload', async () => {
  const store = new MutableFakeStore(baseSnapshot);
  const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
  });
  await registry.start();
  registry.setBeforeRebuild(() => Promise.reject(new Error('database away')));
  const next: ConfigSnapshot = {
    ...baseSnapshot,
    agentPlugins: [pluginRow('00000000-0000-0000-0000-000000000001', SEO_PLUGIN)],
  };
  store.set(next);
  const plan = await registry.reload();
  assert.equal(plan.actions.length, 1);
  assert.equal(registry.currentSnapshot(), next);
});

/**
 * A build made while the refresh failed read outside state older than its
 * rows, and its snapshot is adopted: the next diff is empty. The registry
 * keeps the agent marked and rebuilds it when a refresh succeeds.
 */
test('an agent built after a failed refresh is rebuilt once a refresh succeeds', async () => {
  const store = new MutableFakeStore(baseSnapshot);
  const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
  });
  await registry.start();
  let stored = 'old policy';
  let published = stored;
  let refreshFails = true;
  let refreshes = 0;
  registry.setBeforeRebuild(async () => {
    refreshes += 1;
    await Promise.resolve();
    if (refreshFails) throw new Error('database away');
    published = stored;
  });
  const builds: string[] = [];
  registry.setOnAgentBuilt((slug) => {
    builds.push(`${slug}: ${published}`);
  });

  stored = 'new policy';
  const granted: ConfigSnapshot = {
    ...baseSnapshot,
    agentPlugins: [pluginRow('00000000-0000-0000-0000-000000000001', SEO_PLUGIN)],
  };
  store.set(granted);
  const failed = await registry.reload();
  assert.deepEqual(builds, ['public: old policy'], 'the reload follows the database all the same');
  assert.equal(failed.actions.length, 1);

  // Another registry update goes through while the refresh keeps failing.
  store.set({
    ...granted,
    agents: granted.agents.map((a) => (a.slug === 'general' ? { ...a, instructions: 'changed' } : a)),
  });
  await registry.reload();
  assert.deepEqual(builds, ['public: old policy', 'general: old policy']);

  // The snapshot is unchanged; only the refresh works again.
  refreshFails = false;
  const repaired = await registry.reload();
  assert.deepEqual(builds.slice(2).sort(), ['general: new policy', 'public: new policy']);
  assert.deepEqual(
    repaired.actions.map((a) => (a.kind === 'rebuild' ? a.reason : a.kind)),
    ['pre_rebuild_refresh', 'pre_rebuild_refresh'],
  );

  const before = refreshes;
  const idle = await registry.reload();
  assert.equal(idle.actions.length, 0, 'nothing is left to repeat');
  assert.equal(refreshes, before, 'an unchanged snapshot refreshes nothing again');
});

/**
 * A registry whose builds can be made to throw, with a refresh that can be
 * made to fail, and the list of builds with the policy each one read.
 */
async function registryWithFlakyBuilds(): Promise<{
  store: MutableFakeStore;
  registry: AgentRuntimeRegistry;
  builds: string[];
  state: { stored: string; refreshFails: boolean; buildThrows: number; refreshes: number };
}> {
  const state = { stored: 'old policy', refreshFails: true, buildThrows: 0, refreshes: 0 };
  const names = new Set<string>();
  const nativeToolRegistry = {
    has: () => false,
    register: (name: string) => {
      if (state.buildThrows > 0 && name === 'suggest_follow_ups') {
        state.buildThrows -= 1;
        throw new Error('synthetic build failure');
      }
      names.add(name);
      return () => names.delete(name);
    },
  } as unknown as NativeToolRegistry;
  const store = new MutableFakeStore(baseSnapshot);
  const registry = new AgentRuntimeRegistry(
    store as unknown as ConfigStore,
    { ...deps(), nativeToolRegistry },
    { defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 }, log: () => undefined },
  );
  await registry.start();
  let published = state.stored;
  registry.setBeforeRebuild(async () => {
    state.refreshes += 1;
    await Promise.resolve();
    if (state.refreshFails) throw new Error('database away');
    published = state.stored;
  });
  const builds: string[] = [];
  registry.setOnAgentBuilt((slug) => {
    builds.push(`${slug}: ${published}`);
  });
  return { store, registry, builds, state };
}

test('a repair build that throws is repeated by the next reload', async () => {
  const { store, registry, builds, state } = await registryWithFlakyBuilds();
  state.stored = 'new policy';
  store.set({
    ...baseSnapshot,
    agentPlugins: [pluginRow('00000000-0000-0000-0000-000000000001', SEO_PLUGIN)],
  });
  await registry.reload();
  assert.deepEqual(builds, ['public: old policy']);

  // The refresh works again, but the repair build of this reload throws.
  state.refreshFails = false;
  state.buildThrows = 1;
  await registry.reload();
  assert.deepEqual(builds, ['public: old policy'], 'the runtime built on the old policy still serves');

  // The rows are unchanged; the repair is still pending.
  const repaired = await registry.reload();
  assert.deepEqual(builds, ['public: old policy', 'public: new policy']);
  assert.deepEqual(
    repaired.actions.map((a) => (a.kind === 'rebuild' ? a.reason : a.kind)),
    ['pre_rebuild_refresh'],
  );

  const before = state.refreshes;
  assert.equal((await registry.reload()).actions.length, 0, 'nothing is left to repeat');
  assert.equal(state.refreshes, before);
});

test('an agent whose first build threw while the refresh failed is built once a refresh succeeds', async () => {
  const { store, registry, builds, state } = await registryWithFlakyBuilds();
  const added: ConfigSnapshot = {
    ...baseSnapshot,
    agents: [...baseSnapshot.agents, agent('late', '00000000-0000-0000-0000-000000000003')],
  };
  store.set(added);
  state.buildThrows = 1;
  await registry.reload();
  assert.deepEqual(builds, []);
  assert.equal(registry.size(), 2, 'the agent has no runtime');

  state.stored = 'new policy';
  state.refreshFails = false;
  await registry.reload();
  assert.deepEqual(builds, ['late: new policy']);
  assert.equal(registry.size(), 3);

  const before = state.refreshes;
  assert.equal((await registry.reload()).actions.length, 0);
  assert.equal(state.refreshes, before);
});

test('a pending repair ends when its agent is no longer served', async () => {
  const { store, registry, builds, state } = await registryWithFlakyBuilds();
  const late = agent('late', '00000000-0000-0000-0000-000000000003');
  store.set({ ...baseSnapshot, agents: [...baseSnapshot.agents, late] });
  state.buildThrows = 1;
  await registry.reload();

  // The refresh keeps failing while the agent is disabled.
  store.set({ ...baseSnapshot, agents: [...baseSnapshot.agents, { ...late, status: 'disabled' }] });
  await registry.reload();

  const before = state.refreshes;
  assert.equal((await registry.reload()).actions.length, 0);
  assert.equal(state.refreshes, before, 'no repair is pending, so nothing is refreshed');
  assert.deepEqual(builds, []);
});

test('a refresh that does not settle counts as failed and does not hold later reloads', async () => {
  const store = new MutableFakeStore(baseSnapshot);
  const registry = new AgentRuntimeRegistry(store as unknown as ConfigStore, deps(), {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
    beforeRebuildTimeoutMs: 5,
  });
  await registry.start();
  let hangs = true;
  registry.setBeforeRebuild(() => (hangs ? new Promise<void>(() => undefined) : Promise.resolve()));
  let builds = 0;
  registry.setOnAgentBuilt(() => {
    builds += 1;
  });
  store.set({
    ...baseSnapshot,
    agentPlugins: [pluginRow('00000000-0000-0000-0000-000000000001', SEO_PLUGIN)],
  });
  await registry.reload();
  assert.equal(builds, 1);

  hangs = false;
  await registry.reload();
  assert.equal(builds, 2, 'the build is repeated after the refresh that succeeded');
});
