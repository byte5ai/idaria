/**
 * #759 — administrator run cancellation + strict approval semantics + validator
 * warnings + group-member audit. Executor tests use the same minimal-fake
 * harness as `conductorQuorumAndTimeout.test.ts`; route tests bind an
 * express app on 127.0.0.1 like `conductorTemplateRoutes.test.ts`.
 */

import { describe, it, after } from 'node:test';
import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import express from 'express';

import { validate } from '@idaria/conductor-core';
import type { WorkflowGraph } from '@idaria/conductor-core';
import {
  AwaitNotPendingError,
  AwaitRunNotParkedError,
  ConductorRunExecutor,
  RunAlreadyEndedError,
  WorkflowNotFoundError,
} from '../src/conductor/runExecutor.js';
import type { ConductorAwait } from '../src/conductor/awaitStore.js';
import { ConductorAwaitWorker } from '../src/conductor/awaitWorker.js';
import { createConductorRouter } from '../src/conductor/routes.js';
import { signIn } from './_helpers/requestIdentity.js';
import { inMemoryTransaction } from './_helpers/inMemoryTransaction.js';

// ── executor harness ────────────────────────────────────────────────────────

interface RecordedStep {
  stepId: string;
  actor: unknown;
  status: string;
  context: Record<string, unknown>;
  /** #1698 — the transition the engine actually took; the seam the rejection bug lived in. */
  transition?: string | null;
}

function humanGraph(strictApproval: boolean): WorkflowGraph {
  return {
    entryStepId: 'h1',
    steps: [
      {
        id: 'h1',
        kind: 'human',
        human: {
          principal: { kind: 'group', ref: 'approvers' },
          channel: 'teams',
          message: 'ok?',
          ...(strictApproval ? { strictApproval: true } : {}),
        },
      },
    ],
    transitions: [],
  } as unknown as WorkflowGraph;
}

function makeHarness(opts: {
  graph: WorkflowGraph;
  run: Record<string, unknown>;
  members?: string[];
  quorum?: 'any' | 'all';
  responses?: Array<{ responderId: string; response: unknown }>;
  cancelRequested?: boolean;
  requestCancelResult?: Record<string, unknown> | null;
  /** #1698 — let effects RUN (recording the step ids) instead of throwing, so a test can
   *  assert that the gated action did or did not execute. */
  recordEffects?: boolean;
  /** ADR 0482 — run cancel / answer as one step over an in-memory transaction. */
  transaction?: boolean;
  /** Make the step record (the last write of the step) fail. */
  recordThrows?: boolean;
}) {
  const recorded: RecordedStep[] = [];
  const effectCalls: string[] = [];
  const cancelledAwaitRuns: string[] = [];
  const ended: string[] = [];
  const recordedResponses: string[] = [];
  const locks: string[] = [];
  const awaitRow = {
    id: 'aw1', runId: 'run1', stepId: 'h1', principalKind: 'group', principalRef: 'approvers',
    channelType: 'teams', message: 'ok?', quorum: opts.quorum ?? 'any', reminderIntervalMs: null,
    deadlineAt: null, fallbackTransitionId: null, status: 'waiting', createdAt: new Date(0),
  };
  const awaitStore = {
    async get() { return awaitRow; },
    async lockWaiting() { locks.push('await'); return awaitRow.status === 'waiting'; },
    async recordResponse(_awaitId: string, responderId: string) { recordedResponses.push(responderId); },
    async listResponses() { return opts.responses ?? []; },
    async close() { awaitRow.status = 'resolved'; return true; },
    async cancelForRun(runId: string) { cancelledAwaitRuns.push(runId); return 1; },
  };
  const runStore = {
    async get() { return opts.run; },
    async lockForStep() { locks.push('run'); },
    async tryLockForStep() { locks.push('run'); return true; },
    async acquireLease() {},
    async stepsForRun() { return []; },
    async isCancelRequested() { return opts.cancelRequested ?? false; },
    async listWaitingWithCancelRequested() {
      const run = opts.run as { id: string; status: string; cancelRequestedAt: Date | null };
      return run.status === 'waiting' && run.cancelRequestedAt ? [run.id] : [];
    },
    async requestCancel(_runId: string, requestedBy: string) {
      if ('requestCancelResult' in opts) return opts.requestCancelResult;
      // Model the real store: the flag columns are written on the run row.
      (opts.run as { cancelRequestedBy?: string; cancelRequestedAt?: Date }).cancelRequestedBy = requestedBy;
      (opts.run as { cancelRequestedBy?: string; cancelRequestedAt?: Date }).cancelRequestedAt = new Date();
      return opts.run;
    },
    async recordStepAndAdvance(input: RecordedStep & { runId: string; transitionTaken?: string | null }) {
      if (opts.recordThrows) throw new Error('step record failed');
      // As the real store: a terminal step ends the run.
      if (input.status === 'cancelled') (opts.run as { status: string }).status = 'cancelled';
      recorded.push({
        stepId: input.stepId,
        actor: input.actor,
        status: input.status,
        context: input.context,
        transition: input.transitionTaken ?? null,
      });
    },
  };
  const workflowStore = {
    async getVersion() { return { id: 'v1', workflowId: 'w1', version: 1, graph: opts.graph }; },
  };
  const executor = new ConductorRunExecutor({
    ...(opts.transaction
      ? {
          transaction: inMemoryTransaction(() => {
            const lengths = [recorded.length, cancelledAwaitRuns.length, recordedResponses.length] as const;
            const runCopy = opts.run ? { ...opts.run } : null;
            const awaitStatus = awaitRow.status;
            return () => {
              recorded.length = lengths[0];
              cancelledAwaitRuns.length = lengths[1];
              recordedResponses.length = lengths[2];
              if (runCopy) Object.assign(opts.run, runCopy);
              awaitRow.status = awaitStatus;
            };
          }),
        }
      : {}),
    workflowStore: workflowStore as never,
    runStore: runStore as never,
    awaitStore: awaitStore as never,
    effects: {
      async runAgentStep(step: { id: string }) {
        if (!opts.recordEffects) throw new Error('effects must not run in these tests');
        effectCalls.push(step.id);
        return { result: { ran: true }, actor: { kind: 'agent' } };
      },
      async runActionStep(step: { id: string }) {
        if (!opts.recordEffects) throw new Error('effects must not run in these tests');
        effectCalls.push(step.id);
        return { result: { ran: true }, actor: { kind: 'action' } };
      },
    } as never,
    resolveGroupMembers: async () => ({
      members: opts.members ?? ['alice'],
      partial: false,
      bySource: [],
    }),
    notifyRunEnded: (run) => { ended.push(String((run as { status: string }).status)); },
  });
  return { executor, recorded, cancelledAwaitRuns, ended, effectCalls, recordedResponses, awaitRow, locks };
}

const WAITING_RUN = {
  id: 'run1', workflowVersionId: 'v1', status: 'waiting', currentStepId: 'h1', context: {},
  triggerKind: 'manual', triggerSource: null, startedAt: new Date(0), endedAt: null,
  cancelRequestedBy: null, cancelRequestedAt: null,
};

describe('#759 ConductorRunExecutor.cancelRun', () => {
  it("finalizes a 'waiting' run immediately: awaits close as cancelled, synthetic step records the actor", async () => {
    // get() must return the terminal run after the cancel writes — model with a mutable status.
    const run = { ...WAITING_RUN };
    const h = makeHarness({ graph: humanGraph(false), run });
    const origRecord = h.recorded;
    // After recordStepAndAdvance sets 'cancelled', the store's get() should reflect it:
    const p = h.executor.cancelRun('run1', 'marcel');
    await p;
    assert.deepEqual(h.cancelledAwaitRuns, ['run1']);
    assert.equal(origRecord.length, 1);
    assert.equal(origRecord[0]!.status, 'cancelled');
    assert.equal(origRecord[0]!.stepId, 'h1');
    assert.deepEqual(origRecord[0]!.actor, { kind: 'admin_cancel', requestedBy: 'marcel' });
  });

  it("only flags a 'running' run — no await close, no synthetic step; the driver honours it later", async () => {
    const run = { ...WAITING_RUN, status: 'running' };
    const h = makeHarness({ graph: humanGraph(false), run });
    const out = await h.executor.cancelRun('run1', 'marcel');
    assert.equal((out as { status: string }).status, 'running');
    assert.equal(h.cancelledAwaitRuns.length, 0);
    assert.equal(h.recorded.length, 0);
  });

  it('throws RunAlreadyEndedError for a terminal run (409 surface)', async () => {
    const run = { ...WAITING_RUN, status: 'completed' };
    const h = makeHarness({ graph: humanGraph(false), run, requestCancelResult: null });
    await assert.rejects(h.executor.cancelRun('run1', 'marcel'), RunAlreadyEndedError);
  });

  it('throws WorkflowNotFoundError for an unknown run', async () => {
    const h = makeHarness({
      graph: humanGraph(false),
      run: null as unknown as Record<string, unknown>,
      requestCancelResult: null,
    });
    await assert.rejects(h.executor.cancelRun('missing', 'marcel'), WorkflowNotFoundError);
  });

  it('a resumed drive honours a pending cancel at the step boundary — the effect never runs', async () => {
    const run = { ...WAITING_RUN, status: 'running', currentStepId: 'a1' };
    const graph = {
      entryStepId: 'a1',
      steps: [{ id: 'a1', kind: 'agent', agentId: 'fallback' }],
      transitions: [],
    } as unknown as WorkflowGraph;
    const h = makeHarness({ graph, run, cancelRequested: true });
    await h.executor.resumeRun('run1', 'lease-1');
    // The cancelled step record was written INSTEAD of running the effect
    // (the fake effects throw if invoked — reaching here proves they didn't).
    assert.equal(h.recorded.length, 1);
    assert.equal(h.recorded[0]!.status, 'cancelled');
    assert.deepEqual(h.recorded[0]!.actor, { kind: 'admin_cancel' });
  });
});

describe('ADR 0482 — cancel and answer are one step', () => {
  it("a failed step record rolls back a waiting run's cancel and fires no run-ended", async () => {
    const run = { ...WAITING_RUN };
    const h = makeHarness({ graph: humanGraph(false), run, transaction: true, recordThrows: true });
    await assert.rejects(h.executor.cancelRun('run1', 'marcel'), /step record failed/);
    assert.deepEqual(h.cancelledAwaitRuns, []);
    assert.equal(run.cancelRequestedBy, null);
    assert.deepEqual(h.ended, []);
  });

  it('a committed cancel fires run-ended after the step', async () => {
    const run = { ...WAITING_RUN };
    const h = makeHarness({ graph: humanGraph(false), run, transaction: true });
    const cancelled = await h.executor.cancelRun('run1', 'marcel');
    assert.deepEqual(h.cancelledAwaitRuns, ['run1']);
    assert.equal(h.recorded.length, 1);
    assert.equal(run.cancelRequestedBy, 'marcel');
    assert.equal(cancelled.status, 'cancelled');
    assert.deepEqual(h.ended, ['cancelled']);
  });

  it('an answer locks the run before its await, the order a cancel takes them in', async () => {
    const h = makeHarness({ graph: humanGraph(false), run: { ...WAITING_RUN }, members: ['alice'], transaction: true });
    await h.executor.resolveAwait('aw1', 'alice', { approved: true });
    assert.deepEqual(h.locks, ['run', 'await']);
  });

  it('a failed step record rolls back the answer: no response, await still waiting, run not driven', async () => {
    const graph = {
      entryStepId: 'h1',
      steps: [
        { id: 'h1', kind: 'human', human: { principal: { kind: 'group', ref: 'approvers' }, channel: 'teams', message: 'ok?' } },
        { id: 'a1', kind: 'agent', agentId: 'fallback' },
      ],
      transitions: [{ id: 't1', from: 'h1', to: 'a1' }],
    } as unknown as WorkflowGraph;
    const h = makeHarness({ graph, run: { ...WAITING_RUN }, members: ['alice'], transaction: true, recordThrows: true, recordEffects: true });
    await assert.rejects(h.executor.resolveAwait('aw1', 'alice', { approved: true }), /step record failed/);
    assert.deepEqual(h.recordedResponses, []);
    assert.equal(h.awaitRow.status, 'waiting');
    assert.deepEqual(h.effectCalls, []);
  });

  it('an answer to an await another answer already closed is refused inside the step', async () => {
    const h = makeHarness({ graph: humanGraph(false), run: { ...WAITING_RUN }, members: ['alice'], transaction: true });
    // The pre-check read 'waiting'; by the time the step holds the row lock it is not.
    const original = h.awaitRow.status;
    h.executor['awaitStore'].get = async () => ({ ...h.awaitRow, status: original }) as ConductorAwait;
    h.awaitRow.status = 'resolved';
    await assert.rejects(h.executor.resolveAwait('aw1', 'alice', {}), /not pending/);
    assert.deepEqual(h.recordedResponses, []);
  });
});

describe('a cancel flag left on a parked run is completed by the recovery', () => {
  const flagged = () => ({ ...WAITING_RUN, cancelRequestedBy: 'marcel', cancelRequestedAt: new Date(0) });

  it('finalizes the run once: awaits closed, one cancellation step, run-ended', async () => {
    const run = flagged();
    const h = makeHarness({ graph: humanGraph(false), run, transaction: true });
    await h.executor.recoverPendingCancels();
    await h.executor.recoverPendingCancels();
    assert.deepEqual(h.cancelledAwaitRuns, ['run1']);
    assert.deepEqual(h.recorded.map((s) => [s.status, s.actor]), [['cancelled', { kind: 'admin_cancel', requestedBy: 'marcel' }]]);
    assert.deepEqual(h.locks, ['run'], 'the run row is locked before its status is read');
    assert.deepEqual(h.ended, ['cancelled']);
  });

  it('writes nothing for a run the driver finalized between the listing and the lock', async () => {
    const run = flagged();
    const h = makeHarness({ graph: humanGraph(false), run, transaction: true });
    h.executor['runStore'].tryLockForStep = async () => { run.status = 'cancelled'; return true; };
    await h.executor.recoverPendingCancels();
    assert.deepEqual(h.recorded, []);
    assert.deepEqual(h.cancelledAwaitRuns, []);
    assert.deepEqual(h.ended, []);
  });

  it('a failed step record leaves the run waiting for the next tick', async () => {
    const run = flagged();
    const h = makeHarness({ graph: humanGraph(false), run, transaction: true, recordThrows: true });
    await h.executor.recoverPendingCancels();
    assert.equal(run.status, 'waiting');
    assert.deepEqual(h.cancelledAwaitRuns, []);
    assert.deepEqual(h.ended, []);
  });

  it('skips a run whose row another step holds and finalizes it on a later pass', async () => {
    const run = flagged();
    const h = makeHarness({ graph: humanGraph(false), run, transaction: true });
    let held = true;
    h.executor['runStore'].tryLockForStep = async () => !held;
    h.executor['runStore'].lockForStep = async () => { throw new Error('the recovery must not wait for the run row'); };
    await h.executor.recoverPendingCancels();
    assert.equal(run.status, 'waiting');
    assert.deepEqual(h.recorded, []);
    assert.deepEqual(h.cancelledAwaitRuns, []);
    held = false;
    await h.executor.recoverPendingCancels();
    assert.equal(run.status, 'cancelled');
    assert.deepEqual(h.ended, ['cancelled']);
  });

  it('an answer to a flagged parked run ends it as cancelled instead of recording the answer', async () => {
    const run = flagged();
    const h = makeHarness({ graph: humanGraph(false), run, members: ['alice'], transaction: true });
    await assert.rejects(
      h.executor.resolveAwait('aw1', 'alice', { approved: true }),
      (err: unknown) => err instanceof AwaitNotPendingError && /cancelled/.test(err.message),
    );
    assert.deepEqual(h.recordedResponses, []);
    assert.deepEqual(h.cancelledAwaitRuns, ['run1']);
    assert.deepEqual(h.recorded.map((s) => [s.status, s.actor]), [['cancelled', { kind: 'admin_cancel', requestedBy: 'marcel' }]]);
    assert.deepEqual(h.ended, ['cancelled']);
  });

  it('a deadline on a flagged parked run ends it as cancelled instead of timing the await out', async () => {
    const run = flagged();
    const h = makeHarness({ graph: humanGraph(false), run, transaction: true });
    await h.executor.expireAwait('aw1');
    assert.equal(h.awaitRow.status, 'waiting', 'the await is closed by the cancel, not as timed out');
    assert.deepEqual(h.cancelledAwaitRuns, ['run1']);
    assert.deepEqual(h.recorded.map((s) => [s.status, s.actor]), [['cancelled', { kind: 'admin_cancel', requestedBy: 'marcel' }]]);
    assert.deepEqual(h.ended, ['cancelled']);
  });

  it('the await worker runs the recovery on every tick', async () => {
    let recoveries = 0;
    const worker = new ConductorAwaitWorker({
      awaitStore: { listDue: async () => [] } as never,
      executor: { recoverPendingCancels: async () => { recoveries += 1; } } as never,
    });
    await worker.tick();
    await worker.tick();
    assert.equal(recoveries, 2);
  });
});

describe('an answer reads the run under its lock', () => {
  it('is refused as not ready while the driver has not parked the run: nothing recorded, await open', async () => {
    const run = { ...WAITING_RUN, status: 'running' };
    const h = makeHarness({ graph: humanGraph(false), run, members: ['alice'], transaction: true });
    let leases = 0;
    h.executor['runStore'].acquireLease = async () => { leases += 1; };
    await assert.rejects(h.executor.resolveAwait('aw1', 'alice', { approved: true }), AwaitRunNotParkedError);
    assert.deepEqual(h.recordedResponses, []);
    assert.equal(h.awaitRow.status, 'waiting');
    assert.deepEqual(h.recorded, []);
    assert.equal(leases, 0, "the driver's lease is left alone, so its park still goes through");
  });

  it('is refused as not ready while the run is parked on another step', async () => {
    const h = makeHarness({ graph: humanGraph(false), run: { ...WAITING_RUN, currentStepId: 'h0' }, members: ['alice'], transaction: true });
    await assert.rejects(h.executor.resolveAwait('aw1', 'alice', { approved: true }), AwaitRunNotParkedError);
    assert.deepEqual(h.recorded, []);
  });

  it('checkpoints the context the run was parked with, not the one read before the lock', async () => {
    const run: typeof WAITING_RUN & { context: Record<string, unknown> } = { ...WAITING_RUN, status: 'running', context: {} };
    const h = makeHarness({ graph: humanGraph(false), run, members: ['alice'], transaction: true });
    // Each read is its own copy of the row, as from the database.
    h.executor['runStore'].get = (async () => ({ ...run })) as never;
    // The driver parks while the answer waits for the run lock.
    h.executor['runStore'].lockForStep = async () => {
      run.status = 'waiting';
      run.context = { stepAttempts: { h1: 1 } };
    };
    await h.executor.resolveAwait('aw1', 'alice', { approved: true });
    assert.equal(h.recorded.length, 1);
    assert.deepEqual(h.recorded[0]!.context, { stepAttempts: { h1: 1 }, steps: { h1: { approved: true } } });
  });
});

describe('a deadline expiry reads the run under its lock', () => {
  it('leaves the await open while the driver has not parked the run', async () => {
    const run = { ...WAITING_RUN, status: 'running' };
    const h = makeHarness({ graph: humanGraph(false), run, transaction: true });
    await h.executor.expireAwait('aw1');
    assert.equal(h.awaitRow.status, 'waiting');
    assert.deepEqual(h.recorded, []);
    assert.deepEqual(h.ended, []);
  });

  it('checkpoints the context the run was parked with, not the one read before the lock', async () => {
    const run: typeof WAITING_RUN & { context: Record<string, unknown> } = { ...WAITING_RUN, status: 'running', context: {} };
    const h = makeHarness({ graph: humanGraph(false), run, transaction: true });
    // The driver parks while the expiry waits for the run lock.
    h.executor['runStore'].lockForStep = async () => {
      run.status = 'waiting';
      run.context = { stepAttempts: { h1: 1 } };
    };
    await h.executor.expireAwait('aw1');
    assert.equal(h.recorded.length, 1);
    assert.deepEqual(h.recorded[0]!.context, { stepAttempts: { h1: 1 } });
  });
});

describe('#759 strictApproval semantics', () => {
  it("quorum 'any' + strict: a garbage response is normalized to approved:false", async () => {
    const h = makeHarness({ graph: humanGraph(true), run: { ...WAITING_RUN }, members: ['alice'] });
    await h.executor.resolveAwait('aw1', 'alice', {});
    assert.equal(h.recorded.length, 1);
    const stepResult = (h.recorded[0]!.context as { steps: Record<string, { approved?: boolean }> }).steps.h1;
    assert.equal(stepResult!.approved, false);
  });

  it("quorum 'any' + strict: an explicit approve stays approved:true", async () => {
    const h = makeHarness({ graph: humanGraph(true), run: { ...WAITING_RUN }, members: ['alice'] });
    await h.executor.resolveAwait('aw1', 'alice', { approved: true });
    const stepResult = (h.recorded[0]!.context as { steps: Record<string, { approved?: boolean }> }).steps.h1;
    assert.equal(stepResult!.approved, true);
  });

  it("quorum 'any' + strict: a non-object response is rejected AND preserved under raw", async () => {
    const h = makeHarness({ graph: humanGraph(true), run: { ...WAITING_RUN }, members: ['alice'] });
    await h.executor.resolveAwait('aw1', 'alice', 'yes please');
    const stepResult = (
      h.recorded[0]!.context as { steps: Record<string, { approved?: boolean; raw?: unknown }> }
    ).steps.h1;
    // A string is not an explicit {approved:true} → rejection under strict —
    // but the payload the decision was made on must survive in the record.
    assert.equal(stepResult!.approved, false);
    assert.equal(stepResult!.raw, 'yes please');
  });

  it("quorum 'any' WITHOUT strict: legacy fail-open — a garbage response passes through unnormalized", async () => {
    const h = makeHarness({ graph: humanGraph(false), run: { ...WAITING_RUN }, members: ['alice'] });
    await h.executor.resolveAwait('aw1', 'alice', {});
    const stepResult = (h.recorded[0]!.context as { steps: Record<string, { approved?: boolean }> }).steps.h1;
    // byte-identical legacy behaviour: no approved field is injected
    assert.equal(stepResult!.approved, undefined);
  });

  it("quorum 'all' + strict: garbage responses aggregate to approved:false", async () => {
    const h = makeHarness({
      graph: humanGraph(true),
      run: { ...WAITING_RUN },
      members: ['alice', 'bob'],
      quorum: 'all',
      responses: [
        { responderId: 'alice', response: {} },
        { responderId: 'bob', response: {} },
      ],
    });
    await h.executor.resolveAwait('aw1', 'bob', {});
    const stepResult = (h.recorded[0]!.context as { steps: Record<string, { approved?: boolean }> }).steps.h1;
    assert.equal(stepResult!.approved, false);
  });

  it("quorum 'all' WITHOUT strict: the same garbage aggregates to approved:true (documented fail-open)", async () => {
    const h = makeHarness({
      graph: humanGraph(false),
      run: { ...WAITING_RUN },
      members: ['alice', 'bob'],
      quorum: 'all',
      responses: [
        { responderId: 'alice', response: {} },
        { responderId: 'bob', response: {} },
      ],
    });
    await h.executor.resolveAwait('aw1', 'bob', {});
    const stepResult = (h.recorded[0]!.context as { steps: Record<string, { approved?: boolean }> }).steps.h1;
    assert.equal(stepResult!.approved, true);
  });
});

// #1698 — the counterpart to the #759 tests above: those assert the approval FLAG, these
// assert the PATH. The bug was that the two were never connected, so an explicit rejection
// took the unguarded edge and ran the action the approval was meant to gate.
describe('#1698 a rejection must not take an unguarded transition', () => {
  const gatedGraph = (strictApproval: boolean, guards: boolean): WorkflowGraph =>
    ({
      entryStepId: 'h1',
      steps: [
        {
          id: 'h1',
          kind: 'human',
          human: {
            principal: { kind: 'group', ref: 'approvers' },
            channel: 'teams',
            message: 'ok?',
            ...(strictApproval ? { strictApproval: true } : {}),
          },
        },
        { id: 'act', kind: 'action', actionId: 'webhook.post' },
        { id: 'denied', kind: 'action', actionId: 'act.denied' },
      ],
      transitions: guards
        ? [
            { id: 't2', source: 'h1', target: 'act', guard: { op: 'eq', path: 'stepResult.approved', value: true } },
            { id: 't3', source: 'h1', target: 'denied', guard: { op: 'eq', path: 'stepResult.approved', value: false } },
          ]
        : [{ id: 't2', source: 'h1', target: 'act' }],
    }) as unknown as WorkflowGraph;

  for (const strict of [true, false]) {
    it(`strictApproval: ${String(strict)} — {approved:false} neither takes t2 nor runs the action`, async () => {
      const h = makeHarness({
        graph: gatedGraph(strict, false),
        run: { ...WAITING_RUN },
        members: ['alice'],
        recordEffects: true,
      });
      await h.executor.resolveAwait('aw1', 'alice', { approved: false });
      assert.equal(h.recorded.length, 1);
      assert.equal(h.recorded[0]!.stepId, 'h1');
      assert.equal(h.recorded[0]!.transition, null);
      assert.equal(h.recorded[0]!.status, 'failed');
      assert.deepEqual(h.effectCalls, []);
    });
  }

  it('an approval still takes the unguarded transition and runs the action', async () => {
    const h = makeHarness({
      graph: gatedGraph(true, false),
      run: { ...WAITING_RUN },
      members: ['alice'],
      recordEffects: true,
    });
    await h.executor.resolveAwait('aw1', 'alice', { approved: true });
    assert.equal(h.recorded[0]!.transition, 't2');
    assert.deepEqual(h.effectCalls, ['act']);
  });

  it('a guarded rejection path is taken when the graph declares one', async () => {
    const h = makeHarness({
      graph: gatedGraph(true, true),
      run: { ...WAITING_RUN },
      members: ['alice'],
      recordEffects: true,
    });
    await h.executor.resolveAwait('aw1', 'alice', { approved: false });
    assert.equal(h.recorded[0]!.transition, 't3');
    assert.deepEqual(h.effectCalls, ['denied']);
  });

  it("quorum 'all': one rejection among the members strands the unguarded edge", async () => {
    const h = makeHarness({
      graph: gatedGraph(true, false),
      run: { ...WAITING_RUN },
      members: ['alice', 'bob'],
      quorum: 'all',
      responses: [
        { responderId: 'alice', response: { approved: true } },
        { responderId: 'bob', response: { approved: false } },
      ],
      recordEffects: true,
    });
    await h.executor.resolveAwait('aw1', 'bob', { approved: false });
    assert.equal(h.recorded[0]!.transition, null);
    assert.deepEqual(h.effectCalls, []);
  });

  it('a fail-open garbage response is NOT a rejection and keeps its path (no behaviour change)', async () => {
    const h = makeHarness({
      graph: gatedGraph(false, false),
      run: { ...WAITING_RUN },
      members: ['alice'],
      recordEffects: true,
    });
    await h.executor.resolveAwait('aw1', 'alice', {});
    assert.equal(h.recorded[0]!.transition, 't2');
    assert.deepEqual(h.effectCalls, ['act']);
  });
});

describe('#759 validator warnings', () => {
  const base = (human: Record<string, unknown>, fallbackTransitionId?: string): WorkflowGraph =>
    ({
      entryStepId: 'h1',
      steps: [
        { id: 'h1', kind: 'human', human, ...(fallbackTransitionId ? { fallbackTransitionId } : {}) },
        { id: 'act', kind: 'action', actionId: 'send_mail' },
      ],
      transitions: [
        { id: 't-ok', source: 'h1', target: 'act', guard: { op: 'eq', path: 'stepResult.approved', value: true } },
        { id: 't-fb', source: 'h1', target: 'act' },
      ],
    }) as unknown as WorkflowGraph;

  it('warns timeout_equals_approval when the fallback lands on the approval target', () => {
    const result = validate(
      base({ principal: { kind: 'group', ref: 'approvers' }, channel: 'teams', message: 'ok?', deadline: 'PT6H' }, 't-fb'),
    );
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    const codes = (result.warnings ?? []).map((w) => w.code);
    assert.ok(codes.includes('timeout_equals_approval'), codes.join(','));
  });

  it('warns approval_fail_open when a non-strict human step gates an action step', () => {
    const result = validate(
      base({ principal: { kind: 'group', ref: 'approvers' }, channel: 'teams', message: 'ok?', deadline: 'PT6H' }, 't-fb'),
    );
    const codes = (result.warnings ?? []).map((w) => w.code);
    assert.ok(codes.includes('approval_fail_open'), codes.join(','));
  });

  it('strictApproval silences approval_fail_open (and passes the shape gate)', () => {
    const result = validate(
      base(
        { principal: { kind: 'group', ref: 'approvers' }, channel: 'teams', message: 'ok?', deadline: 'PT6H', strictApproval: true },
        't-fb',
      ),
    );
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    const codes = (result.warnings ?? []).map((w) => w.code);
    assert.ok(!codes.includes('approval_fail_open'), codes.join(','));
  });

  // #1698 — the warning that fires on the shape the designer produces by default.
  it('warns rejection_unguarded_edge for an unguarded happy-path edge out of a human step', () => {
    const graph = {
      entryStepId: 'h1',
      steps: [
        { id: 'h1', kind: 'human', human: { principal: { kind: 'group', ref: 'approvers' }, channel: 'teams', message: 'ok?', strictApproval: true } },
        { id: 'act', kind: 'action', actionId: 'send_mail' },
      ],
      transitions: [{ id: 't2', source: 'h1', target: 'act' }],
    } as unknown as WorkflowGraph;
    const result = validate(graph);
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    const warning = (result.warnings ?? []).find((w) => w.code === 'rejection_unguarded_edge');
    assert.ok(warning, JSON.stringify(result.warnings));
    // strictApproval does not silence it — the flag never decided the path (#1698).
    assert.deepEqual(warning!.nodeIds, ['h1', 't2']);
  });

  it('warns rejection_unguarded_edge even when the unguarded edge targets a human step', () => {
    const graph = {
      entryStepId: 'h1',
      steps: [
        { id: 'h1', kind: 'human', human: { principal: { kind: 'group', ref: 'hr' }, channel: 'teams', message: 'done?' } },
        { id: 'h2', kind: 'human', human: { principal: { kind: 'group', ref: 'it' }, channel: 'teams', message: 'done?' } },
      ],
      transitions: [{ id: 't2', source: 'h1', target: 'h2' }],
    } as unknown as WorkflowGraph;
    const codes = (validate(graph).warnings ?? []).map((w) => w.code);
    assert.ok(codes.includes('rejection_unguarded_edge'), codes.join(','));
    // approval_fail_open stays action-only — the two warnings say different things.
    assert.ok(!codes.includes('approval_fail_open'), codes.join(','));
  });

  it('fully guarded outgoing transitions raise no rejection warning', () => {
    const graph = {
      entryStepId: 'h1',
      steps: [
        { id: 'h1', kind: 'human', human: { principal: { kind: 'group', ref: 'approvers' }, channel: 'teams', message: 'ok?', strictApproval: true } },
        { id: 'act', kind: 'action', actionId: 'send_mail' },
        { id: 'denied', kind: 'action', actionId: 'act.denied' },
      ],
      transitions: [
        { id: 't-ok', source: 'h1', target: 'act', guard: { op: 'eq', path: 'stepResult.approved', value: true } },
        { id: 't-no', source: 'h1', target: 'denied', guard: { op: 'eq', path: 'stepResult.approved', value: false } },
      ],
    } as unknown as WorkflowGraph;
    const codes = (validate(graph).warnings ?? []).map((w) => w.code);
    assert.ok(!codes.includes('rejection_unguarded_edge'), codes.join(','));
  });

  it('the declared deadline fallback alone does not raise it (a fallback is not a happy path)', () => {
    const result = validate(
      base(
        { principal: { kind: 'group', ref: 'approvers' }, channel: 'teams', message: 'ok?', deadline: 'PT6H', strictApproval: true },
        't-fb',
      ),
    );
    const codes = (result.warnings ?? []).map((w) => w.code);
    assert.ok(!codes.includes('rejection_unguarded_edge'), codes.join(','));
  });

  it('a clean graph carries no warnings key at all', () => {
    const graph = {
      entryStepId: 's1',
      steps: [{ id: 's1', kind: 'agent', agentId: 'fallback' }],
      transitions: [],
    } as unknown as WorkflowGraph;
    const result = validate(graph);
    assert.equal(result.ok, true);
    assert.equal(result.warnings, undefined);
  });
});

// ── route harness ───────────────────────────────────────────────────────────

describe('#759 routes: cancel endpoint + group-member audit', () => {
  const servers: Server[] = [];
  after(async () => {
    await Promise.all(servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
  });

  async function serve(overrides: {
    cancelRun?: (runId: string, requestedBy: string) => Promise<unknown>;
    resolveAwait?: () => Promise<unknown>;
    auditGroupChange?: (entry: unknown) => Promise<void>;
    auditGovernanceChange?: (entry: unknown) => Promise<void>;
  }): Promise<{ baseUrl: string; memberCalls: string[] }> {
    const memberCalls: string[] = [];
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      signIn(req, {
        sub: 'op-1',
        email: 'admin@example.test',
        idaria_user_id: 'kg-cluster-op-1',
        uid: '9b1c2d3e-4f50-4a61-8b72-0c9d1e2f3a4b',
      });
      next();
    });
    const deps = {
      // ADR 0482 — the member change and its audit row are one step; a throw undoes
      // the recorded member call, as a rollback would.
      transaction: inMemoryTransaction(() => {
        const length = memberCalls.length;
        return () => { memberCalls.length = length; };
      }),
      workflowStore: {} as never,
      runStore: {} as never,
      awaitStore: {} as never,
      groupStore: {
        async addMember(key: string, member: string) { memberCalls.push(`add:${key}:${member}`); },
        async createGroup(input: { key: string; label: string }) {
          memberCalls.push(`create:${input.key}`);
          return { key: input.key, label: input.label, description: null, scope: null };
        },
        async updateLabel(key: string, label: string) {
          memberCalls.push(`label:${key}`);
          const row = { key, label, description: null, scope: null };
          return { before: { ...row, label: 'old' }, after: row };
        },
        async deleteGroup(key: string) {
          memberCalls.push(`delete:${key}`);
          return { key, label: 'old', description: null, scope: null };
        },
        async removeMember() {},
        async resolve() { return ['op-1']; },
        async listGroups() { return []; },
      } as never,
      scheduleStore: {} as never,
      executor: {
        cancelRun: overrides.cancelRun ?? (async () => ({ id: 'run1', status: 'cancelled' })),
        ...(overrides.resolveAwait ? { resolveAwait: overrides.resolveAwait } : {}),
      } as never,
      eventRouter: {} as never,
      ...(overrides.auditGroupChange ? { auditGroupChange: overrides.auditGroupChange } : {}),
      ...(overrides.auditGovernanceChange ? { auditGovernanceChange: overrides.auditGovernanceChange } : {}),
    };
    app.use('/api/v1/admin/conductors', createConductorRouter(deps as never));
    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    servers.push(server);
    const port = (server.address() as AddressInfo).port;
    return { baseUrl: `http://127.0.0.1:${String(port)}/api/v1/admin/conductors`, memberCalls };
  }

  // Run ids here are uuid-shaped because `conductor_runs.id` is a uuid column
  // and the router refuses any other shape with a 400 (#1706).
  const RUN_UUID = '11111111-1111-4111-8111-111111111111';
  const ENDED_RUN_UUID = '22222222-2222-4222-8222-222222222222';
  const MISSING_RUN_UUID = '33333333-3333-4333-8333-333333333333';

  it('POST /:slug/runs/:runId/cancel returns the run and threads the session actor', async () => {
    const calls: Array<[string, string]> = [];
    const { baseUrl } = await serve({
      cancelRun: async (runId, requestedBy) => {
        calls.push([runId, requestedBy]);
        return { id: runId, status: 'cancelled' };
      },
    });
    const res = await fetch(`${baseUrl}/wf/runs/${RUN_UUID}/cancel`, { method: 'POST' });
    assert.equal(res.status, 200);
    assert.deepEqual(calls, [[RUN_UUID, 'op-1']]);
  });

  it('maps RunAlreadyEndedError to 409 and WorkflowNotFoundError to 404', async () => {
    const { baseUrl } = await serve({
      cancelRun: async (runId) => {
        if (runId === ENDED_RUN_UUID) throw new RunAlreadyEndedError('already completed');
        throw new WorkflowNotFoundError('nope');
      },
    });
    const ended = await fetch(`${baseUrl}/wf/runs/${ENDED_RUN_UUID}/cancel`, { method: 'POST' });
    assert.equal(ended.status, 409);
    assert.equal(((await ended.json()) as { code: string }).code, 'conductor.run_already_ended');
    const missing = await fetch(`${baseUrl}/wf/runs/${MISSING_RUN_UUID}/cancel`, { method: 'POST' });
    assert.equal(missing.status, 404);
  });

  it('an answer to an await whose run is not parked yet is a 409 the client can repeat', async () => {
    const { baseUrl } = await serve({
      resolveAwait: async () => { throw new AwaitRunNotParkedError(RUN_UUID); },
    });
    const res = await fetch(`${baseUrl}/awaits/${RUN_UUID}/respond`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ response: { approved: true } }),
    });
    assert.equal(res.status, 409);
    assert.equal(((await res.json()) as { code: string }).code, 'conductor.await_not_ready');
  });

  it('a group-member change lands in the audit sink with actor + resulting members', async () => {
    const audited: unknown[] = [];
    const { baseUrl, memberCalls } = await serve({
      auditGroupChange: async (entry) => { audited.push(entry); },
    });
    const res = await fetch(`${baseUrl}/groups/approvers/members`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ memberId: 'op-1' }),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(memberCalls, ['add:approvers:op-1']);
    assert.equal(audited.length, 1);
    assert.deepEqual(audited[0], {
      actor: 'admin@example.test',
      // ADR-0100 — the audit actor uses the session email and account UUID.
      // This fixture keeps the subject and knowledge-graph ID distinct.
      actorUserId: '9b1c2d3e-4f50-4a61-8b72-0c9d1e2f3a4b',
      groupKey: 'approvers',
      action: 'add',
      memberId: 'op-1',
      membersAfter: ['op-1'],
    });
  });

  it('group create, relabel and delete commit with their audit row, or neither does (ADR 0482)', async () => {
    const audited: string[] = [];
    const ok = await serve({ auditGovernanceChange: async (entry) => { audited.push((entry as { action: string }).action); } });
    const json = { 'content-type': 'application/json' };
    assert.equal((await fetch(`${ok.baseUrl}/groups`, { method: 'POST', headers: json, body: JSON.stringify({ key: 'g', label: 'G' }) })).status, 201);
    assert.equal((await fetch(`${ok.baseUrl}/groups/g`, { method: 'PATCH', headers: json, body: JSON.stringify({ label: 'H' }) })).status, 200);
    assert.equal((await fetch(`${ok.baseUrl}/groups/g`, { method: 'DELETE' })).status, 204);
    assert.deepEqual(ok.memberCalls, ['create:g', 'label:g', 'delete:g']);
    assert.deepEqual(audited, ['conductor.group_created', 'conductor.group_updated', 'conductor.group_deleted']);

    const failing = await serve({ auditGovernanceChange: async () => { throw new Error('audit db down'); } });
    const created = await fetch(`${failing.baseUrl}/groups`, { method: 'POST', headers: json, body: JSON.stringify({ key: 'g', label: 'G' }) });
    assert.equal(created.status, 500);
    assert.equal((await fetch(`${failing.baseUrl}/groups/g`, { method: 'PATCH', headers: json, body: JSON.stringify({ label: 'H' }) })).status, 500);
    assert.equal((await fetch(`${failing.baseUrl}/groups/g`, { method: 'DELETE' })).status, 500);
    assert.deepEqual(failing.memberCalls, []);
  });

  it('an audit-sink failure fails the request and rolls the member change back (ADR 0482)', async () => {
    const { baseUrl, memberCalls } = await serve({
      auditGroupChange: async () => { throw new Error('audit db down'); },
    });
    const res = await fetch(`${baseUrl}/groups/approvers/members`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ memberId: 'op-1' }),
    });
    assert.equal(res.status, 500);
    assert.equal(((await res.json()) as { code: string }).code, 'conductor.group_assign_failed');
    assert.deepEqual(memberCalls, []);
  });
});
