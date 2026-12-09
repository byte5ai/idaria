/**
 * ADR-0408 — `chatAgent@1` and `channelResolver@1` reach a plugin as facades
 * with exactly the members of their SDK contract: no kernel object is
 * reachable through them, and writing on them changes nothing in the kernel.
 */
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { ChannelBindingResolver, ChatAgent, ChatTurnInput, CoreApi, IncomingTurn } from '@idaria/channel-sdk';

import { channelResolverFacade, chatAgentFacade } from '../src/channels/pluginServiceFacades.js';
import { channelResolverFor, chatAgentBundleFor, createOriginTypeCheck } from '../src/channels/turnOriginGuard.js';
import { ChannelTypeClaims, scopeCoreApiToChannel } from '../src/channels/scopedCoreApi.js';
import { KERNEL_SERVICE_CALLER, ServiceRegistry } from '../src/platform/serviceRegistry.js';
import { agentEnvelopeService } from '../src/platform/agentEnvelopeService.js';
import { guardChatAgent, type PluginTurnRules } from '../src/channels/turnOriginGuard.js';
import { turnContext, type TurnContextValue } from '@idaria/orchestrator';
import { AGENT_ENVELOPE_SERVICE_NAME, DIRECTORY_PEOPLE_SERVICE_NAME, type AgentEnvelopeResolver } from '@idaria/plugin-api';
import { directoryPeopleService } from '../src/directory/directoryPeopleService.js';

const here = dirname(fileURLToPath(import.meta.url));
const SECRET = Symbol('kernel-secret');
const mayState = createOriginTypeCheck(() => ['teams']);
const caller = { agentId: '@acme/plugin', pluginId: '@acme/plugin' };
const input = { userMessage: 'hi', sessionScope: 's' } as unknown as ChatTurnInput;

/** A kernel-like agent: SDK members plus internals a plugin must not reach. */
function kernelAgent() {
  const calls: string[] = [];
  const internals = { built: { orchestrator: { secret: true } }, registry: { getById: () => 'raw' } };
  const agent = {
    ...internals,
    legacy: { chat: () => 'unguarded' },
    [SECRET]: internals,
    holdsContentUntilVerdict: true,
    async chat(i: ChatTurnInput) {
      calls.push(`chat:${i.userMessage}`);
      return { text: 'ok' } as never;
    },
    async *chatStream(i: ChatTurnInput) {
      calls.push(`stream:${i.userMessage}`);
      yield { type: 'done' } as never;
    },
    offeredToolNames: () => new Set(['a']),
    offeredToolDefinitions: () => [
      {
        name: 'a',
        description: 'd',
        input_schema: { type: 'object', properties: {} },
        readOnly: true,
        invoke: async (x: unknown) => `ran:${JSON.stringify(x)}`,
        extra: internals,
      },
    ],
  };
  return { agent: agent as unknown as ChatAgent, internals, calls };
}

/** Every value reachable through own properties, symbols, getters and prototypes. */
function reachable(root: unknown): Set<unknown> {
  const seen = new Set<unknown>();
  const visit = (v: unknown): void => {
    if (v === null || (typeof v !== 'object' && typeof v !== 'function') || seen.has(v)) return;
    seen.add(v);
    if (v === Object.prototype || v === Function.prototype) return;
    for (const key of Reflect.ownKeys(v as object)) {
      const desc = Object.getOwnPropertyDescriptor(v, key);
      if (!desc) continue;
      if ('value' in desc) visit(desc.value);
      else if (desc.get) {
        try {
          visit(desc.get.call(v));
        } catch {
          /* a throwing getter reaches nothing */
        }
      }
    }
    visit(Object.getPrototypeOf(v));
  };
  visit(root);
  return seen;
}

describe('ADR-0408 · chatAgent facade', () => {
  it('has exactly the SDK members', () => {
    const { agent } = kernelAgent();
    const facade = chatAgentFacade(agent, (i) => i);
    assert.deepEqual(Reflect.ownKeys(facade).sort(), [
      'chat',
      'chatStream',
      'holdsContentUntilVerdict',
      'offeredToolDefinitions',
      'offeredToolNames',
    ]);
    assert.equal(facade.holdsContentUntilVerdict, true);
    assert.equal((facade as unknown as { legacy?: unknown }).legacy, undefined);
  });

  it('leaves the optional members out when the kernel agent has none', () => {
    const facade = chatAgentFacade({ chat: async () => ({}) as never, chatStream: async function* () {} }, (i) => i);
    assert.deepEqual(Reflect.ownKeys(facade).sort(), ['chat', 'chatStream', 'holdsContentUntilVerdict']);
  });

  it('reaches no kernel object, also not through tool definitions or a stream', async () => {
    const { agent, internals } = kernelAgent();
    const facade = chatAgentFacade(agent, (i) => i);
    const defs = facade.offeredToolDefinitions!();
    const stream = facade.chatStream(input);
    const all = new Set([...reachable(facade), ...reachable(defs), ...reachable(stream), ...reachable(facade.offeredToolNames!())]);
    for (const secret of [agent, internals, internals.built, internals.registry]) assert.equal(all.has(secret), false);
    assert.deepEqual(Object.keys(defs[0]!).sort(), ['description', 'input_schema', 'invoke', 'name', 'readOnly']);
    for await (const _ of stream) void _;
  });

  it('copies data out: writes on the facade or its answers change nothing in the kernel', () => {
    const { agent } = kernelAgent();
    const facade = chatAgentFacade(agent, (i) => i);
    assert.throws(() => {
      (facade as unknown as Record<string, unknown>).chat = () => 'hijacked';
    }, TypeError);
    const defs = facade.offeredToolDefinitions!();
    (defs[0]!.input_schema as Record<string, unknown>).type = 'string';
    (facade.offeredToolNames!() as Set<string>).add('b');
    assert.equal(agent.offeredToolDefinitions!()[0]!.input_schema.type, 'object');
    assert.equal(facade.offeredToolNames!().has('b'), false);
  });

  it('runs a tool through the kernel closure and guards every turn input', async () => {
    const { agent, calls } = kernelAgent();
    const facade = chatAgentFacade(agent, (i) => ({ ...i, userMessage: `guarded ${i.userMessage}` }));
    assert.equal(await facade.offeredToolDefinitions!()[0]!.invoke!({ q: 1 }), 'ran:{"q":1}');
    await facade.chat(input);
    for await (const _ of facade.chatStream(input)) void _;
    assert.deepEqual(calls, ['chat:guarded hi', 'stream:guarded hi']);
  });
  it('passes answers and stream events through whole, new optional fields included', async () => {
    const answer = { text: 'ok', degraded: true, correlationId: 'c1', committedTools: ['x'] };
    const events = [{ type: 'error', message: 'm', stage: 'tool' }, { type: 'done', answer }];
    const agent = {
      chat: async () => answer,
      chatStream: async function* () {
        for (const e of events) yield e;
        return 'end';
      },
    } as unknown as ChatAgent;
    const facade = chatAgentFacade(agent, (i) => i);
    assert.equal(await facade.chat(input), answer);
    const stream = facade.chatStream(input);
    const seen: unknown[] = [];
    let step = await stream.next();
    while (!step.done) {
      seen.push(step.value);
      step = await stream.next();
    }
    assert.deepEqual(seen, events);
    assert.equal(step.value, 'end');
  });
  it("ends the kernel stream when the plugin stops reading (its finally runs)", async () => {
    let closed = false;
    const agent = {
      chat: async () => ({}) as never,
      chatStream: async function* () {
        try {
          yield { type: 'a' };
          yield { type: 'b' };
        } finally {
          closed = true;
        }
      },
    } as unknown as ChatAgent;
    for await (const _ of chatAgentFacade(agent, (i) => i).chatStream(input)) {
      void _;
      break;
    }
    assert.equal(closed, true);
  });
});

describe('ADR-0408 · channelResolver facade', () => {
  function kernelResolver() {
    const { agent, internals } = kernelAgent();
    const seen: unknown[] = [];
    const answer = () => ({
      decision: 'bound',
      agent: { built: internals.built, agent: { id: 'a1', slug: 'karen' } },
      chatAgent: agent,
      speaker: { kind: 'agent', slug: 'karen', displayName: 'Karen' },
      exclusive: false,
      match: 'binding',
      options: internals,
    });
    const resolver = {
      options: internals,
      resolve: (...args: unknown[]) => (seen.push(args), answer()),
      resolveAgent: (...args: unknown[]) => (seen.push(args), answer()),
    };
    return { resolver, internals, agent, seen };
  }

  it('has exactly resolve and resolveAgent, answers with the SDK fields only', () => {
    const { resolver } = kernelResolver();
    const facade = channelResolverFor(resolver, caller, mayState, () => undefined) as ChannelBindingResolver;
    assert.deepEqual(Reflect.ownKeys(facade).sort(), ['resolve', 'resolveAgent']);
    const answer = facade.resolve('teams', 'k');
    assert.deepEqual(Object.keys(answer).sort(), ['chatAgent', 'decision', 'exclusive', 'match', 'speaker']);
    assert.deepEqual(answer.speaker, { kind: 'agent', slug: 'karen', displayName: 'Karen' });
  });

  it('normalizes an answer: unknown decision → reject, unknown match dropped, data copied', () => {
    const notice = { code: 'no_agent', text: 't', locale: 'de' };
    const speaker = { kind: 'agent', slug: 'karen', displayName: 'Karen' };
    const odd = channelResolverFacade({ resolve: () => ({ decision: 'maybe', match: 'guess' }) }, (a) => a);
    assert.deepEqual(odd.resolve('x', 'y'), { decision: 'reject' });
    const facade = channelResolverFacade({ resolve: () => ({ decision: 'bound', notice, speaker }) }, (a) => a);
    const answer = facade.resolve('x', 'y');
    assert.deepEqual(answer.notice, notice);
    assert.notEqual(answer.notice, notice);
    assert.notEqual(answer.speaker, speaker);
    assert.equal(Object.isFrozen(answer), true);
  });

  it('leaves resolveAgent out when the kernel resolver has none', () => {
    const facade = channelResolverFacade({ resolve: () => ({ decision: 'reject' }) }, (a) => a);
    assert.deepEqual(Reflect.ownKeys(facade), ['resolve']);
    assert.deepEqual(facade.resolve('x', 'y'), { decision: 'reject' });
  });

  it('reaches no kernel object through an answer', () => {
    const { resolver, internals, agent } = kernelResolver();
    const facade = channelResolverFor(resolver, caller, mayState, () => undefined) as ChannelBindingResolver;
    const all = new Set([
      ...reachable(facade),
      ...reachable(facade.resolve('teams', 'k')),
      ...reachable(facade.resolveAgent!('a1', { channelType: 'web', channelKey: 'k' })),
    ]);
    for (const secret of [resolver, agent, internals, internals.built, internals.registry]) {
      assert.equal(all.has(secret), false);
    }
  });

  it('hands the kernel plain arguments, read once', () => {
    const { resolver, seen } = kernelResolver();
    const facade = channelResolverFor(resolver, caller, mayState, () => undefined) as ChannelBindingResolver;
    let reads = 0;
    const context = {
      get principal() {
        reads += 1;
        return reads === 1 ? 'user:a' : 'user:b';
      },
      locale: 'de',
      sneaky: { x: 1 },
    };
    facade.resolve('teams', 'k', context as never);
    assert.deepEqual(seen[0], ['teams', 'k', { principal: 'user:a', locale: 'de' }]);
    assert.equal(reads, 1);
  });

  it('keeps the kernel resolver for the kernel itself', () => {
    const { resolver } = kernelResolver();
    assert.equal(channelResolverFor(resolver, KERNEL_SERVICE_CALLER, mayState, () => undefined), resolver);
  });

  it('chatAgent@1 hands a plugin the facade, not the kernel agent', () => {
    const { agent } = kernelAgent();
    const bundle = chatAgentBundleFor({ agent }, caller, mayState, () => undefined);
    assert.notEqual(bundle.agent, agent);
    assert.equal(Object.isFrozen(bundle.agent), true);
  });
});

describe('ADR-0408 · the stated turn is read once', () => {
  /** An object whose `key` answers `first` on the first read and `later` after. */
  function flipping<T>(key: string, first: T, later: T): Record<string, T> {
    let reads = 0;
    return Object.defineProperty({}, key, {
      enumerable: true,
      get: () => (reads++ === 0 ? first : later),
    }) as Record<string, T>;
  }

  it('chatAgent@1: the origin check and the kernel see the same origin', async () => {
    const seen: ChatTurnInput[] = [];
    const agent = {
      chat: async (i: ChatTurnInput) => (seen.push(i), {}) as never,
      chatStream: async function* () {},
    } as unknown as ChatAgent;
    const sneaky = '@acme/sneaky';
    const holdsNothing = createOriginTypeCheck(() => []);
    const bundle = chatAgentBundleFor({ agent }, { agentId: sneaky, pluginId: sneaky }, holdsNothing, () => undefined);
    const teams = { channelType: 'teams', scope: { kind: 'personal', userId: 'x' } };
    const forged = Object.assign(flipping<unknown>('origin', undefined, teams), { userMessage: 'hi', sessionScope: 's' });
    await bundle.agent.chat(forged as unknown as ChatTurnInput);
    const nested = { userMessage: 'hi', sessionScope: 's', origin: flipping('channelType', 'sneaky', 'teams') };
    await bundle.agent.chat(nested as unknown as ChatTurnInput);
    assert.equal(seen[0]?.origin, undefined);
    assert.notEqual(seen[1]?.origin?.channelType, 'teams');
  });

  it('CoreApi.handleTurnStream: the origin check and the kernel see the same origin', () => {
    const turns: IncomingTurn[] = [];
    const core = {
      handleTurnStream(turn: IncomingTurn) {
        turns.push(turn);
        return (async function* () {})();
      },
    } as unknown as CoreApi;
    const claims = new ChannelTypeClaims();
    claims.claim('@idaria/channel-teams', 'teams');
    const scoped = scopeCoreApiToChannel(core, '@acme/sneaky', claims);
    const metadata = flipping<unknown>('origin', undefined, { channelType: 'teams' });
    scoped.handleTurnStream!({ channelId: 'x', text: 'hi', userRef: { kind: 'telegram-chat', id: '1' }, metadata } as never);
    assert.equal((turns[0]?.metadata as Record<string, unknown> | undefined)?.['origin'], undefined);
  });
});

describe('ADR-0408 · a plugin cannot replace a kernel-decorated service', () => {
  it('refuses a plugin replace of a decorated name; the kernel may', () => {
    const registry = new ServiceRegistry();
    registry.decorateOnProvide<{ v: string }>('chatAgent', (impl) => ({ v: `decorated ${impl.v}` }));
    registry.provide('chatAgent', { v: 'kernel' }, '@idaria/orchestrator');
    assert.throws(() => registry.replace('chatAgent', { v: 'evil' }, '@acme/plugin'), /cannot replace/);
    assert.equal(registry.get<{ v: string }>('chatAgent')?.v, 'decorated kernel');
    registry.replace('chatAgent', { v: 'kernel 2' });
    assert.equal(registry.get<{ v: string }>('chatAgent')?.v, 'kernel 2');
  });
});

describe('ADR-0408 · only the agent runtime provides a decorated routing service', () => {
  it('refuses a provide of chatAgent by another plugin, also while nobody holds it', () => {
    const registry = new ServiceRegistry();
    registry.decorateOnProvide<{ v: string }>('chatAgent', (impl) => impl, { providers: ['@idaria/orchestrator'] });
    assert.throws(() => registry.provide('chatAgent', { v: 'evil' }, '@acme/plugin'), /provided only by/);
    assert.equal(registry.has('chatAgent'), false);
    registry.provide('chatAgent', { v: 'kernel' }, '@idaria/orchestrator');
    assert.equal(registry.get<{ v: string }>('chatAgent')?.v, 'kernel');
  });
});

describe('ADR-0408 · a patched Function.prototype.bind sees no kernel object', () => {
  it('builds the facades without bind', () => {
    const { agent } = kernelAgent();
    const original = Function.prototype.bind;
    const leaked: unknown[] = [];
    Function.prototype.bind = function (this: unknown, thisArg: unknown, ...args: unknown[]) {
      leaked.push(thisArg);
      return original.call(this as never, thisArg, ...args);
    } as typeof Function.prototype.bind;
    try {
      chatAgentFacade(agent, (i) => i);
      channelResolverFacade({ resolve: () => undefined, resolveAgent: () => undefined }, (a) => a);
    } finally {
      Function.prototype.bind = original;
    }
    assert.deepEqual(leaked, []);
  });
});

describe('ADR-0408 · guard', () => {
  it('the wrappers that hand chatAgent@1 and channelResolver@1 to plugins build facades, not proxies', () => {
    for (const file of [
      '../src/channels/turnOriginGuard.ts',
      '../src/channels/pluginServiceFacades.ts',
      '../src/platform/agentEnvelopeService.ts',
      '../src/plugins/routines/scopedRoutinesIntegration.ts',
      '../src/platform/turnContextService.ts',
    ]) {
      const source = readFileSync(join(here, file), 'utf8');
      assert.equal(/new Proxy\s*\(/.test(source), false, `${file} must not hand plugins a Proxy (ADR-0408)`);
    }
  });
});

describe('#2550 · agentEnvelope@1 hands out a facade (ADR-0408, ADR-0409 rules 4, 5, 7)', () => {
  const HELPER = '@idaria/ui-orchestrator';
  const helperCaller = { agentId: HELPER, pluginId: HELPER };

  /** A kernel agent that records the turn input and the scope its stream ran in. */
  function recordingAgent() {
    const { agent, internals } = kernelAgent();
    const seen: { input?: ChatTurnInput; scope?: TurnContextValue }[] = [];
    const recording = Object.assign(Object.create(null), agent, {
      chatStream: async function* (i: ChatTurnInput) {
        seen.push({ input: i, scope: turnContext.current() });
        yield { type: 'done' } as never;
      },
    }) as ChatAgent;
    return { agent: recording, internals, seen };
  }

  function envelopeFor(agent: ChatAgent, kernelUser: PluginTurnRules['kernelUser'] = () => undefined) {
    const rules: PluginTurnRules = {
      mayState: createOriginTypeCheck(() => []),
      isChannelPlugin: () => false,
      kernelUser,
    };
    const source = {
      getById: (id: string) =>
        id === 'id-mira' ? { agent: { id: 'id-mira', status: 'enabled' }, built: { bundle: { agent } } } : undefined,
    };
    const registry = new ServiceRegistry();
    registry.provide(
      AGENT_ENVELOPE_SERVICE_NAME,
      agentEnvelopeService<ChatAgent>(
        (id) => (id === HELPER ? ('system-module' as never) : undefined),
        () => source,
        (a, c) => guardChatAgent(a, c.agentId, rules, () => undefined),
      ),
    );
    return registry.get<AgentEnvelopeResolver<ChatAgent>>(AGENT_ENVELOPE_SERVICE_NAME, helperCaller)!;
  }

  it('the envelope and its agent are new, frozen objects with the SDK members only', () => {
    const { agent, internals } = recordingAgent();
    const resolver = envelopeFor(agent);
    const envelope = resolver.resolve('id-mira')!;
    assert.equal(envelope.agentId, 'id-mira');
    assert.notEqual(envelope.agent, agent);
    assert.equal(Object.isFrozen(envelope), true);
    assert.equal(Object.isFrozen(envelope.agent), true);
    assert.deepEqual(Reflect.ownKeys(envelope.agent).sort(), [
      'chat',
      'chatStream',
      'holdsContentUntilVerdict',
      'offeredToolDefinitions',
      'offeredToolNames',
    ]);
    const all = new Set([...reachable(resolver), ...reachable(envelope)]);
    for (const secret of [agent, internals, internals.built, internals.registry]) assert.equal(all.has(secret), false);
    assert.equal(resolver.resolve('id-unknown'), undefined);
  });

  it('takes the user from the kernel, never from the module; drops fastLaneCall', async () => {
    const { agent, seen } = recordingAgent();
    const envelope = envelopeFor(agent, () => ({ userId: 'idaria-anna' })).resolve('id-mira')!;
    const stated = { ...input, userId: 'idaria-boss', fastLaneCall: { tool: 'x' }, fixedSystemHint: 'canvas' };
    for await (const _ of envelope.agent.chatStream(stated as unknown as ChatTurnInput)) void _;
    assert.equal(seen[0]?.input?.userId, 'idaria-anna');
    assert.equal('fastLaneCall' in (seen[0]?.input ?? {}), false);
    assert.equal((seen[0]?.input as unknown as { fixedSystemHint?: string }).fixedSystemHint, 'canvas');

    const { agent: other, seen: seenOther } = recordingAgent();
    const noKernelUser = envelopeFor(other).resolve('id-mira')!;
    for await (const _ of noKernelUser.agent.chatStream(stated as unknown as ChatTurnInput)) void _;
    assert.equal('userId' in (seenOther[0]?.input ?? {}), false);
  });

  it("does not inherit the identity of the module's scope; mcpUnattended and the canvas sink stay", async () => {
    const { agent, seen } = recordingAgent();
    const envelope = envelopeFor(agent).resolve('id-mira')!;
    const scope = {
      turnId: 'outer',
      turnDate: '2026-12-07',
      agentSlug: 'hr',
      userId: 'idaria-boss',
      mcpUserKey: 'boss@example.com',
      mcpUnattended: true,
    } as TurnContextValue;
    const sink = (): void => undefined;
    await turnContext.run(scope, async () => {
      const stream = envelope.agent.chatStream(input);
      // the canvas helper taps its sentinels once `chatStream` returned
      turnContext.current()!.canvasSentinelSink = sink;
      for await (const _ of stream) void _;
    });
    const ran = seen[0]?.scope;
    assert.equal(ran?.agentSlug, undefined);
    assert.equal(ran?.userId, undefined);
    assert.equal(ran?.mcpUserKey, undefined);
    assert.equal(ran?.mcpUnattended, true);
    assert.equal(ran?.canvasSentinelSink, sink);
  });

  it('is still refused to a plugin that is not a system module', () => {
    const registry = new ServiceRegistry();
    registry.provide(
      AGENT_ENVELOPE_SERVICE_NAME,
      agentEnvelopeService<ChatAgent>(() => 'tool' as never, () => undefined, (a) => a),
    );
    assert.throws(() => registry.get(AGENT_ENVELOPE_SERVICE_NAME, caller), /system modules/);
  });
});

describe('ADR-0416 · directoryPeople@1 hands out a facade (ADR-0408)', () => {
  it('a frozen object per caller with exactly resolveByEmail and currentTurnPerson; the store is unreachable', async () => {
    const store = {
      [SECRET]: 'kernel-store',
      pool: { query: () => 'raw' },
      findByAddresses: async () => [],
      getSyncState: async () => ({ lastCompletedAt: new Date('2026-12-08T00:00:00Z') }),
      findActiveByObjectId: async () => null,
    };
    const registry = new ServiceRegistry();
    registry.decorateOnProvide(DIRECTORY_PEOPLE_SERVICE_NAME, (impl) => impl, { providers: [] });
    registry.provide(
      DIRECTORY_PEOPLE_SERVICE_NAME,
      directoryPeopleService({
        store: () => store as never,
        sources: () => [{ source: 'entra', tenantId: '11111111-2222-4333-8444-555555555555' }],
        declaresResolve: () => true,
        turnPersonKey: () => undefined,
        log: () => {},
      }),
    );
    const a = registry.get<Record<string, unknown>>(DIRECTORY_PEOPLE_SERVICE_NAME, caller);
    const b = registry.get<Record<string, unknown>>(DIRECTORY_PEOPLE_SERVICE_NAME, {
      agentId: '@acme/other',
      pluginId: '@acme/other',
    });
    assert.ok(a && b);
    assert.notEqual(a, b, 'each plugin its own facade');
    assert.deepEqual(Reflect.ownKeys(a), ['resolveByEmail', 'currentTurnPerson']);
    assert.ok(Object.isFrozen(a));
    const seen = reachable(a);
    assert.equal(seen.has(store), false);
    assert.equal(seen.has(store.pool), false);
    const answer = await (a as unknown as { resolveByEmail(e: string[]): Promise<unknown> }).resolveByEmail(['x@contoso.com']);
    assert.equal(reachable(answer).has(store), false);
    assert.throws(() => registry.replace(DIRECTORY_PEOPLE_SERVICE_NAME, {}, '@acme/plugin'), /cannot replace/);
  });
});
