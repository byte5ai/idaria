import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import {
  claimWorkflowStepTurn,
  exportWorkflowStepLabels,
} from '@idaria/orchestrator/dist/discretion/workflowStepTurn.js';
import {
  createDiscretionTurnState,
  isWorkflowStepRunOf,
  workflowStepFor,
  type LabelSet,
  type WorkflowStepTurnScope,
} from '@idaria/orchestrator';

import { workflowStepTurns } from './_helpers/conductorActions.js';

const runAsWorkflowStep = workflowStepTurns.run;

// ADR 0438 §3 — only the turn a conductor agent step started answers into the
// run (and skips the people check at its end). Another turn of the same agent
// in the step's async context keeps its own guards.

const RUN_LABELS: LabelSet = { labels: [{ kind: 'source', system: 'odoo', restricted: false }] };
const scopeOf = (agentSlug = 'belegbert'): WorkflowStepTurnScope => ({ agentSlug, labels: RUN_LABELS, result: {} });

describe('workflow step turn — claimed states only (ADR 0438)', () => {
  it('a claimed state is the step turn; a foreign state in the same scope is not', async () => {
    const claimed = createDiscretionTurnState({});
    const foreign = createDiscretionTurnState({});
    await runAsWorkflowStep(scopeOf(), async () => {
      assert.equal(isWorkflowStepRunOf('belegbert', claimed), false, 'not before the claim');
      claimWorkflowStepTurn('belegbert', claimed);
      assert.equal(isWorkflowStepRunOf('belegbert', claimed), true);
      assert.equal(isWorkflowStepRunOf('belegbert', foreign), false);
      assert.equal(isWorkflowStepRunOf('belegbert', undefined), false);
      // Another agent's turn in the same async context is never the step turn.
      assert.equal(isWorkflowStepRunOf('kassenwart', claimed), false);
    });
    // Outside the scope nothing is a step turn, the claimed state included.
    assert.equal(isWorkflowStepRunOf('belegbert', claimed), false);
  });

  it("a claim in one step's scope does not carry into another step's scope", async () => {
    const state = createDiscretionTurnState({});
    await runAsWorkflowStep(scopeOf(), async () => claimWorkflowStepTurn('belegbert', state));
    await runAsWorkflowStep(scopeOf(), async () => {
      assert.equal(isWorkflowStepRunOf('belegbert', state), false);
    });
  });

  it('claiming outside a scope or for another agent is a no-op', async () => {
    const state = createDiscretionTurnState({});
    claimWorkflowStepTurn('belegbert', state);
    await runAsWorkflowStep(scopeOf(), async () => {
      claimWorkflowStepTurn('kassenwart', state);
      assert.equal(isWorkflowStepRunOf('belegbert', state), false);
      assert.equal(workflowStepFor('kassenwart'), undefined);
      assert.equal(workflowStepFor('belegbert')?.labels, RUN_LABELS);
    });
  });

  it('exports what the turn keeps and unions a second pass', async () => {
    const scope = scopeOf();
    await runAsWorkflowStep(scope, async () => {
      await exportWorkflowStepLabels('belegbert', createDiscretionTurnState({ initial: RUN_LABELS }));
      await exportWorkflowStepLabels('belegbert', createDiscretionTurnState({ initial: { labels: [{ kind: 'classification', class: 'salary' }] } }));
    });
    assert.deepEqual(scope.result.labels?.labels.map((l) => l.kind).sort(), ['classification', 'source']);
  });
});

describe('workflow step turn — one boot handle (ADR 0442)', () => {
  it('a second install throws and the package index exports no opener', async () => {
    const mod = await import('@idaria/orchestrator/dist/discretion/workflowStepTurn.js');
    assert.throws(() => mod.installWorkflowStepTurns(), /already installed/);
    assert.equal('runAsWorkflowStep' in mod, false);
    const index = await import('@idaria/orchestrator');
    assert.equal('installWorkflowStepTurns' in index, false);
    assert.equal('runAsWorkflowStep' in index, false);
    assert.equal('claimWorkflowStepTurn' in index, false);
    assert.equal('exportWorkflowStepLabels' in index, false);
  });
});
