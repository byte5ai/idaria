import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type { JsonObject, WorkflowGraph } from '@idaria/conductor-core';
import { EMPTY_LABEL_SET, readersOf, UNKNOWN_READERS, type LabelSet, type Readers } from '@idaria/orchestrator';

import { ConductorEventRouter } from '../src/conductor/eventRouter.js';
import type { ConductorWorkflowStore } from '../src/conductor/workflowStore.js';
import type { ConductorRunExecutor } from '../src/conductor/runExecutor.js';
import { holdsUnreadable } from '../src/conductor/runDiscretion.js';

// ADR 0438 §2 — a person's channel message starts its run with the
// conversation's context label and that room's readers; any other event starts
// with an empty set. Fictional ids only.

const ANNA = '11111111-1111-4111-8111-111111111111';

function graph(eventId: string): WorkflowGraph {
  return {
    entryStepId: 'a1',
    steps: [{ id: 'a1', kind: 'action', actionId: 'noop' }],
    transitions: [],
    triggers: [{ id: 't1', kind: 'event', eventId }],
  } as unknown as WorkflowGraph;
}

function harness(opts: {
  eventId: string;
  workflows?: number;
  readers?: (channelType: string, conversationId: string) => Promise<Readers>;
}) {
  const starts: Array<{ slug: string; discretionLabels?: LabelSet }> = [];
  const lookups: string[] = [];
  const logs: string[] = [];
  const slugs = Array.from({ length: opts.workflows ?? 1 }, (_, i) => `wf-${String(i + 1)}`);
  const workflowStore = {
    list: async () => slugs.map((slug) => ({ slug, status: 'enabled', activeVersionId: slug })),
    getVersion: async (id: string) => ({ id, workflowId: id, version: 1, graph: graph(opts.eventId) }),
  } as unknown as ConductorWorkflowStore;
  const executor = {
    startRun: async (input: { slug: string; discretionLabels?: LabelSet }) => {
      starts.push(input);
      return { id: `run-${input.slug}` };
    },
  } as unknown as ConductorRunExecutor;
  const readers = opts.readers;
  const router = new ConductorEventRouter({
    workflowStore,
    executor,
    ...(readers
      ? {
          conversationLabelReaders: async (channelType: string, conversationId: string) => {
            lookups.push(`${channelType}:${conversationId}`);
            return readers(channelType, conversationId);
          },
        }
      : {}),
    log: (m) => logs.push(m),
  });
  return { router, starts, lookups, logs };
}

describe('conductor event router — the start labels of a run (ADR 0438 §2)', () => {
  it("a channel message starts with its conversation's context label and readers", async () => {
    const h = harness({ eventId: 'teams.message.posted', readers: async () => readersOf([ANNA]) });
    await h.router.emit('teams.message.posted', { conversationId: 'conv-1', text: 'Hallo' } as JsonObject);
    assert.deepEqual(h.starts[0]!.discretionLabels, {
      labels: [{ kind: 'context', key: 'teams:conv-1', readers: readersOf([ANNA]) }],
    });
    assert.deepEqual(h.lookups, ['teams:conv-1']);
  });

  it('reads the readers once per emit, however many runs start', async () => {
    const h = harness({ eventId: 'teams.message.posted', workflows: 3, readers: async () => readersOf([ANNA]) });
    await h.router.emit('teams.message.posted', { conversationId: 'conv-1' } as JsonObject);
    assert.equal(h.starts.length, 3);
    assert.deepEqual(h.lookups, ['teams:conv-1']);
    assert.ok(h.starts.every((s) => s.discretionLabels?.labels[0]?.kind === 'context'));
  });

  it('does not read the readers when no run starts', async () => {
    const h = harness({ eventId: 'invoice.created', readers: async () => readersOf([ANNA]) });
    await h.router.emit('teams.message.posted', { conversationId: 'conv-1' } as JsonObject);
    assert.deepEqual(h.starts, []);
    assert.deepEqual(h.lookups, []);
  });

  it('unknown readers when the lookup is missing or throws (fail closed)', async () => {
    const missing = harness({ eventId: 'teams.message.posted' });
    await missing.router.emit('teams.message.posted', { conversationId: 'conv-1' } as JsonObject);
    assert.deepEqual(missing.starts[0]!.discretionLabels, {
      labels: [{ kind: 'context', key: 'teams:conv-1', readers: UNKNOWN_READERS }],
    });

    const throwing = harness({
      eventId: 'teams.message.posted',
      readers: async () => {
        throw new Error('roster down');
      },
    });
    await throwing.router.emit('teams.message.posted', { conversationId: 'conv-1' } as JsonObject);
    assert.deepEqual(throwing.starts[0]!.discretionLabels, {
      labels: [{ kind: 'context', key: 'teams:conv-1', readers: UNKNOWN_READERS }],
    });
    assert.ok(throwing.logs.some((l) => l.includes('unknown readers')));
  });

  it('a channel message without a conversation id starts unreadable, without a lookup', async () => {
    const h = harness({ eventId: 'teams.message.posted', readers: async () => readersOf([ANNA]) });
    await h.router.emit('teams.message.posted', { conversationId: '  ' } as JsonObject);
    const labels = h.starts[0]!.discretionLabels;
    assert.ok(labels && holdsUnreadable(labels));
    assert.deepEqual(h.lookups, []);
  });

  it('any other event starts with an empty set', async () => {
    const h = harness({ eventId: 'invoice.created', readers: async () => readersOf([ANNA]) });
    await h.router.emit('invoice.created', { conversationId: 'conv-1' } as JsonObject);
    assert.deepEqual(h.starts[0]!.discretionLabels, EMPTY_LABEL_SET);
    assert.deepEqual(h.lookups, []);
  });
});
