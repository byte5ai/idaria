/**
 * #2611 / ADR-0428 — a plan step keeps the tool result text only while the
 * turn's agent's automatic memory switch reads on. The kernel holds it at the
 * bounded `knowledgeGraph@1` the plan runner writes through.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { InMemoryKnowledgeGraph } from '@idaria/knowledge-graph-inmemory';
import { type GraphReadScope } from '@idaria/orchestrator';
import {
  PLAN_STEP_ANSWER_EVIDENCE,
  isEvidencedPlanStepDone,
  planNodeId,
  type KnowledgeGraph,
  type LlmCompleteResult,
  type PluginContext,
} from '@idaria/plugin-api';
import { activate } from '@idaria/plugin-plan-runner';

import { boundKnowledgeGraph } from '../src/platform/boundedGraphServices.js';
import {
  PLAN_STEP_RESULT_WITHHELD,
  withoutResultText,
  type PlanAutoMemoryReader,
} from '../src/platform/planStepEvidence.js';
import { inKernelAgentTurn } from './_helpers/kernelAgentTurn.js';

const PLUGIN = '@idaria/plugin-plan-runner';
const STEPS = '[{"goal":"gather","dependsOn":[]},{"goal":"compute","dependsOn":[0]}]';
const SECRET = 'salary of employee 9 is 5400 EUR';

type Hook = (hookCtx: unknown, payload: unknown) => Promise<unknown>;

async function planRunner(reader: PlanAutoMemoryReader | undefined) {
  const raw = new InMemoryKnowledgeGraph();
  const hooks = new Map<string, Hook>();
  const services: Record<string, unknown> = {
    turnHookRegistry: {
      register: (point: string, entry: { hook: Hook }) => {
        hooks.set(point, entry.hook);
        return () => undefined;
      },
    },
    knowledgeGraph: boundKnowledgeGraph(raw as unknown as KnowledgeGraph, PLUGIN, [], reader),
  };
  const config: Record<string, unknown> = { enabled: 'on', mapStepsAtTurnEnd: 'off' };
  const ctx = {
    log: () => undefined,
    config: { get: (key: string) => config[key] },
    services: { get: (name: string) => services[name] },
    llm: {
      complete: async (): Promise<LlmCompleteResult> =>
        ({ text: STEPS, stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1 } }) as unknown as LlmCompleteResult,
    },
  } as unknown as PluginContext;
  const handle = await activate(ctx);
  return { raw, hooks, handle };
}

const BOUND: GraphReadScope = { kind: 'user', userId: 'u-a', agentScopePrefix: 'atlas::', ownScope: 'atlas::web-1' };
const hookCtx = { turnId: 't-1', agentSlug: 'atlas', sessionScope: 'web-1' };

async function stepsAfterOneToolCall(reader: PlanAutoMemoryReader | undefined) {
  const { raw, hooks, handle } = await planRunner(reader);
  await inKernelAgentTurn(
    { turnId: 't-1', turnDate: '2026-12-09', agentSlug: 'atlas', sessionScope: 'web-1', graphReadScope: { value: BOUND } },
    async () => {
      await hooks.get('onBeforeTurn')!(hookCtx, { userMessage: 'Bitte in Schritten', planHint: 'plan' });
      await hooks.get('onAfterToolCall')!(hookCtx, { toolName: 'query_odoo', toolResult: SECRET });
      await hooks.get('onAfterTurn')!(hookCtx, { turnExternalId: 'turn:atlas::web-1:1', assistantAnswer: 'Fertig.' });
    },
  );
  await handle.close();
  return raw.getPlanSteps(planNodeId('t-1'));
}

describe('#2611 · plan step summaries follow the automatic memory switch', () => {
  it('off: the step keeps the tool name and status, no result text', async () => {
    const asked: string[] = [];
    const steps = await stepsAfterOneToolCall(async (slug) => {
      asked.push(slug);
      return false;
    });
    assert.equal(steps[0]!.props['status'], 'done');
    assert.equal(steps[0]!.props['resultSummary'], 'query_odoo:');
    assert.ok(isEvidencedPlanStepDone(steps[0]!.props), 'still evidenced done for plan recall');
    assert.equal(steps[1]!.props['resultSummary'], PLAN_STEP_ANSWER_EVIDENCE);
    assert.ok(!JSON.stringify(steps.map((s) => s.props)).includes('5400'));
    assert.ok(asked.every((slug) => slug === 'atlas'), 'reads the turn’s agent');
  });

  for (const [label, reader] of [
    ['unreadable', async () => undefined],
    ['read fails', async () => Promise.reject(new Error('db down'))],
    ['no reader', undefined],
  ] as const) {
    it(`${label}: fail closed, no result text`, async () => {
      const steps = await stepsAfterOneToolCall(reader as PlanAutoMemoryReader | undefined);
      assert.equal(steps[0]!.props['resultSummary'], 'query_odoo:');
    });
  }

  it('on: unchanged, the step keeps the summary with result text', async () => {
    const steps = await stepsAfterOneToolCall(async () => true);
    assert.equal(steps[0]!.props['resultSummary'], `query_odoo: ${SECRET}`);
  });

  it('withoutResultText keeps a tool label, the answer evidence, and withholds the rest', () => {
    assert.equal(withoutResultText('memory: note'), 'memory:', 'bookkeeping check keeps working');
    assert.equal(withoutResultText('query_odoo:'), 'query_odoo:');
    assert.equal(withoutResultText('DE89370400440532013000'), PLAN_STEP_RESULT_WITHHELD, 'a bare word may be result text');
    assert.equal(withoutResultText('id:4711'), PLAN_STEP_RESULT_WITHHELD);
    assert.equal(withoutResultText(PLAN_STEP_ANSWER_EVIDENCE), PLAN_STEP_ANSWER_EVIDENCE);
    assert.equal(withoutResultText('fact check blocked: the salary is 5400'), PLAN_STEP_RESULT_WITHHELD);
    assert.equal(withoutResultText('Salary 5400 EUR, paid'), PLAN_STEP_RESULT_WITHHELD);
  });
});
