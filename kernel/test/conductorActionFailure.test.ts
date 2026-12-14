import { after, describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import express from 'express';
import type { JsonObject, WorkflowGraph } from '@idaria/conductor-core';

import { ConductorRunExecutor, MAX_ACTION_FAILURES_PER_STEP } from '../src/conductor/runExecutor.js';
import {
  actionRunError,
  asRunErrorCode,
  runErrorCategory,
  runErrorSentence,
  startFailedError,
  type ConductorRunError,
  type ConductorRunErrorCode,
} from '../src/conductor/runError.js';
import { createMcpActionInvoker, McpActionError } from '../src/conductor/mcpActionInvoker.js';
import { ActionUnavailableError } from '../src/conductor/realStepEffects.js';
import { ConductorIncidentRecorder } from '../src/conductor/incidentRecorder.js';
import { startIncidentRetention } from '../src/conductor/incidentStore.js';
import type { ConductorIncidentStore, ConductorWorkflowIncident, IncidentFailureInput } from '../src/conductor/incidentStore.js';
import type { ConductorRun } from '../src/conductor/runStore.js';
import type { ConductorSchedule } from '../src/conductor/scheduleStore.js';
import { createConductorRouter } from '../src/conductor/routes.js';
import type { ConductorRouterDeps } from '../src/conductor/routes.js';
import { inMemoryTransaction } from './_helpers/inMemoryTransaction.js';
import { reservedWorkflowSlugCode } from '../src/conductor/workflowSlug.js';
import { signedInAs } from './_helpers/requestIdentity.js';

// ADR 0419 — a failed action is typed, takes its step's fallback, and an
// unattended failure opens a workflow incident the admin UI shows.

const MCP_ID = 'mcp:2f1c7a10-0000-4000-8000-000000000001:pleo_search_company_expenses';

function mcpError(status: string): Error {
  return new McpActionError(`action '${MCP_ID}': ${status}`, status as never);
}

// ── classification ──────────────────────────────────────────────────────────

describe('actionRunError — the cause of a failed action is typed (ADR 0419)', () => {
  const cases: Array<[string, ConductorRunErrorCode]> = [
    ['auth_required', 'action_auth_required'],
    ['failed', 'action_unreachable'],
    ['outcome_unknown', 'action_outcome_unknown'],
    ['tool_error', 'action_tool_error'],
    ['blocked', 'action_refused'],
    ['input_required', 'action_refused'],
    ['refused', 'action_refused'],
  ];
  for (const [status, code] of cases) {
    it(`maps MCP status '${status}' to ${code}`, () => {
      const cause = actionRunError(mcpError(status), 'mcp', { stepKind: 'action', ref: MCP_ID });
      assert.equal(cause.code, code);
      assert.equal(cause.detail?.mcpStatus, status);
      assert.equal(cause.detail?.ref, MCP_ID);
    });
  }

  it('reads the MCP status only for an MCP action, and only a known one', () => {
    const forged = Object.assign(new Error('x'), { name: 'McpActionError', mcpStatus: 'auth_required' });
    const plugin = actionRunError(forged, 'plugin');
    assert.equal(plugin.code, 'action_plugin_error');
    assert.equal(plugin.detail?.mcpStatus, undefined);
    const unknown = actionRunError(Object.assign(new Error('x'), { name: 'McpActionError', mcpStatus: '<script>' }), 'mcp');
    assert.equal(unknown.code, 'action_unreachable');
    assert.equal(unknown.detail?.mcpStatus, undefined);
    assert.equal(runErrorCategory('action_outcome_unknown'), 'unreachable');
  });

  it('bounds every action message (ADR 0406), not only a plugin sentence', () => {
    const body = actionRunError(mcpError('x'), 'mcp');
    assert.equal(body.message, 'x', "the invoker's action-id prefix is dropped");
    const html = actionRunError(new McpActionError("action 'm': <html><body>502</body></html>", 'failed'), 'mcp');
    assert.equal(html.message, runErrorSentence('action_unreachable'));
    const dump = actionRunError(new Error('{"email":"anna@example.com","token":"abc"}'), 'plugin');
    assert.equal(dump.message, runErrorSentence('action_plugin_error'));
    const long = actionRunError(new McpActionError('y'.repeat(900), 'tool_error'), 'mcp');
    assert.equal(long.message?.length, 300);
    assert.equal(startFailedError(new Error('GET https://db.internal/x failed')).message, runErrorSentence('start_failed'));
  });

  it('reads the status by name, not by class (a second copy of the class still counts)', () => {
    const foreign = Object.assign(new Error('x'), { name: 'McpActionError', mcpStatus: 'auth_required' });
    assert.equal(actionRunError(foreign, 'mcp').code, 'action_auth_required');
  });

  it('keeps a blown budget as step_timeout', () => {
    const err = Object.assign(new Error('action step exceeded the 600000ms step timeout'), { name: 'StepTimeoutError' });
    assert.equal(actionRunError(err, 'mcp').code, 'step_timeout');
  });

  it("maps a plugin's ConductorActionError code (plugin-api, read by name)", () => {
    const typed = (code: string) => Object.assign(new Error('pleo said no'), { name: 'ConductorActionError', code });
    assert.equal(actionRunError(typed('auth_required'), 'plugin').code, 'action_auth_required');
    assert.equal(actionRunError(typed('unreachable'), 'plugin').code, 'action_unreachable');
    assert.equal(actionRunError(typed('refused'), 'plugin').code, 'action_refused');
    assert.equal(actionRunError(typed('tool_error'), 'plugin').code, 'action_tool_error');
    assert.equal(actionRunError(typed('something_new'), 'plugin').code, 'action_plugin_error');
  });

  it("bounds a ConductorActionError sentence like a channel plugin's (ADR 0406)", () => {
    const typed = (message: string) => Object.assign(new Error(message), { name: 'ConductorActionError', code: 'auth_required' });
    const plain = actionRunError(typed('Pleo sign-in expired; connect the server again.'), 'plugin');
    assert.equal(plain.message, 'Pleo sign-in expired; connect the server again.', 'no class prefix, no rewrite');
    assert.equal(plain.detail?.pluginCode, 'auth_required');
    const url = actionRunError(typed('GET https://api.pleo.io/v1/expenses?token=abc failed'), 'plugin');
    assert.equal(url.message, runErrorSentence('action_auth_required'));
    const stack = actionRunError(typed('TypeError: x is undefined\n    at fn (/app/x.js:1:1)'), 'plugin');
    assert.equal(stack.message, runErrorSentence('action_auth_required'));
    const long = actionRunError(typed('a'.repeat(400)), 'plugin');
    assert.equal(long.message?.length, 300);
  });

  it('never fails on a thrown value whose fields throw', () => {
    const hostile = new Error('x');
    Object.defineProperty(hostile, 'name', { get() { throw new Error('getter'); } });
    assert.equal(actionRunError(hostile, 'plugin').code, 'action_plugin_error');
  });

  it('keeps action_result_invalid (ADR 0417) for a result that fails its shape', () => {
    const err = Object.assign(new Error('result.counts missing'), { name: 'ActionResultInvalidError' });
    assert.equal(actionRunError(err, 'plugin').code, 'action_result_invalid');
    assert.equal(runErrorCategory('action_result_invalid'), 'plugin');
  });

  it('types an action the host cannot run as refused', () => {
    assert.equal(actionRunError(new ActionUnavailableError('no such action'), 'plugin').code, 'action_refused');
  });

  it('types an untyped throw by where the action points', () => {
    assert.equal(actionRunError(new Error('plugin blew up'), 'plugin').code, 'action_plugin_error');
    assert.equal(actionRunError(new Error('socket hang up'), 'mcp').code, 'action_unreachable');
    // ADR 0125: webhook.post throws keep their generic code.
    assert.equal(actionRunError(new Error('blocked by ssrf guard'), 'webhook').code, 'effect_threw');
  });

  it('redacts credentials from the stored message', () => {
    const cause = actionRunError(new McpActionError('401 authorization: Bearer sk-abcdef0123456789', 'auth_required'), 'mcp');
    assert.ok(!String(cause.message).includes('sk-abcdef0123456789'), String(cause.message));
  });

  it('gives every code a category and accepts the new codes as stored values', () => {
    for (const code of ['action_auth_required', 'action_unreachable', 'action_refused', 'action_tool_error', 'action_plugin_error', 'start_failed'] as const) {
      assert.equal(asRunErrorCode(code), code);
    }
    assert.equal(runErrorCategory('action_auth_required'), 'auth');
    assert.equal(runErrorCategory('action_unreachable'), 'unreachable');
    assert.equal(runErrorCategory('action_refused'), 'refused');
    assert.equal(runErrorCategory('action_tool_error'), 'service');
    assert.equal(runErrorCategory('action_plugin_error'), 'plugin');
    assert.equal(runErrorCategory('await_timed_out'), 'human');
    assert.equal(runErrorCategory('start_failed'), 'workflow');
    assert.equal(startFailedError(new Error('no active version')).code, 'start_failed');
  });
});

describe('MCP action invoker throws a typed McpActionError', () => {
  const server = {
    id: '2f1c7a10-0000-4000-8000-000000000001',
    name: 'pleo',
    status: 'enabled',
    signInMode: 'service',
    discoveredTools: [],
  };
  function invoker(over: { status?: string; server?: Record<string, unknown>; denial?: string | null }) {
    return createMcpActionInvoker({
      listServers: async () => [{ ...server, ...(over.server ?? {}) }] as never,
      getMcp: () => ({
        callToolResult: async () => ({ status: (over.status ?? 'ok') as never, text: 'answer' }),
      }),
      toConfig: () => ({}) as never,
      dispatchDenial: () => over.denial ?? null,
    });
  }

  it('carries the call status', async () => {
    await assert.rejects(invoker({ status: 'auth_required' })(MCP_ID, {}), (err: unknown) => {
      assert.ok(err instanceof McpActionError);
      assert.equal(err.mcpStatus, 'auth_required');
      return true;
    });
  });

  it('marks local refusals as refused', async () => {
    for (const over of [{ server: { status: 'disabled' } }, { server: { signInMode: 'per_user' } }, { denial: 'scan verdict blocks it' }]) {
      await assert.rejects(invoker(over)(MCP_ID, {}), (err: unknown) => err instanceof McpActionError && err.mcpStatus === 'refused');
    }
  });

  it('returns the text on ok', async () => {
    assert.equal(await invoker({})(MCP_ID, {}), 'answer');
  });
});

// ── executor: the failed action takes its fallback ─────────────────────────

interface Recorded {
  stepId: string;
  status: string;
  transitionTaken: string | null;
  postconditionOutcome: string;
  context: JsonObject;
  error?: ConductorRunError | null;
}

function harness(graph: WorkflowGraph, actionThrows: () => never) {
  const recorded: Recorded[] = [];
  const run: Record<string, unknown> = {
    id: 'run1', workflowVersionId: 'v1', status: 'running', currentStepId: graph.entryStepId,
    context: {}, triggerKind: 'cron', triggerSource: null,
    startedAt: new Date(0), endedAt: null, cancelRequestedBy: null, cancelRequestedAt: null,
    errorCode: null, errorMessage: null,
  };
  const ranActions: string[] = [];
  const executor = new ConductorRunExecutor({
    workflowStore: {
      getBySlug: async () => ({ id: 'w1', slug: 'wf', status: 'enabled', activeVersionId: 'v1' }),
      getVersion: async () => ({ id: 'v1', workflowId: 'w1', version: 1, graph }),
      getById: async () => ({ id: 'w1', slug: 'wf' }),
    } as never,
    runStore: {
      create: async () => run,
      get: async () => run,
      stepsForRun: async () => recorded,
      isCancelRequested: async () => false,
      recordStepAndAdvance: async (input: Recorded) => {
        recorded.push(input);
        run.status = input.status;
        if (input.status === 'failed' || input.status === 'completed') {
          run.errorCode = input.error?.code ?? null;
        }
      },
    } as never,
    awaitStore: {} as never,
    effects: {
      runAgentStep: async () => {
        actionThrows();
      },
      runActionStep: async (step: { id: string }) => {
        ranActions.push(step.id);
        if (step.id === 'fetch') actionThrows();
        return { result: { text: 'done' }, actor: { kind: 'action' } };
      },
    } as never,
    resolveGroupMembers: async () => ({ members: [], partial: false, bySource: [] }),
  });
  return { executor, recorded, run, ranActions };
}

const withFallback: WorkflowGraph = {
  entryStepId: 'fetch',
  steps: [
    { id: 'fetch', kind: 'action', actionId: MCP_ID, fallbackTransitionId: 't-err' },
    { id: 'report', kind: 'action', actionId: 'webhook.post' },
    { id: 'alert', kind: 'action', actionId: 'notify.admin' },
  ],
  transitions: [
    { id: 't-ok', source: 'fetch', target: 'report' },
    { id: 't-err', source: 'fetch', target: 'alert' },
  ],
};

describe('ConductorRunExecutor — a failed action takes its fallback (ADR 0419)', () => {
  it('routes to the fallback with a typed result and keeps the cause on the step', async () => {
    const { executor, recorded, run, ranActions } = harness(withFallback, () => {
      throw mcpError('auth_required');
    });
    await executor.startRun({ slug: 'wf', payload: {}, awaitCompletion: true });

    const failed = recorded[0];
    assert.ok(failed);
    assert.equal(failed.stepId, 'fetch');
    assert.equal(failed.status, 'running');
    assert.equal(failed.transitionTaken, 't-err');
    assert.equal(failed.postconditionOutcome, 'unmet');
    assert.equal(failed.error?.code, 'action_auth_required');
    assert.equal(failed.error?.detail?.fallbackTransitionId, 't-err');
    const result = (failed.context.steps as JsonObject).fetch as JsonObject;
    assert.equal(result.ok, false);
    assert.deepEqual((result.error as JsonObject).code, 'action_auth_required');
    assert.deepEqual((result.error as JsonObject).category, 'auth');
    // The context carries the kernel's sentence, never the service's text (ADR 0419).
    assert.equal((result.error as JsonObject).message, runErrorSentence('action_auth_required'));
    assert.match(String(failed.error?.message), /auth_required/, 'the step row keeps the redacted message');

    assert.deepEqual(ranActions, ['fetch', 'alert'], 'the error path ran, the happy path did not');
    assert.equal(run.status, 'completed');
    // The run row carries no failure: it completed. The incident reads the step row.
    assert.equal(run.errorCode, null);
  });

  it('ends the run on the third throw when the fallback loops back to the action', async () => {
    const graph: WorkflowGraph = {
      entryStepId: 'fetch',
      steps: [{ id: 'fetch', kind: 'action', actionId: MCP_ID, fallbackTransitionId: 't-retry' }],
      transitions: [{ id: 't-retry', source: 'fetch', target: 'fetch' }],
    };
    const { executor, recorded, run, ranActions } = harness(graph, () => {
      throw mcpError('auth_required');
    });
    await executor.startRun({ slug: 'wf', payload: { stepFailures: { fetch: -50 } }, awaitCompletion: true });
    assert.deepEqual(ranActions, ['fetch', 'fetch', 'fetch'], 'a seeded counter does not stretch the budget');
    assert.deepEqual(recorded.map((r) => r.status), ['running', 'running', 'failed']);
    assert.equal(run.errorCode, 'action_auth_required');
    assert.equal(recorded.at(-1)?.error?.detail?.failures, 3);
    assert.equal(recorded.at(-1)?.error?.detail?.maxFailures, MAX_ACTION_FAILURES_PER_STEP);
  });

  it('fails the run with the typed cause when the step has no fallback', async () => {
    const graph: WorkflowGraph = { entryStepId: 'fetch', steps: [{ id: 'fetch', kind: 'action', actionId: MCP_ID }], transitions: [] };
    const { executor, recorded, run } = harness(graph, () => {
      throw mcpError('failed');
    });
    await executor.startRun({ slug: 'wf', payload: {}, awaitCompletion: true });
    assert.equal(recorded.at(-1)?.status, 'failed');
    assert.equal(run.errorCode, 'action_unreachable');
  });

  it('leaves agent steps as they were: a throw fails the run even with a fallback', async () => {
    const graph: WorkflowGraph = {
      entryStepId: 'ask',
      steps: [
        { id: 'ask', kind: 'agent', agentId: 'belegbert', prompt: 'p', fallbackTransitionId: 't-err' },
        { id: 'alert', kind: 'action', actionId: 'notify.admin' },
      ],
      transitions: [{ id: 't-err', source: 'ask', target: 'alert' }],
    };
    const { executor, run, ranActions } = harness(graph, () => {
      throw new Error('model down');
    });
    await executor.startRun({ slug: 'wf', payload: {}, awaitCompletion: true });
    assert.equal(run.status, 'failed');
    assert.equal(run.errorCode, 'effect_threw');
    assert.deepEqual(ranActions, []);
  });
});

// ── incident recorder ───────────────────────────────────────────────────────

function fakeIncidentStore(
  recovered: ConductorRunError | null = null,
  failedStep: { stepId: string; actionId: string | null; error: ConductorRunError } | null = null,
) {
  const calls: { failures: IncidentFailureInput[]; resolved: Array<[string, string, Date]> } = { failures: [], resolved: [] };
  const store = {
    recordFailure: async (input: IncidentFailureInput) => {
      calls.failures.push(input);
    },
    resolve: async (workflowId: string, runId: string, startedAt: Date) => {
      calls.resolved.push([workflowId, runId, startedAt]);
      return true;
    },
    latestStepFailure: async (_runId: string, opts: { recoveredOnly: boolean }) =>
      opts.recoveredOnly
        ? recovered ? { stepId: 'fetch', actionId: MCP_ID, error: recovered } : null
        : failedStep,
  } as unknown as ConductorIncidentStore;
  return { store, calls };
}

function endedRun(over: Partial<ConductorRun>): ConductorRun {
  return {
    id: 'r1', workflowVersionId: 'v1', status: 'failed', currentStepId: null, context: {},
    triggerKind: 'cron', triggerSource: null, startedAt: new Date(1_000), endedAt: new Date(2_000),
    cancelRequestedBy: null, cancelRequestedAt: null, errorCode: 'action_auth_required', errorMessage: 'sign in again',
    ...over,
  } as ConductorRun;
}

function recorder(store: ConductorIncidentStore, origin: 'manual' | 'ephemeral' = 'manual') {
  return new ConductorIncidentRecorder({
    incidentStore: store,
    workflowStore: {
      getVersion: async () => ({ id: 'v1', workflowId: 'w1' }) as never,
      getById: async () => ({ id: 'w1', slug: 'pleo-belege', origin, reapedAt: null }) as never,
    },
  });
}

describe('ConductorIncidentRecorder (ADR 0419)', () => {
  it('opens an incident for a failed unattended run, naming the step and action', async () => {
    const { store, calls } = fakeIncidentStore(null, {
      stepId: 'fetch', actionId: MCP_ID, error: { code: 'action_auth_required', message: 'step copy' },
    });
    await recorder(store).onRunEnded(endedRun({}));
    assert.equal(calls.failures.length, 1);
    assert.deepEqual(calls.failures[0], {
      workflowId: 'w1', runId: 'r1', triggerKind: 'cron', stepId: 'fetch', actionId: MCP_ID,
      error: { code: 'action_auth_required', message: 'sign in again' }, failedAt: new Date(2_000),
    });
  });

  it('ignores manual failures, cancels and agent-generated workflows', async () => {
    const { store, calls } = fakeIncidentStore();
    await recorder(store).onRunEnded(endedRun({ triggerKind: 'manual' }));
    await recorder(store).onRunEnded(endedRun({ status: 'cancelled' }));
    await recorder(store, 'ephemeral').onRunEnded(endedRun({}));
    assert.equal(calls.failures.length, 0);
    assert.equal(calls.resolved.length, 0);
  });

  it('treats a completed run that recovered from a failed action as a failure', async () => {
    const { store, calls } = fakeIncidentStore({ code: 'action_auth_required', message: 'sign in again' });
    await recorder(store).onRunEnded(endedRun({ status: 'completed', errorCode: null, errorMessage: null }));
    assert.equal(calls.failures[0]?.error.code, 'action_auth_required');
    assert.equal(calls.failures[0]?.actionId, MCP_ID);
    assert.equal(calls.resolved.length, 0);
  });

  it('closes the incident on a clean run, manual included', async () => {
    const { store, calls } = fakeIncidentStore();
    await recorder(store).onRunEnded(endedRun({ status: 'completed', triggerKind: 'manual', errorCode: null }));
    assert.deepEqual(calls.resolved, [['w1', 'r1', new Date(1_000)]]);
  });

  it('records a failed scheduled start without a run', async () => {
    const { store, calls } = fakeIncidentStore();
    const schedule = { id: 's1', workflowId: 'w1', workflowSlug: 'pleo-belege', pollMinute: new Date(60_000) } as ConductorSchedule;
    await recorder(store).onScheduledStartFailed(schedule, new Error('workflow has no active version'));
    assert.equal(calls.failures[0]?.runId, null);
    assert.equal(calls.failures[0]?.triggerKind, 'cron');
    assert.equal(calls.failures[0]?.error.code, 'start_failed');
    assert.equal(calls.failures[0]?.error.detail?.scheduleId, 's1');
  });
});

// ── routes ──────────────────────────────────────────────────────────────────

const servers: Server[] = [];
after(async () => {
  await Promise.all(servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
});

const incident: ConductorWorkflowIncident = {
  id: 'i1', workflowId: 'w1', workflowSlug: 'pleo-belege', workflowName: 'Pleo-Belege',
  openedAt: new Date(1_000), lastFailedAt: new Date(2_000), failureCount: 2, lastRunId: 'r1', triggerKind: 'cron',
  stepId: 'fetch', actionId: MCP_ID, mcpServerId: '2f1c7a10-0000-4000-8000-000000000001',
  error: { code: 'action_auth_required', category: 'auth', message: 'sign in again' },
  acknowledgedAt: null, acknowledgedBy: null,
};

async function startApp(extra: Partial<ConductorRouterDeps>): Promise<string> {
  const deps = {
    workflowStore: {
      list: async () => [
        { id: 'w1', slug: 'pleo-belege', name: 'Pleo-Belege', origin: 'manual' },
        { id: 'w2', slug: 'other', name: 'Other', origin: 'manual' },
      ],
      getBySlug: async (slug: string) =>
        slug === 'pleo-belege' ? { id: 'w1', slug, origin: 'manual', reapedAt: null } : null,
    },
    runStore: {}, awaitStore: {}, groupStore: {}, scheduleStore: {}, executor: {}, eventRouter: {},
    ...extra,
  } as unknown as ConductorRouterDeps;
  const app = express();
  app.use(signedInAs());
  app.use(express.json());
  app.use('/api/v1/admin/conductors', createConductorRouter(deps));
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  servers.push(server);
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/v1/admin/conductors`;
}

describe('incident routes (ADR 0419)', () => {
  it('lists each workflow with its open incident or null', async () => {
    const base = await startApp({ incidentStore: { listOpen: async () => [incident] } as never });
    const body = (await (await fetch(base)).json()) as { workflows: Array<{ slug: string; incident: { error: { category: string } } | null }> };
    assert.equal(body.workflows.find((w) => w.slug === 'pleo-belege')?.incident?.error.category, 'auth');
    assert.equal(body.workflows.find((w) => w.slug === 'other')?.incident, null);
  });

  it('serves the open incidents and an empty list without a store', async () => {
    const base = await startApp({ incidentStore: { listOpen: async () => [incident] } as never });
    const body = (await (await fetch(`${base}/incidents`)).json()) as { incidents: Array<{ id: string }> };
    assert.deepEqual(body.incidents.map((i) => i.id), ['i1']);
    const bare = await startApp({});
    assert.deepEqual(await (await fetch(`${bare}/incidents`)).json(), { incidents: [] });
  });

  it('acknowledges the open incident and audits it', async () => {
    const audited: unknown[] = [];
    const acked: Array<[string, string | null]> = [];
    const base = await startApp({
      incidentStore: {
        acknowledge: async (workflowId: string, by: string | null) => {
          acked.push([workflowId, by]);
          return { ...incident, acknowledgedAt: new Date(3_000), acknowledgedBy: by };
        },
      } as never,
      auditGovernanceChange: async (entry) => {
        audited.push(entry);
      },
    });
    const res = await fetch(`${base}/pleo-belege/incident/acknowledge`, { method: 'POST' });
    assert.equal(res.status, 200);
    assert.deepEqual(acked, [['w1', null]], 'no session user id → null, never a display subject');
    assert.equal((audited[0] as { action: string }).action, 'conductor.incident_acknowledged');
  });

  it('a failed audit write rolls the acknowledgement back and answers 500 (ADR 0482)', async () => {
    let acknowledged: string | null = null;
    const base = await startApp({
      transaction: inMemoryTransaction(() => {
        const before = acknowledged;
        return () => { acknowledged = before; };
      }),
      incidentStore: {
        acknowledge: async (_workflowId: string, by: string | null) => {
          acknowledged = 'yes';
          return { ...incident, acknowledgedAt: new Date(3_000), acknowledgedBy: by };
        },
      } as never,
      auditGovernanceChange: async () => {
        throw new Error('audit down');
      },
    });
    const res = await fetch(`${base}/pleo-belege/incident/acknowledge`, { method: 'POST' });
    assert.equal(res.status, 500);
    assert.equal(((await res.json()) as { code: string }).code, 'conductor.incident_ack_failed');
    assert.equal(acknowledged, null);
  });

  it('404s for an unknown workflow or one without an incident', async () => {
    const base = await startApp({ incidentStore: { acknowledge: async () => null } as never });
    assert.equal((await fetch(`${base}/missing/incident/acknowledge`, { method: 'POST' })).status, 404);
    const res = await fetch(`${base}/pleo-belege/incident/acknowledge`, { method: 'POST' });
    assert.equal(res.status, 404);
    assert.equal(((await res.json()) as { code: string }).code, 'conductor.incident_not_found');
  });

  it("reserves the 'incidents' slug", () => {
    assert.equal(reservedWorkflowSlugCode('incidents'), 'conductor.reserved_slug');
  });
});

describe('incident retention (ADR 0419)', () => {
  it('sweeps resolved incidents past 90 days and logs failures', async () => {
    const asked: number[] = [];
    const lines: string[] = [];
    const handle = startIncidentRetention({
      store: { deleteResolvedOlderThan: async (days: number) => { asked.push(days); return 2; } },
      log: (l) => lines.push(l),
      intervalMs: 3_600_000,
    });
    await new Promise((r) => setImmediate(r));
    handle.stop();
    assert.deepEqual(asked, [90]);
    assert.match(lines[0] ?? '', /deleted 2 resolved incident/);
  });
});
