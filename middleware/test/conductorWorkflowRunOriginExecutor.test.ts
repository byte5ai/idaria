import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type { JsonValue, WorkflowGraph } from '@idaria/conductor-core';
import type { AgentRuntimeRegistry } from '@idaria/orchestrator';

import type { ConductorRunError } from '../src/conductor/runError.js';
import { ConductorRunExecutor } from '../src/conductor/runExecutor.js';
import { RealStepEffects } from '../src/conductor/realStepEffects.js';

/**
 * ADR 0435 §3 — the step rule on a stored `'workflow'` run, through the executor's own
 * `triggerMetaFor` (not a hand-built StepMeta): the origin comes from the run row's
 * `trigger_source`, and a missing or unreadable one refuses every agent step.
 */

const graph: WorkflowGraph = {
  entryStepId: 'remind',
  steps: [{ id: 'remind', kind: 'agent', agentId: 'ledger-bot', prompt: 'remind' }],
  transitions: [],
};

function registry(ran: string[]): AgentRuntimeRegistry {
  const entryFor = (slug: string) => ({
    agent: { slug, id: `id-${slug}` },
    built: { bundle: { agent: { chat: async () => { ran.push(slug); return { text: 'ok' }; } } } },
  });
  return {
    identityForChannel: () => undefined,
    identityOwnerFor: () => undefined,
    resolveByChannel: () => undefined,
    get: (slug: string) => entryFor(slug),
  } as unknown as AgentRuntimeRegistry;
}

async function drive(triggerSource: JsonValue | null): Promise<{ ran: string[]; error: ConductorRunError | null | undefined; status: unknown }> {
  const ran: string[] = [];
  const recorded: Array<{ status: string; error?: ConductorRunError | null }> = [];
  const run: Record<string, unknown> = {
    id: 'run-2', workflowVersionId: 'v1', status: 'running', currentStepId: 'remind', context: {},
    triggerKind: 'workflow', triggerSource, startedAt: new Date(0), endedAt: null,
    cancelRequestedBy: null, cancelRequestedAt: null, errorCode: null, errorMessage: null,
  };
  const executor = new ConductorRunExecutor({
    workflowStore: {
      getBySlug: async () => ({ id: 'w1', slug: 'payment-reminder', status: 'enabled', activeVersionId: 'v1' }),
      getVersion: async () => ({ id: 'v1', workflowId: 'w1', version: 1, graph }),
      getById: async () => ({ id: 'w1', slug: 'payment-reminder' }),
    } as never,
    runStore: {
      create: async () => run,
      get: async () => run,
      stepsForRun: async () => recorded,
      isCancelRequested: async () => false,
      recordStepAndAdvance: async (input: { status: string; error?: ConductorRunError | null }) => {
        recorded.push(input);
        run.status = input.status;
      },
    } as never,
    awaitStore: {} as never,
    effects: new RealStepEffects({ getRegistry: () => registry(ran) }),
    resolveGroupMembers: async () => ({ members: [], partial: false, bySource: [] }),
  });
  await executor.startRun({ slug: 'payment-reminder', payload: {}, triggerKind: 'workflow', triggerSource, awaitCompletion: true });
  return { ran, error: recorded[0]?.error, status: run.status };
}

const record = (origin: JsonValue) => ({
  sourceRunId: 'run-1', sourceWorkflowId: 'w0', sourceWorkflowSlug: 'invoice-intake', outcome: 'completed',
  triggerId: 'after-intake', depth: 1, chain: ['w0'], origin,
});

describe('executor — a follow-up run keeps its chain origin (ADR 0435)', () => {
  it('refuses an agent step of another agent than the stored origin names', async () => {
    const { ran, error, status } = await drive(record({ eventId: 'teams.message.posted', addressedAgent: 'clerk' }));
    assert.deepEqual(ran, []);
    assert.equal(status, 'failed');
    assert.match(String(error?.message), /began with a message to Agent 'clerk'/);
  });

  it('refuses every agent step when the stored record has no readable origin', async () => {
    const { ran, error, status } = await drive({ sourceRunId: 'run-1' });
    assert.deepEqual(ran, []);
    assert.equal(status, 'failed');
    assert.match(String(error?.message), /could not be established/);
  });

  it('runs the step of a chain that did not begin on a channel', async () => {
    const { ran, status } = await drive(record(null));
    assert.deepEqual(ran, ['ledger-bot']);
    assert.equal(status, 'completed');
  });

  it('refuses when a caller passes a workflow run without any origin field', async () => {
    const ran: string[] = [];
    const effects = new RealStepEffects({ getRegistry: () => registry(ran) });
    await assert.rejects(
      effects.runAgentStep(graph.steps[0]!, {}, { runId: 'run-3', triggerKind: 'workflow' }),
      /could not be established/,
    );
    assert.deepEqual(ran, []);
  });
});
