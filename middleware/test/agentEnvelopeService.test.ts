/**
 * Spec 2042 §5.2 / INV-7 — `agentEnvelope@1`: the envelope of one agent, by
 * id, for a system module working on its behalf (the canvas presentation
 * helper). A lookup without a model; an agent that cannot serve has no
 * envelope, and no other agent is ever handed out in its place. Only system
 * modules get the service.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { AGENT_ENVELOPE_SERVICE_NAME, type AgentEnvelopeResolver } from '@idaria/plugin-api';

import {
  AgentEnvelopeRefusedError,
  agentEnvelopeService,
  createAgentEnvelopeResolver,
} from '../src/platform/agentEnvelopeService.js';
import { ServiceRegistry } from '../src/platform/serviceRegistry.js';

/** A built agent that holds exactly `held` (the orchestrator's grant check). */
function built(chat: string, held: readonly string[] = []) {
  return {
    bundle: { agent: chat },
    orchestrator: { holdsPlugin: (pluginId: string) => held.includes(pluginId) },
  };
}

const agents = {
  'id-mira': { agent: { id: 'id-mira', status: 'enabled' }, built: built('mira-chat', ['@idaria/canvas-publish']) },
  'id-off': { agent: { id: 'id-off', status: 'disabled' }, built: built('off-chat', ['@idaria/canvas-publish']) },
} as const;
const source = { getById: (id: string) => agents[id as keyof typeof agents] };

describe('agentEnvelope@1', () => {
  it('resolves an enabled agent by id to its own chat agent', () => {
    const resolver = createAgentEnvelopeResolver(() => source);
    const envelope = resolver.resolve('id-mira');
    assert.equal(envelope?.agentId, 'id-mira');
    assert.equal(envelope?.agent, 'mira-chat');
  });

  it('answers holdsPlugin with the grant check of the agent as it is now (ADR 0413)', () => {
    let current: Record<string, unknown> = { 'id-mira': agents['id-mira'] };
    const live = { getById: (id: string) => current[id] as (typeof agents)['id-mira'] | undefined };
    const envelope = createAgentEnvelopeResolver(() => live).resolve('id-mira');
    assert.equal(envelope?.holdsPlugin?.('@idaria/canvas-publish'), true);
    assert.equal(envelope?.holdsPlugin?.('@acme/other'), false);
    assert.equal(envelope?.holdsPlugin?.(''), false);
    // a grant change rebuilds the agent: the envelope asks the rebuilt one
    current = { 'id-mira': { agent: { id: 'id-mira', status: 'enabled' }, built: built('mira-chat') } };
    assert.equal(envelope?.holdsPlugin?.('@idaria/canvas-publish'), false);
    // an agent that cannot serve any more holds nothing
    current = { 'id-mira': agents['id-off'] };
    assert.equal(envelope?.holdsPlugin?.('@idaria/canvas-publish'), false);
    current = {};
    assert.equal(envelope?.holdsPlugin?.('@idaria/canvas-publish'), false);
  });

  it('has no envelope for an unknown, disabled or empty id, and none without a registry', () => {
    const resolver = createAgentEnvelopeResolver(() => source);
    assert.equal(resolver.resolve('id-unknown'), undefined);
    assert.equal(resolver.resolve('id-off'), undefined);
    assert.equal(resolver.resolve(''), undefined);
    assert.equal(createAgentEnvelopeResolver(() => undefined).resolve('id-mira'), undefined);
  });

  it('never answers with another agent', () => {
    const lying = { getById: () => agents['id-mira'] };
    assert.equal(createAgentEnvelopeResolver(() => lying).resolve('id-other'), undefined);
  });

  it('is given to system modules only', () => {
    const kinds: Record<string, string> = {
      '@idaria/ui-orchestrator': 'system-module',
      '@idaria/legacy-ext': 'extension',
      '@acme/tool': 'tool',
    };
    const registry = new ServiceRegistry();
    registry.provide(
      AGENT_ENVELOPE_SERVICE_NAME,
      agentEnvelopeService<string>((id) => kinds[id] as never, () => source, (agent) => `facade of ${agent}`),
    );
    const caller = (id: string) => ({ agentId: id, pluginId: id });
    const forHelper = registry.get<AgentEnvelopeResolver>(AGENT_ENVELOPE_SERVICE_NAME, caller('@idaria/ui-orchestrator'));
    assert.equal(forHelper?.resolve('id-mira')?.agentId, 'id-mira');
    // #2550 — the caller gets the facade the kernel built, never the agent itself
    assert.equal(forHelper?.resolve('id-mira')?.agent, 'facade of mira-chat');
    // ADR 0413 — the facade envelope keeps the grant question
    assert.equal(forHelper?.resolve('id-mira')?.holdsPlugin?.('@idaria/canvas-publish'), true);
    assert.ok(Object.isFrozen(forHelper?.resolve('id-mira')));
    assert.ok(registry.get(AGENT_ENVELOPE_SERVICE_NAME, caller('@idaria/legacy-ext')));
    for (const id of ['@acme/tool', '@acme/unknown']) {
      assert.throws(
        () => registry.get(AGENT_ENVELOPE_SERVICE_NAME, caller(id)),
        (err: unknown) => err instanceof AgentEnvelopeRefusedError,
        id,
      );
    }
  });
});
