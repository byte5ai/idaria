/**
 * #2598 — a team member whose answer the Privacy Shield v4 rendered
 * server-side (`v4_render_answer`) hands the lead that rendered answer as its
 * model may see it, not the closing sentence its model wrote after the render.
 *
 * Before the fix the broker's readable view was the model's last own text
 * ("The values are in the table above."): the table and the sentence with the
 * values reached the person but never the lead. The fix: the shield reports
 * the render's model view (`PrivacyRenderedAnswer.modelText`, safe columns in
 * clear text, masked columns as `[masked]`), and the member's turn exports it
 * as its wire answer. Without it (an older shield, a rendered failure) the
 * turn exports what it did before. The broker runs a colleague through the
 * buffered turn (`agent.chat`), so that is the path pinned here.
 *
 * All names and values are fictional.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { PrivacyGuardService, PrivacyRenderedAnswer } from '@idaria/plugin-api';

import {
  installConsultationRuns,
  type ConsultationRunScope,
} from '../../packages/harness-orchestrator/src/consultation/consultationScope.js';
import { NativeToolRegistry } from '../../packages/harness-orchestrator/src/nativeToolRegistry.js';
import { Orchestrator } from '../../packages/harness-orchestrator/src/orchestrator.js';
import { turnContext } from '../../packages/harness-orchestrator/src/turnContext.js';
import { REQUEST, scriptedModel, text } from '../_helpers/replayTurnFixture.js';

// #2697 — the consultation opener is a boot handle; this test process takes it.
const runAsConsultation = installConsultationRuns();

const CLOSING = 'The values for opportunity 48 are in the table above.';
const PROSE = 'Opportunity 48 at a glance:';
const REAL = `${PROSE}\n\n| Contact | Stage | Expected revenue |\n| --- | --- | --- |\n| Jana Beispiel | Proposition | 12000 |`;
const MODEL_VIEW = `${PROSE}\n\n| Contact | Stage | Expected revenue |\n| --- | --- | --- |\n| [masked] | Proposition | 12000 |`;

interface ShieldOptions {
  readonly rendered: PrivacyRenderedAnswer | undefined;
  /** What the surrogate count reports (ADR-0387 item 13). */
  readonly surrogates?: number;
}

function shield(options: ShieldOptions): PrivacyGuardService {
  return {
    async internToolResultV4(request: { toolName: string; rawResult: string }) {
      return { digestText: request.rawResult, datasetId: `ds-${request.toolName}` };
    },
    async runV4Tool() {
      return { resultText: '' };
    },
    async takeRenderedAnswerV4() {
      return options.rendered;
    },
    v4ToolSpecs() {
      return [];
    },
    async restorePromptPseudonyms(_turnId: string, value: string) {
      return value;
    },
    async countUnresolvedSurrogates() {
      return options.surrogates ?? 0;
    },
    async finalizeTurn() {
      return undefined;
    },
  } as unknown as PrivacyGuardService;
}

function rendered(extra: Partial<PrivacyRenderedAnswer> = {}): PrivacyRenderedAnswer {
  return { text: REAL, maskedValues: ['Jana Beispiel'], prose: PROSE, ...extra };
}

function member(service: PrivacyGuardService) {
  return new Orchestrator({
    provider: scriptedModel([text(CLOSING)]).provider,
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 3,
    domainTools: [],
    nativeToolRegistry: new NativeToolRegistry(),
    agentId: 'chancen',
    privacyGuard: () => service,
  });
}

function scope(): ConsultationRunScope {
  return {
    agentSlug: 'chancen',
    fromAgentSlug: 'vertrieb',
    fromTurnId: 'turn-lead',
    callId: 'call-1',
    allowedPluginIds: new Set<string>(),
    memoryAccess: 'none',
    readers: { kind: 'unknown' },
    result: {},
  };
}

const asked = (run: () => Promise<unknown>) =>
  turnContext.run({ turnId: '', turnDate: '2026-12-08' }, run);

describe('#2598 — the lead reads the member’s server-rendered answer as the member’s model may see it', () => {
  it('buffered turn: the wire answer is the render’s model view, not the closing sentence', async () => {
    const s = scope();
    const orchestrator = member(shield({ rendered: rendered({ modelText: MODEL_VIEW }) }));
    const result = await asked(() => runAsConsultation(s, () => orchestrator.runTurn({ userMessage: REQUEST.userMessage })));
    assert.equal((result as { answer: string }).answer, REAL, 'the person still gets the real values');
    assert.equal(s.result.shielded, true);
    assert.equal(s.result.wireAnswer, MODEL_VIEW);
    assert.equal(s.result.wireSurrogateFree, true);
    assert.doesNotMatch(s.result.wireAnswer ?? '', /Jana Beispiel/, 'no value the shield kept from the model');
  });

  it('a model view holding a surrogate is not vouched for (ADR-0387 item 13)', async () => {
    const s = scope();
    const orchestrator = member(shield({ rendered: rendered({ modelText: MODEL_VIEW }), surrogates: 1 }));
    await asked(() => runAsConsultation(s, () => orchestrator.runTurn({ userMessage: REQUEST.userMessage })));
    assert.equal(s.result.wireAnswer, MODEL_VIEW);
    assert.equal(s.result.wireSurrogateFree, false);
  });

  it('a shield without a model view, or a rendered failure, leaves the export as before', async () => {
    for (const answer of [rendered(), rendered({ modelText: MODEL_VIEW, isError: true })]) {
      const s = scope();
      const orchestrator = member(shield({ rendered: answer }));
      await asked(() => runAsConsultation(s, () => orchestrator.runTurn({ userMessage: REQUEST.userMessage })));
      assert.equal(s.result.wireAnswer, CLOSING);
    }
  });
});
