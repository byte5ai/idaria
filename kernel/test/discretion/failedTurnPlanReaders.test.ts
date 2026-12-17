/**
 * A turn that fails before writing its Turn keeps on its plan what it knew of
 * the plan's readers: its label set under the subject kind `turn` with its run
 * id, that id, the owner and whether it ran unshielded. Recall then checks
 * the plan under discretion and the Privacy Shield like any other.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { InMemoryKnowledgeGraph } from '@idaria/knowledge-graph-inmemory';
import { planNodeId, type KnowledgeGraph } from '@idaria/plugin-api';
import type { TurnHookContext, TurnHookPayload, TurnHookPoint } from '@idaria/orchestrator';

import type { ChatStreamEvent, ChatTurnInput } from '../../packages/harness-channel-sdk/src/chatAgent.js';
import { NativeToolRegistry } from '../../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import { type AgentRuntimeOptions } from '../../packages/harness-agent-runtime/src/agentRuntime.js';
import type { LabelSet } from '../../packages/harness-agent-runtime/src/discretion/labels.js';
import type { DiscretionPort, LabelSubjectKind } from '../../packages/harness-agent-runtime/src/discretion/port.js';
import { scriptedModel, text } from '../_helpers/replayTurnFixture.js';
import { AgentRuntime } from '../_helpers/kernelBuiltHoldersSrc.js';

function fakePort() {
  const stored = new Map<string, LabelSet>();
  const port: DiscretionPort = {
    declarationOf: async () => undefined,
    labelsOf: async (kind: LabelSubjectKind, ids: readonly string[]) =>
      new Map(ids.flatMap((id) => (stored.has(`${kind}|${id}`) ? [[id, stored.get(`${kind}|${id}`)!]] : []))),
    persistLabels: async (kind, id, _agent, labels) => {
      stored.set(`${kind}|${id}`, labels);
    },
    audit: () => undefined,
  };
  return { port, stored };
}

/** Stands in for the plan runner: `onBeforeTurn` stores a plan keyed by the
 *  turn's run id, with one step still to do. */
function planningHooks(kg: KnowledgeGraph) {
  const runIds: string[] = [];
  return {
    runIds,
    registry: {
      async run(point: TurnHookPoint, ctx: TurnHookContext, _payload: TurnHookPayload) {
        if (point !== 'onBeforeTurn') return [];
        runIds.push(ctx.turnId);
        const scope = `mira::${ctx.sessionScope ?? ctx.turnId}`;
        await kg.ingestPlan({ planId: ctx.turnId, scope, createdAt: '2026-06-04T10:00:00.000Z' });
        await kg.upsertPlanStep({
          stepId: `${ctx.turnId}-s0`,
          planId: ctx.turnId,
          scope,
          goal: 'Compile the travel costs',
          order: 0,
          status: 'pending',
        });
        return [];
      },
    },
  };
}

const input: ChatTurnInput = {
  userMessage: 'Compile the travel costs for Q3',
  sessionScope: 'dm-alice',
  userId: 'alice',
} as ChatTurnInput;

function build(model: ReturnType<typeof scriptedModel>) {
  const kg = new InMemoryKnowledgeGraph();
  const { port, stored } = fakePort();
  const hooks = planningHooks(kg);
  const agentRuntime = new AgentRuntime({
    provider: model.provider,
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 4,
    domainTools: [],
    nativeToolRegistry: new NativeToolRegistry(),
    agentId: 'mira',
    knowledgeGraph: kg,
    discretion: port,
    turnHookRegistry: hooks.registry,
  } as unknown as AgentRuntimeOptions);
  return { agentRuntime, kg, stored, runIds: hooks.runIds };
}

describe('a failed turn keeps its plan\'s readers', () => {
  it('the streaming path stamps the plan and keeps the turn\'s labels under its run id', async () => {
    // No scripted response: the model call throws, the turn fails.
    const { agentRuntime, kg, stored, runIds } = build(scriptedModel([]));
    const events: ChatStreamEvent[] = [];
    try {
      for await (const ev of agentRuntime.chatStream(input)) events.push(ev);
    } catch {
      // The turn may end in a thrown error or an `error` event.
    }
    assert.equal(events.some((e) => e.type === 'done'), false, 'the turn failed');
    const runId = runIds[0];
    assert.ok(runId, 'onBeforeTurn ran');
    const plan = await kg.getPlan(planNodeId(runId));
    assert.ok(plan);
    assert.equal(plan.props['turnId'], undefined, 'no Turn was written');
    assert.equal(plan.props['failedTurnId'], runId);
    assert.equal(plan.props['unprotected'], true, 'the turn ran without a shield');
    assert.equal(plan.props['userId'], 'alice');
    assert.ok(stored.has(`turn|${runId}`), 'the labels the plan names are kept');
  });

  it('the buffered path does the same', async () => {
    const { agentRuntime, kg, stored, runIds } = build(scriptedModel([]));
    await agentRuntime.chat(input).catch(() => undefined);
    const runId = runIds[0];
    assert.ok(runId);
    const plan = await kg.getPlan(planNodeId(runId));
    assert.equal(plan?.props['failedTurnId'], runId);
    assert.ok(stored.has(`turn|${runId}`));
  });

  it('a turn that completes leaves its plan unstamped', async () => {
    const { agentRuntime, kg, stored, runIds } = build(scriptedModel([text('Done.')]));
    for await (const _ev of agentRuntime.chatStream(input)) void _ev;
    const runId = runIds[0];
    assert.ok(runId);
    const plan = await kg.getPlan(planNodeId(runId));
    assert.equal(plan?.props['failedTurnId'], undefined);
    assert.equal(stored.has(`turn|${runId}`), false);
  });
});
