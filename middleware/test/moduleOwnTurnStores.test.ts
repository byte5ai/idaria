// #2602 / #2662 — the kernel's turn stores are module-private: no key in the
// global symbol registry reaches them, and a store entered under an old key
// changes nothing the kernel reads.
// #2696 / #2697 (ADR 0442) — the remaining slots too, and their writers and
// openers are one-time boot handles that the package index does not export.

import { strict as assert } from 'node:assert';
import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, it } from 'node:test';

import * as orchestratorIndex from '@idaria/orchestrator';
import {
  cliProfileDir,
  currentEngineTurn,
  currentToolCallContext,
  getArchetype,
  type ArchetypeDescriptor,
} from '@idaria/orchestrator';
import { installCliProfile } from '@idaria/orchestrator/dist/cliProfile.js';
import { installConsultationRuns } from '@idaria/orchestrator/dist/consultation/consultationScope.js';
import { installEngineTurns } from '@idaria/orchestrator/dist/facilitatorAgent.js';
import { installArchetypeRegistry } from '@idaria/orchestrator/dist/registry/archetype.js';
import { installRouterLookups } from '@idaria/orchestrator/dist/routing/managementRouter.js';
import { installToolCallContext } from '@idaria/orchestrator/dist/toolCallContext.js';

import { inCliToolCall } from './_helpers/cliToolCallBinding.js';
import { runAsEngineTurn } from './_helpers/kernelBootHandles.js';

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

  it('the kernel binding still states the tool call', async () => {
    const turn = { userMessage: 'x', origin: { channelType: 'teams', scope: { kind: 'conversation', conversationId: 'c-1' } } };
    await inCliToolCall('agent-a', turn as never, () => {
      enterGlobalStore('idaria.toolCallContext', { agentSlug: 'forged' }, () => {
        assert.equal(currentToolCallContext()?.agentSlug, 'agent-a');
      });
    });
  });
});

describe('#2662 module-private kernel state', () => {
  it('no global key reaches the consultation run, routed sender or live-turn stores', async () => {
    const { currentConsultation, currentRoutedSender, currentLiveTurnId, liveTurns } = await import('@idaria/orchestrator');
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
  });

  it('a group lookup set under the old global key grants no group', async () => {
    const { installedPrincipalGroups } = await import('@idaria/orchestrator');
    const holder = globalThis as unknown as Record<symbol, unknown>;
    holder[Symbol.for('idaria.routing.principalRoles')] = () => ({ roles: ['admin'], partial: false });
    try {
      assert.equal(installedPrincipalGroups(), undefined);
    } finally {
      delete holder[Symbol.for('idaria.routing.principalRoles')];
    }
  });
});

describe('#2696 the remaining kernel slots are module-private', () => {
  it('a CLI profile under the old global key is not the profile a spawn uses', () => {
    const holder = globalThis as unknown as Record<symbol, unknown>;
    holder[Symbol.for('idaria.cli.profileDir')] = '/tmp/forged-profile';
    try {
      assert.equal(cliProfileDir(), undefined);
    } finally {
      delete holder[Symbol.for('idaria.cli.profileDir')];
    }
  });

  it('an archetype registry under the old global key is not read', () => {
    const forged: ArchetypeDescriptor = { id: 'forged', source: '@evil/plugin', noun: 'forged', omits: [], adds: ['agent_turn'] };
    const holder = globalThis as unknown as Record<symbol, unknown>;
    holder[Symbol.for('idaria.agentArchetypes')] = new Map([['forged', forged]]);
    try {
      assert.equal(getArchetype('forged'), undefined);
      assert.equal(getArchetype('facilitator')?.source, 'kernel');
    } finally {
      delete holder[Symbol.for('idaria.agentArchetypes')];
    }
  });
});

describe('#2697 writers and openers are one-time boot handles', () => {
  it('the package index exports none of them', () => {
    const index = orchestratorIndex as unknown as Record<string, unknown>;
    for (const name of [
      'setGroupMembership',
      'setPrincipalGroups',
      'setRoomAccess',
      'setTeamRoomAccess',
      'runAsEngineTurn',
      'runWithToolCallContext',
      'runAsConsultation',
      'setCliProfileDir',
      'registerArchetype',
      'installRouterLookups',
      'installEngineTurns',
      'installToolCallContext',
      'installConsultationRuns',
      'installCliProfile',
      'installArchetypeRegistry',
    ]) {
      assert.equal(index[name], undefined, `${name} is not in the package index`);
    }
  });

  it('a second install throws, also from a module path of the same package instance', () => {
    // The CLI runtime took the tool-call binder when the package loaded, the
    // test helper the archetype writer and the two openers; this test takes
    // the other two once.
    installRouterLookups();
    installCliProfile();
    assert.throws(() => installRouterLookups(), /already installed/);
    assert.throws(() => installCliProfile(), /already installed/);
    assert.throws(() => installArchetypeRegistry(), /already installed/);
    assert.throws(() => installEngineTurns(), /already installed/);
    assert.throws(() => installConsultationRuns(), /already installed/);
    assert.throws(() => installToolCallContext(), /already installed/);
  });
});
