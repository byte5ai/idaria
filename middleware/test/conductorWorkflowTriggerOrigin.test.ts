import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type { Step } from '@idaria/conductor-core';
import type { AgentRuntimeRegistry } from '@idaria/orchestrator';

import { RealStepEffects } from '../src/conductor/realStepEffects.js';
import type { StepMeta } from '../src/conductor/stepEffects.js';
import { workflowRunOrigin } from '../src/conductor/workflowTriggerSource.js';

/**
 * ADR 0435 §3 — a channel origin is sticky. A follow-up started by the end of a run that
 * a message to agent A's bot started must not let agent B act on it; the step rule reads
 * `triggerSource.origin` of a `'workflow'` run as the second line behind the router.
 */

function registry(ran: string[]): AgentRuntimeRegistry {
  const entryFor = (slug: string) => ({
    agent: { slug, id: `id-${slug}` },
    built: { bundle: { agent: { chat: async () => { ran.push(slug); return { text: `answered by ${slug}` }; } } } },
  });
  return {
    identityForChannel: () => undefined,
    identityOwnerFor: () => undefined,
    resolveByChannel: () => undefined,
    get: (slug: string) => entryFor(slug),
  } as unknown as AgentRuntimeRegistry;
}

const step = (agentId: string): Step => ({ id: 'remind', kind: 'agent', agentId, prompt: 'remind' }) as unknown as Step;

function meta(origin: StepMeta['triggerOrigin']): StepMeta {
  return { runId: 'run-2', triggerKind: 'workflow', triggerOrigin: origin };
}

describe('conductor — the origin rule on a follow-up run (ADR 0435)', () => {
  it('refuses an agent step of another agent than the one the chain was addressed to', async () => {
    const ran: string[] = [];
    const effects = new RealStepEffects({ getRegistry: () => registry(ran) });
    await assert.rejects(
      effects.runAgentStep(step('ledger-bot'), {}, meta({ eventId: 'teams.message.posted', addressedAgent: 'clerk' })),
      /began with a message to Agent 'clerk'/,
    );
    assert.deepEqual(ran, []);
  });

  it('runs the agent step of the addressed agent', async () => {
    const ran: string[] = [];
    const effects = new RealStepEffects({ getRegistry: () => registry(ran) });
    await effects.runAgentStep(step('clerk'), {}, meta({ eventId: 'teams.message.posted', addressedAgent: 'clerk' }));
    assert.deepEqual(ran, ['clerk']);
  });

  it('refuses every agent step when the addressed agent could not be established', async () => {
    const ran: string[] = [];
    const effects = new RealStepEffects({ getRegistry: () => registry(ran) });
    await assert.rejects(
      effects.runAgentStep(step('clerk'), {}, meta({ eventId: 'teams.message.posted', addressedAgent: null })),
      /could not be established/,
    );
    assert.deepEqual(ran, []);
  });

  it('leaves a chain that did not begin on a channel unbound', async () => {
    const ran: string[] = [];
    const effects = new RealStepEffects({ getRegistry: () => registry(ran) });
    await effects.runAgentStep(step('ledger-bot'), {}, meta(null));
    assert.deepEqual(ran, ['ledger-bot']);
  });

  it('reads an unreadable follow-up record as an origin with an unknown agent (fail closed)', () => {
    assert.deepEqual(workflowRunOrigin({ sourceRunId: 'x' }), { eventId: 'unknown', addressedAgent: null });
    assert.equal(
      workflowRunOrigin({
        sourceRunId: 'r1', sourceWorkflowId: 'w1', sourceWorkflowSlug: 'invoice-intake', outcome: 'completed',
        triggerId: 't', depth: 1, chain: ['w1'], origin: null,
      }),
      null,
    );
  });
});
