/**
 * #2637 — the wiring in `createPluginContext`: a plugin's `memoryStore@1`
 * (`ctx.services.get`), `ctx.memory` and `ctx.tools.invoke('memory')` all go
 * through the kernel's label store; a plugin that is not bundled may neither
 * read nor replace that store (`BUNDLED_ONLY_SERVICE_NAMES`) and is refused a
 * labelled file outside a turn, a bundled one reads it (ADR-0436).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { InMemoryMemoryStore } from '@idaria/memory';
import type { MemoryStore } from '@idaria/plugin-api';
import {
  createDiscretionTurnState,
  currentTurnLabels,
  readersOf,
  turnContext,
  type DiscretionPort,
  type LabelSet,
  type LabelSubjectKind,
} from '@idaria/orchestrator';

import type { Plugin } from '../../src/api/admin-v1.js';
import type { PluginCatalog, PluginCatalogEntry } from '../../src/plugins/manifestLoader.js';
import { LabelledMemoryOutsideTurnError } from '../../src/platform/boundedGraphServices.js';
import { createPluginContext } from '../../src/platform/pluginContext.js';
import { ServiceRegistry } from '../../src/platform/serviceRegistry.js';
import { inKernelAgentTurn } from '../_helpers/kernelAgentTurn.js';

type CtxOpts = Parameters<typeof createPluginContext>[0];

const PLUGIN = '@test/notes-plugin';
const HR_DM = 'teams:dm-hr';
const SALES = 'teams:sales';

function fakePort(): { port: DiscretionPort; stored: Map<string, LabelSet> } {
  const stored = new Map<string, LabelSet>();
  const port: DiscretionPort = {
    declarationOf: async () => undefined,
    labelsOf: async (kind: LabelSubjectKind, ids: readonly string[]) =>
      new Map(ids.flatMap((id) => (stored.has(`${kind}|${id}`) ? [[id, stored.get(`${kind}|${id}`)!]] : []))),
    persistLabels: async (kind, id, _agent, labels) => {
      stored.set(`${kind}|${id}`, labels);
    },
    dropLabels: async (kind, id) => {
      stored.delete(`${kind}|${id}`);
    },
    audit: () => undefined,
  };
  return { port, stored };
}

function catalogFor(origin: 'bundled' | 'installed'): PluginCatalog {
  const plugin = {
    id: PLUGIN,
    kind: 'integration',
    name: PLUGIN,
    version: '0.1.0',
    domain: 'test',
    setup_fields: [],
    permissions_summary: {
      memory_reads: [],
      memory_writes: [],
      graph_reads: [],
      graph_writes: [],
      network_outbound: [],
      memory_trees: ['notes'],
    },
    depends_on: [],
    provides: [],
    requires: ['memoryStore@^1', 'discretion@^1'],
  } as unknown as Plugin;
  const entry = {
    plugin,
    manifest: { permissions: { memory: { reads: [`agent:${PLUGIN}:*`], writes: [`agent:${PLUGIN}:*`] } } },
    source_path: '/abs/notes/manifest.yaml',
    source_kind: 'manifest-v1',
    origin,
  } as unknown as PluginCatalogEntry;
  return {
    list: () => [entry],
    get: (id: string) => (id === PLUGIN ? entry : undefined),
  } as unknown as PluginCatalog;
}

function contextFor(origin: 'bundled' | 'installed', root: MemoryStore, port: DiscretionPort) {
  const serviceRegistry = new ServiceRegistry();
  serviceRegistry.provide('memoryStore', root, '@idaria/memory');
  serviceRegistry.provide('discretion', port);
  return createPluginContext({
    agentId: PLUGIN,
    vault: { get: async () => undefined, listKeys: async () => [] } as unknown as CtxOpts['vault'],
    registry: { has: () => true, list: () => [], get: () => ({ config: {} }) } as unknown as CtxOpts['registry'],
    catalog: catalogFor(origin),
    serviceRegistry,
    nativeToolRegistry: {
      register: () => () => {},
      registerHandler: () => () => {},
      get: (name: string) => (name === 'memory' ? { handler: async () => 'root handler' } : undefined),
    } as unknown as CtxOpts['nativeToolRegistry'],
    routeRegistry: { register: () => () => {}, disposeBySource: () => 0 } as unknown as CtxOpts['routeRegistry'],
    jobScheduler: { register: () => () => {}, stopForPlugin: () => {} } as unknown as CtxOpts['jobScheduler'],
    notificationRouter: {} as unknown as CtxOpts['notificationRouter'],
    uiRouteCatalog: {} as unknown as CtxOpts['uiRouteCatalog'],
    logger: () => {},
  });
}

function inRoom<T>(contextKey: string, readers: readonly string[], fn: () => Promise<T>): Promise<T> {
  const discretion = createDiscretionTurnState({
    contextKey,
    resolveReaders: async () => readersOf([...readers]),
  });
  return inKernelAgentTurn({ turnId: `t-${contextKey}`, turnDate: '2026-12-08', agentSlug: 'mira', discretion }, fn);
}

const hrContext = (labels: LabelSet | undefined): boolean =>
  labels?.labels.some((l) => l.kind === 'context' && l.key === HR_DM) ?? false;

describe('#2637 · createPluginContext labels every plugin memory path', () => {
  it('ctx.services.get(memoryStore) keeps and restores the turn\'s labels', async () => {
    const { port, stored } = fakePort();
    const ctx = contextFor('installed', new InMemoryMemoryStore(), port);
    const store = ctx.services.get<MemoryStore>('memoryStore');
    assert.ok(store);
    await inRoom(HR_DM, ['hr-mgr'], () => store.writeFile('/memories/notes/a.md', 'HR'));
    assert.ok(hrContext(stored.get('memory_file|/memories/notes/a.md')));
    await inRoom(SALES, ['s1'], async () => {
      await store.readFile('/memories/notes/a.md');
      assert.ok(hrContext(currentTurnLabels()));
    });
  });

  it('ctx.memory and ctx.tools.invoke(memory) keep the turn\'s labels', async () => {
    const { port, stored } = fakePort();
    const ctx = contextFor('installed', new InMemoryMemoryStore(), port);
    assert.ok(ctx.memory);
    await inRoom(HR_DM, ['hr-mgr'], () => ctx.memory!.writeFile('one.md', 'HR'));
    await inRoom(HR_DM, ['hr-mgr'], () =>
      ctx.tools.invoke!('memory', { command: 'create', path: '/memories/two.md', file_text: 'HR' }),
    );
    const labelled = [...stored.entries()].filter(([, l]) => hrContext(l)).map(([k]) => k);
    assert.equal(labelled.length, 2, `both writes keep the HR room: ${labelled.join(', ')}`);
    await inRoom(SALES, ['s1'], async () => {
      await ctx.tools.invoke!('memory', { command: 'view', path: '/memories/two.md' });
      assert.ok(hrContext(currentTurnLabels()), 'the tool read labels the turn');
    });
  });

  it('outside a turn an installed plugin is refused a labelled file, a bundled one reads it', async () => {
    const { port } = fakePort();
    const root = new InMemoryMemoryStore();
    const installed = contextFor('installed', root, port).services.get<MemoryStore>('memoryStore')!;
    await inRoom(HR_DM, ['hr-mgr'], () => installed.writeFile('/memories/notes/a.md', 'HR'));
    await assert.rejects(installed.readFile('/memories/notes/a.md'), LabelledMemoryOutsideTurnError);
    const bundled = contextFor('bundled', root, port).services.get<MemoryStore>('memoryStore')!;
    assert.equal(await bundled.readFile('/memories/notes/a.md'), 'HR');
  });

  it('an installed plugin may neither read nor replace the label store', () => {
    const { port } = fakePort();
    const ctx = contextFor('installed', new InMemoryMemoryStore(), port);
    // Declared under `requires:` and still refused: no manifest line grants it.
    assert.throws(() => ctx.services.get('discretion'));
    assert.throws(() => ctx.services.replace('discretion', port));
    assert.throws(() => ctx.services.provide('discretion', port));
    // Outside a turn the turn context is empty; nothing above changed it.
    assert.equal(turnContext.current(), undefined);
  });
});
