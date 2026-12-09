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
