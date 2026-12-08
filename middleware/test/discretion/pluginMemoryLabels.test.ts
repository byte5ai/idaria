/**
 * #2637 — a plugin's memory files keep the discretion labels of the turn that
 * wrote them, like the kernel's own memory notes (spec 2042 §5.11):
 *
 *  - a file written through the bounded `memoryStore@1` in the HR 1:1 keeps
 *    the HR labels; a sales turn that reads it, through the plugin or through
 *    the agent's own memory layer, carries them and may not answer the room;
 *  - the same for `ctx.memory`, the plugin's scoped memory over the same store;
 *  - a refused path records nothing, the tree owner record stays unlabelled;
 *  - without the kernel's label store no file is read or changed in a
 *    labelled turn (fail closed); outside a labelled turn nothing changes.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { InMemoryMemoryStore } from '@idaria/memory';
import { MemoryPathError, type MemoryStore } from '@idaria/plugin-api';

// The kernel modules import the built package: one module instance of the
// turn context for the test and the code under test.
import {
  LabelledMemoryStore,
  createDiscretionTurnState,
  currentTurnLabels,
  peopleEgressDecision,
  readersOf,
  turnContext,
  unionLabels,
  type DiscretionLabel,
  type DiscretionPort,
  type LabelSet,
  type LabelSubjectKind,
} from '@idaria/orchestrator';
import { boundGraphService, labelledPluginMemory } from '../../src/platform/boundedGraphServices.js';
import { createMemoryAccessor } from '../../src/platform/memoryAccessor.js';
import { inKernelAgentTurn } from '../_helpers/kernelAgentTurn.js';

const PLUGIN = '@test/notes-plugin';
const HR_DM = 'teams:dm-hr';
const SALES = 'teams:sales';
const hrReaders = readersOf(['hr-mgr']);
const salesReaders = readersOf(['s1', 's2']);
const hrSource: DiscretionLabel = { kind: 'source', system: '@idaria/odoo-hr', restricted: true };

function fakePort(): { port: DiscretionPort; stored: Map<string, LabelSet>; agents: Map<string, string> } {
  const stored = new Map<string, LabelSet>();
  const agents = new Map<string, string>();
  const port: DiscretionPort = {
    declarationOf: async () => undefined,
    labelsOf: async (kind: LabelSubjectKind, ids: readonly string[]) =>
      new Map(ids.flatMap((id) => (stored.has(`${kind}|${id}`) ? [[id, stored.get(`${kind}|${id}`)!]] : []))),
    persistLabels: async (kind, id, agent, labels) => {
      stored.set(`${kind}|${id}`, labels);
      agents.set(`${kind}|${id}`, agent);
    },
    dropLabels: async (kind, id) => {
      stored.delete(`${kind}|${id}`);
    },
    audit: () => undefined,
  };
  return { port, stored, agents };
}

function inTurn<T>(contextKey: string, readers: ReturnType<typeof readersOf>, initial: LabelSet | undefined, fn: () => Promise<T>) {
  const discretion = createDiscretionTurnState({
    contextKey,
    resolveReaders: async () => readers,
    ...(initial ? { initial } : {}),
  });
  return turnContext.run({ turnId: `t-${contextKey}`, turnDate: '2026-12-08', discretion }, fn);
}

const hasHrContext = (labels: LabelSet | undefined): boolean =>
  labels?.labels.some((l) => l.kind === 'context' && l.key === HR_DM) ?? false;

function pluginStore(raw: MemoryStore, port: DiscretionPort | undefined): MemoryStore {
  return boundGraphService('memoryStore', raw, PLUGIN, [], ['notes'], port);
}

describe('#2637 · plugin writes through memoryStore@1 keep the turn\'s labels', () => {
  it('a file written in the HR 1:1 is not readable by the sales room, through the plugin or the agent', async () => {
    const { port, stored } = fakePort();
    const raw = new InMemoryMemoryStore();
    const store = pluginStore(raw, port);
    await inTurn(HR_DM, hrReaders, unionLabels([hrSource]), () =>
      store.writeFile('/memories/notes/leave.md', 'P leaves at the end of the month'),
    );
    const kept = stored.get('memory_file|/memories/notes/leave.md');
    assert.ok(hasHrContext(kept), 'the file keeps the HR room');
    assert.ok(kept?.labels.some((l) => l.kind === 'source' && l.system === '@idaria/odoo-hr'));

    await inTurn(SALES, salesReaders, undefined, async () => {
      await store.readFile('/memories/notes/leave.md');
      assert.ok(hasHrContext(currentTurnLabels()), 'the plugin read adds the HR labels to the turn');
      const answer = await peopleEgressDecision(turnContext.current()?.discretion);
      assert.equal(answer?.allowed, false, 'the sales room may not read it');
    });

    // The agent's own memory layer over the same store finds the same labels.
    const agentLayer = new LabelledMemoryStore(raw, port, 'mira');
    await inTurn(SALES, salesReaders, undefined, async () => {
      await agentLayer.readFile('/memories/notes/leave.md');
      assert.ok(hasHrContext(currentTurnLabels()));
    });
  });

  it('a plugin read of an agent note carries the note\'s labels', async () => {
    const { port } = fakePort();
    const raw = new InMemoryMemoryStore();
    const agentLayer = new LabelledMemoryStore(raw, port, 'mira');
    // A note in a tree the plugin owns, written by a kernel path in the HR room.
    await pluginStore(raw, port).createFile('/memories/notes/seed.md', 'seed');
    await inTurn(HR_DM, hrReaders, undefined, () => agentLayer.writeFile('/memories/notes/seed.md', 'HR fact'));
    await inTurn(SALES, salesReaders, undefined, async () => {
      await pluginStore(raw, port).readFile('/memories/notes/seed.md');
      assert.ok(hasHrContext(currentTurnLabels()));
    });
  });

  it('labels name the turn\'s agent; a rename keeps them, a delete drops them; outside a turn nothing is recorded', async () => {
    const { port, stored, agents } = fakePort();
    const store = pluginStore(new InMemoryMemoryStore(), port);
    const discretion = createDiscretionTurnState({ contextKey: HR_DM, resolveReaders: async () => hrReaders });
    await inKernelAgentTurn({ turnId: 't-agent', turnDate: '2026-12-08', agentSlug: 'mira', discretion }, () =>
      store.createFile('/memories/notes/agent.md', 'x'),
    );
    assert.equal(agents.get('memory_file|/memories/notes/agent.md'), 'mira', 'the kernel\'s agent of the turn');
    await inTurn(HR_DM, hrReaders, undefined, () => store.createFile('/memories/notes/a.md', 'x'));
    assert.equal(agents.get('memory_file|/memories/notes/a.md'), PLUGIN, 'no agent turn: the plugin');
    await store.rename('/memories/notes/a.md', '/memories/notes/b.md');
    assert.equal(stored.has('memory_file|/memories/notes/a.md'), false);
    assert.ok(hasHrContext(stored.get('memory_file|/memories/notes/b.md')));
    await store.delete('/memories/notes/b.md');
    assert.equal(stored.has('memory_file|/memories/notes/b.md'), false);
    await store.createFile('/memories/notes/c.md', 'y');
    assert.equal(stored.has('memory_file|/memories/notes/c.md'), false);
  });

  it('a refused path records no label and the owner record stays unlabelled', async () => {
    const { port, stored } = fakePort();
    const raw = new InMemoryMemoryStore();
    await raw.createFile('/memories/core/shared.md', 'core');
    const store = pluginStore(raw, port);
    await inTurn(HR_DM, hrReaders, undefined, async () => {
      await assert.rejects(store.writeFile('/memories/core/shared.md', 'x'), MemoryPathError);
      await assert.rejects(store.writeFile('/memories/other/x.md', 'x'), MemoryPathError);
      await store.writeFile('/memories/notes/n.md', 'x');
    });
    assert.deepEqual(
      [...stored.keys()].sort(),
      ['memory_file|/memories/notes/n.md'],
      'only the written file keeps labels, not the refused paths nor the tree owner record',
    );
    await inTurn(SALES, salesReaders, undefined, async () => {
      // Confirming the tree reads the owner record: that adds nothing.
      await pluginStore(raw, port).fileExists('/memories/notes/other.md');
      assert.equal(currentTurnLabels().labels.length, 0);
    });
  });

  it('without the label store no file is read or changed in a labelled turn', async () => {
    const raw = new InMemoryMemoryStore();
    const store = pluginStore(raw, undefined);
    await store.writeFile('/memories/notes/free.md', 'outside a turn');
    assert.equal(await store.readFile('/memories/notes/free.md'), 'outside a turn');
    await inTurn(HR_DM, hrReaders, undefined, async () => {
      await assert.rejects(store.writeFile('/memories/notes/n.md', 'x'), MemoryPathError);
      await assert.rejects(store.readFile('/memories/notes/free.md'), MemoryPathError);
    });
    assert.equal(await raw.fileExists('/memories/notes/n.md'), false);
  });
});

describe('#2637 · ctx.memory keeps the turn\'s labels', () => {
  it('a plugin note written in the HR 1:1 is not readable by the sales room', async () => {
    const { port, stored } = fakePort();
    const raw = new InMemoryMemoryStore();
    const memory = createMemoryAccessor({
      pluginId: PLUGIN,
      store: labelledPluginMemory(raw, PLUGIN, port),
      resolveAgentSlug: () => 'mira',
    });
    await inTurn(HR_DM, hrReaders, undefined, () => memory.writeFile('leave.md', 'P leaves'));
    assert.ok([...stored.values()].some(hasHrContext), 'the note keeps the HR room');
    await inTurn(SALES, salesReaders, undefined, async () => {
      await memory.readFile('leave.md');
      assert.ok(hasHrContext(currentTurnLabels()));
      const answer = await peopleEgressDecision(turnContext.current()?.discretion);
      assert.equal(answer?.allowed, false);
    });
  });
});
