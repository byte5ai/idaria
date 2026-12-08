import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type { ApprovalReminder } from '@idaria/plugin-api';
import type { JsonValue, WorkflowGraph } from '@idaria/conductor-core';

import { ConductorAwaitWorker, OPEN_NOTICE_SENDER_GRACE_MS, type ProactiveSenderLike } from '../src/conductor/awaitWorker.js';
import type { ConductorAwait, ConductorAwaitStore } from '../src/conductor/awaitStore.js';
import type { ConductorChannelBindingStore } from '../src/conductor/channelBindingStore.js';
import { ConductorRunExecutor } from '../src/conductor/runExecutor.js';

// #2569 (ADR 0422) — a human step tells its holders on their channel as soon as it opens,
// instead of waiting a full reminder interval (Spec 005 US5, acceptance 1). The worker
// delivers it on its next tick, claim-then-send, through the same path as a reminder.

const NOW = () => new Date('2026-12-08T09:00:00.000Z');

function openedAwait(overrides: Partial<ConductorAwait> = {}): ConductorAwait {
  return {
    id: 'aw1', runId: 'run1', stepId: 'approve', principalKind: 'role', principalRef: 'approvers',
    channelType: 'teams', message: 'approve the release', quorum: 'any', reminderIntervalMs: null,
    deadlineAt: null, fallbackTransitionId: null, status: 'waiting', unreachable: false,
    notifiedAt: null, createdAt: new Date('2026-12-08T08:59:30.000Z'),
    ...overrides,
  };
}

function makeWorker(opts: {
  opened?: ConductorAwait[];
  reminders?: ConductorAwait[];
  holders?: string[];
  bindings?: Record<string, unknown>;
  claimWins?: boolean;
  responded?: string[];
  noSender?: boolean;
}) {
  const sent: Array<{ conversationRef: unknown; text: string; approval?: ApprovalReminder }> = [];
  const openClaims: string[] = [];
  const reminderClaims: string[] = [];
  const unreachableCalls: Array<{ id: string; unreachable: boolean }> = [];
  const logs: string[] = [];
  const awaitStore = {
    async listDue() { return []; },
    async listOpenNoticesDue() { return opts.opened ?? [openedAwait()]; },
    async claimOpenNotice(id: string) { openClaims.push(id); return opts.claimWins ?? true; },
    async listRemindersDue() { return opts.reminders ?? []; },
    async claimReminderDue(id: string) { reminderClaims.push(id); return true; },
    async setReminderUnreachable(id: string, unreachable: boolean) { unreachableCalls.push({ id, unreachable }); },
    async listResponses() {
      return (opts.responded ?? []).map((responderId) => ({ responderId, response: { approved: true } }));
    },
  } as unknown as ConductorAwaitStore;
  const bindings = opts.bindings ?? { alice: { conv: 'A' } };
  const bindingStore = {
    async getMany(userIds: string[]) {
      const m = new Map<string, unknown>();
      for (const u of userIds) if (bindings[u] !== undefined) m.set(u, bindings[u]);
      return m;
    },
  } as unknown as ConductorChannelBindingStore;
  const sender: ProactiveSenderLike = {
    async send({ conversationRef, message, approval }) {
      sent.push({ conversationRef, text: message.text, ...(approval ? { approval } : {}) });
    },
  };
  const worker = new ConductorAwaitWorker({
    awaitStore,
    executor: {} as unknown as ConductorRunExecutor,
    bindingStore,
    resolveRoleHolders: async () => opts.holders ?? ['alice'],
    getProactiveSender: () => (opts.noSender ? undefined : sender),
    describeApproval: async (aw) => ({
      awaitId: aw.id, runId: aw.runId, question: aw.message, workflowName: 'Release', stepLabel: aw.stepId, quorum: aw.quorum,
    }),
    now: NOW,
    log: (msg) => logs.push(msg),
  });
  return { worker, sent, openClaims, reminderClaims, unreachableCalls, logs };
}

describe('ConductorAwaitWorker — open notice (#2569)', () => {
  it('sends the step message to each bound holder, without the reminder prefix, with the approval card', async () => {
    const { worker, sent, openClaims, unreachableCalls } = makeWorker({
      holders: ['alice', 'bob'],
      bindings: { alice: { conv: 'A' }, bob: { conv: 'B' } },
    });
    await worker.tick();

    assert.deepEqual(openClaims, ['aw1']);
    assert.equal(sent.length, 2);
    assert.equal(sent[0]!.text, 'approve the release');
    assert.ok(!sent.some((s) => s.text.startsWith('Reminder:')));
    assert.equal(sent[0]!.approval?.awaitId, 'aw1');
    assert.deepEqual(unreachableCalls, [{ id: 'aw1', unreachable: false }]);
  });

  it('does not send when another replica claimed the notice', async () => {
    const { worker, sent, openClaims, unreachableCalls } = makeWorker({ claimWins: false });
    await worker.tick();
    assert.deepEqual(openClaims, ['aw1']);
    assert.equal(sent.length, 0);
    assert.deepEqual(unreachableCalls, []);
  });

  it('flags unreachable when no holder has a channel binding', async () => {
    const { worker, sent, unreachableCalls } = makeWorker({ bindings: {} });
    await worker.tick();
    assert.equal(sent.length, 0);
    assert.deepEqual(unreachableCalls, [{ id: 'aw1', unreachable: true }]);
  });

  it('keeps the notice owed while the channel has no sender yet (boot), within the grace window', async () => {
    const { worker, sent, openClaims, unreachableCalls } = makeWorker({ noSender: true });
    await worker.tick();
    assert.deepEqual(openClaims, []);
    assert.equal(sent.length, 0);
    assert.deepEqual(unreachableCalls, []);
  });

  it('spends the notice and flags unreachable when the sender is still missing after the grace window', async () => {
    const stale = openedAwait({ createdAt: new Date(NOW().getTime() - OPEN_NOTICE_SENDER_GRACE_MS) });
    const { worker, sent, openClaims, unreachableCalls } = makeWorker({ noSender: true, opened: [stale] });
    await worker.tick();
    assert.deepEqual(openClaims, ['aw1']);
    assert.equal(sent.length, 0);
    assert.deepEqual(unreachableCalls, [{ id: 'aw1', unreachable: true }]);
  });

  it('flags unreachable and logs when the role has no current holder', async () => {
    const { worker, sent, unreachableCalls, logs } = makeWorker({ holders: [] });
    await worker.tick();
    assert.equal(sent.length, 0);
    assert.deepEqual(unreachableCalls, [{ id: 'aw1', unreachable: true }]);
    assert.ok(logs.some((l) => l.includes('open notice: no current holder')));
  });

  it('keeps the reminder wording for a reminder in the same tick', async () => {
    const reminder = openedAwait({ id: 'aw2', reminderIntervalMs: 3_600_000, notifiedAt: new Date(0) });
    const { worker, sent, reminderClaims } = makeWorker({ opened: [], reminders: [reminder] });
    await worker.tick();
    assert.deepEqual(reminderClaims, ['aw2']);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.text, 'Reminder: approve the release');
  });

  it("quorum='all' skips a holder who already answered", async () => {
    const { worker, sent } = makeWorker({
      opened: [openedAwait({ quorum: 'all' })],
      holders: ['alice', 'bob'],
      bindings: { alice: { conv: 'A' }, bob: { conv: 'B' } },
      responded: ['alice'],
    });
    await worker.tick();
    assert.deepEqual(sent.map((s) => s.conversationRef), [{ conv: 'B' }]);
  });
});

describe('ConductorRunExecutor — notifyOnOpen reaches the await row (#2569)', () => {
  function graphWith(notifyOnOpen: boolean | undefined): WorkflowGraph {
    return {
      entryStepId: 'approve',
      steps: [
        {
          id: 'approve',
          kind: 'human',
          human: {
            principal: { kind: 'user', ref: 'alice' },
            channel: 'teams',
            message: 'approve?',
            ...(notifyOnOpen === undefined ? {} : { notifyOnOpen }),
          },
        },
        { id: 'wait', kind: 'timer', timer: { duration: 'PT5M' }, fallbackTransitionId: 't-done' },
        { id: 'done', kind: 'action', actionId: 'noop' },
      ],
      transitions: [
        { id: 't-wait', source: 'approve', target: 'wait', guard: { op: 'always' } },
        { id: 't-done', source: 'wait', target: 'done' },
      ],
    };
  }

  async function createdAwaits(graph: WorkflowGraph): Promise<Array<Record<string, unknown>>> {
    const created: Array<Record<string, unknown>> = [];
    const rows: Array<Record<string, unknown>> = [];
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
        stepsForRun: async () => [],
        isCancelRequested: async () => false,
        park: async (_runId: string, stepId: string, context: Record<string, unknown>) => {
          run.status = 'waiting';
          run.currentStepId = stepId;
          run.context = context;
        },
        recordStepAndAdvance: async (input: Record<string, unknown>) => {
          run.status = input.status;
          run.context = input.context;
        },
      } as never,
      awaitStore: {
        create: async (input: Record<string, unknown>) => {
          const row = { id: `aw${String(rows.length + 1)}`, status: 'waiting', createdAt: new Date(0), ...input };
          created.push(input);
          rows.push(row);
          return row;
        },
        get: async (id: string) => rows.find((r) => r.id === id) ?? null,
        recordResponse: async (awaitId: string, responderId: string, response: JsonValue) => {
          responses.push({ awaitId, responderId, response });
        },
        listResponses: async (awaitId: string) =>
          responses.filter((r) => r.awaitId === awaitId).map(({ responderId, response }) => ({ responderId, response })),
        close: async (id: string) => {
          const row = rows.find((r) => r.id === id);
          if (!row || row.status !== 'waiting') return false;
          row.status = 'resolved';
          return true;
        },
      } as never,
      effects: {
        runAgentStep: async () => ({ result: { text: 'ok' }, actor: { kind: 'agent' } }),
        runActionStep: async () => ({ result: { text: 'ok' }, actor: { kind: 'action' } }),
      } as never,
      resolveRoleHolders: async () => ({ holders: ['alice'], partial: false, bySource: [] }),
    });
    await executor.startRun({ slug: 'probe', payload: {}, awaitCompletion: true });
    await executor.resolveAwait('aw1', 'alice', { approved: true });
    return created;
  }

  it('a human step owes the notice by default, a timer never does', async () => {
    const created = await createdAwaits(graphWith(undefined));
    assert.deepEqual(created.map((c) => [c.stepId, c.notifyOnOpen]), [['approve', true], ['wait', false]]);
  });

  it('notifyOnOpen: false is carried to the await row', async () => {
    const created = await createdAwaits(graphWith(false));
    assert.equal(created[0]!.notifyOnOpen, false);
  });
});
