import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type { JsonObject, JsonValue, Step, Trigger, WorkflowGraph } from '@idaria/conductor-core';
import type { PoolClient } from 'pg';

import type { ConductorRunError } from '../src/conductor/runError.js';
import { WorkflowDisabledError } from '../src/conductor/runExecutor.js';
import { RunAdmissionRefusedError, type ConductorRun, type RunAdmission, type RunTriggerKind } from '../src/conductor/runStore.js';
import { ConductorWorkflowCompletionRouter } from '../src/conductor/workflowCompletionRouter.js';
import type { WorkflowTriggerLedger, WorkflowTriggerLockKey } from '../src/conductor/workflowTriggerLedger.js';
import type { WorkflowTriggerEvaluationMarks } from '../src/conductor/workflowTriggerMarks.js';
import type { ConductorVersion, ConductorWorkflow } from '../src/conductor/workflowStore.js';

/**
 * ADR 0435 — the `workflow` trigger's router, against in-memory stores. The advisory
 * lock and the source-run lookup against Postgres are in
 * `conductorWorkflowTrigger.pg.test.ts`; here the fake ledger models them.
 */

const INTAKE_ID = 'wf-intake';
const REMINDER_ID = 'wf-reminder';

const intakeGraph: WorkflowGraph = {
  entryStepId: 'read',
  steps: [
    { id: 'read', kind: 'action', actionId: 'invoices.read' },
    { id: 'draft', kind: 'agent', agentId: 'clerk' },
  ],
  transitions: [{ id: 't1', source: 'read', target: 'draft' }],
  triggers: [{ id: 'manual', kind: 'manual' }],
};

function reminderGraph(trigger: Partial<Trigger> = {}, steps?: Step[]): WorkflowGraph {
  return {
    entryStepId: 'notify',
    steps: steps ?? [{ id: 'notify', kind: 'action', actionId: 'mail.send' }],
    transitions: [],
    triggers: [{ id: 'after-intake', kind: 'workflow', sourceWorkflows: ['invoice-intake'], ...trigger }],
  };
}

interface Harness {
  router: ConductorWorkflowCompletionRouter;
  starts: Array<{ slug: string; payload: JsonObject; triggerKind?: RunTriggerKind; triggerSource?: JsonValue | null }>;
  incidents: Array<{ slug: string; triggerKind: RunTriggerKind; error: ConductorRunError }>;
  logs: string[];
  workflows: Map<string, ConductorWorkflow>;
  ledgerRuns: Array<{ sourceRunId: string; sourceWorkflowId: string; targetWorkflowId: string; at: number }>;
}

function workflow(id: string, slug: string, extra: Partial<ConductorWorkflow> = {}): ConductorWorkflow {
  return { id, slug, name: slug, description: null, status: 'enabled', activeVersionId: `v-${id}`, origin: 'manual', ...extra };
}

/** A per-key mutex the fake transaction holds until it ends, like pg_advisory_xact_lock. */
function fakeLedger(runs: Harness['ledgerRuns']): WorkflowTriggerLedger {
  const tails = new Map<string, Promise<void>>();
  return {
    async lock(client: PoolClient, key: WorkflowTriggerLockKey) {
      const name = `${key.sourceRunId}:${key.targetWorkflowId}`;
      const previous = tails.get(name) ?? Promise.resolve();
      let release!: () => void;
      tails.set(name, previous.then(() => new Promise<void>((r) => { release = r; })));
      await previous;
      (client as unknown as { held: Array<() => void> }).held.push(() => release());
    },
    async hasFollowUp(_client, sourceRunId, targetWorkflowId) {
      return runs.some((r) => r.sourceRunId === sourceRunId && r.targetWorkflowId === targetWorkflowId);
    },
    async countRecentStarts(_client, sourceWorkflowId, targetWorkflowId, windowMs) {
      return runs.filter((r) => r.sourceWorkflowId === sourceWorkflowId && r.targetWorkflowId === targetWorkflowId && r.at > Date.now() - windowMs).length;
    },
  };
}

function harness(opts: {
  targets: Array<{ workflow: ConductorWorkflow; graph: WorkflowGraph }>;
  intake?: Partial<ConductorWorkflow>;
  addressedAgent?: string;
  /** Older versions of the intake (a run may have run on one after a republish). */
  intakeVersions?: ConductorVersion[];
  /** #2669 — evaluation marks and the run loader of the reconciliation pass. */
  marks?: WorkflowTriggerEvaluationMarks;
  loadRun?: (runId: string) => Promise<ConductorRun | null>;
  /** A start of this slug throws like a database outage would. */
  failStartOf?: () => string | undefined;
  /** A start of this slug hits the unique key of migration 0020. */
  uniqueViolationOf?: string;
}): Harness {
  const intake = workflow(INTAKE_ID, 'invoice-intake', opts.intake);
  const workflows = new Map<string, ConductorWorkflow>([[intake.id, intake]]);
  const versions = new Map<string, ConductorVersion>([[`v-${INTAKE_ID}`, { id: `v-${INTAKE_ID}`, workflowId: INTAKE_ID, version: 1, graph: intakeGraph }]]);
  for (const v of opts.intakeVersions ?? []) versions.set(v.id, v);
  for (const t of opts.targets) {
    workflows.set(t.workflow.id, t.workflow);
    versions.set(`v-${t.workflow.id}`, { id: `v-${t.workflow.id}`, workflowId: t.workflow.id, version: 1, graph: t.graph });
  }
  const h: Harness = {
    router: undefined as unknown as ConductorWorkflowCompletionRouter,
    starts: [], incidents: [], logs: [], workflows, ledgerRuns: [],
  };
  const ledger = fakeLedger(h.ledgerRuns);
  h.router = new ConductorWorkflowCompletionRouter({
    workflowStore: {
      // Like the store: the library (no ephemeral workflow) whose active version has a
      // workflow trigger naming the slug.
      listWorkflowTriggerTargets: async (slug: string) =>
        [...workflows.values()]
          .filter((w) => w.origin !== 'ephemeral' && w.activeVersionId)
          .map((w) => ({ workflow: w, graph: versions.get(w.activeVersionId!)!.graph }))
          .filter(({ graph }) => (graph.triggers ?? []).some((tr) => tr.kind === 'workflow' && (tr.sourceWorkflows ?? []).includes(slug))),
      getVersion: async (id) => versions.get(id) ?? null,
      getById: async (id) => workflows.get(id) ?? null,
    },
    executor: {
      async startRun(input: { slug: string; payload: JsonObject; triggerKind?: RunTriggerKind; triggerSource?: JsonValue | null; admit?: RunAdmission }) {
        const target = [...workflows.values()].find((w) => w.slug === input.slug)!;
        if (target.status === 'disabled') throw new WorkflowDisabledError(`workflow '${input.slug}' is disabled`);
        if (opts.failStartOf?.() === input.slug) throw new Error('connection terminated');
        if (opts.uniqueViolationOf === input.slug) {
          throw Object.assign(new Error('duplicate key'), { code: '23505', constraint: 'conductor_runs_workflow_follow_up_uniq' });
        }
        const client = { held: [] as Array<() => void> };
        try {
          const refusal = input.admit ? await input.admit(client as unknown as PoolClient) : null;
          if (refusal) throw new RunAdmissionRefusedError(refusal);
          const source = input.triggerSource as JsonObject;
          h.ledgerRuns.push({ sourceRunId: String(source.sourceRunId), sourceWorkflowId: String(source.sourceWorkflowId), targetWorkflowId: target.id, at: Date.now() });
          h.starts.push(input);
          return { id: `run-${h.starts.length + 100}` } as ConductorRun;
        } finally {
          for (const release of client.held) release();
        }
      },
    } as never,
    ledger,
    incidents: {
      async onStartWithoutRun(wf: { id: string; slug: string }, triggerKind: RunTriggerKind, error: ConductorRunError) {
        h.incidents.push({ slug: wf.slug, triggerKind, error });
      },
    } as never,
    addressedAgent: () => opts.addressedAgent,
    ...(opts.marks ? { marks: opts.marks } : {}),
    ...(opts.loadRun ? { loadRun: opts.loadRun } : {}),
    log: (m) => h.logs.push(m),
  });
  return h;
}

function endedRun(overrides: Partial<ConductorRun> = {}): ConductorRun {
  return {
    discretionLabels: null,
    id: 'run-1',
    workflowVersionId: `v-${INTAKE_ID}`,
    status: 'completed',
    currentStepId: null,
    context: {
      batchId: 'B-2291',
      note: 'Freitext von Pia Beispiel',
      steps: { read: { data: { batchId: 'B-2291', openCount: 3, rows: [{ id: 1 }] } }, draft: { text: 'Agent answer' } },
    },
    triggerKind: 'cron',
    triggerSource: null,
    startedAt: new Date('2026-12-08T09:00:00Z'),
    endedAt: new Date('2026-12-08T09:14:03Z'),
    cancelRequestedBy: null,
    cancelRequestedAt: null,
    errorCode: null,
    errorMessage: null,
    ...overrides,
  };
}

const reminder = (graph: WorkflowGraph = reminderGraph(), extra: Partial<ConductorWorkflow> = {}) => ({
  workflow: workflow(REMINDER_ID, 'payment-reminder', extra),
  graph,
});

describe('workflow trigger — when a run ends (ADR 0435)', () => {
  it('starts the follow-up on completed with exactly sourceRun and input', async () => {
    const h = harness({ targets: [reminder(reminderGraph({ pass: { batchId: 'steps.read.data.batchId' } }))] });
    const result = await h.router.onRunEnded(endedRun());
    assert.equal(result.started.length, 1);
    const start = h.starts[0]!;
    assert.equal(start.slug, 'payment-reminder');
    assert.equal(start.triggerKind, 'workflow');
    assert.deepEqual(start.payload, {
      sourceRun: {
        runId: 'run-1', workflowSlug: 'invoice-intake', outcome: 'completed',
        errorCode: null, errorCategory: null, endedAt: '2026-12-08T09:14:03.000Z',
      },
      input: { batchId: 'B-2291' },
    });
    assert.deepEqual(start.triggerSource, {
      sourceRunId: 'run-1', sourceWorkflowId: INTAKE_ID, sourceWorkflowSlug: 'invoice-intake', targetWorkflowId: REMINDER_ID,
      outcome: 'completed', triggerId: 'after-intake', depth: 1, chain: [INTAKE_ID], origin: null,
    });
  });

  it('omits input without pass', async () => {
    const h = harness({ targets: [reminder()] });
    await h.router.onRunEnded(endedRun());
    assert.deepEqual(Object.keys(h.starts[0]!.payload), ['sourceRun']);
  });

  it('starts on failed only when listed, with the code and category but never the message', async () => {
    const failed = endedRun({ status: 'failed', errorCode: 'action_auth_required', errorMessage: 'token of Pia Beispiel expired' });
    const listedNot = harness({ targets: [reminder()] });
    assert.deepEqual((await listedNot.router.onRunEnded(failed)).skipped, [{ workflowSlug: 'payment-reminder', reason: 'outcome_not_listed' }]);
    assert.equal(listedNot.starts.length, 0);

    const h = harness({ targets: [reminder(reminderGraph({ outcomes: ['failed'] }))] });
    await h.router.onRunEnded(failed);
    const sourceRun = h.starts[0]!.payload.sourceRun as JsonObject;
    assert.equal(sourceRun.outcome, 'failed');
    assert.equal(sourceRun.errorCode, 'action_auth_required');
    assert.equal(sourceRun.errorCategory, 'auth');
    assert.ok(!JSON.stringify(h.starts[0]!.payload).includes('expired'));
  });

  it('starts nothing for a cancelled run, a still-running run or an ephemeral source', async () => {
    const h = harness({ targets: [reminder(reminderGraph({ outcomes: ['completed', 'failed'] }))] });
    await h.router.onRunEnded(endedRun({ status: 'cancelled' }));
    await h.router.onRunEnded(endedRun({ status: 'running' }));
    const eph = harness({ targets: [reminder()], intake: { origin: 'ephemeral', slug: 'eph-invoice-intake' } });
    await eph.router.onRunEnded(endedRun());
    assert.equal(h.starts.length + eph.starts.length, 0);
  });

  it('evaluates the filter against the final context and the sourceRun record', async () => {
    const open = harness({ targets: [reminder(reminderGraph({ filter: { op: 'gt', path: 'ctx.steps.read.data.openCount', value: 0 } }))] });
    await open.router.onRunEnded(endedRun());
    assert.equal(open.starts.length, 1);

    const closed = harness({ targets: [reminder(reminderGraph({ filter: { op: 'eq', path: 'stepResult.outcome', value: 'failed' } }))] });
    const result = await closed.router.onRunEnded(endedRun());
    assert.equal(closed.starts.length, 0);
    assert.deepEqual(result.skipped, [{ workflowSlug: 'payment-reminder', reason: 'filter_not_matched' }]);
    assert.equal(closed.incidents.length, 0);
  });

  it('suppresses a disabled target with workflow_disabled, logs it and opens no incident', async () => {
    const h = harness({ targets: [reminder(reminderGraph(), { status: 'disabled' })] });
    const result = await h.router.onRunEnded(endedRun());
    assert.deepEqual(result.skipped, [{ workflowSlug: 'payment-reminder', reason: 'workflow_disabled' }]);
    assert.ok(h.logs.some((l) => l.includes('workflow_disabled')));
    // Enabling it later catches nothing up: the router keeps no backlog.
    h.workflows.get(REMINDER_ID)!.status = 'enabled';
    assert.equal(h.starts.length, 0);
    assert.equal(h.incidents.length, 0);
  });

  it('leaves out non-scalar, over-long, unresolved and agent-output pass values', async () => {
    const pass = {
      batchId: 'steps.read.data.batchId',
      rows: 'steps.read.data.rows',
      long: 'longText',
      missing: 'steps.read.data.nothing',
      answer: 'steps.draft.text',
      count: 'steps.read.data.openCount',
    };
    const h = harness({ targets: [reminder(reminderGraph({ pass }))] });
    const run = endedRun();
    run.context = { ...run.context, longText: 'x'.repeat(1_001) };
    await h.router.onRunEnded(run);
    assert.deepEqual(h.starts[0]!.payload.input, { batchId: 'B-2291', count: 3 });
    assert.ok(h.logs.some((l) => l.includes("'answer'") && l.includes('agent_output')));
  });
});

describe('workflow trigger — bounds (ADR 0435 §2)', () => {
  const followUp = (depth: number, chain: string[]): Partial<ConductorRun> => ({
    triggerKind: 'workflow',
    triggerSource: {
      sourceRunId: 'run-0', sourceWorkflowId: 'wf-zero', sourceWorkflowSlug: 'zero', outcome: 'completed',
      triggerId: 't', depth, chain, origin: null,
    },
  });

  it('starts nothing further from a run at depth 3 and opens trigger_chain_too_deep on the target', async () => {
    const h = harness({ targets: [reminder()] });
    const result = await h.router.onRunEnded(endedRun(followUp(3, ['wf-a', 'wf-b', 'wf-zero'])));
    assert.equal(h.starts.length, 0);
    assert.deepEqual(result.refused, [{ workflowSlug: 'payment-reminder', code: 'trigger_chain_too_deep' }]);
    assert.equal(h.incidents[0]?.slug, 'payment-reminder');
    assert.equal(h.incidents[0]?.triggerKind, 'workflow');
    assert.equal(h.incidents[0]?.error.code, 'trigger_chain_too_deep');
  });

  it('carries depth and chain one hop further below the bound', async () => {
    const h = harness({ targets: [reminder()] });
    await h.router.onRunEnded(endedRun(followUp(2, ['wf-a', 'wf-zero'])));
    const source = h.starts[0]!.triggerSource as JsonObject;
    assert.equal(source.depth, 3);
    assert.deepEqual(source.chain, ['wf-a', 'wf-zero', INTAKE_ID]);
  });

  it('stops a cycle forced past the publish check at the first repeat', async () => {
    const h = harness({ targets: [reminder()] });
    const result = await h.router.onRunEnded(endedRun(followUp(2, [REMINDER_ID, 'wf-zero'])));
    assert.equal(h.starts.length, 0);
    assert.deepEqual(result.refused, [{ workflowSlug: 'payment-reminder', code: 'trigger_cycle' }]);
    assert.equal(h.incidents[0]?.error.code, 'trigger_cycle');
  });

  it('treats a workflow following its own runs as a cycle', async () => {
    const self = { workflow: workflow(INTAKE_ID, 'invoice-intake'), graph: { ...intakeGraph, triggers: [{ id: 'again', kind: 'workflow' as const, sourceWorkflows: ['invoice-intake'] }] } };
    const h = harness({ targets: [self] });
    const result = await h.router.onRunEnded(endedRun());
    assert.deepEqual(result.refused, [{ workflowSlug: 'invoice-intake', code: 'trigger_cycle' }]);
  });

  it('does not make the 61st start within 60 minutes and opens trigger_rate_limited', async () => {
    const h = harness({ targets: [reminder()] });
    for (let i = 0; i < 60; i += 1) {
      h.ledgerRuns.push({ sourceRunId: `old-${i}`, sourceWorkflowId: INTAKE_ID, targetWorkflowId: REMINDER_ID, at: Date.now() - 1_000 });
    }
    const result = await h.router.onRunEnded(endedRun());
    assert.equal(h.starts.length, 0);
    assert.deepEqual(result.refused, [{ workflowSlug: 'payment-reminder', code: 'trigger_rate_limited' }]);
    assert.equal(h.incidents[0]?.error.code, 'trigger_rate_limited');
  });

  it('counts only the last 60 minutes', async () => {
    const h = harness({ targets: [reminder()] });
    for (let i = 0; i < 60; i += 1) {
      h.ledgerRuns.push({ sourceRunId: `old-${i}`, sourceWorkflowId: INTAKE_ID, targetWorkflowId: REMINDER_ID, at: Date.now() - 61 * 60 * 1000 });
    }
    await h.router.onRunEnded(endedRun());
    assert.equal(h.starts.length, 1);
  });

  it('starts nothing from a follow-up whose record cannot be read', async () => {
    const h = harness({ targets: [reminder()] });
    await h.router.onRunEnded(endedRun({ triggerKind: 'workflow', triggerSource: { depth: 'one' } }));
    assert.equal(h.starts.length, 0);
  });
});

describe('workflow trigger — at most once (ADR 0435 §1)', () => {
  it('starts one follow-up when the same ending is evaluated twice at once', async () => {
    const h = harness({ targets: [reminder()] });
    const run = endedRun();
    const [a, b] = await Promise.all([h.router.onRunEnded(run), h.router.onRunEnded(run)]);
    assert.equal(h.starts.length, 1);
    assert.equal(a.started.length + b.started.length, 1);
    assert.deepEqual([...a.skipped, ...b.skipped], [{ workflowSlug: 'payment-reminder', reason: 'already_started' }]);
    assert.equal(h.incidents.length, 0);
  });
});

describe('workflow trigger — channel origin is sticky (ADR 0435 §3)', () => {
  const teamsRun = (): Partial<ConductorRun> => ({
    triggerKind: 'event',
    triggerSource: { eventId: 'teams.message.posted' },
  });
  const agentSteps = (agentId: string): Step[] => [{ id: 'ask', kind: 'agent', agentId }];

  it('starts a follow-up whose agent steps are the addressed agent, with the origin recorded', async () => {
    const h = harness({ targets: [reminder(reminderGraph({}, agentSteps('clerk')))], addressedAgent: 'clerk' });
    await h.router.onRunEnded(endedRun(teamsRun()));
    assert.deepEqual((h.starts[0]!.triggerSource as JsonObject).origin, { eventId: 'teams.message.posted', addressedAgent: 'clerk' });
  });

  it('skips a follow-up with a foreign agent step, as a refused flow and not an incident', async () => {
    const h = harness({ targets: [reminder(reminderGraph({}, agentSteps('ledger-bot')))], addressedAgent: 'clerk' });
    const result = await h.router.onRunEnded(endedRun(teamsRun()));
    assert.equal(h.starts.length, 0);
    assert.deepEqual(result.skipped, [{ workflowSlug: 'payment-reminder', reason: 'channel_origin' }]);
    assert.equal(h.incidents.length, 0);
  });

  it('does not start a follow-up with agent steps when the addressed agent is unresolved', async () => {
    const withAgents = harness({ targets: [reminder(reminderGraph({}, agentSteps('clerk')))] });
    await withAgents.router.onRunEnded(endedRun(teamsRun()));
    assert.equal(withAgents.starts.length, 0);
    // Without agent steps it starts, and carries the unresolved origin on.
    const plain = harness({ targets: [reminder()] });
    await plain.router.onRunEnded(endedRun(teamsRun()));
    assert.deepEqual((plain.starts[0]!.triggerSource as JsonObject).origin, { eventId: 'teams.message.posted', addressedAgent: null });
  });

  it('copies the origin of a follow-up unchanged down the chain', async () => {
    const h = harness({ targets: [reminder(reminderGraph({}, agentSteps('clerk')))], addressedAgent: 'someone-else' });
    await h.router.onRunEnded(endedRun({
      triggerKind: 'workflow',
      triggerSource: {
        sourceRunId: 'run-0', sourceWorkflowId: 'wf-zero', sourceWorkflowSlug: 'zero', outcome: 'completed',
        triggerId: 't', depth: 1, chain: ['wf-zero'], origin: { eventId: 'teams.message.posted', addressedAgent: 'clerk' },
      },
    }));
    assert.deepEqual((h.starts[0]!.triggerSource as JsonObject).origin, { eventId: 'teams.message.posted', addressedAgent: 'clerk' });
  });

  it('leaves a cron-started chain unbound', async () => {
    const h = harness({ targets: [reminder(reminderGraph({}, agentSteps('ledger-bot')))], addressedAgent: 'clerk' });
    await h.router.onRunEnded(endedRun());
    assert.equal(h.starts.length, 1);
    assert.equal((h.starts[0]!.triggerSource as JsonObject).origin, null);
  });
});

describe('workflow trigger — several triggers on one target and republished sources', () => {
  const twoTriggers = (filterFailed?: Trigger['filter']): WorkflowGraph => ({
    ...reminderGraph(),
    triggers: [
      { id: 'on-done', kind: 'workflow', sourceWorkflows: ['invoice-intake'], pass: { kind: 'sourceRunId' } },
      { id: 'on-error', kind: 'workflow', sourceWorkflows: ['invoice-intake'], outcomes: ['failed'], ...(filterFailed ? { filter: filterFailed } : {}) },
    ],
  });

  it('fires the second trigger when only it follows the outcome', async () => {
    const h = harness({ targets: [reminder(twoTriggers())] });
    const result = await h.router.onRunEnded(endedRun({ status: 'failed', errorCode: 'effect_threw' }));
    assert.equal(result.started.length, 1);
    assert.equal((h.starts[0]!.triggerSource as JsonObject).triggerId, 'on-error');
  });

  it('skips a trigger whose filter is false and fires the next matching one', async () => {
    const graph: WorkflowGraph = {
      ...reminderGraph(),
      triggers: [
        { id: 'big', kind: 'workflow', sourceWorkflows: ['invoice-intake'], filter: { op: 'gt', path: 'ctx.steps.read.data.openCount', value: 99 } },
        { id: 'any', kind: 'workflow', sourceWorkflows: ['invoice-intake'] },
      ],
    };
    const h = harness({ targets: [reminder(graph)] });
    await h.router.onRunEnded(endedRun());
    assert.equal((h.starts[0]!.triggerSource as JsonObject).triggerId, 'any');
  });

  it('starts one follow-up when two triggers of the target match', async () => {
    const graph: WorkflowGraph = {
      ...reminderGraph(),
      triggers: [
        { id: 'first', kind: 'workflow', sourceWorkflows: ['invoice-intake'] },
        { id: 'second', kind: 'workflow', sourceWorkflows: ['invoice-intake'], outcomes: ['completed', 'failed'] },
      ],
    };
    const h = harness({ targets: [reminder(graph)] });
    const result = await h.router.onRunEnded(endedRun());
    assert.equal(h.starts.length, 1);
    assert.equal(result.started.length, 1);
    assert.equal((h.starts[0]!.triggerSource as JsonObject).triggerId, 'first');
  });

  it('checks pass paths against the version the source ran on, not the active one', async () => {
    // v-old ran `draft` as an agent step; the active version made it an action.
    const old: ConductorVersion = { id: 'v-old', workflowId: INTAKE_ID, version: 0, graph: intakeGraph };
    const active = { ...intakeGraph, steps: [intakeGraph.steps[0]!, { id: 'draft', kind: 'action' as const, actionId: 'drafts.write' }] };
    const h = harness({
      targets: [reminder(reminderGraph({ pass: { answer: 'steps.draft.text', batchId: 'steps.read.data.batchId' } }))],
      intakeVersions: [old, { id: `v-${INTAKE_ID}`, workflowId: INTAKE_ID, version: 2, graph: active }],
    });
    await h.router.onRunEnded(endedRun({ workflowVersionId: 'v-old' }));
    assert.deepEqual(h.starts[0]!.payload.input, { batchId: 'B-2291' });

    const current = harness({
      targets: [reminder(reminderGraph({ pass: { answer: 'steps.draft.text' } }))],
      intakeVersions: [{ id: `v-${INTAKE_ID}`, workflowId: INTAKE_ID, version: 2, graph: active }],
    });
    await current.router.onRunEnded(endedRun());
    assert.deepEqual(current.starts[0]!.payload.input, { answer: 'Agent answer' });
  });

  it('leaves out a pass key that is no plain name, defensively at run time', async () => {
    const h = harness({ targets: [reminder(reminderGraph({ pass: { 'a.b': 'batchId', __proto__x: 'batchId', ok_1: 'batchId' } }))] });
    await h.router.onRunEnded(endedRun());
    assert.deepEqual(h.starts[0]!.payload.input, { __proto__x: 'B-2291', ok_1: 'B-2291' });
    assert.ok(h.logs.some((l) => l.includes("'a.b'") && l.includes('invalid_key')));
  });
});

/** In-memory evaluation marks with the semantics of `PgWorkflowTriggerEvaluationMarks`. */
function fakeMarks(): WorkflowTriggerEvaluationMarks & { claimedAt: Map<string, number>; evaluated: Set<string>; owed: string[] } {
  const claimedAt = new Map<string, number>();
  const evaluated = new Set<string>();
  const owed: string[] = [];
  return {
    claimedAt, evaluated, owed,
    async claim(runId, staleMs) {
      if (evaluated.has(runId)) return false;
      const at = claimedAt.get(runId);
      if (at !== undefined && at >= Date.now() - staleMs) return false;
      claimedAt.set(runId, Date.now());
      return true;
    },
    async markEvaluated(runId) {
      evaluated.add(runId);
    },
    async listOwed() {
      return owed.filter((id) => !evaluated.has(id));
    },
  };
}

describe('workflow trigger — exactly once (#2669)', () => {
  it('evaluates a doubly notified ending once and marks it done', async () => {
    const marks = fakeMarks();
    const h = harness({ targets: [reminder()], marks });
    const run = endedRun();
    const [a, b] = await Promise.all([h.router.onRunEnded(run), h.router.onRunEnded(run)]);
    assert.equal(h.starts.length, 1);
    // The second call never got the claim: nothing skipped, nothing logged as a duplicate.
    assert.deepEqual([...a.skipped, ...b.skipped], []);
    assert.ok(marks.evaluated.has('run-1'));
  });

  it('marks a run done that starts nothing, so the pass does not pick it up again', async () => {
    const marks = fakeMarks();
    const h = harness({ targets: [], marks });
    await h.router.onRunEnded(endedRun());
    assert.ok(marks.evaluated.has('run-1'));
  });

  it('neither claims nor marks a cancelled run', async () => {
    const marks = fakeMarks();
    const h = harness({ targets: [reminder()], marks });
    await h.router.onRunEnded(endedRun({ status: 'cancelled' }));
    assert.equal(marks.claimedAt.size + marks.evaluated.size, 0);
  });

  it('leaves the claim to go stale when a target fails, and the pass starts only what is missing', async () => {
    const marks = fakeMarks();
    const run = endedRun();
    let failing: string | undefined = 'payment-reminder';
    const second = { workflow: workflow('wf-archive', 'invoice-archive'), graph: reminderGraph() };
    const h = harness({
      targets: [reminder(), second],
      marks,
      loadRun: async (id) => (id === run.id ? run : null),
      failStartOf: () => failing,
    });
    await h.router.onRunEnded(run);
    assert.deepEqual(h.starts.map((st) => st.slug), ['invoice-archive']);
    assert.ok(!marks.evaluated.has(run.id), 'a failed target keeps the evaluation owed');

    // The claim went stale; the pass evaluates again.
    marks.claimedAt.set(run.id, 0);
    marks.owed.push(run.id);
    failing = undefined;
    assert.equal(await h.router.reconcile(), 1);
    assert.deepEqual(h.starts.map((st) => st.slug).sort(), ['invoice-archive', 'payment-reminder']);
    assert.ok(marks.evaluated.has(run.id));
  });

  it('catches up an ending the hook never evaluated (process kill)', async () => {
    const marks = fakeMarks();
    const run = endedRun();
    const h = harness({ targets: [reminder()], marks, loadRun: async () => run });
    marks.owed.push(run.id);
    assert.equal(await h.router.reconcile(), 1);
    assert.equal(h.starts.length, 1);
    assert.equal(await h.router.reconcile(), 0, 'a done run is not owed any more');
    assert.equal(h.starts.length, 1);
  });

  it('reconciles nothing without marks', async () => {
    const h = harness({ targets: [reminder()], loadRun: async () => endedRun() });
    assert.equal(await h.router.reconcile(), 0);
  });

  it('treats the unique key of migration 0020 as an existing follow-up', async () => {
    const h = harness({ targets: [reminder()], uniqueViolationOf: 'payment-reminder' });
    const result = await h.router.onRunEnded(endedRun());
    assert.deepEqual(result.skipped, [{ workflowSlug: 'payment-reminder', reason: 'already_started' }]);
    assert.equal(h.incidents.length, 0);
  });
});

describe('workflow trigger — the follow-up and the run label set (ADR 0438 §4)', () => {
  const SOURCE_LABELS = {
    labels: [
      { kind: 'context' as const, key: 'teams:conv-1', readers: { kind: 'set' as const, ids: ['11111111-1111-4111-8111-111111111111'] } },
      { kind: 'source' as const, system: 'odoo', restricted: false },
    ],
  };
  const labelsOf = (start: Harness['starts'][number]) => (start as unknown as { discretionLabels?: unknown }).discretionLabels;

  it('inherits the whole set when at least one pass value resolved', async () => {
    const h = harness({ targets: [reminder(reminderGraph({ pass: { batchId: 'steps.read.data.batchId', missing: 'steps.read.data.nothing' } }))] });
    await h.router.onRunEnded(endedRun({ discretionLabels: SOURCE_LABELS }));
    assert.deepEqual(h.starts[0]!.payload.input, { batchId: 'B-2291' });
    assert.deepEqual(labelsOf(h.starts[0]!), SOURCE_LABELS);
  });

  it('starts empty without pass, or when no pass value resolved: sourceRun is system data', async () => {
    const none = harness({ targets: [reminder()] });
    await none.router.onRunEnded(endedRun({ discretionLabels: SOURCE_LABELS }));
    assert.deepEqual(labelsOf(none.starts[0]!), { labels: [] });

    const unresolved = harness({ targets: [reminder(reminderGraph({ pass: { missing: 'steps.read.data.nothing', rows: 'steps.read.data.rows' } }))] });
    await unresolved.router.onRunEnded(endedRun({ discretionLabels: SOURCE_LABELS }));
    assert.deepEqual(unresolved.starts[0]!.payload.input, {});
    assert.deepEqual(labelsOf(unresolved.starts[0]!), { labels: [] });
  });

  it("a labelled source run may pass an agent step's result; the transcript stays refused", async () => {
    const h = harness({ targets: [reminder(reminderGraph({ pass: { answer: 'steps.draft.text', said: 'transcriptText' } }))] });
    const run = endedRun({ discretionLabels: SOURCE_LABELS });
    run.context = { ...run.context, transcriptText: 'Pia: hallo' };
    await h.router.onRunEnded(run);
    assert.deepEqual(h.starts[0]!.payload.input, { answer: 'Agent answer' });
    assert.deepEqual(labelsOf(h.starts[0]!), SOURCE_LABELS);
    assert.ok(h.logs.some((l) => l.includes("'said'") && l.includes('transcript')));
  });

  it('a legacy source run (no label record) keeps the agent_output refusal and hands on nothing', async () => {
    const h = harness({ targets: [reminder(reminderGraph({ pass: { answer: 'steps.draft.text', batchId: 'steps.read.data.batchId' } }))] });
    await h.router.onRunEnded(endedRun({ discretionLabels: null }));
    assert.deepEqual(h.starts[0]!.payload.input, { batchId: 'B-2291' });
    assert.deepEqual(labelsOf(h.starts[0]!), { labels: [] });
    assert.ok(h.logs.some((l) => l.includes("'answer'") && l.includes('agent_output')));
  });
});
