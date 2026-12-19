import { strict as assert } from 'node:assert';
import { describe, it, beforeEach } from 'node:test';

import {
  LlmBudgetExceededError,
  LlmModelNotAllowedError,
  LlmServiceUnavailableError,
} from '@idaria/plugin-api';
import type { LlmProvider } from '@idaria/plugin-api';
import { runInExecutionContext } from '@idaria/usage-telemetry';
import { turnContext } from '@idaria/orchestrator';
import { modelForClass } from '@idaria/llm-provider';
import { useBuiltinProviders } from '../_helpers/builtinProviders.js';

import type { Plugin } from '../../src/api/admin-v1.js';
import type {
  PluginCatalog,
  PluginCatalogEntry,
} from '../../src/plugins/manifestLoader.js';
import { ServiceRegistry } from '../../src/platform/serviceRegistry.js';
import { NotificationRouter } from '../../src/platform/notificationRouter.js';
import { UiRouteCatalog } from '../../src/platform/uiRouteCatalog.js';
import { createPluginContext } from '../_helpers/kernelBuiltFactories.js';

useBuiltinProviders();

const stubVault = {
  get: async () => undefined,
  list: async () => [],
} as unknown as Parameters<typeof createPluginContext>[0]['vault'];
const stubInstalledRegistry = {
  has: () => true,
  get: () => undefined,
  list: () => [],
  getOrThrow: () => {
    throw new Error('not used');
  },
} as unknown as Parameters<typeof createPluginContext>[0]['registry'];
const stubNativeToolRegistry = {
  register: () => () => {},
  registerHandler: () => () => {},
} as unknown as Parameters<typeof createPluginContext>[0]['nativeToolRegistry'];
const stubRouteRegistry = {
  register: () => () => {},
  disposeBySource: () => 0,
} as unknown as Parameters<typeof createPluginContext>[0]['routeRegistry'];
const stubJobScheduler = {
  register: () => () => {},
  stopForPlugin: () => {},
} as unknown as Parameters<typeof createPluginContext>[0]['jobScheduler'];

function makePlugin(
  id: string,
  llm: {
    llm_models_allowed?: string[];
    llm_calls_per_invocation?: number;
    llm_max_tokens_per_call?: number;
  } = {},
): Plugin {
  return {
    id,
    kind: 'agent',
    name: id,
    version: '0.1.0',
    latest_version: '0.1.0',
    description: '',
    authors: [],
    license: 'Proprietary',
    icon_url: null,
    categories: [],
    domain: 'test',
    compat_core: '>=2.0 <3.0',
    signed: false,
    signed_by: null,
    setup_fields: [],
    permissions_summary: {
      memory_reads: [],
      memory_writes: [],
      graph_reads: [],
      graph_writes: [],
      network_outbound: [],
      ...llm,
    },
    integrations_summary: [],
    install_state: 'available',
    depends_on: [],
    jobs: [],
    provides: [],
    requires: [],
  };
}

function makeFakeCatalog(plugins: Plugin[]): PluginCatalog {
  const entries: PluginCatalogEntry[] = plugins.map((plugin) => ({
    plugin,
    manifest: {},
    source_path: `/abs/${plugin.id}/manifest.yaml`,
    source_kind: 'manifest-v1',
    // #794 — test fixtures are unprivileged: only the built-in package
    // store may assert 'bundled'.
    origin: 'installed',
  }));
  return {
    list: () => entries,
    get: (id: string) => entries.find((e) => e.plugin.id === id),
  } as unknown as PluginCatalog;
}

interface LlmCalls {
  count: number;
  lastModel: string;
  lastMaxTokens: number | undefined;
}

function makeFakeLlm(calls: LlmCalls): LlmProvider {
  return {
    async complete(req) {
      calls.count++;
      calls.lastModel = req.model;
      calls.lastMaxTokens = req.maxTokens;
      return {
        text: `fake-response for ${req.model}`,
        model: req.model,
        inputTokens: 10,
        outputTokens: 5,
        finishReason: 'stop',
        stopReason: 'end_turn',
      };
    },
  };
}

describe('agent-reference / LlmAccessor (OB-29-3)', () => {
  let registry: ServiceRegistry;

  beforeEach(() => {
    registry = new ServiceRegistry();
  });

  it('ctx.llm is undefined when manifest has no models_allowed', () => {
    const catalog = makeFakeCatalog([makePlugin('plain', {})]);
    const ctx = createPluginContext({
      agentId: 'plain',
      vault: stubVault,
      registry: stubInstalledRegistry,
      catalog,
      serviceRegistry: registry,
      nativeToolRegistry: stubNativeToolRegistry,
      routeRegistry: stubRouteRegistry,
      jobScheduler: stubJobScheduler,
    });
    assert.equal(ctx.llm, undefined);
  });

  it('complete passes through allowed model to provider', async () => {
    const calls: LlmCalls = { count: 0, lastModel: '', lastMaxTokens: undefined };
    registry.provide('llm', makeFakeLlm(calls));
    const catalog = makeFakeCatalog([
      makePlugin('caller', { llm_models_allowed: ['claude-haiku-4-5*'] }),
    ]);
    const ctx = createPluginContext({
      agentId: 'caller',
      vault: stubVault,
      registry: stubInstalledRegistry,
      catalog,
      serviceRegistry: registry,
      nativeToolRegistry: stubNativeToolRegistry,
      routeRegistry: stubRouteRegistry,
      jobScheduler: stubJobScheduler,
    });
    assert.ok(ctx.llm);
    const r = await ctx.llm!.complete({
      model: 'claude-haiku-4-5-20251001',
      messages: [{ role: 'user', content: 'hi' }],
    });
    assert.equal(r.text, 'fake-response for claude-haiku-4-5-20251001');
    assert.equal(calls.count, 1);
  });

  it('rejects model not in whitelist', async () => {
    const calls: LlmCalls = { count: 0, lastModel: '', lastMaxTokens: undefined };
    registry.provide('llm', makeFakeLlm(calls));
    const catalog = makeFakeCatalog([
      makePlugin('caller', { llm_models_allowed: ['claude-haiku-4-5*'] }),
    ]);
    const ctx = createPluginContext({
      agentId: 'caller',
      vault: stubVault,
      registry: stubInstalledRegistry,
      catalog,
      serviceRegistry: registry,
      nativeToolRegistry: stubNativeToolRegistry,
      routeRegistry: stubRouteRegistry,
      jobScheduler: stubJobScheduler,
    });
    await assert.rejects(
      ctx.llm!.complete({
        model: 'claude-opus-4-7',
        messages: [{ role: 'user', content: 'hi' }],
      }),
      LlmModelNotAllowedError,
    );
    assert.equal(calls.count, 0);
  });

  it('throws LlmServiceUnavailableError when no provider is registered', async () => {
    const catalog = makeFakeCatalog([
      makePlugin('caller', { llm_models_allowed: ['claude-haiku-4-5*'] }),
    ]);
    const ctx = createPluginContext({
      agentId: 'caller',
      vault: stubVault,
      registry: stubInstalledRegistry,
      catalog,
      serviceRegistry: registry,
      nativeToolRegistry: stubNativeToolRegistry,
      routeRegistry: stubRouteRegistry,
      jobScheduler: stubJobScheduler,
    });
    await assert.rejects(
      ctx.llm!.complete({
        model: 'claude-haiku-4-5',
        messages: [{ role: 'user', content: 'hi' }],
      }),
      LlmServiceUnavailableError,
    );
  });

  it('enforces calls_per_invocation budget', async () => {
    const calls: LlmCalls = { count: 0, lastModel: '', lastMaxTokens: undefined };
    registry.provide('llm', makeFakeLlm(calls));
    const catalog = makeFakeCatalog([
      makePlugin('caller', {
        llm_models_allowed: ['claude-haiku-4-5'],
        llm_calls_per_invocation: 2,
      }),
    ]);
    const ctx = createPluginContext({
      agentId: 'caller',
      vault: stubVault,
      registry: stubInstalledRegistry,
      catalog,
      serviceRegistry: registry,
      nativeToolRegistry: stubNativeToolRegistry,
      routeRegistry: stubRouteRegistry,
      jobScheduler: stubJobScheduler,
    });
    await ctx.llm!.complete({
      model: 'claude-haiku-4-5',
      messages: [{ role: 'user', content: 'a' }],
    });
    await ctx.llm!.complete({
      model: 'claude-haiku-4-5',
      messages: [{ role: 'user', content: 'b' }],
    });
    await assert.rejects(
      ctx.llm!.complete({
        model: 'claude-haiku-4-5',
        messages: [{ role: 'user', content: 'c' }],
      }),
      LlmBudgetExceededError,
    );
  });

  it('follows global provider changes for both the class gate and dispatch unless pinned', async () => {
    const fast = modelForClass('fast', 'openai');
    const original = modelForClass('fast', 'anthropic');
    assert.ok(fast && original);
    const calls: LlmCalls = { count: 0, lastModel: '', lastMaxTokens: undefined };
    const openaiCalls: string[] = [];
    const anthropic = makeFakeLlm(calls);
    let openai = {
      id: 'openai',
      capabilities: {
        tools: false,
        vision: false,
        streaming: false,
        promptCaching: false,
        forcedToolChoice: false,
        parallelToolCalls: false,
      },
      async complete(req: { model: string }) {
        openaiCalls.push(req.model);
        return {
          content: [{ type: 'text', text: `openai-response for ${req.model}` }],
          finishReason: 'stop',
          model: req.model,
          usage: { inputTokens: 1, outputTokens: 1 },
        };
      },
    };
    registry.provide('llm', anthropic);
    registry.provide('llmProviderPool', {
      get: async (providerId: string) => (providerId === 'openai' ? openai : undefined),
    });
    const global = { llm_provider: 'anthropic' };
    const caller: Record<string, unknown> = {};
    const installed = {
      ...stubInstalledRegistry,
      get(id: string) {
        const config = id === 'caller' ? caller : global;
        return {
          id,
          config,
          status: 'active' as const,
          installed_version: '1.0.0',
          installed_at: '2026-01-01T00:00:00Z',
        };
      },
    };
    const catalog = makeFakeCatalog([makePlugin('caller', { llm_models_allowed: ['class:fast'] })]);
    const ctx = createPluginContext({
      agentId: 'caller',
      vault: stubVault,
      registry: installed,
      notificationRouter: new NotificationRouter(),
      uiRouteCatalog: new UiRouteCatalog(),
      catalog,
      serviceRegistry: registry,
      nativeToolRegistry: stubNativeToolRegistry,
      routeRegistry: stubRouteRegistry,
      jobScheduler: stubJobScheduler,
    });

    const complete = (model: string) =>
      ctx.llm!.complete({ model, messages: [{ role: 'user', content: 'hello' }] });
    await complete(original.modelId);
    global.llm_provider = 'openai';
    await assert.rejects(complete(original.modelId), LlmModelNotAllowedError);
    assert.equal((await complete(fast.modelId)).text, `openai-response for ${fast.modelId}`);
    const first = openai;
    openai = {
      ...first,
      async complete() {
        throw new Error('rotated');
      },
    };
    await assert.rejects(complete(fast.modelId), /rotated/);
    caller.llm_provider = 'anthropic';
    await complete(original.modelId);
    assert.equal(calls.count, 2);
    assert.deepEqual(openaiCalls, [fast.modelId]);
  });

  it('resets the LLM budget for each agent turn', async () => {
    const calls: LlmCalls = { count: 0, lastModel: '', lastMaxTokens: undefined };
    const catalog = makeFakeCatalog([
      makePlugin('caller', {
        llm_models_allowed: ['claude-haiku-4-5'],
        llm_calls_per_invocation: 1,
      }),
    ]);
    const ctx = createPluginContext({
      agentId: 'caller',
      vault: stubVault,
      registry: stubInstalledRegistry,
      notificationRouter: new NotificationRouter(),
      uiRouteCatalog: new UiRouteCatalog(),
      catalog,
      serviceRegistry: registry,
      nativeToolRegistry: stubNativeToolRegistry,
      routeRegistry: stubRouteRegistry,
      jobScheduler: stubJobScheduler,
    });
    const complete = () =>
      ctx.llm!.complete({
        model: 'claude-haiku-4-5',
        messages: [{ role: 'user', content: 'turn' }],
      });

    const turn = (turnId: string) => ({ turnId, turnDate: '2026-12-07', agentSlug: 'caller' });
    await turnContext.run(turn('a'), async () => {
      await assert.rejects(complete, LlmServiceUnavailableError);
      registry.provide('llm', makeFakeLlm(calls));
      const results = await Promise.allSettled([complete(), complete()]);
      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
      assert.ok(
        results.some((r) => r.status === 'rejected' && r.reason instanceof LlmBudgetExceededError),
      );
      await turnContext.run(turn('b'), complete);
      await assert.rejects(complete, LlmBudgetExceededError);
    });
    await runInExecutionContext(
      { kind: 'agent_turn', ownerId: 'caller', agentSlug: 'caller' },
      async () => {
        await complete();
      },
    );
    assert.equal(calls.count, 3);
  });

  it('clamps maxTokens to manifest cap (silent)', async () => {
    const calls: LlmCalls = { count: 0, lastModel: '', lastMaxTokens: undefined };
    registry.provide('llm', makeFakeLlm(calls));
    const catalog = makeFakeCatalog([
      makePlugin('caller', {
        llm_models_allowed: ['claude-haiku-4-5'],
        llm_max_tokens_per_call: 512,
      }),
    ]);
    const ctx = createPluginContext({
      agentId: 'caller',
      vault: stubVault,
      registry: stubInstalledRegistry,
      catalog,
      serviceRegistry: registry,
      nativeToolRegistry: stubNativeToolRegistry,
      routeRegistry: stubRouteRegistry,
      jobScheduler: stubJobScheduler,
    });
    await ctx.llm!.complete({
      model: 'claude-haiku-4-5',
      messages: [{ role: 'user', content: 'x' }],
      maxTokens: 99_999, // way above the 512 cap
    });
    assert.equal(calls.lastMaxTokens, 512);
  });

  it('exact (non-wildcard) model matches', async () => {
    const calls: LlmCalls = { count: 0, lastModel: '', lastMaxTokens: undefined };
    registry.provide('llm', makeFakeLlm(calls));
    const catalog = makeFakeCatalog([
      makePlugin('caller', { llm_models_allowed: ['claude-sonnet-4-6'] }),
    ]);
    const ctx = createPluginContext({
      agentId: 'caller',
      vault: stubVault,
      registry: stubInstalledRegistry,
      catalog,
      serviceRegistry: registry,
      nativeToolRegistry: stubNativeToolRegistry,
      routeRegistry: stubRouteRegistry,
      jobScheduler: stubJobScheduler,
    });
    await ctx.llm!.complete({
      model: 'claude-sonnet-4-6',
      messages: [{ role: 'user', content: 'x' }],
    });
    await assert.rejects(
      ctx.llm!.complete({
        model: 'claude-sonnet-4-6-20251001',
        messages: [{ role: 'user', content: 'x' }],
      }),
      LlmModelNotAllowedError,
    );
  });

  it('modelsAllowed exposes manifest declaration', () => {
    const calls: LlmCalls = { count: 0, lastModel: '', lastMaxTokens: undefined };
    registry.provide('llm', makeFakeLlm(calls));
    const catalog = makeFakeCatalog([
      makePlugin('caller', {
        llm_models_allowed: ['claude-haiku-4-5*', 'claude-sonnet-4-6'],
      }),
    ]);
    const ctx = createPluginContext({
      agentId: 'caller',
      vault: stubVault,
      registry: stubInstalledRegistry,
      catalog,
      serviceRegistry: registry,
      nativeToolRegistry: stubNativeToolRegistry,
      routeRegistry: stubRouteRegistry,
      jobScheduler: stubJobScheduler,
    });
    assert.deepEqual([...ctx.llm!.modelsAllowed], [
      'claude-haiku-4-5*',
      'claude-sonnet-4-6',
    ]);
  });
});
