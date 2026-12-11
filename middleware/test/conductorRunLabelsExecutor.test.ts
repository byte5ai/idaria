import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type { JsonObject, WorkflowGraph } from '@idaria/conductor-core';
import { EMPTY_LABEL_SET, readersOf, UNKNOWN_READERS, type LabelSet } from '@idaria/orchestrator';

import { ConductorRunExecutor, holderReaders, WITHHELD_AWAIT_MESSAGE } from '../src/conductor/runExecutor.js';
import type { ConductorRunError } from '../src/conductor/runError.js';
import { RunDiscretion, RunDiscretionRefusedError } from '../src/conductor/runDiscretion.js';
import type { StepExecution, StepMeta } from '../src/conductor/stepEffects.js';

// ADR 0438 — the executor threads the run's label set: read with the run, passed
// to each step, grown by what the step added and written with the step row. A
// refused flow is a typed step error that takes the fallback. Fictional ids only.

const ANNA = '11111111-1111-4111-8111-111111111111';
const BEN = '22222222-2222-4222-8222-222222222222';

const SOURCE_ODOO: LabelSet = { labels: [{ kind: 'source', system: 'odoo', restricted: false }] };
const CLASSIFIED: LabelSet = { labels: [{ kind: 'classification', class: 'salary' }] };
const ROOM_ANNA: LabelSet = { labels: [{ kind: 'context', key: 'teams:conv-1', readers: readersOf([ANNA]) }] };

interface Recorded {
  stepId: string;
  status: string;
  transitionTaken: string | null;
  context: JsonObject;
  error?: ConductorRunError | null;
  runLabels?: LabelSet;
  stepLabels?: LabelSet;
}

type StepFn = (step: { id: string; kind: string }, meta: StepMeta) => Promise<StepExecution>;

function harness(
  graph: WorkflowGraph,
  opts: {
    /** What the store reads back; `null` = a run from before migration 0021, absent = what was written. */
    startLabels?: LabelSet | null;
    step: StepFn;
    discretion?: RunDiscretion;
  },
) {
  const recorded: Recorded[] = [];
  const metas: Array<{ stepId: string; runLabels: LabelSet | undefined; has: boolean }> = [];
  const awaits: Array<{ stepId: string; message: string }> = [];
  const creates: Array<{ discretionLabels?: LabelSet }> = [];
  const run: Record<string, unknown> = {
    id: 'run1', workflowVersionId: 'v1', status: 'running', currentStepId: graph.entryStepId,
    context: {}, triggerKind: 'cron', triggerSource: null,
    startedAt: new Date(0), endedAt: null, cancelRequestedBy: null, cancelRequestedAt: null,
    errorCode: null, errorMessage: null,
  };
  const executor = new ConductorRunExecutor({
    workflowStore: {
      getBySlug: async () => ({ id: 'w1', slug: 'wf', status: 'enabled', activeVersionId: 'v1' }),
      getVersion: async () => ({ id: 'v1', workflowId: 'w1', version: 1, graph }),
      getById: async () => ({ id: 'w1', slug: 'wf' }),
    } as never,
    runStore: {
      create: async (input: { discretionLabels?: LabelSet }) => {
        creates.push(input);
        // The store reads back what it wrote; a legacy row reads back null.
        run.discretionLabels = opts.startLabels === undefined ? input.discretionLabels : opts.startLabels;
        return run;
      },
      get: async () => run,
      stepsForRun: async () => recorded,
      isCancelRequested: async () => false,
      park: async () => {
        run.status = 'waiting';
      },
      recordStepAndAdvance: async (input: Recorded) => {
        recorded.push(input);
        run.status = input.status;
        if (input.runLabels) run.discretionLabels = input.runLabels;
        if (input.status === 'failed') run.errorCode = input.error?.code ?? null;
      },
    } as never,
    awaitStore: {
      create: async (input: { stepId: string; message: string }) => {
        awaits.push({ stepId: input.stepId, message: input.message });
      },
    } as never,
    effects: {
      runAgentStep: async (step: { id: string; kind: string }, _ctx: JsonObject, meta: StepMeta) => {
        metas.push({ stepId: step.id, runLabels: meta.runLabels, has: 'runLabels' in meta });
        return opts.step(step, meta);
      },
      runActionStep: async (step: { id: string; kind: string }, _ctx: JsonObject, meta: StepMeta) => {
        metas.push({ stepId: step.id, runLabels: meta.runLabels, has: 'runLabels' in meta });
        return opts.step(step, meta);
      },
    } as never,
    resolveGroupMembers: async () => ({ members: [BEN], partial: false, bySource: [] }),
    ...(opts.discretion ? { discretion: opts.discretion } : {}),
  });
  return { executor, recorded, metas, awaits, creates, run };
}

const ok = (added?: LabelSet, extra: Partial<StepExecution> = {}): StepExecution => ({
  result: { text: 'done' },
  actor: { kind: 'action' },
  ...(added ? { addedLabels: added } : {}),
  ...extra,
});

const threeSteps: WorkflowGraph = {
  entryStepId: 'read',
  steps: [
    { id: 'read', kind: 'action', actionId: 'odoo_read' },
    { id: 'draft', kind: 'agent', agentId: 'belegbert', prompt: 'p' },
    { id: 'send', kind: 'action', actionId: 'mail_send' },
  ],
  transitions: [
    { id: 't1', source: 'read', target: 'draft' },
    { id: 't2', source: 'draft', target: 'send' },
  ],
};

describe('ConductorRunExecutor — the run label set grows across steps (ADR 0438 §1/§2)', () => {
  it('starts empty, hands each step the set so far, and writes the grown set with every step row', async () => {
    const additions: Record<string, LabelSet | undefined> = { read: SOURCE_ODOO, draft: CLASSIFIED, send: undefined };
    const h = harness(threeSteps, { step: async (step) => ok(additions[step.id]) });
    await h.executor.startRun({ slug: 'wf', payload: {}, awaitCompletion: true });

    assert.deepEqual(h.creates[0]?.discretionLabels, EMPTY_LABEL_SET, 'a run nothing labelled starts with an empty set');
    assert.deepEqual(h.metas.map((m) => m.runLabels?.labels.length), [0, 1, 2]);
    assert.deepEqual(h.metas[1]!.runLabels, SOURCE_ODOO);

    assert.deepEqual(h.recorded.map((r) => r.stepId), ['read', 'draft', 'send']);
    assert.deepEqual(h.recorded[0]!.runLabels, SOURCE_ODOO);
    assert.deepEqual(h.recorded[0]!.stepLabels, SOURCE_ODOO);
    assert.deepEqual(h.recorded[1]!.stepLabels, CLASSIFIED);
    assert.deepEqual(h.recorded[1]!.runLabels!.labels.map((l) => l.kind).sort(), ['classification', 'source']);
    // A step that added nothing writes no step labels, and the run keeps its set.
    assert.equal(h.recorded[2]!.stepLabels, undefined);
    assert.deepEqual(h.recorded[2]!.runLabels, h.recorded[1]!.runLabels);
  });

  it('starts with the set the trigger hands over', async () => {
    const h = harness(threeSteps, { step: async () => ok() });
    await h.executor.startRun({ slug: 'wf', payload: {}, awaitCompletion: true, discretionLabels: ROOM_ANNA });
    assert.deepEqual(h.creates[0]?.discretionLabels, ROOM_ANNA);
    assert.deepEqual(h.metas[0]!.runLabels, ROOM_ANNA);
  });

  it('a run without a label record (before migration 0021) passes no labels and writes none', async () => {
    const h = harness(threeSteps, { startLabels: null, step: async () => ok(SOURCE_ODOO) });
    await h.executor.startRun({ slug: 'wf', payload: {}, awaitCompletion: true });
    assert.ok(h.metas.every((m) => !m.has), 'no runLabels key in the step meta');
    assert.ok(h.recorded.every((r) => r.runLabels === undefined && r.stepLabels === undefined));
  });

  it('records a cause a completed step carries (a refused say) without failing the run', async () => {
    const cause: ConductorRunError = { code: 'discretion_refused', message: 'withheld', detail: { egress: 'people' } };
    const h = harness(threeSteps, { step: async (step) => ok(undefined, step.id === 'draft' ? { stepError: cause } : {}) });
    await h.executor.startRun({ slug: 'wf', payload: {}, awaitCompletion: true });
    assert.equal(h.recorded[1]!.error?.code, 'discretion_refused');
    assert.equal(h.recorded[1]!.status, 'running');
    assert.equal(h.recorded.at(-1)!.status, 'completed');
    assert.equal(h.recorded.at(-1)!.error, undefined);
  });
});

describe('ConductorRunExecutor — a refused flow takes the fallback (ADR 0438 §3)', () => {
  const withFallback: WorkflowGraph = {
    entryStepId: 'draft',
    steps: [
      { id: 'draft', kind: 'agent', agentId: 'belegbert', prompt: 'p', fallbackTransitionId: 't-err' },
      { id: 'next', kind: 'action', actionId: 'mail_send' },
      { id: 'alert', kind: 'action', actionId: 'notify.operator' },
    ],
    transitions: [
      { id: 't-ok', source: 'draft', target: 'next' },
      { id: 't-err', source: 'draft', target: 'alert' },
    ],
  };

  it('an agent step refused by discretion takes its fallback (unlike other agent throws)', async () => {
    const ran: string[] = [];
    const h = harness(withFallback, {
      step: async (step) => {
        ran.push(step.id);
        if (step.id === 'draft') throw new RunDiscretionRefusedError('agent', 'belegbert', ['source:personio:agent_lacks_grant']);
        return ok();
      },
    });
    await h.executor.startRun({ slug: 'wf', payload: {}, awaitCompletion: true, discretionLabels: SOURCE_ODOO });
    assert.deepEqual(ran, ['draft', 'alert']);
    const refused = h.recorded[0]!;
    assert.equal(refused.error?.code, 'discretion_refused');
    assert.equal(refused.transitionTaken, 't-err');
    assert.deepEqual(refused.error?.detail?.violations, ['source:personio:agent_lacks_grant']);
    assert.equal(h.run.status, 'completed');
  });

  it('without a fallback the run fails with discretion_refused', async () => {
    const graph: WorkflowGraph = {
      entryStepId: 'push',
      steps: [{ id: 'push', kind: 'action', actionId: 'crm_update' }],
      transitions: [],
    };
    const h = harness(graph, {
      step: async () => {
        throw new RunDiscretionRefusedError('integration', 'crm', ['source:personio:integration_undeclared']);
      },
    });
    await h.executor.startRun({ slug: 'wf', payload: {}, awaitCompletion: true });
    assert.equal(h.run.status, 'failed');
    assert.equal(h.run.errorCode, 'discretion_refused');
    assert.equal(h.recorded.at(-1)!.error?.detail?.egress, 'integration');
  });

  it('a plain agent throw still fails the run even with a fallback', async () => {
    const h = harness(withFallback, {
      step: async () => {
        throw new Error('model down');
      },
    });
    await h.executor.startRun({ slug: 'wf', payload: {}, awaitCompletion: true });
    assert.equal(h.run.status, 'failed');
  });
});

describe('ConductorRunExecutor — human step message as a people egress (ADR 0438 §5)', () => {
  const humanGraph = (principal: { kind: 'user' | 'group'; ref: string }): WorkflowGraph => ({
    entryStepId: 'approve',
    steps: [{ id: 'approve', kind: 'human', human: { principal, channel: 'teams', message: 'Bitte {{ctx.note}} prüfen' } }],
    transitions: [],
  });
  const payload = { note: 'Rechnung R-4711' };

  it('renders the message for members the run may reach', async () => {
    const h = harness(humanGraph({ kind: 'user', ref: ANNA }), { step: async () => ok(), discretion: new RunDiscretion() });
    await h.executor.startRun({ slug: 'wf', payload, awaitCompletion: true, discretionLabels: ROOM_ANNA });
    assert.deepEqual(h.awaits, [{ stepId: 'approve', message: 'Bitte Rechnung R-4711 prüfen' }]);
  });

  it('withholds rendered content from members outside the label; the step still opens', async () => {
    const h = harness(humanGraph({ kind: 'group', ref: 'approvers' }), { step: async () => ok(), discretion: new RunDiscretion() });
    await h.executor.startRun({ slug: 'wf', payload, awaitCompletion: true, discretionLabels: ROOM_ANNA });
    assert.deepEqual(h.awaits, [{ stepId: 'approve', message: WITHHELD_AWAIT_MESSAGE }]);
    assert.ok(!h.awaits[0]!.message.includes('R-4711'));
    assert.equal(h.run.status, 'waiting');
  });

  it('withholds for a labelled run when no flow rule is wired (fail closed)', async () => {
    const h = harness(humanGraph({ kind: 'user', ref: ANNA }), { step: async () => ok() });
    await h.executor.startRun({ slug: 'wf', payload, awaitCompletion: true, discretionLabels: ROOM_ANNA });
    assert.equal(h.awaits[0]!.message, WITHHELD_AWAIT_MESSAGE);
  });

  it('renders as before for an empty set and for a legacy run', async () => {
    const empty = harness(humanGraph({ kind: 'user', ref: 'pia@example.test' }), { step: async () => ok() });
    await empty.executor.startRun({ slug: 'wf', payload, awaitCompletion: true });
    assert.equal(empty.awaits[0]!.message, 'Bitte Rechnung R-4711 prüfen');
    const legacy = harness(humanGraph({ kind: 'user', ref: 'pia@example.test' }), { startLabels: null, step: async () => ok() });
    await legacy.executor.startRun({ slug: 'wf', payload, awaitCompletion: true });
    assert.equal(legacy.awaits[0]!.message, 'Bitte Rechnung R-4711 prüfen');
  });

  it('a withheld message never carries the step id, so no template token in it renders later', async () => {
    const tokenId = '{{steps.a.output}}';
    const graph: WorkflowGraph = {
      entryStepId: tokenId,
      steps: [{ id: tokenId, kind: 'human', human: { principal: { kind: 'group', ref: 'approvers' }, channel: 'teams', message: 'Bitte {{ctx.note}} prüfen' } }],
      transitions: [],
    };
    const h = harness(graph, { step: async () => ok(), discretion: new RunDiscretion() });
    await h.executor.startRun({ slug: 'wf', payload, awaitCompletion: true, discretionLabels: ROOM_ANNA });
    assert.equal(h.awaits[0]!.message, WITHHELD_AWAIT_MESSAGE);
    // `storedMessage` renders a stored message only when it holds `{{`.
    assert.ok(!WITHHELD_AWAIT_MESSAGE.includes('{{'));
  });

  it('a member named by e-mail is not a known reader: a labelled message is withheld', async () => {
    const h = harness(humanGraph({ kind: 'user', ref: 'pia@example.test' }), { step: async () => ok(), discretion: new RunDiscretion() });
    await h.executor.startRun({ slug: 'wf', payload, awaitCompletion: true, discretionLabels: ROOM_ANNA });
    assert.equal(h.awaits[0]!.message, WITHHELD_AWAIT_MESSAGE);
  });
});

describe('holderReaders', () => {
  it('names readers only for a list of idaria user ids (uuids)', () => {
    assert.deepEqual(holderReaders([ANNA.toUpperCase(), BEN]), readersOf([ANNA, BEN]));
    assert.deepEqual(holderReaders([]), UNKNOWN_READERS);
    assert.deepEqual(holderReaders([ANNA, 'pia@example.test']), UNKNOWN_READERS);
  });
});
