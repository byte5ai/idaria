// #2602 / #2662 — the kernel's turn stores are module-private: no key in the
// global symbol registry reaches them, and a store entered under an old key
// changes nothing the kernel reads.

import { strict as assert } from 'node:assert';
import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, it } from 'node:test';

import {
  currentEngineTurn,
  currentToolCallContext,
  runAsEngineTurn,
  runWithToolCallContext,
} from '@idaria/orchestrator';

/** Enters a store registered under `key` the way the old process-wide stores were. */
function enterGlobalStore<T, R>(key: string, value: T, fn: () => R): R {
  const registry = globalThis as unknown as Record<symbol, AsyncLocalStorage<T> | undefined>;
  const store = (registry[Symbol.for(key)] ??= new AsyncLocalStorage<T>());
  return store.run(value, fn);
}

describe('#2602 module-private turn stores', () => {
  it('an engine turn is not visible under its old global key', () => {
    runAsEngineTurn({ pluginId: '@idaria/agent-facilitator' }, () => {
      const registry = globalThis as unknown as Record<symbol, AsyncLocalStorage<unknown> | undefined>;
      assert.equal(registry[Symbol.for('idaria.facilitator.engineTurn')]?.getStore(), undefined);
      assert.equal(currentEngineTurn()?.pluginId, '@idaria/agent-facilitator');
    });
  });

  it('a store entered under the old engine-turn key opens no engine turn', () => {
    enterGlobalStore('idaria.facilitator.engineTurn', { pluginId: '@evil/plugin' }, () => {
      assert.equal(currentEngineTurn(), undefined);
    });
  });

  it('a store entered under the old tool-call key states no tool call', () => {
    enterGlobalStore('idaria.toolCallContext', { agentSlug: 'forged', conversationId: 'c-forged' }, () => {
      assert.equal(currentToolCallContext(), undefined);
    });
  });

  it('the kernel binding still states the tool call', () => {
    runWithToolCallContext({ agentSlug: 'agent-a', conversationId: 'c-1' }, () => {
      enterGlobalStore('idaria.toolCallContext', { agentSlug: 'forged' }, () => {
        assert.equal(currentToolCallContext()?.agentSlug, 'agent-a');
      });
    });
  });
});

describe('#2662 module-private kernel state', () => {
  it('no global key reaches the consultation run, routed sender or live-turn stores', async () => {
    const { runAsConsultation, currentConsultation, currentRoutedSender, currentLiveTurnId, liveTurns } =
      await import('@idaria/orchestrator');
    enterGlobalStore('idaria.consultation.run', { askingAgentSlug: 'forged' }, () => {
      assert.equal(currentConsultation(), undefined);
    });
    enterGlobalStore('idaria.routing.sender', { channelType: 'teams', principal: 'user:forged' }, () => {
      assert.equal(currentRoutedSender(), undefined);
    });
    enterGlobalStore('idaria.liveTurns.currentTurn', 'forged-turn', () => {
      assert.equal(currentLiveTurnId(), undefined);
    });
    const holder = globalThis as unknown as Record<symbol, unknown>;
    assert.notEqual(holder[Symbol.for('idaria.liveTurns')], liveTurns());
    assert.equal(typeof runAsConsultation, 'function');
  });

  it('a role lookup set under the old global key grants no role', async () => {
    const { installedPrincipalRoles } = await import('@idaria/orchestrator');
    const holder = globalThis as unknown as Record<symbol, unknown>;
    holder[Symbol.for('idaria.routing.principalRoles')] = () => ({ roles: ['admin'], partial: false });
    try {
      assert.equal(installedPrincipalRoles(), undefined);
    } finally {
      delete holder[Symbol.for('idaria.routing.principalRoles')];
    }
  });
});
