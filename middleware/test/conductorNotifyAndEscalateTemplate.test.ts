import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import { applyTemplateSlots } from '@idaria/conductor-core';
import type { JsonValue, WorkflowGraph } from '@idaria/conductor-core';

import { loadTemplateCatalog } from '../src/conductor/templateCatalog.js';
import { ConductorRunExecutor } from '../src/conductor/runExecutor.js';

// #2562 — the bundled notify-and-escalate template guarded its acknowledgement edge on
// `stepResult.acknowledged`, but a human step's card answers `{ approved: true }`. The guard
// never matched, so every acknowledged incident fell through to the deadline fallback and
// escalated anyway. These tests run the shipped template through the executor with the
// answer the card actually sends.

const MAPPING = {
  agents: { triage: 'fallback', notifier: 'fallback' },
  roles: { 'on-duty': 'role-oncall', escalation: 'role-lead' },
  events: { incident: 'teams.message.posted' },
  channels: { delivery: 'teams' },
};

function instantiate(): WorkflowGraph {
  const manifest = loadTemplateCatalog({ log: () => undefined }).get('notify-and-escalate');
  assert.ok(manifest, 'bundled template notify-and-escalate is missing');
  return applyTemplateSlots(manifest, MAPPING);
}

function makeHarness(graph: WorkflowGraph) {
  const recorded: Array<Record<string, unknown>> = [];
  const awaitsCreated: Array<Record<string, unknown>> = [];
  const awaitRows: Array<Record<string, unknown>> = [];
  const responses: Array<{ awaitId: string; responderId: string; response: JsonValue }> = [];
  const run: Record<string, unknown> = {
    id: 'run1', workflowVersionId: 'v1', status: 'running', currentStepId: graph.entryStepId,
    context: {}, triggerKind: 'manual', triggerSource: null, isDryRun: false,
    startedAt: new Date(0), endedAt: null, cancelRequestedBy: null, cancelRequestedAt: null,
  };

  const executor = new ConductorRunExecutor({
    workflowStore: {
      getBySlug: async () => ({ id: 'w1', slug: 'probe', status: 'enabled', activeVersionId: 'v1' }),
      getVersion: async () => ({ id: 'v1', workflowId: 'w1', version: 1, graph }),
    } as never,
    runStore: {
      create: async () => run,
      get: async () => run,
      acquireLease: async () => undefined,
      stepsForRun: async () => recorded,
      isCancelRequested: async () => false,
      park: async (_runId: string, stepId: string, context: Record<string, unknown>) => {
        run.status = 'waiting';
        run.currentStepId = stepId;
        run.context = context;
      },
      recordStepAndAdvance: async (input: Record<string, unknown>) => {
        recorded.push(input);
        run.status = input.status;
        run.context = input.context;
      },
    } as never,
    awaitStore: {
      create: async (input: Record<string, unknown>) => {
        const created = {
          id: `aw${String(awaitsCreated.length + 1)}`, status: 'waiting', createdAt: new Date(0), ...input,
        };
        awaitsCreated.push(input);
        awaitRows.push(created);
        return created;
      },
      get: async (id: string) => awaitRows.find((a) => a.id === id) ?? null,
      recordResponse: async (awaitId: string, responderId: string, response: JsonValue) => {
        responses.push({ awaitId, responderId, response });
      },
      listResponses: async (awaitId: string) =>
        responses.filter((r) => r.awaitId === awaitId).map(({ responderId, response }) => ({ responderId, response })),
      close: async (id: string) => {
        const row = awaitRows.find((a) => a.id === id);
        if (!row || row.status !== 'waiting') return false;
        row.status = 'resolved';
        return true;
      },
    } as never,
    effects: {
      runAgentStep: async () => ({ result: { text: 'triage note' }, actor: { kind: 'agent', agentSlug: 'x' } }),
      runActionStep: async () => ({ result: { text: 'action' }, actor: { kind: 'action' } }),
    } as never,
    resolveRoleHolders: async () => ({ holders: ['user-1'], partial: false, bySource: [] }),
  });
  return { executor, awaitsCreated, recorded, run };
}

describe('notify-and-escalate template (#2562)', () => {
  it('an acknowledged incident goes to the announcement, not to the escalation role', async () => {
    const graph = instantiate();
    const { executor, awaitsCreated, recorded, run } = makeHarness(graph);

    await executor.startRun({ slug: 'probe', payload: { summary: 'payments API 500s' }, awaitCompletion: true });
    assert.equal(awaitsCreated.length, 1);
    assert.equal(awaitsCreated[0]!.stepId, 'acknowledge');

    // What the approval card posts when the on-duty holder acknowledges.
    await executor.resolveAwait('aw1', 'user-1', { approved: true });

    const ack = recorded.find((r) => r.stepId === 'acknowledge');
    assert.equal(ack?.transitionTaken, 't-acknowledged');
    assert.equal(ack?.nextStepId, 'announce');
    // No second await: the escalation role is never asked.
    assert.equal(awaitsCreated.length, 1);
    assert.ok(!recorded.some((r) => r.stepId === 'escalate'), 'escalate step must not run');
    assert.equal(run.status, 'completed');
  });

  it('a preview with the default acknowledgement takes the same path', async () => {
    const graph = instantiate();
    const { executor } = makeHarness(graph);

    const preview = await executor.previewRun('probe', { summary: 'payments API 500s' });

    assert.equal(preview.status, 'completed');
    assert.deepEqual(
      preview.steps.map((s) => s.stepId),
      ['triage', 'acknowledge', 'announce'],
    );
    assert.equal(preview.steps[1]!.transition, 't-acknowledged');
  });

  it('a declined acknowledgement ends the run as before, without escalating (ADR 0130)', async () => {
    const graph = instantiate();
    const { executor, awaitsCreated, recorded, run } = makeHarness(graph);

    await executor.startRun({ slug: 'probe', payload: { summary: 'payments API 500s' }, awaitCompletion: true });
    await executor.resolveAwait('aw1', 'user-1', { approved: false });

    const ack = recorded.find((r) => r.stepId === 'acknowledge');
    assert.equal((ack?.error as { code?: string } | undefined)?.code, 'approval_rejected_no_transition');
    assert.equal(awaitsCreated.length, 1);
    assert.equal(run.status, 'failed');
  });

  it('an answer without `approved` escalates rather than counting as an acknowledgement', async () => {
    // Deliberate: the edge asks for an explicit `approved: true`. Card, inbox and run trace
    // all send that key; a keyless body only reaches the raw REST route. For an incident,
    // paging the escalation role early is the safer misread than treating noise as "on it".
    const graph = instantiate();
    const { executor, awaitsCreated } = makeHarness(graph);

    await executor.startRun({ slug: 'probe', payload: { summary: 'payments API 500s' }, awaitCompletion: true });
    await executor.resolveAwait('aw1', 'user-1', { comment: 'on it' });

    assert.equal(awaitsCreated.length, 2);
    assert.equal(awaitsCreated[1]!.stepId, 'escalate');
  });

  it('a missed deadline still escalates', async () => {
    const graph = instantiate();
    const { executor, awaitsCreated, recorded } = makeHarness(graph);

    await executor.startRun({ slug: 'probe', payload: { summary: 'payments API 500s' }, awaitCompletion: true });
    await executor.expireAwait('aw1');

    const ack = recorded.find((r) => r.stepId === 'acknowledge');
    assert.equal(ack?.transitionTaken, 't-ack-timeout');
    assert.equal((ack?.error as { code?: string } | undefined)?.code, 'await_timed_out');
    assert.equal(awaitsCreated.length, 2);
    assert.equal(awaitsCreated[1]!.stepId, 'escalate');
  });
});
