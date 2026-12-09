/**
 * ADR-0404 — every caller of `chat()` / `runTurn()` handles the two new
 * outcomes: a DEGRADED answer (a tool committed, a later step threw) is never
 * taken as a result and never repeated; a failed turn (`ChatTurnError`) keeps
 * its original detail in operator records only, joined by its reference.
 * The orchestrator side is pinned in `orchestrator/chatFailureContract.test.ts`.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  ChatTurnError,
  type ChatAgent,
  type ChatTurnResult,
  type SemanticAnswer,
} from '@idaria/channel-sdk';
import type { Step } from '@idaria/conductor-core';
import { unionLabels, type ConsultRequest, type OrchestratorRegistry, readersOf, turnContext } from '@idaria/orchestrator';
import type { AgentSpeaker } from '@idaria/plugin-api';

import {
  AnswerDetailsMemory,
  withAnswerDetailsRecall,
} from '../packages/harness-orchestrator/src/answerDetailsRecall.js';
import { IdentityGuard } from '../packages/harness-orchestrator/src/identityGuard/guard.js';
import { withIdentityGuard } from '../packages/harness-orchestrator/src/identityGuard/guardedChatAgent.js';
import { AgentAnswerEmitter, TemplateRegistry } from '../packages/harness-orchestrator/src/management/answerEmitter.js';
import { ConductorBuilderAgent } from '../src/conductor/builderAgent.js';
import { AgentStepIncompleteError, RealStepEffects } from '../src/conductor/realStepEffects.js';
import { runErrorFromThrow } from '../src/conductor/runError.js';
import {
  createConsultationBroker,
  type ConsultRegistryEntry,
  type ConsultationBrokerStore,
} from '../src/consultation/consultationBroker.js';
import type { ConsultationGrant } from '../src/consultation/consultationStore.js';
import { classifyTurnError } from '../src/platform/lastTurnOutcome.js';
import { publishRoutineAnswer } from '../src/plugins/routines/routineRunner.js';
import { createDataActionRunner } from '../src/triggers/dataActions.js';
import { createKernelExecutors } from '../src/triggers/kernelExecutors.js';
import type { TriggerStore } from '../src/triggers/triggerStore.js';
import type { Trigger } from '../src/triggers/types.js';
import { webPersonaDelivery } from './_helpers/contributionDelivery.js';
import { createVerifierHarness } from './_helpers/verifierServiceHarness.js';
import { approved } from './_helpers/verifierVerdictFixtures.js';
import { runAsConsultation } from './_helpers/kernelBootHandles.js';

const NOTICE = 'Dieser Turn wurde nicht abgeschlossen. Diese Aktionen waren bereits ausgeführt und sind wirksam: tool_a.';
const DEGRADED: SemanticAnswer = {
  text: NOTICE,
  degraded: true,
  committedTools: ['tool_a'],
  correlationId: 'ref-404',
};
const ORIGINAL = 'upstream 529 overloaded at https://api.internal.example';
const failed = (): ChatTurnError =>
  new ChatTurnError({ correlationId: 'ref-500', stage: 'model', cause: new Error(ORIGINAL) });

const lena: AgentSpeaker = { kind: 'agent', agentId: 'id-lena', slug: 'lena', displayName: 'Lena' };

/** An emitter whose judge blocks every sentence: anything it checks is withheld. */
function blockingEmitter(): AgentAnswerEmitter {
  return new AgentAnswerEmitter({
    speaker: lena,
    guard: () =>
      new IdentityGuard({
        speaker: lena,
        directory: [{ agentId: 'id-lena', slug: 'lena', displayName: 'Lena' }],
        judgeTimeoutMs: 20,
        judge: { judge: () => Promise.resolve({ verdict: 'block' as const }) },
      }),
    templates: new TemplateRegistry(),
    locale: () => 'de',
  });
}

const answering = (answer: SemanticAnswer | (() => SemanticAnswer)) => {
  let calls = 0;
  const agent = {
    async chat(): Promise<SemanticAnswer> {
      calls += 1;
      return typeof answer === 'function' ? answer() : answer;
    },
  } as unknown as ChatAgent;
  return { agent, calls: () => calls };
};

describe('ADR-0404 wrappers: a degraded notice is the harness text, kept as it is', () => {
  it('the identity guard neither judges nor withholds it', async () => {
    const { agent } = answering(DEGRADED);
    const out = await withIdentityGuard(agent, blockingEmitter()).chat({ userMessage: 'x' });
    assert.equal(out.text, NOTICE);
    assert.equal(out.degraded, true);
    assert.deepEqual(out.committedTools, ['tool_a']);
  });

  it('answer details forget the scope instead of recording the notice as an answer', async () => {
    const memory = new AnswerDetailsMemory();
    memory.record('s', { text: 'an earlier answer', speaker: lena });
    const { agent } = answering(DEGRADED);
    await withAnswerDetailsRecall(agent, memory).chat({ userMessage: 'x', sessionScope: 's' });
    assert.equal(memory.get('s'), undefined);
  });

  it('a routine publishes it as the agent\'s answer without the emitter rewriting it', async () => {
    const result: ChatTurnResult = { answer: NOTICE, toolCalls: 1, iterations: 2, degraded: true, committedTools: ['tool_a'], correlationId: 'ref-404' };
    const out = await publishRoutineAnswer(
      { runTurn: () => Promise.reject(new Error('unused')), emitter: blockingEmitter(), speaker: lena },
      result,
    );
    assert.equal(out.text, NOTICE);
    assert.deepEqual(out.speaker, lena);
    assert.equal(out.degraded, true);
  });

  it('the verifier delivers a degraded first pass without a verdict or a retry, expanded', async () => {
    const h = createVerifierHarness({
      mode: 'enforce',
      verdicts: [approved()],
      results: [
        { answer: '<turn-incomplete tools="tool_a" ref="ref-404"></turn-incomplete>', toolCalls: 1, iterations: 2, degraded: true, committedTools: ['tool_a'], correlationId: 'ref-404' },
      ],
    });
    const out = await h.service.chat({ userMessage: 'Bitte lege das Widget an', sessionScope: 's' });
    assert.equal(h.verifyInputs.length, 0, 'a degraded turn is not judged');
    assert.equal(h.runTurnInputs.length, 1, 'and not run again');
    assert.equal(out.degraded, true);
    assert.deepEqual(out.committedTools, ['tool_a']);
    assert.equal(out.text, 'expanded(tool_a)');
  });
});

describe('ADR-0404 kernel callers: a degraded turn is no result and is not repeated', () => {
  it('a workflow step fails with tool ids and the reference', async () => {
    const { agent, calls } = answering(DEGRADED);
    const registry = {
      get: (s: string) => (s === 'lena' ? { agent: { slug: 'lena', id: 'id-lena' }, built: { bundle: { agent } } } : undefined),
    } as unknown as OrchestratorRegistry;
    const effects = new RealStepEffects({ getRegistry: () => registry });
    const step = { id: 'ask', kind: 'agent', agentId: 'lena', prompt: 'do it' } as unknown as Step;
    await assert.rejects(
      effects.runAgentStep(step, {}, { runId: 'run-1', workflowId: 'wf-1' }),
      (err: unknown) => {
        assert.ok(err instanceof AgentStepIncompleteError);
        assert.match(err.message, /tool_a/);
        assert.match(err.message, /ref-404/);
        assert.doesNotMatch(err.message, /Dieser Turn/);
        return true;
      },
    );
    assert.equal(calls(), 1);
  });

  it('a failed workflow step records the original detail and the reference (operator record)', () => {
    const record = runErrorFromThrow(failed(), { stepKind: 'agent', ref: 'lena' });
    assert.equal(record.code, 'effect_threw');
    assert.match(record.message ?? '', /upstream 529 overloaded/);
    assert.equal(record.detail?.['correlationId'], 'ref-500');
    assert.equal(record.detail?.['turnStage'], 'model');
  });

  it('the conductor builder stops instead of running its self-correction attempt', async () => {
    const { agent, calls } = answering(DEGRADED);
    const registry = {
      instanceDefaultSlug: () => 'assistant',
      get: () => ({ built: { bundle: { agent } } }),
    } as unknown as OrchestratorRegistry;
    const builder = new ConductorBuilderAgent({ getRegistry: () => registry });
    await assert.rejects(() => builder.runTurn({ message: 'hi' }), /did not finish after tools had already run \(tool_a\), reference ref-404/);
    assert.equal(calls(), 1);
  });

  it('a consultation shows a failed contribution and runs no second attempt', async () => {
    const SALES = 'teams:19:sales@thread.v2';
    const salesReaders = readersOf(['u-sales-1']);
    const grant: ConsultationGrant = {
      fromAgentId: 'a', toAgentId: 'b', channelScope: null, allowedCapabilities: [], memoryAccess: 'none',
      disclosure: {}, maxCallsPerTurn: 2, maxCallsPerDay: 50, createdBy: 'op', createdAt: new Date(), updatedBy: null, updatedAt: new Date(),
    };
    const store: ConsultationBrokerStore = {
      getSwitches: async () => ({ consultable: true, mayConsult: true }),
      getGrant: async () => grant,
      startCall: async () => true,
      finishCall: async () => undefined,
      listActivePairs: async () => [{ fromSlug: 'anna', toSlug: 'ben' }],
    };
    const ben = answering(DEGRADED);
    const entry = (id: string, slug: string, agent: ChatAgent): ConsultRegistryEntry => ({
      agent: { id, slug, name: slug, identityLanguage: 'en' },
      plugins: [],
      built: { bundle: { agent } },
    });
    const registry = new Map([
      ['anna', entry('a', 'anna', {} as ChatAgent)],
      ['ben', entry('b', 'ben', ben.agent)],
    ]);
    const lines: string[] = [];
    const broker = createConsultationBroker({
      consultationRuns: runAsConsultation,
      getDelivery: webPersonaDelivery,
      store,
      getRegistry: () => registry,
      log: (line: string) => lines.push(line),
    });
    const teams = { channelType: 'teams', scope: { kind: 'conversation', conversationId: '19:sales@thread.v2' } } as const;
    const request: ConsultRequest = {
      fromAgentSlug: 'anna', fromTurnId: 't-1', toAgentSlug: 'ben', request: 'Lege das Angebot an.',
      callsThisTurn: 0, sequence: 1, origin: teams,
      labels: unionLabels([{ kind: 'context', key: SALES, readers: salesReaders }]),
      contextKey: SALES, readers: salesReaders,
    };
    const outcome = await turnContext.run(
      { turnId: 't-1', turnDate: '2026-12-07', audienceFloor: async () => ({ capabilities: new Set<string>() }) as never },
      () => broker.consult(request),
    );
    assert.equal(outcome.kind, 'answered');
    if (outcome.kind === 'answered') {
      assert.equal(outcome.contribution.status, 'failed');
      assert.ok(!outcome.contribution.text.includes(NOTICE), 'the notice is no contribution');
      // Not "could not answer": what ran stands, and asking again repeats it.
      assert.match(outcome.contribution.text, /already ran: tool_a/);
      assert.doesNotMatch(outcome.contribution.text, /right now/);
    }
    assert.equal(ben.calls(), 1, 'no second attempt after a committed tool');
    assert.ok(lines.some((l) => l.includes('incomplete after committed tools') && l.includes('ref-404')));
  });
});

describe('ADR-0404 trigger firings', () => {
  const trigger = {
    id: '22222222-2222-2222-2222-222222222222',
    agentSlug: 'erika',
    origin: 'agent',
    contextKind: 'conversation',
    contextId: 'teams:19:abc',
    deliveryChannel: 'teams',
    deliveryRef: { conversationId: '19:abc' },
    target: null,
    discretion: null,
    purpose: 'Rechnungen',
    until: new Date('2026-12-31T00:00:00Z'),
    maxRuns: 10,
    runs: 0,
    modelCallsPerFiring: 4,
  } as unknown as Trigger;
  const status = { purpose: 'Rechnungen', occurrence: { dueAt: '2026-12-07T10:00:00.000Z' }, checks: [], delivered: [] };

  function executors(agent: ChatAgent, sent: unknown[]) {
    return createKernelExecutors({
      store: {} as TriggerStore,
      dataActions: createDataActionRunner(() => new Map()),
      gate: {
        sendWindow: async () => ({ ok: true as const }),
        send: async (_t: unknown, message: unknown) => {
          sent.push(message);
          return { delivered: true as const };
        },
      },
      agentChat: () => agent,
    } as never);
  }

  it('a degraded firing delivers the notice and is recorded as failed with tool ids and reference', async () => {
    const sent: unknown[] = [];
    const out = await executors(answering(DEGRADED).agent, sent).turn(trigger, 'go', status);
    assert.equal(sent.length, 1, 'the recipients learn what already ran');
    assert.match(out.error ?? '', /tool_a/);
    assert.match(out.error ?? '', /ref-404/);
  });

  it('a failed firing records the original detail with the reference', async () => {
    const agent = { chat: () => Promise.reject(failed()) } as unknown as ChatAgent;
    const out = await executors(agent, []).turn(trigger, 'go', status);
    assert.equal(out.delivered, false);
    assert.match(out.error ?? '', /upstream 529 overloaded/);
    assert.match(out.error ?? '', /ref-500/);
  });
});

describe('ADR-0404 operator status card', () => {
  it('shows the original detail and the reference of a failed turn', () => {
    const outcome = classifyTurnError(failed());
    assert.equal(outcome.errorCode, 'orchestrator_failure');
    assert.match(outcome.errorMessage ?? '', /upstream 529 overloaded/);
    assert.match(outcome.errorMessage ?? '', /ref-500/);
  });
});
