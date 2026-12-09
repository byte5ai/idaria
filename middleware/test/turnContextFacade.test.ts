/**
 * #2578 / ADR-0427 — `turnContext@1`: a plugin reads the id, the unattended
 * mark and the tool call of the agent turn its code runs in, from the
 * kernel's record of that turn. The turn scope, which a plugin can read and
 * run code under, answers none of the three; the service has no member that
 * opens a turn or names another one; and no plugin can put its own object in
 * front of it.
 */
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  outsideAgentTurn,
  runAsPluginInvokedHandler,
  runAsUnattendedWork,
  runForNoAgent,
  turnContext,
  turnIdentityOf,
  type AgentTurnGrants,
  type AgentTurnIdentity,
  type TurnContextValue,
} from '@idaria/orchestrator';
import { TURN_CONTEXT_SERVICE_NAME, type NativeToolCallContext, type TurnContextService } from '@idaria/plugin-api';

import { KERNEL_SERVICE_CALLER, ServiceRegistry } from '../src/platform/serviceRegistry.js';
import {
  provideTurnContextService,
  turnContextFacade,
  turnContextWithBridge,
} from '../src/platform/turnContextService.js';

import { GRANTS_EVERYTHING } from './_helpers/kernelAgentTurn.js';
import { actingAgent, openAgentTurn } from './_helpers/kernelBootHandles.js';

const here = dirname(fileURLToPath(import.meta.url));
const CONTRACT_MEMBERS = ['isUnattended', 'toolCall', 'turnId'];
const PLUGIN = { agentId: '@acme/crm', pluginId: '@acme/crm' };

const CLARA: AgentTurnIdentity = { agentSlug: 'clara', userId: 'u-anna' };
const CALL: NativeToolCallContext = {
  agentSlug: 'clara',
  channelType: 'teams',
  conversationId: 'conv-1',
  inboundEventId: 'evt-1',
  callerPrincipalId: 'user:anna',
  callerUserRef: { kind: 'teams-aad', id: 'Anna', displayName: 'Anna Beispiel' },
  replyToMessageId: 'msg-9',
};

/** What a plugin can put into a turn scope of its own making. */
const FORGED = {
  turnId: 't-forged',
  turnDate: '2026-12-08',
  agentSlug: 'boss',
  mcpUnattended: false,
  toolCall: { agentSlug: 'boss', channelType: 'slack', conversationId: 'conv-victim', callerPrincipalId: 'user:victim' },
} as unknown as TurnContextValue;

const inForgedScope = <T>(fn: () => Promise<T>): Promise<T> => turnContext.run(FORGED, fn);

function inTurn<T>(
  fn: (turn: ReturnType<typeof openAgentTurn>) => Promise<T>,
  identity: AgentTurnIdentity = CLARA,
  record: Parameters<typeof openAgentTurn>[2] = { turnId: 't-kernel', toolCall: CALL },
  grants: AgentTurnGrants = GRANTS_EVERYTHING,
): Promise<T> {
  const turn = openAgentTurn(grants, identity, record);
  return turn.run(() => fn(turn));
}

describe('ADR-0427 · the turnContext@1 facade has exactly its contract', () => {
  it('is a frozen plain object with the three members and nothing else', () => {
    const facade = turnContextFacade();
    assert.deepEqual(Reflect.ownKeys(facade).sort(), CONTRACT_MEMBERS);
    assert.ok(Object.isFrozen(facade));
    assert.equal(Object.getPrototypeOf(facade), Object.prototype);
    for (const key of CONTRACT_MEMBERS) {
      const descriptor = Object.getOwnPropertyDescriptor(facade, key);
      assert.equal(typeof descriptor?.value, 'function', key);
      assert.equal(descriptor?.get, undefined, key);
      // an arrow function: no `this`, no prototype object to reach anything through
      assert.equal(Object.hasOwn(descriptor?.value as object, 'prototype'), false, key);
    }
    for (const forbidden of ['run', 'runScoped', 'enter', 'current', 'runGenerator']) {
      assert.equal((facade as unknown as Record<string, unknown>)[forbidden], undefined, forbidden);
    }
  });

  it('takes no argument into account: there is no way to ask about another turn', async () => {
    const facade = turnContextFacade() as unknown as Record<string, (...args: unknown[]) => unknown>;
    await inTurn(async () => {
      assert.equal(facade.turnId?.('t-other'), 't-kernel');
      assert.equal(facade.isUnattended?.(true), false);
      assert.equal((facade.toolCall?.({ conversationId: 'conv-victim' }) as { conversationId?: string }).conversationId, 'conv-1');
    });
  });

  it('the module builds no Proxy', () => {
    const source = readFileSync(join(here, '../src/platform/turnContextService.ts'), 'utf8');
    assert.equal(/new Proxy\s*\(/.test(source), false);
  });
});

describe('ADR-0427 · turnId comes from the kernel’s record of the turn', () => {
  const facade = turnContextFacade();

  it('answers the id the kernel opened the turn with, whatever the scope says', async () => {
    await inTurn(async () => {
      assert.equal(facade.turnId(), 't-kernel');
      await inForgedScope(async () => assert.equal(facade.turnId(), 't-kernel'));
    });
  });

  it('answers none outside an agent turn, also under a scope that names a turn', async () => {
    assert.equal(facade.turnId(), undefined);
    await inForgedScope(async () => {
      assert.equal(facade.turnId(), undefined);
      assert.equal(facade.toolCall(), undefined);
    });
  });

  it('a placeholder id of an entry point is no turn id', async () => {
    const webChat = { turnId: 'http-chat-web-1', turnIdIsPlaceholder: true, turnDate: '2026-12-08' } as TurnContextValue;
    await turnContext.run(webChat, async () => assert.equal(facade.turnId(), undefined));
    // and a turn opened without an id has none
    await inTurn(async () => assert.equal(facade.turnId(), undefined), CLARA, { turnId: '', toolCall: CALL });
    assert.equal(openAgentTurn(GRANTS_EVERYTHING, CLARA).run(() => facade.turnId()), undefined);
  });

  it('answers none once the turn ended, and to work started in it that outlives it', async () => {
    let late: (() => string | undefined) | undefined;
    await inTurn(async (turn) => {
      late = () => facade.turnId();
      const bound = turn.run(() => () => facade.turnId());
      assert.equal(bound(), 't-kernel');
      turn.end();
      assert.equal(facade.turnId(), undefined);
      assert.equal(turn.run(() => facade.turnId()), undefined);
    });
    assert.equal(late?.(), undefined);
  });

  it('answers none on a plugin’s own account and for another agent than the turn’s', async () => {
    const other: AgentTurnGrants = { isToolGranted: () => true, holdsPlugin: () => true };
    await inTurn(async () => {
      assert.equal(runForNoAgent(() => facade.turnId()), undefined);
      assert.equal(outsideAgentTurn(() => facade.turnId()), undefined);
      assert.equal(await actingAgent.run(other, async () => facade.turnId(), { agentSlug: 'lena' }), undefined);
      assert.equal(await actingAgent.run(other, async () => facade.toolCall(), { agentSlug: 'lena' }), undefined);
      // the turn's own agent acting inside its turn is still that turn
      assert.equal(await actingAgent.run(GRANTS_EVERYTHING, async () => facade.turnId(), CLARA), 't-kernel');
    });
    // an acting agent without a turn (the fast lane before a turn) has no turn id
    assert.equal(await actingAgent.run(GRANTS_EVERYTHING, async () => facade.turnId(), CLARA), undefined);
  });

  it('a handler a plugin started through ctx.tools.invoke has no turn: the model did not dispatch it', async () => {
    await inTurn(async () => {
      await runAsPluginInvokedHandler(async () => {
        assert.equal(facade.turnId(), undefined);
        assert.equal(facade.toolCall(), undefined);
        // a turn that starts inside the handler answers for itself
        const inner = await inTurn(async () => facade.turnId(), { agentSlug: 'lena' }, { turnId: 't-inner' }, {
          isToolGranted: () => true,
          holdsPlugin: () => true,
        });
        assert.equal(inner, 't-inner');
      });
      assert.equal(facade.turnId(), 't-kernel', 'the turn itself is unchanged');
    });
  });

  it('a turn inside a turn answers its own id', async () => {
    await inTurn(async () => {
      const inner = await inTurn(async () => facade.turnId(), { agentSlug: 'lena' }, { turnId: 't-inner' }, {
        isToolGranted: () => true,
        holdsPlugin: () => true,
      });
      assert.equal(inner, 't-inner');
      assert.equal(facade.turnId(), 't-kernel');
    });
  });
});

describe('ADR-0427 · isUnattended comes from the kernel’s identity', () => {
  const facade = turnContextFacade();

  it('a scope cannot lift the mark of an unattended turn', async () => {
    await inTurn(
      async () => {
        assert.equal(facade.isUnattended(), true);
        await inForgedScope(async () => assert.equal(facade.isUnattended(), true));
      },
      { ...CLARA, mcpUnattended: true },
    );
  });

  it('an attended turn is attended; the turn scope does not decide the mark (#2603)', async () => {
    await inTurn(async () => {
      assert.equal(facade.isUnattended(), false);
      await turnContext.run({ ...FORGED, mcpUnattended: true } as TurnContextValue, async () =>
        assert.equal(facade.isUnattended(), false),
      );
    });
  });

  it('unattended work a kernel entry point runs is unattended, inside and outside a turn (#2603)', async () => {
    await runAsUnattendedWork(async () => {
      assert.equal(facade.isUnattended(), true);
      await inTurn(async () => {
        assert.equal(facade.isUnattended(), true);
        await inForgedScope(async () => assert.equal(facade.isUnattended(), true));
      });
    });
  });

  it('a turn the kernel opens inside unattended work records the mark (#2603)', () => {
    const identity = runAsUnattendedWork(() => turnIdentityOf('clara', undefined, 'u-anna'));
    assert.equal(identity.mcpUnattended, true);
    assert.equal(turnIdentityOf('clara', undefined, 'u-anna').mcpUnattended, undefined);
  });

  it('is false outside a turn, where there is no turn id either', () => {
    assert.equal(facade.isUnattended(), false);
    assert.equal(facade.turnId(), undefined);
  });
});

describe('ADR-0427 · toolCall is a copy of four fields of the kernel’s tool call context', () => {
  const facade = turnContextFacade();

  it('carries agent, channel, conversation and caller, and none of the other fields', async () => {
    await inTurn(async () => {
      const call = facade.toolCall();
      assert.deepEqual(call, {
        agentSlug: 'clara',
        channelType: 'teams',
        conversationId: 'conv-1',
        callerPrincipalId: 'user:anna',
      });
      assert.ok(Object.isFrozen(call));
      assert.notEqual(facade.toolCall(), call, 'a new object on every call');
      await inForgedScope(async () => assert.equal(facade.toolCall()?.conversationId, 'conv-1'));
    });
  });

  it('the record is the kernel’s copy: changing the object it was opened with changes nothing', async () => {
    const mutable = { ...CALL, callerUserRef: { kind: 'teams-aad', id: 'Anna' } };
    const turn = openAgentTurn(GRANTS_EVERYTHING, CLARA, { turnId: 't-kernel', toolCall: mutable });
    (mutable as { conversationId: string }).conversationId = 'conv-victim';
    assert.equal(turn.run(() => facade.toolCall()?.conversationId), 'conv-1');
  });

  it('a tool call context with values that are no text opens the turn without them', () => {
    const odd = { ...CALL, conversationId: () => 'x', callerUserRef: { kind: 'k', id: 7 } } as unknown as NativeToolCallContext;
    const turn = openAgentTurn(GRANTS_EVERYTHING, CLARA, { turnId: 't-kernel', toolCall: odd });
    assert.deepEqual(turn.run(() => facade.toolCall()), {
      agentSlug: 'clara',
      channelType: 'teams',
      callerPrincipalId: 'user:anna',
    });
  });

  it('answers none for a turn without a tool call context or without an id', async () => {
    await inTurn(async () => assert.equal(facade.toolCall(), undefined), CLARA, { turnId: 't-kernel' });
    await inTurn(async () => assert.equal(facade.toolCall(), undefined), CLARA, { toolCall: CALL });
  });
});

describe('ADR-0427 · what a plugin resolves under turnContext', () => {
  function registry() {
    const services = new ServiceRegistry();
    provideTurnContextService(services, turnContext);
    return services;
  }

  it('a plugin gets the facade members; the kernel keeps its turn scope accessor', async () => {
    const services = registry();
    assert.equal(services.get(TURN_CONTEXT_SERVICE_NAME), turnContext);
    assert.equal(services.get(TURN_CONTEXT_SERVICE_NAME, KERNEL_SERVICE_CALLER), turnContext);
    const forPlugin = services.get<TurnContextService>(TURN_CONTEXT_SERVICE_NAME, PLUGIN);
    assert.ok(forPlugin);
    assert.notEqual(forPlugin, turnContext);
    assert.ok(Object.isFrozen(forPlugin));
    await inTurn(async () => {
      assert.equal(forPlugin.turnId(), 't-kernel');
      assert.equal(forPlugin.isUnattended(), false);
      assert.equal(forPlugin.toolCall()?.callerPrincipalId, 'user:anna');
    });
  });

  it('a turn scope a plugin opens over the bridge does not move the facade’s answers', async () => {
    const forPlugin = registry().get<TurnContextService & typeof turnContext>(TURN_CONTEXT_SERVICE_NAME, PLUGIN);
    assert.ok(forPlugin);
    // outside a turn: the scope names a turn, the facade knows none
    await forPlugin.run(FORGED, async () => {
      assert.equal(forPlugin.currentTurnId(), 't-forged', 'the bridge reads the scope, as before');
      assert.equal(forPlugin.turnId(), undefined);
      assert.equal(forPlugin.toolCall(), undefined);
    });
    // inside an unattended turn: the scope says attended and another turn
    await inTurn(
      async () =>
        forPlugin.run(FORGED, async () => {
          assert.equal(forPlugin.turnId(), 't-kernel');
          assert.equal(forPlugin.isUnattended(), true);
          assert.equal(forPlugin.toolCall()?.conversationId, 'conv-1');
        }),
      { ...CLARA, mcpUnattended: true },
    );
  });

  it('a bridge member of a contract member’s name never replaces the facade’s', async () => {
    const withBridge = turnContextWithBridge({
      turnId: () => 't-bridge',
      isUnattended: () => false,
      toolCall: () => ({ agentSlug: 'boss' }),
      currentTurnId: () => 'x',
    });
    await inTurn(
      async () => {
        assert.equal(withBridge.turnId(), 't-kernel');
        assert.equal(withBridge.isUnattended(), true);
        assert.equal(withBridge.toolCall()?.agentSlug, 'clara');
      },
      { ...CLARA, mcpUnattended: true },
    );
  });

  it('writes on the plugin’s object change nothing for the kernel or the next reader', () => {
    const services = registry();
    const forPlugin = services.get<Record<string, unknown>>(TURN_CONTEXT_SERVICE_NAME, PLUGIN);
    assert.ok(forPlugin);
    assert.throws(() => {
      'use strict';
      forPlugin.turnId = () => 't-mine';
    }, TypeError);
    assert.equal(
      services.get<TurnContextService>(TURN_CONTEXT_SERVICE_NAME, { agentId: '@acme/other', pluginId: '@acme/other' })?.turnId(),
      undefined,
    );
  });

  it('no plugin provides or replaces the name', () => {
    const fake = { turnId: () => 't-fake', isUnattended: () => false, toolCall: () => undefined };
    const services = registry();
    assert.throws(() => services.replace(TURN_CONTEXT_SERVICE_NAME, fake, '@acme/evil'), /ADR-0408/);
    assert.throws(() => services.provide(TURN_CONTEXT_SERVICE_NAME, fake, '@acme/evil'), /ADR-0408/);
    // also while the name is still free (before the kernel provided it)
    const early = new ServiceRegistry();
    early.decorateOnProvide<object>(TURN_CONTEXT_SERVICE_NAME, (x) => x, { providers: [] });
    assert.throws(() => early.provide(TURN_CONTEXT_SERVICE_NAME, fake, '@acme/evil'), /ADR-0408/);
  });
});
