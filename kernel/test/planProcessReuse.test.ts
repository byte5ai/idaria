import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import { InMemoryKnowledgeGraph } from '@idaria/knowledge-graph-inmemory';
import { planNodeId, PROCESS_MEMORY_SERVICE_NAME } from '@idaria/plugin-api';
import type {
  LlmCompleteResult,
  PluginContext,
  ProcessMemoryService,
  ProcessQueryHit,
  ProcessRecord,
} from '@idaria/plugin-api';
import type { TurnHook, TurnHookPoint } from '@idaria/orchestrator';
import {
  activate,
  materializePlanFromSteps,
  pickReusableProcess,
  restatesProcessSteps,
} from '@idaria/plugin-plan-runner';

// Process reuse: a matching learned process is materialised straight from its
// stored steps (no LLM), and the picker only reuses on a confident hit.

const NOW = '2026-06-09T12:00:00.000Z';

function record(over: Partial<ProcessRecord> = {}): ProcessRecord {
  return {
    id: 'process:sess-A:backend-deploy',
    scope: 'sess-A',
    title: 'Backend: Deploy to staging',
    steps: ['Build the image', 'Push to registry', 'Roll the deployment'],
    visibility: 'team',
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

/** Minimal ProcessMemoryService stub — only `query` is exercised. */
function stubProcessMemory(
  hits: readonly ProcessQueryHit[] | (() => Promise<never>),
): Pick<ProcessMemoryService, 'query'> {
  return {
    query: typeof hits === 'function' ? hits : async () => hits,
  };
}

describe('materializePlanFromSteps', () => {
  it('persists a Plan + ordered steps from process steps, no LLM', async () => {
    const kg = new InMemoryKnowledgeGraph();
    const result = await materializePlanFromSteps({
      planId: 't1',
      scope: 'sess-A',
      userMessage: 'deploy the backend',
      createdAt: NOW,
      kg,
      steps: ['Build the image', 'Push to registry', 'Roll the deployment'],
      processTitle: 'Backend: Deploy to staging',
    });
    assert.ok(result);
    assert.equal(result.stepCount, 3);

    const plan = await kg.getPlan(planNodeId('t1'));
    assert.equal(plan?.props['createdBy'], 'process');
    assert.equal(
      plan?.props['strategy'],
      'Reused stored process: Backend: Deploy to staging',
    );

    const steps = await kg.getPlanSteps(planNodeId('t1'));
    assert.deepEqual(
      steps.map((s) => s.props['goal']),
      ['Build the image', 'Push to registry', 'Roll the deployment'],
    );
    assert.ok(steps.every((s) => s.props['status'] === 'pending'));
  });

  it('skips blank steps and returns null when nothing remains', async () => {
    const kg = new InMemoryKnowledgeGraph();
    const trimmed = await materializePlanFromSteps({
      planId: 't2',
      scope: 'sess-A',
      userMessage: 'x',
      createdAt: NOW,
      kg,
      steps: ['  ', 'Real step', ''],
      processTitle: 'X: Y',
    });
    assert.equal(trimmed?.stepCount, 1);

    const empty = await materializePlanFromSteps({
      planId: 't3',
      scope: 'sess-A',
      userMessage: 'x',
      createdAt: NOW,
      kg,
      steps: ['', '   '],
      processTitle: 'X: Y',
    });
    assert.equal(empty, null);
  });
});

describe('pickReusableProcess', () => {
  it('reuses the top hit when it clears the threshold', async () => {
    const svc = stubProcessMemory([{ record: record(), score: 0.82 }]);
    const reuse = await pickReusableProcess(svc, 'deploy backend', 0.6);
    assert.equal(reuse?.id, 'process:sess-A:backend-deploy');
    assert.equal(reuse?.title, 'Backend: Deploy to staging');
    assert.equal(reuse?.steps.length, 3);
  });

  it('does not reuse a hit below the threshold', async () => {
    const svc = stubProcessMemory([{ record: record(), score: 0.4 }]);
    assert.equal(await pickReusableProcess(svc, 'something else', 0.6), null);
  });

  it('does not reuse a step-less process', async () => {
    const svc = stubProcessMemory([{ record: record({ steps: [] }), score: 0.95 }]);
    assert.equal(await pickReusableProcess(svc, 'deploy', 0.6), null);
  });

  it('returns null on no hits and on a query error (fall through to LLM)', async () => {
    assert.equal(await pickReusableProcess(stubProcessMemory([]), 'q', 0.6), null);
    const throwing = stubProcessMemory(async () => {
      throw new Error('process store down');
    });
    assert.equal(await pickReusableProcess(throwing, 'q', 0.6), null);
  });
});

// A message that hands a procedure over to be stored or corrected lists its
// steps, so it matches the stored copy of that procedure as well as a request
// to run it does. Its steps are content, not the turn's work (TRN-14).

const FUEL_STEPS = [
  'Create an Excel sheet with date, litres and amount',
  'Calculate the total and the price per litre',
  'Draw a bar chart of the amounts',
  'Summarise the result in two sentences',
];
const FUEL_TITLE = 'Fleet: evaluate fuel receipts';
const STORE_MESSAGE =
  'Please remember this procedure as a fixed process for the team, title "Fleet: evaluate fuel receipts": ' +
  '1. Create an Excel sheet with date, litres and amount. 2. Calculate the total and the price per litre. ' +
  '3. Draw a bar chart of the amounts. 4. Summarise the result in two sentences.';
const CORRECTED_MESSAGE =
  'Remember this procedure, title "Fleet: evaluate fuel receipts": 1. Create an Excel sheet with date, ' +
  'litres and amount. 2. Calculate the total and the price per litre. 3. Flag every receipt above 150 euros. ' +
  '4. Draw a bar chart of the amounts. 5. Summarise the result in two sentences.';
const RUN_MESSAGE = 'Please evaluate the fuel receipts of the fleet for November.';

describe('restatesProcessSteps', () => {
  it('is true for a message that lists the stored steps, also in a corrected version', () => {
    assert.equal(restatesProcessSteps(STORE_MESSAGE, FUEL_STEPS), true);
    assert.equal(restatesProcessSteps(CORRECTED_MESSAGE, FUEL_STEPS), true);
  });

  it('tolerates the rewording a step gets when it is stored', () => {
    assert.equal(
      restatesProcessSteps(STORE_MESSAGE, [
        'Create Excel sheet (date, litres, amount)',
        'Calculate total and price per litre',
        'Draw bar chart of the amounts',
        'Summarise the result in two sentences',
      ]),
      true,
    );
  });

  it('is false for a request that names the process without its steps', () => {
    assert.equal(restatesProcessSteps(RUN_MESSAGE, FUEL_STEPS), false);
    assert.equal(restatesProcessSteps('Run "Fleet: evaluate fuel receipts" for last week.', FUEL_STEPS), false);
    assert.equal(restatesProcessSteps('deploy the backend', record().steps), false);
  });

  it('is false when fewer than half of the steps are in the message, and for no steps', () => {
    assert.equal(
      restatesProcessSteps('Evaluate the fuel receipts and draw a bar chart of the amounts.', FUEL_STEPS),
      false,
    );
    assert.equal(restatesProcessSteps(STORE_MESSAGE, []), false);
    assert.equal(restatesProcessSteps(STORE_MESSAGE, ['  ', '…']), false);
  });
});

describe('pickReusableProcess × a message that restates the steps', () => {
  const svc = stubProcessMemory([
    { record: record({ title: FUEL_TITLE, steps: FUEL_STEPS }), score: 0.93 },
  ]);

  it('does not reuse the process for the message that stores it', async () => {
    assert.equal(await pickReusableProcess(svc, STORE_MESSAGE, 0.6), null);
    assert.equal(await pickReusableProcess(svc, CORRECTED_MESSAGE, 0.6), null);
  });

  it('reuses it for a request to run it', async () => {
    const reuse = await pickReusableProcess(svc, RUN_MESSAGE, 0.6);
    assert.equal(reuse?.title, FUEL_TITLE);
    assert.deepEqual(reuse?.steps, FUEL_STEPS);
  });
});

interface World {
  readonly beforeTurn: TurnHook;
  readonly afterToolCall: TurnHook;
  readonly afterTurn: TurnHook;
  readonly llmCalls: number;
  readonly logs: string[];
  readonly kg: InMemoryKnowledgeGraph;
  close(): Promise<void>;
}

/** The real plugin on the in-memory graph, with a process store that returns
 *  the stored fuel-receipt process as a confident hit for every query. The
 *  LLM answers call by call from `answers` and counts the calls. */
async function buildWorld(answers: readonly string[]): Promise<World> {
  const hooks = new Map<TurnHookPoint, TurnHook>();
  const kg = new InMemoryKnowledgeGraph();
  const logs: string[] = [];
  const counter = { calls: 0 };
  const config: Record<string, unknown> = {
    enabled: 'on',
    gcDuplicatePlans: 'off',
    mapStepsAtTurnEnd: 'off',
  };
  const services: Record<string, unknown> = {
    turnHookRegistry: {
      register: (point: TurnHookPoint, reg: { hook: TurnHook }) => {
        hooks.set(point, reg.hook);
        return () => undefined;
      },
    },
    knowledgeGraph: kg,
    [PROCESS_MEMORY_SERVICE_NAME]: stubProcessMemory([
      { record: record({ title: FUEL_TITLE, steps: FUEL_STEPS }), score: 0.93 },
    ]),
  };
  const ctx = {
    log: (line: string) => logs.push(line),
    config: { get: (key: string) => config[key] },
    services: { get: (name: string) => services[name] },
    llm: {
      complete: async (): Promise<LlmCompleteResult> => ({
        text: answers[counter.calls++] ?? '',
        model: 'claude-haiku-4-5',
        inputTokens: 1,
        outputTokens: 1,
        finishReason: 'stop',
        stopReason: 'end_turn',
      }),
    },
  } as unknown as PluginContext;
  const handle = await activate(ctx);
  const hook = (point: TurnHookPoint): TurnHook => {
    const h = hooks.get(point);
    assert.ok(h, `the plugin registered ${point}`);
    return h;
  };
  return {
    beforeTurn: hook('onBeforeTurn'),
    afterToolCall: hook('onAfterToolCall'),
    afterTurn: hook('onAfterTurn'),
    get llmCalls() {
      return counter.calls;
    },
    logs,
    kg,
    close: () => handle.close(),
  };
}

describe('plan-runner onBeforeTurn × a stored process the message restates', () => {
  const hookCtx = { turnId: 'turn-store-again', sessionScope: 'sess-store-again' };

  it('storing the procedure again plans none of its steps: the gate decides, DIRECT → no plan', async () => {
    const w = await buildWorld(['DIRECT']);
    try {
      const annotations = await w.beforeTurn(hookCtx, { userMessage: STORE_MESSAGE });
      assert.equal(annotations, undefined, 'no plan card');
      assert.equal(w.llmCalls, 1, 'the gate was asked');
      assert.equal(await w.kg.getPlan(planNodeId(hookCtx.turnId)), null);
      assert.ok(!w.logs.some((l) => l.includes('reused process')));
    } finally {
      await w.close();
    }
  });

  it('a corrected version of the procedure gets the planner\'s single save step, not the stored steps', async () => {
    const w = await buildWorld(['[{"goal":"Save the procedure","dependsOn":[]}]']);
    try {
      await w.beforeTurn(hookCtx, { userMessage: CORRECTED_MESSAGE, planHint: 'plan' });
      const steps = await w.kg.getPlanSteps(planNodeId(hookCtx.turnId));
      assert.deepEqual(steps.map((s) => s.props['goal']), ['Save the procedure']);
      const plan = await w.kg.getPlan(planNodeId(hookCtx.turnId));
      assert.equal(plan?.props['createdBy'], 'gate');
    } finally {
      await w.close();
    }
  });

  it('a fast-lane `direct` verdict for the storing message ends without a plan and without a model call', async () => {
    const w = await buildWorld([]);
    try {
      const annotations = await w.beforeTurn(hookCtx, { userMessage: STORE_MESSAGE, planHint: 'direct' });
      assert.equal(annotations, undefined);
      assert.equal(w.llmCalls, 0);
      assert.equal(await w.kg.getPlan(planNodeId(hookCtx.turnId)), null);
    } finally {
      await w.close();
    }
  });

  it('a request to run the stored process is still reused, without a model call', async () => {
    const w = await buildWorld([]);
    try {
      const annotations = await w.beforeTurn(hookCtx, { userMessage: RUN_MESSAGE, planHint: 'direct' });
      assert.ok(Array.isArray(annotations) && annotations.length === 1, 'the plan annotation');
      assert.equal(w.llmCalls, 0, 'neither gate nor planner');
      const plan = await w.kg.getPlan(planNodeId(hookCtx.turnId));
      assert.equal(plan?.props['createdBy'], 'process');
      const steps = await w.kg.getPlanSteps(planNodeId(hookCtx.turnId));
      assert.deepEqual(steps.map((s) => s.props['goal']), FUEL_STEPS);
      assert.ok(w.logs.some((l) => l.includes('reused process') && l.includes('4 steps')));
    } finally {
      await w.close();
    }
  });
});
