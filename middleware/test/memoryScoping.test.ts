/**
 * US8 / T036 — per-Agent memory scoping acceptance tests.
 *
 *  1. SC-003 — a Public Agent (with Confluence but not Odoo-HR plugin) can
 *     read Confluence memory and cannot read Odoo-HR memory.
 *  2. Two Agents that share a plugin both see that plugin's memory.
 *  3. Removing a plugin from an Agent makes its memory entry invisible to
 *     that Agent while the underlying file persists (soft-deny read; the
 *     file reappears when the plugin is re-enabled).
 *  4. T033 — `computeMemoryScope` is the union of enabled-plugin scopes
 *     plus the constant `core` namespace.
 *  5. T035 — the session `ConfigSnapshot.memoryScope` matches the Agent's
 *     computed scope at capture time.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import Anthropic from '@anthropic-ai/sdk';
import { InMemoryMemoryStore } from '@idaria/memory';
import { InMemoryNudgeRegistry } from '@idaria/plugin-api';
import type { EntityRefBus, KnowledgeGraph } from '@idaria/plugin-api';

import type { AgentRuntimeDeps } from '../packages/harness-agent-runtime/src/buildAgentRuntime.js';
import { ChatSessionStore } from '../packages/harness-agent-runtime/src/chatSessionStore.js';
import type { NativeToolRegistry } from '../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import type {
  AgentPluginRow,
  AgentRow,
  ConfigSnapshot,
  ConfigStore,
} from '../packages/harness-agent-runtime/src/registry/configStore.js';
import {
  computeMemoryScope,
  AgentRuntimeRegistry,
  type PluginCapabilityLookup,
} from '../packages/harness-agent-runtime/src/registry/index.js';
import {
  MemoryScopeViolation,
  ScopedMemoryStore,
} from '../packages/harness-agent-runtime/src/registry/scopedMemoryStore.js';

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

function deps(memoryStore: InMemoryMemoryStore): AgentRuntimeDeps {
  return {
    client: new Anthropic({ apiKey: 'test-key' }),
    knowledgeGraph: {} as KnowledgeGraph,
    memoryStore,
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

function plugin(agentId: string, pluginId: string, enabled = true): AgentPluginRow {
  return {
    agentId,
    pluginId,
    config: {},
    enabled,
    createdAt: new Date(0),
  };
}

const PLUGIN_SCOPES: Record<string, readonly string[]> = {
  '@idaria/agent-confluence': ['agent:@idaria/agent-confluence:*'],
  '@idaria/agent-odoo-hr': ['agent:@idaria/agent-odoo-hr:*'],
  '@idaria/agent-shared': ['agent:@idaria/agent-shared:*'],
};

const lookup: PluginCapabilityLookup = {
  isMultiInstance: () => true,
  getMemoryScope: (id) => PLUGIN_SCOPES[id],
};

test('strict: computeMemoryScope is core + the Agent\'s own agent runtime tree', () => {
  // Per-agent isolation supersedes the old plugin-union model: the
  // scope is fully determined by the Agent slug and never widens with plugins.
  assert.deepEqual([...computeMemoryScope('public')].sort(), [
    'core',
    'private:public:*',
  ]);
  assert.deepEqual([...computeMemoryScope('marketing')].sort(), [
    'core',
    'private:marketing:*',
  ]);
});

test('strict: private:<slug>:* grants the Agent its own tree, denies another\'s', async () => {
  const inner = new InMemoryMemoryStore();
  await inner.writeFile('/memories/private/public/plugins/p/n.md', 'mine');
  await inner.writeFile('/memories/private/marketing/plugins/p/n.md', 'theirs');

  const pub = new ScopedMemoryStore({
    agentSlug: 'public',
    scope: computeMemoryScope('public'),
    inner,
  });
  assert.equal(
    await pub.readFile('/memories/private/public/plugins/p/n.md'),
    'mine',
  );
  // Another agent runtime's tree is invisible (soft-deny read) + write-denied.
  assert.equal(
    await pub.fileExists('/memories/private/marketing/plugins/p/n.md'),
    false,
  );
  await assert.rejects(
    () => pub.readFile('/memories/private/marketing/plugins/p/n.md'),
    MemoryScopeViolation,
  );
  await assert.rejects(
    () => pub.writeFile('/memories/private/marketing/leak.md', 'no'),
    MemoryScopeViolation,
  );
});

test('SC-003: a Public Agent reads Confluence memory but NOT Odoo-HR memory', async () => {
  const inner = new InMemoryMemoryStore();
  // Seed memory for both plugins.
  await inner.writeFile(
    '/memories/agents/@idaria/agent-confluence/notes.md',
    'confluence',
  );
  await inner.writeFile(
    '/memories/agents/@idaria/agent-odoo-hr/notes.md',
    'odoo-hr',
  );

  const scoped = new ScopedMemoryStore({
    agentSlug: 'public',
    scope: ['agent:@idaria/agent-confluence:*', 'core'],
    inner,
  });

  assert.equal(
    await scoped.readFile('/memories/agents/@idaria/agent-confluence/notes.md'),
    'confluence',
  );

  assert.equal(
    await scoped.fileExists('/memories/agents/@idaria/agent-odoo-hr/notes.md'),
    false,
    'Odoo-HR file invisible to the Public Agent',
  );
  await assert.rejects(
    () => scoped.readFile('/memories/agents/@idaria/agent-odoo-hr/notes.md'),
    MemoryScopeViolation,
  );
  await assert.rejects(
    () =>
      scoped.writeFile(
        '/memories/agents/@idaria/agent-odoo-hr/leak.md',
        'nope',
      ),
    MemoryScopeViolation,
  );
});

test('SC-003: shared plugin → both Agents see the plugin\'s memory', async () => {
  const inner = new InMemoryMemoryStore();
  await inner.writeFile(
    '/memories/agents/@idaria/agent-shared/notes.md',
    'shared',
  );

  const pub = new ScopedMemoryStore({
    agentSlug: 'public',
    scope: ['agent:@idaria/agent-shared:*', 'core'],
    inner,
  });
  const gen = new ScopedMemoryStore({
    agentSlug: 'general',
    scope: ['agent:@idaria/agent-shared:*', 'core'],
    inner,
  });

  assert.equal(
    await pub.readFile('/memories/agents/@idaria/agent-shared/notes.md'),
    'shared',
  );
  assert.equal(
    await gen.readFile('/memories/agents/@idaria/agent-shared/notes.md'),
    'shared',
  );
});

test('SC-003: removing a plugin makes its memory entry invisible (persists in storage)', async () => {
  const inner = new InMemoryMemoryStore();
  await inner.writeFile(
    '/memories/agents/@idaria/agent-confluence/notes.md',
    'persists',
  );

  const before = new ScopedMemoryStore({
    agentSlug: 'public',
    scope: ['agent:@idaria/agent-confluence:*', 'core'],
    inner,
  });
  assert.equal(
    await before.readFile('/memories/agents/@idaria/agent-confluence/notes.md'),
    'persists',
  );

  // Administrator removes the plugin from the Public Agent — the scope shrinks
  // to `core` only.
  const after = new ScopedMemoryStore({
    agentSlug: 'public',
    scope: ['core'],
    inner,
  });
  assert.equal(
    await after.fileExists('/memories/agents/@idaria/agent-confluence/notes.md'),
    false,
    'invisible to the Agent after the plugin is removed',
  );

  // The underlying file is still there for a future re-enable.
  assert.equal(
    await inner.readFile('/memories/agents/@idaria/agent-confluence/notes.md'),
    'persists',
  );
});

test('T034: core scope grants read access to shared kernel namespaces', async () => {
  const inner = new InMemoryMemoryStore();
  await inner.writeFile('/memories/sessions/abc.md', 'session');
  await inner.writeFile('/memories/chat-sessions/xyz.json', '{}');
  await inner.writeFile('/memories/_brand/logo.md', 'brand');

  const scoped = new ScopedMemoryStore({
    agentSlug: 'public',
    scope: ['core'],
    inner,
  });
  assert.equal(await scoped.fileExists('/memories/sessions/abc.md'), true);
  assert.equal(await scoped.fileExists('/memories/chat-sessions/xyz.json'), true);
  assert.equal(await scoped.fileExists('/memories/_brand/logo.md'), true);
});

test('T035: SessionConfigSnapshot.memoryScope matches the Agent\'s computed scope', async () => {
  const memoryStore = new InMemoryMemoryStore();
  const chatSessionStore = new ChatSessionStore(memoryStore);

  const snap: ConfigSnapshot = {
    agents: [agent('public', '00000000-0000-0000-0000-000000000001')],
    agentPlugins: [
      plugin('00000000-0000-0000-0000-000000000001', '@idaria/agent-confluence'),
    ],
    channelBindings: [],
  };
  const fakeStore: ConfigStore = {
    loadSnapshot: () => Promise.resolve(snap),
  } as unknown as ConfigStore;

  const registry = new AgentRuntimeRegistry(fakeStore, deps(memoryStore), {
    defaultRuntimeConfig: { model: 'm', maxTokens: 100, maxToolIterations: 4 },
    pluginLookup: lookup,
  });
  await registry.start();

  const active = registry.get('public');
  assert.ok(active);
  assert.deepEqual([...active.memoryScope].sort(), [
    'core',
    'private:public:*',
  ]);

  const sessionSnap = registry.snapshotForAgent('public');
  assert.deepEqual([...sessionSnap!.memoryScope].sort(), [
    'core',
    'private:public:*',
  ]);

  // Capture-on-first-use carries the scope through to the persisted session.
  await chatSessionStore.save({
    id: 'sess1',
    title: 't',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messages: [],
  });
  const captured = await chatSessionStore.captureSnapshot('sess1', () =>
    Promise.resolve(sessionSnap!),
  );
  assert.deepEqual([...captured!.memoryScope].sort(), [
    'core',
    'private:public:*',
  ]);
});
