/**
 * Which plans cross-session recall offers under "Open plans": a plan with work
 * still to do (a pending or in-progress step, or a step its turn ended before
 * reaching), never one that ran to the end. Shared by `openPlansRecall.test.ts`
 * (in-memory graph) and `openPlansRecall.pg.test.ts` (Neon).
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { EmbeddingClient } from '@idaria/embeddings';
import { ContextRetriever } from '@idaria/orchestrator-extras';
import { finishPlan, startFirstStep, advanceStep } from '@idaria/plugin-plan-runner';
import {
  PLAN_STEP_NOT_REACHED_EVIDENCE,
  planNodeId,
  planStepNodeId,
  type KnowledgeGraph,
} from '@idaria/plugin-api';

const stubEmbedder: EmbeddingClient = {
  async embed(): Promise<number[]> {
    return [1, 0, 0, 0];
  },
};

type Status = 'pending' | 'in_progress' | 'done' | 'failed' | 'skipped';

/** One stored plan whose steps carry the given status and evidence. */
export async function seedPlan(
  kg: KnowledgeGraph,
  planId: string,
  scope: string,
  createdAt: string,
  steps: ReadonlyArray<{ status: Status; resultSummary?: string }>,
  opts: {
    strategy?: string;
    turnExternalId?: string;
    failedTurn?: { turnId: string; unprotected: boolean };
  } = {},
): Promise<void> {
  await kg.ingestPlan({
    planId,
    scope,
    createdAt,
    ...(opts.strategy !== undefined ? { strategy: opts.strategy } : {}),
    ...(opts.turnExternalId !== undefined ? { turnExternalId: opts.turnExternalId } : {}),
    ...(opts.failedTurn !== undefined ? { failedTurn: opts.failedTurn } : {}),
  });
  for (const [i, s] of steps.entries()) {
    await kg.upsertPlanStep({
      stepId: `${planId}-s${String(i)}`,
      planId,
      scope,
      goal: `${planId} step ${String(i)}`,
      order: i,
      status: s.status,
      ...(s.resultSummary !== undefined ? { resultSummary: s.resultSummary } : {}),
    });
  }
}

/** A plan the plan runner tracked through one turn: `workCalls` steps
 *  advanced by work calls, then closed at the turn's end. */
async function runTurn(
  kg: KnowledgeGraph,
  planId: string,
  scope: string,
  createdAt: string,
  goals: readonly string[],
  workCalls: number,
): Promise<void> {
  await kg.ingestPlan({
    planId,
    scope,
    createdAt,
    strategy: 'Evaluate the travel costs for Q3',
    turnExternalId: `turn:${scope}:1`,
  });
  for (const [i, goal] of goals.entries()) {
    await kg.upsertPlanStep({ stepId: `${planId}-s${String(i)}`, planId, scope, goal, order: i, status: 'pending' });
  }
  const state = {
    stepExternalIds: goals.map((_, i) => planStepNodeId(`${planId}-s${String(i)}`)),
    cursor: 0,
  };
  await startFirstStep(state, kg);
  for (let i = 0; i < workCalls; i++) {
    await advanceStep(state, kg, { resultSummary: 'create_spreadsheet: ok' });
  }
  await finishPlan(state, kg);
}

const GOALS = [
  'Create the travel cost spreadsheet',
  'Draw a bar chart of the travel costs',
  'Name the most expensive travel month',
] as const;

export function runContract(name: string, makeKg: () => Promise<KnowledgeGraph | undefined>): void {
  describe(`open plans in cross-session recall — ${name}`, () => {
    it('openOnly keeps plans with work left and drops finished or superseded ones', async (t) => {
      const kg = await makeKg();
      if (!kg) return t.skip('no test database');
      const done = { status: 'done', resultSummary: 'query_tool: ok' } as const;
      await seedPlan(kg, 'oc-pending', 'oc::a', '2026-06-01T10:00:00.000Z', [done, { status: 'pending' }]);
      await seedPlan(kg, 'oc-not-reached', 'oc::b', '2026-06-01T11:00:00.000Z', [
        done,
        { status: 'skipped', resultSummary: PLAN_STEP_NOT_REACHED_EVIDENCE },
      ]);
      await seedPlan(kg, 'oc-finished', 'oc::c', '2026-06-01T12:00:00.000Z', [done, done]);
      // A replan superseded the skipped step; the failed one is history.
      await seedPlan(kg, 'oc-superseded', 'oc::d', '2026-06-01T13:00:00.000Z', [
        done,
        { status: 'failed', resultSummary: 'boom' },
        { status: 'skipped' },
      ]);
      const open = await kg.listRecentPlans({ openOnly: true, limit: 10, agentScopePrefix: 'oc::' });
      assert.deepEqual(
        open.map((p) => p.props['planId']),
        ['oc-not-reached', 'oc-pending'],
      );
      const all = await kg.listRecentPlans({ openOnly: false, limit: 10, agentScopePrefix: 'oc::' });
      assert.equal(all.length, 4);
    });

    it('a later session sees a completed turn\'s unreached steps as an open plan, resuming at the first', async (t) => {
      const kg = await makeKg();
      if (!kg) return t.skip('no test database');
      // One work call: step 0 done, steps 1 and 2 closed as not reached.
      await runTurn(kg, 'rt-half', 'rt::earlier', '2026-06-02T10:00:00.000Z', GOALS, 1);
      // Every step ran: the plan is finished and stays out.
      await runTurn(kg, 'rt-full', 'rt::other', '2026-06-02T11:00:00.000Z', GOALS, 2);

      const steps = await kg.getPlanSteps(planNodeId('rt-half'));
      assert.deepEqual(
        steps.map((s) => s.props['status']),
        ['done', 'skipped', 'skipped'],
        'the turn end closed the unreached steps',
      );

      const retriever = new ContextRetriever(kg, {}, stubEmbedder);
      const result = await retriever.assembleForBudget({
        userMessage: 'What is still open from the travel cost evaluation?',
        agentId: 'rt',
        agentScopePrefix: 'rt::',
        sessionScope: 'rt::now',
        userId: 'alice',
        requireKnownPlanTurn: true,
      });
      assert.deepEqual(result.recalled.plans.map((p) => p.planId), [planNodeId('rt-half')]);
      const plan = result.recalled.plans[0]!;
      assert.deepEqual(plan.completedStepGoals, [GOALS[0]]);
      assert.deepEqual(plan.openStepGoals, [GOALS[1], GOALS[2]]);
      assert.equal(plan.doneCount, 1);
      assert.equal(plan.resumeFromInProgress, false);
      assert.match(result.text, /Aus früheren Sessions — offene Pläne/);
      assert.match(result.text, /Fortsetzen bei: Draw a bar chart of the travel costs/);
      assert.match(
        result.text,
        /NICHT wiederholen\): Create the travel cost spreadsheet\. Fortsetzen/,
        'only the step that ran is shown as done',
      );
    });

    it('a failed turn\'s unstamped plan, left with open steps and no turn, is recalled only where no known turn is required', async (t) => {
      const kg = await makeKg();
      if (!kg) return t.skip('no test database');
      await seedPlan(
        kg,
        'ft-failed',
        'ft::earlier',
        '2026-06-03T10:00:00.000Z',
        [{ status: 'done', resultSummary: 'create_spreadsheet: ok' }, { status: 'in_progress' }, { status: 'pending' }],
        { strategy: 'Evaluate the travel costs for Q3' },
      );
      const retriever = new ContextRetriever(kg, {}, stubEmbedder);
      const ask = (requireKnownPlanTurn: boolean) =>
        retriever.assembleForBudget({
          userMessage: 'What is still open from the travel cost evaluation?',
          agentId: 'ft',
          agentScopePrefix: 'ft::',
          sessionScope: 'ft::now',
          userId: 'alice',
          ...(requireKnownPlanTurn ? { requireKnownPlanTurn: true } : {}),
        });
      const recalled = (await ask(false)).recalled.plans;
      assert.deepEqual(recalled.map((p) => p.planId), [planNodeId('ft-failed')]);
      assert.equal(recalled[0]!.openStepGoals[0], 'ft-failed step 1');
      assert.equal(recalled[0]!.resumeFromInProgress, true);
      // Under discretion its readers are unknown: it stays out.
      assert.equal((await ask(true)).recalled.plans.length, 0);
      // Under a shield its provenance is unknown: it stays out.
      assert.equal((await kg.listRecentPlans({ excludeUnprotected: true, agentScopePrefix: 'ft::' })).length, 0);
    });

    it('a failed turn\'s plan stamped with its readers is recalled under discretion and, when shielded, under a shield', async (t) => {
      const kg = await makeKg();
      if (!kg) return t.skip('no test database');
      const steps = [{ status: 'done', resultSummary: 'create_spreadsheet: ok' }, { status: 'pending' }] as const;
      await seedPlan(kg, 'fs-shielded', 'fs::earlier', '2026-06-04T10:00:00.000Z', steps, {
        strategy: 'Evaluate the travel costs for Q3',
        failedTurn: { turnId: 'run-shielded', unprotected: false },
      });
      await seedPlan(kg, 'fs-unshielded', 'fs::other', '2026-06-04T11:00:00.000Z', steps, {
        strategy: 'Evaluate the travel costs for Q3',
        failedTurn: { turnId: 'run-unshielded', unprotected: true },
      });
      const retriever = new ContextRetriever(kg, {}, stubEmbedder);
      const ask = (excludeUnprotected: boolean) =>
        retriever.assembleForBudget({
          userMessage: 'What is still open from the travel cost evaluation?',
          agentId: 'fs',
          agentScopePrefix: 'fs::',
          sessionScope: 'fs::now',
          userId: 'alice',
          requireKnownPlanTurn: true,
          ...(excludeUnprotected ? { excludeUnprotected: true } : {}),
        });
      // Its labels are kept under the failed run's id: recall brings them.
      const recalled = (await ask(false)).recalled.plans;
      assert.deepEqual(
        recalled.map((p) => [p.planId, p.turnId]),
        [
          [planNodeId('fs-unshielded'), 'run-unshielded'],
          [planNodeId('fs-shielded'), 'run-shielded'],
        ],
      );
      // Under a shield only the plan of a turn that ran shielded.
      assert.deepEqual(
        (await ask(true)).recalled.plans.map((p) => p.planId),
        [planNodeId('fs-shielded')],
      );
    });

    it('a plan stamped unprotected stays out under a shield, also once linked to a protected Turn', async (t) => {
      const kg = await makeKg();
      if (!kg) return t.skip('no test database');
      const createdAt = '2026-06-04T10:00:00.000Z';
      await seedPlan(kg, 'fu-open', 'fu::earlier', createdAt, [{ status: 'pending' }], {
        failedTurn: { turnId: 'run-open', unprotected: true },
      });
      const turn = await kg.ingestTurn({
        scope: 'fu::later',
        time: '2026-06-04T12:00:00.000Z',
        userMessage: 'Go on with the travel costs',
        assistantAnswer: 'On it.',
        entityRefs: [],
      });
      await kg.ingestPlan({ planId: 'fu-open', scope: 'fu::earlier', createdAt, turnExternalId: turn.turnId });
      assert.equal((await kg.listRecentPlans({ agentScopePrefix: 'fu::' })).length, 1);
      assert.equal((await kg.listRecentPlans({ excludeUnprotected: true, agentScopePrefix: 'fu::' })).length, 0);
    });
  });
}
