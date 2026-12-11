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
import { createOriginTypeCheck } from '../src/channels/turnOriginGuard.js';
import { ChannelTypeClaims, scopeCoreApiToChannel } from '../src/channels/scopedCoreApi.js';
import { KERNEL_SERVICE_CALLER, ServiceRegistry } from '../src/platform/serviceRegistry.js';
import { agentEnvelopeService } from '../src/platform/agentEnvelopeService.js';
import { type PluginTurnRules } from '../src/channels/turnOriginGuard.js';
import { turnContext, type TurnContextValue } from '@idaria/orchestrator';
import { AGENT_ENVELOPE_SERVICE_NAME, DIRECTORY_PEOPLE_SERVICE_NAME, type AgentEnvelopeResolver } from '@idaria/plugin-api';
import { directoryPeopleService } from '../src/directory/directoryPeopleService.js';
import { Readable } from 'node:stream';
import {
  isNotFound,
  isPluginServiceRefusal,
  PluginServiceRefusedError,
  type CanvasOutputLookup,
  type TigrisStore,
  type UiRouteCatalogReader,
} from '@idaria/plugin-api';
import { channelDirectoryRegistryFacade } from '../src/channels/channelDirectoryFacade.js';
import { ChannelDirectoryRegistry } from '../src/channels/channelDirectoryRegistry.js';
import {
  awaitHoldsChannelType,
  conductorAwaitResolverV2For,
  responderHolderIds,
  type AwaitResponderSources,
} from '../src/conductor/awaitResolverV2.js';
import {
  provideCanvasOutputRegistry,
  provideChannelDirectoryRegistry,
  provideConductorAwaitResolverV2,
  provideTigrisStore,
  provideUiRouteCatalog,
} from '../src/platform/callerBoundServicesWiring.js';
import { CanvasOutputRegistry } from '../src/platform/canvasOutputRegistry.js';
import { uiRouteCatalogReader } from '../src/platform/kernelCatalogFacades.js';
import type { PluginKindFacts } from '../src/platform/pluginKindGate.js';
import { pluginKeySpace, recordedKeySpace, tigrisStoreFor, type TigrisKeySpaceRules } from '../src/platform/tigrisStoreFacade.js';
import { UiRouteCatalog } from '../src/platform/uiRouteCatalog.js';
import { previewServiceCaller } from '../src/plugins/builder/previewRuntime.js';
import { isValidPluginId } from '../src/plugins/manifestLoader.js';
import { channelResolverFor, chatAgentBundleFor, guardChatAgent } from './_helpers/kernelBuiltFactories.js';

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
        (id) => (id === HELPER ? ('system-function' as never) : undefined),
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

  it('is still refused to a plugin that is not a system function', () => {
    const registry = new ServiceRegistry();
    registry.provide(
      AGENT_ENVELOPE_SERVICE_NAME,
      agentEnvelopeService<ChatAgent>(() => 'tool' as never, () => undefined, (a) => a),
    );
    assert.throws(() => registry.get(AGENT_ENVELOPE_SERVICE_NAME, caller), /system functions/);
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

// ---------------------------------------------------------------------------
// ADR 0446 — plugin-facing services bind to the caller
// ---------------------------------------------------------------------------

/** A kernel-like object store: the contract plus internals a plugin must not reach. */
function kernelStore() {
  const objects = new Map<string, Buffer>();
  const internals = { bucket: 'kernel-bucket', client: { send: () => 'raw' } };
  const store = {
    ...internals,
    [SECRET]: internals,
    async exists(key: string) {
      return objects.has(key);
    },
    async put(key: string, body: Buffer) {
      objects.set(key, body);
    },
    async getStream(key: string) {
      if (!objects.has(key)) throw Object.assign(new Error('missing'), { name: 'NoSuchKey' });
      return { stream: Readable.from([objects.get(key)!]), contentType: 'text/plain', contentLength: 1 };
    },
    async delete(key: string) {
      objects.delete(key);
    },
  };
  return { store: store as unknown as TigrisStore, objects, internals };
}

const TEAMS = '@idaria/channel-teams';
const keySpaceRules = (teamsPrefix: string | undefined = 'teams-attachments'): TigrisKeySpaceRules => ({
  keepsStore: (pluginId) => pluginId === '@idaria/orchestrator',
  recordedPrefix: (pluginId) => (pluginId === TEAMS ? teamsPrefix : null),
});

describe('ADR 0446 · tigrisStore@1 is bound to the caller\'s key space', () => {
  const own = `${pluginKeySpace(caller.pluginId)}a.txt`;
  const foreign = 'web-chat/s1/u1/file.pdf';

  it('has exactly the contract\'s members; no kernel object is reachable', () => {
    const { store, internals } = kernelStore();
    const facade = tigrisStoreFor(store, caller, KERNEL_SERVICE_CALLER.pluginId, keySpaceRules(), () => {});
    assert.deepEqual(Reflect.ownKeys(facade).sort(), ['delete', 'exists', 'getStream', 'keyPrefix', 'put']);
    assert.ok(Object.isFrozen(facade));
    assert.equal(facade.keyPrefix, 'plugins/%40acme%2Fplugin/');
    const seen = reachable(facade);
    for (const secret of [store, internals, internals.client]) assert.equal(seen.has(secret), false);
  });

  it('serves keys inside the key space', async () => {
    const { store } = kernelStore();
    const facade = tigrisStoreFor(store, caller, KERNEL_SERVICE_CALLER.pluginId, keySpaceRules(), () => {});
    await facade.put(own, Buffer.from('x'));
    assert.equal(await facade.exists(own), true);
    assert.ok(await facade.getStream(own));
    await facade.delete!(own);
    assert.equal(await facade.exists(own), false);
  });

  it('exists: a key outside the space answers false, even when the object is there', async () => {
    const { store, objects } = kernelStore();
    objects.set(foreign, Buffer.from('x'));
    const facade = tigrisStoreFor(store, caller, KERNEL_SERVICE_CALLER.pluginId, keySpaceRules(), () => {});
    assert.equal(await facade.exists(foreign), false);
    assert.equal(await facade.exists(`${pluginKeySpace('@acme/other')}a.txt`), false);
  });

  it('getStream: a key outside the space fails as a missing object', async () => {
    const { store, objects } = kernelStore();
    objects.set(foreign, Buffer.from('x'));
    const facade = tigrisStoreFor(store, caller, KERNEL_SERVICE_CALLER.pluginId, keySpaceRules(), () => {});
    await assert.rejects(() => facade.getStream(foreign), (err) => isNotFound(err));
  });

  it('put: a key outside the space is refused and logged; nothing is written', async () => {
    const { store, objects } = kernelStore();
    const lines: string[] = [];
    const facade = tigrisStoreFor(store, caller, KERNEL_SERVICE_CALLER.pluginId, keySpaceRules(), (m) => lines.push(m));
    await assert.rejects(() => facade.put(foreign, Buffer.from('x')), (err) => isPluginServiceRefusal(err));
    // the key space itself, without a name under it, is no object key
    await assert.rejects(() => facade.put(pluginKeySpace(caller.pluginId), Buffer.from('x')), PluginServiceRefusedError);
    assert.equal(objects.size, 0);
    assert.match(lines[0]!, /\[security-audit\] tigrisStore: plugin @acme\/plugin called put/);
  });

  it('delete: a key outside the space is refused; the object stays', async () => {
    const { store, objects } = kernelStore();
    objects.set(foreign, Buffer.from('x'));
    const facade = tigrisStoreFor(store, caller, KERNEL_SERVICE_CALLER.pluginId, keySpaceRules(), () => {});
    await assert.rejects(() => facade.delete!(foreign), PluginServiceRefusedError);
    assert.equal(objects.has(foreign), true);
  });

  it('Teams: the attachment prefix is the key space, read per call', async () => {
    const { store } = kernelStore();
    let prefix = 'teams-attachments';
    const teams = { agentId: TEAMS, pluginId: TEAMS };
    const facade = tigrisStoreFor(
      store,
      teams,
      KERNEL_SERVICE_CALLER.pluginId,
      { keepsStore: () => false, recordedPrefix: (id) => (id === TEAMS ? prefix : null) },
      () => {},
    );
    assert.equal(facade.keyPrefix, 'teams-attachments/');
    await facade.put('teams-attachments/conv/file.png', Buffer.from('x'));
    await assert.rejects(() => facade.put(`${pluginKeySpace(TEAMS)}x`, Buffer.from('x')), PluginServiceRefusedError);
    prefix = 'tenant-a/teams';
    assert.equal(facade.keyPrefix, 'tenant-a/teams/');
    assert.equal(await facade.exists('teams-attachments/conv/file.png'), false);
  });

  it('a configured prefix that equals or overlaps a kernel root is no key space', () => {
    for (const bad of ['plugins', 'plugins/x', 'web-chat', 'web-chat/s1', 'documents', 'documents/t', 'default', '', '  ', '/abs']) {
      assert.equal(recordedKeySpace(bad), undefined, bad);
    }
    assert.equal(recordedKeySpace('teams-attachments/'), 'teams-attachments/');
    assert.equal(recordedKeySpace('web'), 'web/');
  });

  it('an overlapping Teams prefix refuses every write and reads nothing', async () => {
    const { store, objects } = kernelStore();
    objects.set('web-chat/s1/a', Buffer.from('x'));
    const teams = { agentId: TEAMS, pluginId: TEAMS };
    const facade = tigrisStoreFor(store, teams, KERNEL_SERVICE_CALLER.pluginId, keySpaceRules('web-chat'), () => {});
    assert.equal(facade.keyPrefix, undefined);
    assert.equal(await facade.exists('web-chat/s1/a'), false);
    await assert.rejects(() => facade.put('web-chat/s1/b', Buffer.from('x')), PluginServiceRefusedError);
  });

  it('the kernel and the bundled agent runtime keep the store', () => {
    const { store } = kernelStore();
    assert.equal(tigrisStoreFor(store, KERNEL_SERVICE_CALLER, KERNEL_SERVICE_CALLER.pluginId, keySpaceRules(), () => {}), store);
    const runtime = { agentId: '@idaria/orchestrator', pluginId: '@idaria/orchestrator' };
    assert.equal(tigrisStoreFor(store, runtime, KERNEL_SERVICE_CALLER.pluginId, keySpaceRules(), () => {}), store);
  });

  it('no default key space is a prefix of another', () => {
    const a = pluginKeySpace('@acme/a');
    const b = pluginKeySpace('@acme/a-b');
    assert.equal(b.startsWith(a), false);
    assert.equal(pluginKeySpace('@acme/a/../b').includes('/../'), false);
  });

  it('is minted per caller through the registry', () => {
    const { store } = kernelStore();
    const registry = new ServiceRegistry();
    provideTigrisStore(registry, store, keySpaceRules(), () => {});
    assert.equal(registry.get('tigrisStore'), store);
    const a = registry.get<TigrisStore>('tigrisStore', caller);
    const b = registry.get<TigrisStore>('tigrisStore', { agentId: '@acme/other', pluginId: '@acme/other' });
    assert.notEqual(a, b);
    assert.notEqual(a?.keyPrefix, b?.keyPrefix);
  });
});

/** Catalogue facts: `@acme/plugin` is a channel, `@acme/tool` a tool, `@idaria/channel-api` bundled. */
const kindFacts: PluginKindFacts = {
  kindOf: (id) => (id === '@acme/tool' ? 'tool' : id === '@acme/plugin' || id === '@acme/other' ? 'channel' : undefined),
  isBundled: (id) => id === '@idaria/channel-api',
};

describe('ADR 0446 · channelDirectoryRegistry@1 binds the channel type to the caller', () => {
  const directory = (channelType: string, originPluginId = 'forged') => ({
    channelType,
    originPluginId,
    listKeys: async () => [{ key: 'k1', label: 'K1' }],
  });
  const claims = () => {
    const owned = new ChannelTypeClaims();
    owned.claim('@acme/other', 'slack');
    return (pluginId: string, type: string) => owned.claim(pluginId, type);
  };

  it('has exactly register and unregister; the registry is unreachable', () => {
    const registry = new ChannelDirectoryRegistry();
    const facade = channelDirectoryRegistryFacade(registry, caller.pluginId, claims(), () => {});
    assert.deepEqual(Reflect.ownKeys(facade).sort(), ['register', 'unregister']);
    assert.ok(Object.isFrozen(facade));
    assert.equal(reachable(facade).has(registry), false);
  });

  it('register: the caller\'s own type, stamped with the kernel-known id', async () => {
    const registry = new ChannelDirectoryRegistry();
    channelDirectoryRegistryFacade(registry, caller.pluginId, claims(), () => {}).register(directory('teams'));
    const all = await registry.listAll();
    assert.equal(all[0]?.originPluginId, caller.pluginId);
    assert.deepEqual(registry.types(), ['teams']);
  });

  it('register: a type another plugin holds, or a kernel type, is refused', () => {
    const registry = new ChannelDirectoryRegistry();
    const lines: string[] = [];
    const facade = channelDirectoryRegistryFacade(registry, caller.pluginId, claims(), (m) => lines.push(m));
    for (const type of ['slack', 'http', 'web', 'api', 'timer', '']) {
      assert.throws(() => facade.register(directory(type)), PluginServiceRefusedError, type);
    }
    assert.equal(registry.size(), 0);
    assert.match(lines[0]!, /\[security-audit\] channelDirectoryRegistry/);
  });

  it('unregister: removes the caller\'s own entry, never another plugin\'s', () => {
    const registry = new ChannelDirectoryRegistry();
    const hold = claims();
    channelDirectoryRegistryFacade(registry, '@acme/other', hold, () => {}).register(directory('slack'));
    const mine = channelDirectoryRegistryFacade(registry, caller.pluginId, hold, () => {});
    mine.register(directory('teams'));
    mine.unregister('slack');
    assert.deepEqual(registry.types(), ['slack', 'teams']);
    mine.unregister('teams');
    assert.deepEqual(registry.types(), ['slack']);
  });

  it('the kernel drops a plugin\'s entries when it deactivates', () => {
    const registry = new ChannelDirectoryRegistry();
    const hold = claims();
    channelDirectoryRegistryFacade(registry, '@acme/other', hold, () => {}).register(directory('slack'));
    channelDirectoryRegistryFacade(registry, caller.pluginId, hold, () => {}).register(directory('teams'));
    registry.unregisterPlugin(caller.pluginId);
    assert.deepEqual(registry.types(), ['slack']);
  });

  it('only channel plugins resolve it; a bundled module passes; the kernel keeps the registry', () => {
    const registry = new ChannelDirectoryRegistry();
    const services = new ServiceRegistry();
    provideChannelDirectoryRegistry(services, registry, { kindFacts, holdsChannelType: claims() }, () => {});
    assert.equal(services.get('channelDirectoryRegistry'), registry);
    assert.ok(services.get('channelDirectoryRegistry', caller));
    assert.ok(services.get('channelDirectoryRegistry', { agentId: '@idaria/channel-api', pluginId: '@idaria/channel-api' }));
    assert.throws(
      () => services.get('channelDirectoryRegistry', { agentId: '@acme/tool', pluginId: '@acme/tool' }),
      PluginServiceRefusedError,
    );
  });
});

describe('ADR 0446 · uiRouteCatalog@1 and canvasOutputRegistry@1 are read-only', () => {
  it('uiRouteCatalog: exactly list(), answering frozen copies', () => {
    const catalog = new UiRouteCatalog();
    catalog.register('@acme/a', { routeId: 'r', path: '/p/acme-a/r', title: 'R' } as never);
    const services = new ServiceRegistry();
    provideUiRouteCatalog(services, catalog);
    assert.equal(services.get('uiRouteCatalog'), catalog);
    const facade = services.get<UiRouteCatalogReader>('uiRouteCatalog', caller)!;
    assert.deepEqual(Reflect.ownKeys(facade), ['list']);
    assert.equal(reachable(facade).has(catalog), false);
    const [first] = facade.list();
    assert.equal(first?.pluginId, '@acme/a');
    assert.throws(() => {
      (first as { title: string }).title = 'changed';
    }, TypeError);
    assert.equal(catalog.list()[0]?.title, 'R');
    assert.equal((facade as unknown as { register?: unknown }).register, undefined);
  });

  it('canvasOutputRegistry: exactly has(); nothing registers through it', () => {
    const registry = new CanvasOutputRegistry();
    registry.register('@acme/a', ['draw']);
    const services = new ServiceRegistry();
    provideCanvasOutputRegistry(services, registry);
    assert.equal(services.get('canvasOutputRegistry'), registry);
    const facade = services.get<CanvasOutputLookup>('canvasOutputRegistry', caller)!;
    assert.deepEqual(Reflect.ownKeys(facade), ['has']);
    assert.equal(reachable(facade).has(registry), false);
    assert.equal(facade.has('draw'), true);
    assert.equal(facade.has({} as never), false);
    assert.equal((facade as unknown as { register?: unknown }).register, undefined);
  });
});

describe('ADR 0446 · conductorAwaitResolver@2', () => {
  const pending = new Map([
    ['aw-teams', 'teams'],
    ['aw-slack', 'slack'],
    ['aw-timer', 'timer'],
  ]);
  function deps(resolved: Array<{ awaitId: string; ids: readonly string[] }>, holderIds: string[] = ['alice@contoso.com']) {
    return {
      pendingAwaitChannelType: async (id: string) => pending.get(id),
      holdsChannelType: (pluginId: string, type: string) => pluginId === caller.pluginId && type === 'teams',
      responderHolderIds: async () => holderIds,
      resolve: async (awaitId: string, ids: readonly string[]) => {
        resolved.push({ awaitId, ids });
        return 'resumed' as const;
      },
    };
  }
  const alice = { kind: 'teams-aad', id: '11111111-2222-4333-8444-555555555555' };

  it('has exactly resolve; answers for an await of a channel type the caller holds', async () => {
    const resolved: Array<{ awaitId: string; ids: readonly string[] }> = [];
    const facade = conductorAwaitResolverV2For(caller, deps(resolved), () => {});
    assert.deepEqual(Reflect.ownKeys(facade), ['resolve']);
    assert.equal(await facade.resolve('aw-teams', alice, true), 'resumed');
    assert.deepEqual(resolved, [{ awaitId: 'aw-teams', ids: ['alice@contoso.com'] }]);
  });

  it('an await of a type the caller does not hold, a kernel type or none pending reads as already_resolved', async () => {
    const resolved: Array<{ awaitId: string; ids: readonly string[] }> = [];
    const lines: string[] = [];
    const facade = conductorAwaitResolverV2For(caller, deps(resolved), (m) => lines.push(m));
    assert.equal(await facade.resolve('aw-slack', { kind: 'slack-user', id: 'U1' }, true), 'already_resolved');
    assert.equal(await facade.resolve('aw-timer', alice, true), 'already_resolved');
    assert.equal(await facade.resolve('aw-gone', alice, true), 'already_resolved');
    assert.deepEqual(resolved, []);
    assert.match(lines[0]!, /\[security-audit\] conductorAwaitResolver@2/);
  });

  it('a channel user the kernel cannot resolve is not_a_holder; nothing is recorded', async () => {
    const resolved: Array<{ awaitId: string; ids: readonly string[] }> = [];
    const facade = conductorAwaitResolverV2For(caller, deps(resolved, []), () => {});
    assert.equal(await facade.resolve('aw-teams', alice, true), 'not_a_holder');
    assert.equal(await facade.resolve('aw-teams', 'alice@contoso.com' as never, true), 'not_a_holder');
    assert.deepEqual(resolved, []);
  });

  it('only channel plugins resolve it; the first major is not registered', () => {
    const services = new ServiceRegistry();
    provideConductorAwaitResolverV2(services, kindFacts, deps([]), () => {});
    assert.ok(services.get('conductorAwaitResolver@2', caller));
    assert.throws(
      () => services.get('conductorAwaitResolver@2', { agentId: '@acme/tool', pluginId: '@acme/tool' }),
      PluginServiceRefusedError,
    );
    assert.equal(services.get('conductorAwaitResolver', caller), undefined);
  });
});

describe('ADR 0446 · the kernel resolves the responder of an await', () => {
  const aad = '11111111-2222-4333-8444-555555555555';
  function sources(link: { linkedUserId?: string; linkedDirectoryPersonId?: string } = {}) {
    const calls: string[] = [];
    const src: AwaitResponderSources = {
      knowledgeGraph: () => ({
        resolveOrCreateChannelIdentity: async (input: { channelKind: string; channelUserId: string }) => {
          calls.push(`kg:${input.channelKind}:${input.channelUserId}`);
          return { idariaUserId: 'cluster-1', ...link } as never;
        },
      }),
      activeAccountEmail: async (id) => (id === 'acct-1' ? 'Bob@Contoso.com' : undefined),
      activePersonById: async (id) => (id === 'person-1' ? { mail: 'carol@contoso.com', upn: 'Carol@contoso.onmicrosoft.com' } : undefined),
      activePersonByObjectId: async (id) => (id === aad ? { mail: 'alice@contoso.com', upn: null } : undefined),
    };
    return { src, calls };
  }

  it('a Teams user the directory lists by object id', async () => {
    const { src } = sources();
    assert.deepEqual(await responderHolderIds(src, 'teams', { kind: 'teams-aad', id: aad }, () => {}), ['alice@contoso.com']);
  });

  it('an administrator link to an account or a directory person decides first, canonicalised', async () => {
    assert.deepEqual(
      await responderHolderIds(sources({ linkedUserId: 'acct-1' }).src, 'teams', { kind: 'teams-aad', id: aad }, () => {}),
      ['bob@contoso.com'],
    );
    assert.deepEqual(
      await responderHolderIds(sources({ linkedDirectoryPersonId: 'person-1' }).src, 'telegram', { kind: 'telegram-chat', id: '42' }, () => {}),
      ['carol@contoso.com', 'carol@contoso.onmicrosoft.com'],
    );
  });

  it('a link to a disabled account or a gone person names nobody', async () => {
    assert.deepEqual(await responderHolderIds(sources({ linkedUserId: 'acct-x' }).src, 'teams', { kind: 'teams-aad', id: aad }, () => {}), []);
    assert.deepEqual(await responderHolderIds(sources({ linkedDirectoryPersonId: 'p-x' }).src, 'teams', { kind: 'teams-aad', id: aad }, () => {}), []);
  });

  it('a kind naming another channel type, an unknown channel or a failing lookup resolves nobody', async () => {
    const { src, calls } = sources();
    assert.deepEqual(await responderHolderIds(src, 'teams', { kind: 'slack-user', id: aad }, () => {}), []);
    assert.deepEqual(await responderHolderIds(src, 'nochannel', { kind: 'custom', id: 'x' }, () => {}), []);
    assert.deepEqual(calls, []);
    const failing: AwaitResponderSources = { ...src, knowledgeGraph: () => ({ resolveOrCreateChannelIdentity: async () => { throw new Error('down'); } }) };
    assert.deepEqual(await responderHolderIds(failing, 'teams', { kind: 'teams-aad', id: aad }, () => {}), []);
  });

  it('a Telegram user without a link resolves nobody (no directory by chat id)', async () => {
    assert.deepEqual(await responderHolderIds(sources().src, 'telegram', { kind: 'telegram-chat', id: '42' }, () => {}), []);
  });
});

describe('ADR 0446 · the boundaries hold for unusual input', () => {
  it('tigrisStore: a key that climbs, repeats a separator or carries a backslash is outside the space', async () => {
    const { store, objects } = kernelStore();
    const lines: string[] = [];
    const facade = tigrisStoreFor(store, caller, KERNEL_SERVICE_CALLER.pluginId, keySpaceRules(), (m) => lines.push(m));
    const space = pluginKeySpace(caller.pluginId);
    objects.set('web-chat/s1/a', Buffer.from('x'));
    for (const key of [`${space}../../web-chat/s1/a`, `${space}./a`, `${space}a//b`, `${space}a\\b`, `${space}a\u0000`, space]) {
      assert.equal(await facade.exists(key), false, key);
      await assert.rejects(() => facade.put(key, Buffer.from('x')), PluginServiceRefusedError, key);
      await assert.rejects(() => facade.delete!(key), PluginServiceRefusedError, key);
    }
    assert.equal(objects.get('web-chat/s1/a')?.toString(), 'x');
    assert.ok(lines.every((l) => /\[security-audit\] tigrisStore/.test(l)));
  });

  it('channelDirectoryRegistry: a register without a lister claims no channel type', () => {
    const owned = new ChannelTypeClaims();
    const facade = channelDirectoryRegistryFacade(
      new ChannelDirectoryRegistry(),
      caller.pluginId,
      (pluginId, type) => owned.claim(pluginId, type),
      () => {},
    );
    assert.throws(() => facade.register({ channelType: 'discord' } as never), PluginServiceRefusedError);
    assert.equal(owned.ownerOf('discord'), undefined);
  });

  it('conductorAwaitResolver@2: a manifest type another plugin claimed is not held', () => {
    const owned = new ChannelTypeClaims();
    owned.claim('@acme/teams', 'teams');
    const derived = createOriginTypeCheck(() => ['teams']);
    const holds = awaitHoldsChannelType(derived, (type) => owned.ownerOf(type));
    assert.equal(holds('@acme/impostor', 'teams'), false);
    assert.equal(holds('@acme/teams', 'teams'), true);
    assert.equal(holds('@acme/impostor', 'Teams '), false);
    // nobody claimed it yet: the manifest decides, as for a turn
    assert.equal(awaitHoldsChannelType(derived, () => undefined)('@acme/impostor', 'teams'), true);
  });

  it('conductorAwaitResolver@2: an await id the store cannot read, or an overlong one, reads as already_resolved', async () => {
    const lines: string[] = [];
    let reads = 0;
    const facade = conductorAwaitResolverV2For(
      caller,
      {
        pendingAwaitChannelType: async () => {
          reads += 1;
          throw new Error('invalid input syntax for type uuid: "x\nsecret"');
        },
        holdsChannelType: () => true,
        responderHolderIds: async () => ['alice@contoso.com'],
        resolve: async () => 'resumed' as const,
      },
      (m) => lines.push(m),
    );
    const alice = { kind: 'teams-aad', id: '11111111-2222-4333-8444-555555555555' };
    assert.equal(await facade.resolve('not-a-uuid', alice, true), 'already_resolved');
    assert.equal(await facade.resolve('a'.repeat(129), alice, true), 'already_resolved');
    assert.equal(reads, 1);
    assert.equal(lines.length, 1);
    assert.doesNotMatch(lines[0]!, /\n/);
  });

  it('uiRouteCatalog: a field stored with a foreign type is left out, the list still answers', () => {
    const descriptors = [
      { pluginId: '@acme/a', routeId: 'r', path: '/r', title: 'R', description: () => 'x', order: Number.NaN },
      { pluginId: '@acme/b', routeId: 's', path: '/s', title: 'S', description: 'ok', order: 2, extra: { secret: true } },
      { pluginId: '@acme/c', routeId: 't', path: '/t', title: 7 },
    ] as never;
    const list = uiRouteCatalogReader({ list: () => descriptors }).list();
    assert.deepEqual(
      list.map((d) => ({ ...d })),
      [
        { pluginId: '@acme/a', routeId: 'r', path: '/r', title: 'R' },
        { pluginId: '@acme/b', routeId: 's', path: '/s', title: 'S', description: 'ok', order: 2 },
      ],
    );
  });
});

describe('ADR 0446 · a Builder preview asks host services as its own caller', () => {
  it('is not a plugin id, whatever the draft calls itself', () => {
    const preview = previewServiceCaller('d1');
    assert.equal(preview.pluginId, 'builder-preview:d1');
    assert.equal(isValidPluginId(preview.pluginId), false);
  });

  it('inherits nothing the kernel records for a bundled module or a channel plugin', () => {
    const preview = previewServiceCaller('d1');
    const { store } = kernelStore();
    const services = new ServiceRegistry();
    provideTigrisStore(services, store, keySpaceRules(), () => {});
    const facts: PluginKindFacts = {
      kindOf: (id) => (id === TEAMS ? 'channel' : id === '@idaria/orchestrator' ? 'tool' : undefined),
      isBundled: (id) => id === '@idaria/orchestrator',
    };
    provideConductorAwaitResolverV2(
      services,
      facts,
      {
        pendingAwaitChannelType: async () => 'teams',
        holdsChannelType: () => true,
        responderHolderIds: async () => ['alice@contoso.com'],
        resolve: async () => 'resumed',
      },
      () => {},
    );
    // the bundled agent runtime keeps the store; its preview namesake gets a key space of its own
    assert.equal(services.get('tigrisStore', { agentId: '@idaria/orchestrator', pluginId: '@idaria/orchestrator' }), store);
    const previewStore = services.get<TigrisStore>('tigrisStore', preview);
    assert.notEqual(previewStore, store);
    assert.equal(previewStore?.keyPrefix, pluginKeySpace(preview.pluginId));
    // the channel plugin resolves the await resolver; a preview never does
    assert.ok(services.get('conductorAwaitResolver@2', { agentId: TEAMS, pluginId: TEAMS }));
    assert.throws(() => services.get('conductorAwaitResolver@2', preview), PluginServiceRefusedError);
  });
});
