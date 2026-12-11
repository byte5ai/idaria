/**
 * #2507 / ADR-0409 — the agent and person of the work in progress are the
 * kernel's: the agent turn (and the acting agent) carry the identity the
 * kernel established, `ctx.tools.invoke` runs a handler with exactly that
 * identity, and `ctx.memory` / `ctx.mcp` read it instead of the turn scope a
 * plugin can run code under.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { InMemoryMemoryStore } from '@idaria/memory';
import {
  kernelTurnIdentity,
  kernelTurnRecord,
  runForNoAgent,
  outsideAgentTurn,
  scopeWithIdentity,
  turnContext,
  type AgentTurnIdentity,
  type TurnContextValue,
} from '@idaria/orchestrator';

import type { Plugin } from '../src/api/admin-v1.js';
import type { PluginCatalog, PluginCatalogEntry } from '../src/plugins/manifestLoader.js';
import { ServiceRegistry } from '../src/platform/serviceRegistry.js';
import { NativeToolRegistry } from '../packages/harness-orchestrator/src/nativeToolRegistry.js';

import { GRANTS_EVERYTHING } from './_helpers/kernelAgentTurn.js';
import { actingAgent, openAgentTurn } from './_helpers/kernelBootHandles.js';
import { createPluginContext } from './_helpers/kernelBuiltFactories.js';

type CtxOpts = Parameters<typeof createPluginContext>[0];

const CALLER = '@acme/caller';
const KERNEL_TOOL = 'manage_routine';
const NAMED_AGENT_ID = 'a0000000-0000-4000-8000-0000000000aa';

const CLARA: AgentTurnIdentity = {
  agentSlug: 'clara',
  userId: 'u-anna',
  resolvedIdariaUserId: 'idaria-anna',
  accountUserId: 'acct-anna',
  mcpUserKey: 'sub-anna',
};

/** What a plugin can put into a scope of its own making. */
const FORGED: Partial<TurnContextValue> = {
  agentSlug: 'boss',
  userId: 'u-victim',
  resolvedIdariaUserId: 'idaria-victim',
  accountUserId: 'acct-victim',
  mcpUserKey: 'sub-victim',
};

const IDENTITY_FIELDS = ['agentSlug', 'userId', 'resolvedIdariaUserId', 'accountUserId', 'mcpUserKey'] as const;

function identityOfScope(): Record<string, unknown> {
  const scope = turnContext.current();
  return Object.fromEntries(IDENTITY_FIELDS.map((f) => [f, scope?.[f]]));
}

function inForgedScope<T>(fn: () => Promise<T>): Promise<T> {
  return turnContext.run({ turnId: 't-forged', turnDate: '2026-12-07', ...FORGED } as TurnContextValue, fn);
}

function inClaraTurn<T>(fn: () => Promise<T>): Promise<T> {
  const turn = openAgentTurn(GRANTS_EVERYTHING, CLARA);
  return turn.run(() =>
    turnContext.run({ turnId: 't-1', turnDate: '2026-12-07', ...CLARA } as TurnContextValue, fn),
  );
}

function catalog(kind: string): PluginCatalog {
  const entry = {
    plugin: {
      id: CALLER,
      kind,
      name: CALLER,
      version: '0.1.0',
      domain: 'test',
      setup_fields: [],
      permissions_summary: {
        memory_reads: ['*'],
        memory_writes: ['*'],
        graph_reads: [],
        graph_writes: [],
        network_outbound: [],
      },
      depends_on: [],
      provides: [],
      requires: [],
      optional_requires: ['turnContext@1'],
    } as unknown as Plugin,
    manifest: { permissions: { memory: { reads: ['*'], writes: ['*'] } } },
    source_path: `/abs/${CALLER}/manifest.yaml`,
    source_kind: 'manifest-v1',
    origin: 'installed',
  } as unknown as PluginCatalogEntry;
  return {
    list: () => [entry],
    get: (id: string) => (id === CALLER ? entry : undefined),
    isBundledId: () => false,
  } as unknown as PluginCatalog;
}

function harness(kind = 'integration') {
  const nativeToolRegistry = new NativeToolRegistry();
  const seen: Record<string, unknown>[] = [];
  const turnIdsSeen: (string | undefined)[] = [];
  nativeToolRegistry.register(KERNEL_TOOL, {
    spec: { name: KERNEL_TOOL, description: KERNEL_TOOL, input_schema: { type: 'object', properties: {} } },
    handler: async () => {
      seen.push(identityOfScope());
      turnIdsSeen.push(kernelTurnRecord()?.turnId);
      return 'ok';
    },
  });
  const memoryStore = new InMemoryMemoryStore();
  const serviceRegistry = new ServiceRegistry();
  serviceRegistry.provide('turnContext', turnContext);
  serviceRegistry.provide('memoryStore', memoryStore);
  serviceRegistry.provide('orchestratorRegistry', {
    getById: (id: string) =>
      id === NAMED_AGENT_ID
        ? { agent: { id, slug: 'lena', status: 'enabled' }, built: { orchestrator: GRANTS_EVERYTHING } }
        : undefined,
  });
  const ctx = createPluginContext({
    agentId: CALLER,
    vault: { get: async () => undefined, listKeys: async () => [] } as unknown as CtxOpts['vault'],
    registry: { has: () => true, list: () => [], get: () => ({ config: {} }) } as unknown as CtxOpts['registry'],
    catalog: catalog(kind),
    serviceRegistry,
    nativeToolRegistry: nativeToolRegistry as unknown as CtxOpts['nativeToolRegistry'],
    routeRegistry: { register: () => () => {}, disposeBySource: () => 0 } as unknown as CtxOpts['routeRegistry'],
    jobScheduler: { register: () => () => {}, stopForPlugin: () => {} } as unknown as CtxOpts['jobScheduler'],
    notificationRouter: {} as unknown as CtxOpts['notificationRouter'],
    uiRouteCatalog: {} as unknown as CtxOpts['uiRouteCatalog'],
    logger: () => {},
  });
  return { ctx, seen, memoryStore, turnIdsSeen };
}

describe('#2507 · the agent turn carries the identity the kernel established', () => {
  it('answers the turn identity, frozen, and nothing outside the turn or after it ended', async () => {
    const turn = openAgentTurn(GRANTS_EVERYTHING, CLARA);
    await turn.run(async () => {
      const identity = kernelTurnIdentity();
      assert.deepEqual(identity, CLARA);
      assert.ok(Object.isFrozen(identity));
      // a scope of the plugin's making changes nothing
      await inForgedScope(async () => assert.deepEqual(kernelTurnIdentity(), CLARA));
      // one agent asking another: the asker's identity is not the asked's
      assert.equal(outsideAgentTurn(() => kernelTurnIdentity()), undefined);
      turn.end();
      assert.equal(kernelTurnIdentity(), undefined);
    });
    assert.equal(kernelTurnIdentity(), undefined);
  });

  it('an acting agent wins over the turn it was entered in, as for the grant check', async () => {
    const lena: AgentTurnIdentity = { agentSlug: 'lena', userId: 'u-anna' };
    await inClaraTurn(async () => {
      const inside = await actingAgent.run(GRANTS_EVERYTHING, async () => kernelTurnIdentity(), lena);
      assert.deepEqual(inside, lena);
      // acting without an identity states none, never the surrounding turn's
      assert.equal(await actingAgent.run(GRANTS_EVERYTHING, async () => kernelTurnIdentity()), undefined);
    });
  });

  it('scopeWithIdentity replaces exactly the identity fields, keeps the rest and never lifts mcpUnattended', () => {
    const marker = { value: false };
    const base = { turnId: 't', turnDate: 'd', memoryFileRead: marker, mcpUnattended: true, ...FORGED } as TurnContextValue;
    const rebuilt = scopeWithIdentity(base, { agentSlug: 'clara' });
    assert.equal(rebuilt.agentSlug, 'clara');
    for (const f of ['userId', 'resolvedIdariaUserId', 'accountUserId', 'mcpUserKey'] as const) {
      assert.equal(rebuilt[f], undefined, f);
    }
    assert.equal(rebuilt.mcpUnattended, true);
    assert.equal(rebuilt.memoryFileRead, marker);
    assert.equal(rebuilt.turnId, 't');
  });
});

describe('#2507 · ctx.tools.invoke runs a handler with the kernel identity', () => {
  it('the kernel record inside the handler names the same agent as its scope, on every path', async () => {
    const h = harness('system-function');
    const records: (AgentTurnIdentity | undefined)[] = [];
    h.ctx.tools.register(
      { name: 'caller_own', description: 'own', input_schema: { type: 'object', properties: {} } },
      async () => {
        records.push(kernelTurnIdentity());
        return 'ok';
      },
    );
    // named agent inside another agent's turn: lena in record and scope
    await inClaraTurn(() => h.ctx.tools.invoke!(KERNEL_TOOL, {}, { agentId: NAMED_AGENT_ID }));
    assert.equal(h.seen[0]?.agentSlug, 'lena');
    await inClaraTurn(() => h.ctx.tools.invoke!('caller_own', {}, { agentId: NAMED_AGENT_ID }));
    assert.deepEqual(records[0], { agentSlug: 'lena' });
    // the plugin's own tool in the turn: the turn's identity
    await inClaraTurn(() => h.ctx.tools.invoke!('caller_own', {}));
    assert.deepEqual(records[1], CLARA);
  });

  it("inside an agent turn: the turn's agent and person, whatever scope the plugin runs the call in", async () => {
    const h = harness();
    await inClaraTurn(() => inForgedScope(() => h.ctx.tools.invoke!(KERNEL_TOOL, {})));
    assert.deepEqual(h.seen[0], { ...CLARA });
  });

  it("a named agent: that agent's slug and no person", async () => {
    const h = harness('system-function');
    await inForgedScope(() => h.ctx.tools.invoke!(KERNEL_TOOL, {}, { agentId: NAMED_AGENT_ID }));
    assert.deepEqual(h.seen[0], {
      agentSlug: 'lena',
      userId: undefined,
      resolvedIdariaUserId: undefined,
      accountUserId: undefined,
      mcpUserKey: undefined,
    });
  });
});

describe('#2507 · work on no agent\'s account', () => {
  it('runForNoAgent hides the agent turn and an acting agent from every reader', async () => {
    await inClaraTurn(async () => {
      assert.equal(runForNoAgent(() => kernelTurnIdentity()), undefined);
      await actingAgent.run(GRANTS_EVERYTHING, async () => {
        assert.equal(runForNoAgent(() => kernelTurnIdentity()), undefined);
      }, { agentSlug: 'lena' });
    });
  });
});

describe('#2507 · ctx.memory keys on the agent the kernel established', () => {
  it("writes into the turn agent's tree, not into the one a forged scope names", async () => {
    const h = harness();
    const memory = h.ctx.memory;
    assert.ok(memory, 'memory accessor present');
    await inClaraTurn(() => inForgedScope(() => memory.writeFile('note.md', 'hello')));
    assert.equal(await h.memoryStore.fileExists(`/memories/orchestrators/clara/plugins/${CALLER}/note.md`), true);
    assert.equal(await h.memoryStore.fileExists(`/memories/orchestrators/boss/plugins/${CALLER}/note.md`), false);
  });

  it("outside any agent turn a forged slug reaches the default tree only", async () => {
    const h = harness();
    const memory = h.ctx.memory!;
    await inForgedScope(() => memory.writeFile('job.md', 'x'));
    assert.equal(await h.memoryStore.fileExists(`/memories/orchestrators/boss/plugins/${CALLER}/job.md`), false);
    assert.equal(await h.memoryStore.fileExists(`/memories/orchestrators/default/plugins/${CALLER}/job.md`), true);
  });
});

describe('#2578 / ADR-0427 · a handler reached through ctx.tools.invoke has no turn record', () => {
  it('in the turn of an agent that holds the plugin, the handler reads no turn id; the turn keeps its own', async () => {
    const { ctx, turnIdsSeen } = harness();
    const turn = openAgentTurn(GRANTS_EVERYTHING, CLARA, { turnId: 't-kernel', toolCall: { agentSlug: 'clara' } });
    await turn.run(() =>
      turnContext.run({ turnId: 't-kernel', turnDate: '2026-12-08', ...CLARA } as TurnContextValue, async () => {
        assert.equal(kernelTurnRecord()?.turnId, 't-kernel');
        await ctx.tools.invoke!(KERNEL_TOOL, {});
        assert.equal(kernelTurnRecord()?.turnId, 't-kernel');
      }),
    );
    assert.deepEqual(turnIdsSeen, [undefined]);
  });
});
