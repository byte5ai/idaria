/**
 * ADR-0393 (#2417) — `ctx.tools.invoke` runs a tool only inside someone's
 * grant. Real orchestrators answer the grant question here, so the rule is
 * the one the model's tool loop uses (ADR-0366), base-only default included.
 */

import { strict as assert } from 'node:assert';
import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, it } from 'node:test';

import Anthropic from '@anthropic-ai/sdk';
import {
  currentPluginSandboxScope,
  turnContext,
  type AgentTurnGrants,
} from '@idaria/orchestrator';
import { InMemoryNudgeRegistry } from '@idaria/plugin-api';
import type { EntityRefBus, KnowledgeGraph, MemoryStore } from '@idaria/plugin-api';

import type { OrchestratorDeps } from '../packages/harness-orchestrator/src/buildOrchestrator.js';
import { kernelCapabilityGrantId } from '../packages/harness-orchestrator/src/kernelCapabilities.js';
import { NativeToolRegistry } from '../packages/harness-orchestrator/src/nativeToolRegistry.js';
import { conductorActions } from './_helpers/conductorActions.js';
import { buildForAgent } from '../packages/harness-orchestrator/src/registry/applyDiff.js';
import type { AgentRow } from '../packages/harness-orchestrator/src/registry/configStore.js';
import type { Plugin } from '../src/api/admin-v1.js';
import type { PluginCatalog, PluginCatalogEntry } from '../src/plugins/manifestLoader.js';
import { createMigrationContext } from '../src/platform/pluginContext.js';
import type { PluginKernelCapabilityGrantStore } from '../src/platform/pluginKernelCapabilityGrantStore.js';
import { ServiceRegistry } from '../src/platform/serviceRegistry.js';
import { actingAgent, openAgentTurn } from './_helpers/kernelBootHandles.js';
import { createPluginContext } from './_helpers/kernelBuiltFactories.js';

// #2663 — the kernel instance's handle: the gate `pluginContext` reads is the
// one `@idaria/orchestrator` resolves to (dist).
const runInConductorAction = conductorActions.run;

type CtxOpts = Parameters<typeof createPluginContext>[0];

const CALLER = '@acme/caller';
const ODOO = '@idaria/integration-odoo';
const ODOO_TOOL = 'odoo_version';
/** A plugin ODOO itself builds on: reached through the dependency chain. */
const ODOO_BASE = '@idaria/odoo-base';
const ODOO_BASE_TOOL = 'odoo_base_ping';
const OWN_TOOL = 'caller_read';
const EXECUTE = 'execute';
const FIND_FREE_SLOTS = 'find_free_slots';
const ASK_USER_CHOICE = 'ask_user_choice';
const QUERY_KNOWLEDGE_GRAPH = 'query_knowledge_graph';
const DELIVER_DATA = 'deliver_data';
const MEMORY = 'memory';
const MODEL_ONLY_TOOL = 'credential_request';
const CONDUCTOR_ONLY_TOOL = 'caller_send_reminders';
const DEFAULT_SLUG = 'empfang';
const RUNTIME = {
  model: 'm',
  maxTokens: 100,
  maxToolIterations: 4,
  isInstanceDefault: (slug: string) => slug === DEFAULT_SLUG,
};

interface CallerManifest {
  readonly kind?: string;
  readonly dependsOn?: readonly string[];
  /** Where the catalogue got the plugin from. */
  readonly origin?: 'installed' | 'bundled';
  /** ADR-0407 — `permissions.kernel_capabilities` of the installed manifest. */
  readonly kernelCapabilities?: readonly string[];
}

interface ServedAgent {
  readonly agent: AgentRow;
  readonly built: ReturnType<typeof buildForAgent>;
}

/** `agents.id` per slug, as a plugin gets it from `AgentEnvelope.agentId`. */
const AGENT_IDS: Readonly<Record<string, string>> = {
  plain: 'a0000000-0000-4000-8000-000000000001',
  dev: 'a0000000-0000-4000-8000-000000000002',
  empfang: 'a0000000-0000-4000-8000-000000000003',
  paused: 'a0000000-0000-4000-8000-000000000004',
};
const idOf = (slug: string): string => AGENT_IDS[slug] ?? assert.fail(`no id for ${slug}`);

/** Every call carries it; no log line and no refusal may repeat it. */
const SECRET_INPUT = { query: 'SECRET-INPUT-2417' };

let rowSeq = 0;
function agentRow(slug: string, status: string): AgentRow {
  rowSeq += 1;
  return {
    id: AGENT_IDS[slug] ?? `00000000-0000-0000-0000-${rowSeq.toString().padStart(12, '0')}`,
    slug,
    name: slug,
    description: null,
    privacyProfile: 'default',
    status,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  } as AgentRow;
}

function catalogFor(manifest: CallerManifest, callerInCatalog: boolean): PluginCatalog {
  const entryOf = (id: string, over: Partial<Plugin>, origin = 'installed'): PluginCatalogEntry =>
    ({
      plugin: {
        id,
        kind: 'integration',
        name: id,
        version: '0.1.0',
        domain: 'test',
        setup_fields: [],
        permissions_summary: {
          memory_reads: [],
          memory_writes: [],
          graph_reads: [],
          graph_writes: [],
          network_outbound: [],
        },
        depends_on: [],
        provides: [],
        requires: [],
        optional_requires: [],
        ...over,
      } as unknown as Plugin,
      manifest: {},
      source_path: `/abs/${id}/manifest.yaml`,
      source_kind: 'manifest-v1',
      origin,
    }) as unknown as PluginCatalogEntry;
  const entries = new Map<string, PluginCatalogEntry>([
    [
      CALLER,
      entryOf(
        CALLER,
        {
          kind: (manifest.kind ?? 'integration') as Plugin['kind'],
          depends_on: [...(manifest.dependsOn ?? [])],
          permissions_summary: {
            memory_reads: [],
            memory_writes: [],
            graph_reads: [],
            graph_writes: [],
            network_outbound: [],
            kernel_capabilities: [...(manifest.kernelCapabilities ?? [])],
          },
          // What a plugin can write into its own manifest at no cost.
          optional_requires: ['turnContext@1', 'nativeToolRegistry@1', 'orchestratorRegistry@1'],
        } as unknown as Partial<Plugin>,
        manifest.origin ?? 'installed',
      ),
    ],
    [ODOO, entryOf(ODOO, { depends_on: [ODOO_BASE] })],
    [ODOO_BASE, entryOf(ODOO_BASE, {})],
  ]);
  if (!callerInCatalog) entries.delete(CALLER);
  return {
    list: () => [...entries.values()],
    get: (id: string) => entries.get(id),
    isBundledId: () => false,
  } as unknown as PluginCatalog;
}

interface Harness {
  readonly ctx: Pick<ReturnType<typeof createPluginContext>, 'tools' | 'services'>;
  /** `agentId`: the agent the plugin names for the call (`options.agentId`). */
  readonly invoke: (name: string, agentId?: string) => Promise<string>;
  /** Runs `fn` inside a turn the orchestrator of `slug` opened. */
  readonly inTurn: <T>(slug: string, fn: () => Promise<T>) => Promise<T>;
  /** The grant check of the agent `slug`, as kernel code holds it. */
  readonly grantsOf: (slug: string) => AgentTurnGrants;
  /** Names of the handlers that ran, in order. */
  readonly ran: string[];
  readonly nativeToolRegistry: NativeToolRegistry;
  /** ADR-0407 — the operator's grant rows of the calling plugin, live. */
  readonly operatorGrants: Set<string>;
  /** The sandbox scope the kernel stated for each `execute` that ran. */
  readonly executeScopes: (string | undefined)[];
  /** #2523 — how often the operator's grant was read. */
  readonly grantReads: () => number;
}

function harness(
  manifest: CallerManifest = {},
  opts: {
    registry?: boolean;
    inCatalog?: boolean;
    operatorGrants?: readonly string[];
    /** #2523 — the grant read rejects, as a database that is down would. */
    grantReadFails?: boolean;
    /** #2524 — the context an `onMigrate` hook gets instead of the runtime one. */
    migration?: boolean;
  } = {},
): Harness {
  const nativeToolRegistry = new NativeToolRegistry();
  const ran: string[] = [];
  const operatorGrants = new Set<string>(opts.operatorGrants ?? []);
  const executeScopes: (string | undefined)[] = [];
  let grantReads = 0;
  const kernelCapabilityGrantStore: PluginKernelCapabilityGrantStore = {
    listForPlugin: (pluginId) => {
      grantReads += 1;
      if (opts.grantReadFails === true) return Promise.reject(new Error('database down'));
      return Promise.resolve(pluginId === CALLER ? new Set(operatorGrants) : new Set());
    },
    grant: () => Promise.resolve(),
    revoke: () => Promise.resolve(false),
    revokeAllForPlugin: () => Promise.resolve(0),
    revokeAllExcept: () => Promise.resolve([]),
  };
  const tool = (name: string, agentId?: string): void => {
    nativeToolRegistry.register(name, {
      spec: { name, description: name, input_schema: { type: 'object', properties: {} } },
      handler: async () => {
        ran.push(name);
        return `${name}: ok`;
      },
      ...(agentId ? { agentId } : {}),
    });
  };
  tool(ODOO_TOOL, ODOO);
  tool(ODOO_BASE_TOOL, ODOO_BASE);
  tool(OWN_TOOL, CALLER);
  nativeToolRegistry.register(EXECUTE, {
    spec: { name: EXECUTE, description: EXECUTE, input_schema: { type: 'object', properties: {} } },
    handler: async () => {
      ran.push(EXECUTE);
      executeScopes.push(currentPluginSandboxScope());
      return `${EXECUTE}: ok`;
    },
  });
  tool('list_triggers');
  tool(DELIVER_DATA);
  // Kernel tools whose registry handler serves one agent's own instances.
  tool(FIND_FREE_SLOTS);
  tool(ASK_USER_CHOICE);
  tool(QUERY_KNOWLEDGE_GRAPH);
  // The provider's root-bound handler: `invoke('memory')` must never reach it.
  tool(MEMORY);
  // ADR-0423 — the calling plugin's own workflow step: no tools.invoke route reaches it.
  nativeToolRegistry.register(CONDUCTOR_ONLY_TOOL, {
    spec: { name: CONDUCTOR_ONLY_TOOL, description: CONDUCTOR_ONLY_TOOL, input_schema: { type: 'object', properties: {} } },
    handler: async () => {
      ran.push(CONDUCTOR_ONLY_TOOL);
      return 'stepped';
    },
    agentId: CALLER,
    conductorOnly: true,
  });
  // A tool only the model's own tool loop may run (#2319).
  nativeToolRegistry.register(MODEL_ONLY_TOOL, {
    spec: { name: MODEL_ONLY_TOOL, description: MODEL_ONLY_TOOL, input_schema: { type: 'object', properties: {} } },
    handler: async () => {
      ran.push(MODEL_ONLY_TOOL);
      return 'brokered';
    },
    modelDispatchOnly: true,
  });

  const deps = {
    client: new Anthropic({ apiKey: 'test-key' }),
    knowledgeGraph: {} as KnowledgeGraph,
    memoryStore: {} as MemoryStore,
    entityRefBus: {} as EntityRefBus,
    nativeToolRegistry,
    nudgeRegistry: new InMemoryNudgeRegistry(),
    responseGuard: () => undefined,
    privacyGuard: () => undefined,
    assistantIdentity: 'You are the platform assistant.',
  } as unknown as OrchestratorDeps;
  const everything = [CALLER, ODOO, kernelCapabilityGrantId('sandbox'), kernelCapabilityGrantId('calendar')];
  const served = (slug: string, grantIds: string[], status = 'enabled'): [string, ServedAgent] => {
    const agent = agentRow(slug, status);
    return [slug, { agent, built: buildForAgent(agent, deps, RUNTIME, undefined, grantIds) }];
  };
  const agents = new Map<string, ServedAgent>([
    // holds the calling plugin and nothing else
    served('plain', [CALLER]),
    served('dev', everything),
    // the instance default: its grant rows are stored and not used
    served(DEFAULT_SLUG, everything),
    served('paused', everything, 'disabled'),
    // holds much, but not the calling plugin
    served('stranger', [ODOO, kernelCapabilityGrantId('sandbox')]),
  ]);
  const grantsOf = (slug: string): AgentTurnGrants =>
    (agents.get(slug) ?? assert.fail(`no agent ${slug}`)).built.orchestrator;

  const serviceRegistry = new ServiceRegistry();
  serviceRegistry.provide('turnContext', turnContext);
  serviceRegistry.provide('nativeToolRegistry', nativeToolRegistry);
  if (opts.registry !== false) {
    serviceRegistry.provide('orchestratorRegistry', {
      getById: (id: string) => [...agents.values()].find((a) => a.agent.id === id),
    });
  }

  const ctxOpts: CtxOpts = {
    agentId: CALLER,
    vault: { get: async () => undefined, listKeys: async () => [] } as unknown as CtxOpts['vault'],
    registry: {
      has: () => true,
      list: () => [],
      get: () => ({ config: {} }),
    } as unknown as CtxOpts['registry'],
    catalog: catalogFor(manifest, opts.inCatalog !== false),
    serviceRegistry,
    nativeToolRegistry: nativeToolRegistry as unknown as CtxOpts['nativeToolRegistry'],
    routeRegistry: {
      register: () => () => {},
      disposeBySource: () => 0,
    } as unknown as CtxOpts['routeRegistry'],
    jobScheduler: {
      register: () => () => {},
      stopForPlugin: () => {},
    } as unknown as CtxOpts['jobScheduler'],
    notificationRouter: {} as unknown as CtxOpts['notificationRouter'],
    uiRouteCatalog: {} as unknown as CtxOpts['uiRouteCatalog'],
    logger: () => {},
    kernelCapabilityGrantStore,
  };
  const ctx =
    opts.migration === true
      ? createMigrationContext({ ...ctxOpts, fromVersion: '1.0.0', toVersion: '1.1.0', previousConfig: {} })
      : createPluginContext(ctxOpts);
  const invoke = (name: string, agentId?: string): Promise<string> => {
    const fn = ctx.tools.invoke;
    assert.ok(fn, 'ctx.tools.invoke must be present');
    return agentId === undefined ? fn(name, SECRET_INPUT) : fn(name, SECRET_INPUT, { agentId });
  };
  // What `Orchestrator.chat` does for a turn: the kernel's agent turn around
  // the turn scope, ended with it.
  const inTurn = async <T>(slug: string, fn: () => Promise<T>): Promise<T> => {
    const agentTurn = openAgentTurn(grantsOf(slug));
    try {
      return await agentTurn.run(() =>
        turnContext.run({ turnId: 't-2417', turnDate: '2026-12-07', agentSlug: slug }, fn),
      );
    } finally {
      agentTurn.end();
    }
  };
  return {
    ctx,
    invoke,
    inTurn,
    grantsOf,
    ran,
    nativeToolRegistry,
    operatorGrants,
    executeScopes,
    grantReads: () => grantReads,
  };
}

/** Runs `fn` and returns what went to `console.warn` meanwhile. */
async function capturingWarnings(fn: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]): void => {
    lines.push(args.map(String).join(' '));
  };
  try {
    await fn();
  } finally {
    console.warn = original;
  }
  return lines;
}

async function assertRefused(h: Harness, run: () => Promise<string>, rule: RegExp): Promise<void> {
  const before = h.ran.length;
  await assert.rejects(run, (err: Error) => {
    assert.equal(err.name, 'ToolInvokePermissionError');
    assert.match(err.message, /plugin '@acme\/caller' may not invoke/);
    assert.match(err.message, rule);
    assert.doesNotMatch(err.message, /SECRET-INPUT-2417/);
    return true;
  });
  assert.equal(h.ran.length, before, 'a refused call must not reach the handler');
}

const NOT_HELD = /does not hold it/;
const NEEDS_AGENT = /a kernel tool runs only for an agent that holds it/;
const OWN_LOOP_ONLY = /only as the agent's own tool call/;
const NAME_THE_AGENT = /name the agent the call runs for \(options\.agentId/;

describe("inside an agent's turn, the agent's grant decides", () => {
  it('refuses a kernel capability the agent does not hold', async () => {
    const h = harness();
    await assertRefused(h, () => h.inTurn('plain', () => h.invoke(EXECUTE)), NOT_HELD);
  });

  it('runs a kernel capability and a plugin tool the agent holds', async () => {
    const h = harness();
    assert.equal(await h.inTurn('dev', () => h.invoke(EXECUTE)), 'execute: ok');
    assert.equal(await h.inTurn('dev', () => h.invoke(ODOO_TOOL)), `${ODOO_TOOL}: ok`);
  });

  it("refuses another plugin's tool the agent was not granted", async () => {
    const h = harness();
    await assertRefused(h, () => h.inTurn('plain', () => h.invoke(ODOO_TOOL)), NOT_HELD);
  });

  it('keeps the instance default on the base modules, whatever its grant rows say', async () => {
    // For a system module, which is part of every turn it runs in.
    const h = harness({ kind: 'system-module' });
    await assertRefused(h, () => h.inTurn(DEFAULT_SLUG, () => h.invoke(EXECUTE)), NOT_HELD);
    await assertRefused(h, () => h.inTurn(DEFAULT_SLUG, () => h.invoke(ODOO_TOOL)), NOT_HELD);
    assert.equal(await h.inTurn(DEFAULT_SLUG, () => h.invoke(DELIVER_DATA)), 'deliver_data: ok');
  });

  it("lends the agent's reach only to a plugin the agent holds", async () => {
    // `stranger` holds ODOO and the sandbox, but not the calling plugin: code
    // of that plugin in its turn (a turn hook) acts on its own account.
    const h = harness();
    await assertRefused(h, () => h.inTurn('stranger', () => h.invoke(ODOO_TOOL)), /depends_on/);
    await assertRefused(h, () => h.inTurn('stranger', () => h.invoke(EXECUTE)), NEEDS_AGENT);
    // The instance default holds no plugin at all (base only).
    await assertRefused(h, () => h.inTurn(DEFAULT_SLUG, () => h.invoke(DELIVER_DATA)), NEEDS_AGENT);
    // A system module is infrastructure of every turn.
    const systemModule = harness({ kind: 'system-module' });
    assert.equal(await systemModule.inTurn('stranger', () => systemModule.invoke(ODOO_TOOL)), `${ODOO_TOOL}: ok`);
  });

  it('is not widened by the manifest of the calling plugin', async () => {
    const h = harness({ kind: 'system-module', dependsOn: [ODOO] });
    await assertRefused(h, () => h.inTurn('plain', () => h.invoke(EXECUTE)), NOT_HELD);
    await assertRefused(h, () => h.inTurn('plain', () => h.invoke(ODOO_TOOL)), NOT_HELD);
  });

  it("always runs the plugin's own tool", async () => {
    const h = harness();
    assert.equal(await h.inTurn('plain', () => h.invoke(OWN_TOOL)), `${OWN_TOOL}: ok`);
    assert.equal(await h.inTurn(DEFAULT_SLUG, () => h.invoke(OWN_TOOL)), `${OWN_TOOL}: ok`);
    assert.equal(await h.invoke(OWN_TOOL), `${OWN_TOOL}: ok`);
  });

  it('ends with the turn: a copy of its scope and work it left running are nobody\'s', async () => {
    const h = harness();
    let kept: ReturnType<typeof turnContext.current>;
    // Bound to the turn's own async context, called after the turn.
    let fromInsideTheTurn: (() => Promise<string>) | undefined;
    await h.inTurn('dev', async () => {
      kept = turnContext.current();
      fromInsideTheTurn = AsyncLocalStorage.bind(() => h.invoke(EXECUTE));
      return h.invoke(EXECUTE);
    });
    assert.ok(kept, 'the turn had a scope');
    await assertRefused(h, () => turnContext.run({ ...kept! }, () => h.invoke(EXECUTE)), NEEDS_AGENT);
    assert.ok(fromInsideTheTurn);
    await assertRefused(h, fromInsideTheTurn, NEEDS_AGENT);
  });

  it('answers for the agents themselves: who holds the calling plugin', () => {
    const h = harness();
    assert.equal(h.grantsOf('plain').holdsPlugin(CALLER), true);
    assert.equal(h.grantsOf('plain').holdsPlugin(ODOO), false);
    assert.equal(h.grantsOf('stranger').holdsPlugin(CALLER), false);
    assert.equal(h.grantsOf(DEFAULT_SLUG).holdsPlugin(CALLER), false, 'the instance default holds no plugin');
  });
});

describe('a turn scope no orchestrator opened names no agent', () => {
  // What a channel plugin can do with the full `turnContext` service (ADR
  // 0424: any other installed plugin gets it read-only, see below), and what
  // in-process code reaching the module can do.
  const forged = <T>(h: Harness, agentSlug: string, fn: () => Promise<T>): Promise<T> => {
    assert.ok(h.ctx.services.get('turnContext'), 'the plugin holds the turnContext service');
    return turnContext.run({ turnId: 'x', turnDate: '2026-12-07', agentSlug }, fn);
  };

  it('gives a plugin that is no channel the service without a way to open a scope', () => {
    const service = harness().ctx.services.get<Record<string, unknown>>('turnContext');
    assert.ok(service);
    for (const name of ['run', 'runScoped', 'runGenerator', 'runWithChatParticipants', 'enter']) {
      assert.equal(service[name], undefined, name);
    }
  });

  it('gives a plugin nothing of the agent whose slug it writes into the scope', async () => {
    const h = harness();
    await assertRefused(h, () => forged(h, 'dev', () => h.invoke(EXECUTE)), NEEDS_AGENT);
    await assertRefused(h, () => forged(h, 'dev', () => h.invoke(ODOO_TOOL)), /depends_on/);
    await assertRefused(h, () => forged(h, 'dev', () => h.invoke(DELIVER_DATA)), NEEDS_AGENT);
  });

  it('cannot open an agent turn through the published service', () => {
    const h = harness();
    const service = h.ctx.services.get<Record<string, unknown>>('turnContext');
    assert.ok(service);
    for (const name of ['openAgentTurn', 'currentAgentTurn', 'currentAgentTurnKey', 'runGeneratorInAgentTurn']) {
      assert.equal(name in service, false, name);
    }
  });

  it("inside a real turn, a scope the plugin opens changes nothing about whose turn it is", async () => {
    const h = harness();
    // Still the turn of `plain`, whatever slug the plugin writes.
    await assertRefused(h, () => h.inTurn('plain', () => forged(h, 'dev', () => h.invoke(EXECUTE))), NOT_HELD);
    assert.equal(await h.inTurn('dev', () => forged(h, 'plain', () => h.invoke(EXECUTE))), 'execute: ok');
  });

  it('writing onto the live scope of a turn changes nothing either', async () => {
    const h = harness();
    await assertRefused(
      h,
      () =>
        h.inTurn('plain', async () => {
          const live = turnContext.current();
          assert.ok(live);
          live.agentSlug = 'dev';
          return h.invoke(EXECUTE);
        }),
      NOT_HELD,
    );
  });
});

describe('with no agent, a plugin acts on its own account', () => {
  it('runs no kernel tool: no capability, no base module', async () => {
    const h = harness({ dependsOn: [ODOO] });
    await assertRefused(h, () => h.invoke(EXECUTE), NEEDS_AGENT);
    await assertRefused(h, () => h.invoke(DELIVER_DATA), NEEDS_AGENT);
    const systemModule = harness({ kind: 'system-module', dependsOn: [ODOO] });
    await capturingWarnings(async () => {
      await assertRefused(systemModule, () => systemModule.invoke(EXECUTE), NAME_THE_AGENT);
      await assertRefused(systemModule, () => systemModule.invoke(DELIVER_DATA), NAME_THE_AGENT);
    });
  });

  it("runs another plugin's tool only for a declared dependant, direct or through its chain", async () => {
    const stranger = harness();
    await assertRefused(stranger, () => stranger.invoke(ODOO_TOOL), /depends_on/);
    for (const kind of ['integration', 'system-module']) {
      const dependant = harness({ kind, dependsOn: [ODOO] });
      assert.equal(await dependant.invoke(ODOO_TOOL), `${ODOO_TOOL}: ok`);
      assert.equal(await dependant.invoke(ODOO_BASE_TOOL), `${ODOO_BASE_TOOL}: ok`);
    }
    await assertRefused(stranger, () => stranger.invoke(ODOO_BASE_TOOL), /depends_on/);
  });
});

describe('kernel tools bound to one agent never run through invoke', () => {
  it('whoever calls, and for whichever agent', async () => {
    for (const kind of ['integration', 'system-module']) {
      const h = harness({ kind });
      for (const name of [ASK_USER_CHOICE, FIND_FREE_SLOTS, QUERY_KNOWLEDGE_GRAPH]) {
        await assertRefused(h, () => h.invoke(name), OWN_LOOP_ONLY);
        await assertRefused(h, () => h.inTurn('dev', () => h.invoke(name)), OWN_LOOP_ONLY);
        await assertRefused(h, () => actingAgent.run(h.grantsOf('dev'), () => h.invoke(name)), OWN_LOOP_ONLY);
      }
    }
    const systemModule = harness({ kind: 'system-module' });
    await assertRefused(systemModule, () => systemModule.invoke(FIND_FREE_SLOTS, idOf('dev')), OWN_LOOP_ONLY);
  });
});

describe('a system module gets no exception', () => {
  const systemModule = (): Harness => harness({ kind: 'system-module' });

  it("is refused another plugin's tool when it names no agent, and told what to do", async () => {
    const h = systemModule();
    await assertRefused(h, () => h.invoke(ODOO_TOOL), /name the agent the call runs for \(options\.agentId/);
  });

  it('gets the cause in the log once, with plugin and tool name and without the input', async () => {
    const h = systemModule();
    const warnings = await capturingWarnings(async () => {
      for (let i = 0; i < 3; i += 1) await assert.rejects(() => h.invoke(ODOO_TOOL));
      await assert.rejects(() => h.invoke(EXECUTE));
    });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? '', /system module '@acme\/caller' ran 'odoo_version' .* without naming the agent/);
    assert.doesNotMatch(warnings.join('\n'), /SECRET-INPUT-2417/);
  });

  it('gets that log line for a kernel tool as well (a canvas action of an older helper)', async () => {
    const h = systemModule();
    const warnings = await capturingWarnings(async () => {
      await assertRefused(h, () => h.invoke('list_triggers'), NAME_THE_AGENT);
      await assert.rejects(() => h.invoke('list_triggers'));
    });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? '', /system module '@acme\/caller' ran 'list_triggers' .* without naming the agent/);
  });

  it('logs nothing for a plugin that is no system module', async () => {
    const h = harness();
    const warnings = await capturingWarnings(async () => {
      await assert.rejects(() => h.invoke(ODOO_TOOL));
      await assert.rejects(() => h.invoke(EXECUTE));
    });
    assert.deepEqual(warnings, []);
  });

  it('gets no memory outside its own declared scope', async () => {
    const h = systemModule();
    await assertRefused(h, () => h.invoke(MEMORY), /permissions\.memory/);
    await assertRefused(h, () => h.inTurn('dev', () => h.invoke(MEMORY)), /permissions\.memory/);
    await assertRefused(h, () => h.invoke(MEMORY, idOf('dev')), /permissions\.memory/);
  });

  it("gets no tool that runs only as the agent's own tool call", async () => {
    const h = systemModule();
    await assertRefused(h, () => h.invoke(MODEL_ONLY_TOOL), OWN_LOOP_ONLY);
    await assertRefused(h, () => h.inTurn('dev', () => h.invoke(MODEL_ONLY_TOOL)), OWN_LOOP_ONLY);
    await assertRefused(h, () => h.invoke(MODEL_ONLY_TOOL, idOf('dev')), OWN_LOOP_ONLY);
  });
});

describe('a system module that names the agent it acts for', () => {
  const systemModule = (): Harness => harness({ kind: 'system-module' });

  it('runs what that agent holds and nothing it does not hold', async () => {
    const h = systemModule();
    assert.equal(await h.invoke(ODOO_TOOL, idOf('dev')), `${ODOO_TOOL}: ok`);
    assert.equal(await h.invoke(EXECUTE, idOf('dev')), 'execute: ok');
    await assertRefused(h, () => h.invoke(ODOO_TOOL, idOf('plain')), NOT_HELD);
    await assertRefused(h, () => h.invoke(EXECUTE, idOf('plain')), NOT_HELD);
  });

  it('keeps the instance default on the base modules', async () => {
    const h = systemModule();
    await assertRefused(h, () => h.invoke(ODOO_TOOL, idOf(DEFAULT_SLUG)), NOT_HELD);
    await assertRefused(h, () => h.invoke(EXECUTE, idOf(DEFAULT_SLUG)), NOT_HELD);
    assert.equal(await h.invoke(DELIVER_DATA, idOf(DEFAULT_SLUG)), 'deliver_data: ok');
  });

  it('is refused for an agent the kernel does not serve: unknown, disabled, a slug, not a string', async () => {
    const h = systemModule();
    const rule = /named agent is not available/;
    await assertRefused(h, () => h.invoke(ODOO_TOOL, 'a0000000-0000-4000-8000-00000000ffff'), rule);
    await assertRefused(h, () => h.invoke(ODOO_TOOL, idOf('paused')), rule);
    await assertRefused(h, () => h.invoke(ODOO_TOOL, 'dev'), rule);
    await assertRefused(h, () => h.invoke(ODOO_TOOL, '  '), rule);
    await assertRefused(h, () => h.invoke(DELIVER_DATA, 'dev'), rule);
    const raw = h.ctx.tools.invoke;
    assert.ok(raw);
    for (const agentId of [null, 0, ['dev'], { toString: () => idOf('dev') }]) {
      await assertRefused(h, () => raw(ODOO_TOOL, {}, { agentId } as never), rule);
    }
  });

  it('is refused without a registry', async () => {
    const h = harness({ kind: 'system-module' }, { registry: false });
    await assertRefused(h, () => h.invoke(ODOO_TOOL, idOf('dev')), /named agent is not available/);
  });

  it('wins over the turn the call happens to run inside', async () => {
    const h = systemModule();
    await assertRefused(h, () => h.inTurn('dev', () => h.invoke(ODOO_TOOL, idOf('plain'))), NOT_HELD);
    assert.equal(await h.inTurn('plain', () => h.invoke(ODOO_TOOL, idOf('dev'))), `${ODOO_TOOL}: ok`);
  });

  it('still runs its own tool', async () => {
    const h = systemModule();
    assert.equal(await h.invoke(OWN_TOOL, idOf('plain')), `${OWN_TOOL}: ok`);
  });

  it('counts a legacy package of the retired kind `extension` as a system module', async () => {
    const h = harness({ kind: 'extension' });
    assert.equal(await h.invoke(ODOO_TOOL, idOf('dev')), `${ODOO_TOOL}: ok`);
    await assertRefused(h, () => h.invoke(ODOO_TOOL), /name the agent/);
  });
});

describe('naming an agent is not open to other plugins', () => {
  const rule = /only a system module may name an agent/;

  it('is decided by the installed manifest kind, for every tool, memory included', async () => {
    for (const kind of ['integration', 'tool', 'channel', 'model', 'archetype']) {
      // Even with a declared dependency, and for an agent that holds the plugin itself.
      const h = harness({ kind, dependsOn: [ODOO] });
      for (const name of [ODOO_TOOL, EXECUTE, DELIVER_DATA, OWN_TOOL, MEMORY, MODEL_ONLY_TOOL, 'no_such_tool']) {
        await assertRefused(h, () => h.invoke(name, idOf('dev')), rule);
      }
    }
  });

  it('gives a plugin missing from the catalogue nothing', async () => {
    const h = harness({ kind: 'system-module' }, { inCatalog: false });
    await assertRefused(h, () => h.invoke(ODOO_TOOL, idOf('dev')), rule);
    await assertRefused(h, () => h.invoke(ODOO_TOOL), /depends_on/);
    await assertRefused(h, () => h.invoke(EXECUTE), NEEDS_AGENT);
  });
});

describe('kernel code that states the agent it acts for (the fast lane)', () => {
  it("is checked against that agent's grant", async () => {
    const h = harness({ kind: 'system-module' });
    await assertRefused(h, () => actingAgent.run(h.grantsOf('plain'), () => h.invoke(ODOO_TOOL)), NOT_HELD);
    await assertRefused(h, () => actingAgent.run(h.grantsOf(DEFAULT_SLUG), () => h.invoke(ODOO_TOOL)), NOT_HELD);
    assert.equal(await actingAgent.run(h.grantsOf('dev'), () => h.invoke(ODOO_TOOL)), `${ODOO_TOOL}: ok`);
  });

  it('wins over the turn it was entered in', async () => {
    const h = harness({ kind: 'system-module' });
    await assertRefused(
      h,
      () => h.inTurn('dev', () => actingAgent.run(h.grantsOf('plain'), () => h.invoke(ODOO_TOOL))),
      NOT_HELD,
    );
    assert.equal(
      await h.inTurn('plain', () => actingAgent.run(h.grantsOf('dev'), () => h.invoke(ODOO_TOOL))),
      `${ODOO_TOOL}: ok`,
    );
  });

  it('gives way to an agent turn that starts inside it, also after that turn ended', async () => {
    const h = harness({ kind: 'system-module' });
    await assertRefused(
      h,
      () => actingAgent.run(h.grantsOf('dev'), () => h.inTurn('plain', () => h.invoke(ODOO_TOOL))),
      NOT_HELD,
    );
    // Bound inside the nested turn, called while the acting scope still runs
    // and that turn has ended: it is neither the turn's agent nor the scope's.
    await capturingWarnings(async () => {
      await actingAgent.run(h.grantsOf('dev'), async () => {
        let fromTheEndedTurn: (() => Promise<string>) | undefined;
        await h.inTurn('plain', async () => {
          fromTheEndedTurn = AsyncLocalStorage.bind(() => h.invoke(ODOO_TOOL));
          return 'done';
        });
        assert.ok(fromTheEndedTurn);
        await assertRefused(h, fromTheEndedTurn, NAME_THE_AGENT);
        return 'done';
      });
    });
  });

  it('ends when the stated work returns: what it left running acts for nobody', async () => {
    const h = harness({ kind: 'system-module' });
    let fromInsideTheScope: (() => Promise<string>) | undefined;
    await actingAgent.run(h.grantsOf('dev'), async () => {
      fromInsideTheScope = AsyncLocalStorage.bind(() => h.invoke(ODOO_TOOL));
      return h.invoke(ODOO_TOOL);
    });
    assert.ok(fromInsideTheScope);
    await capturingWarnings(() => assertRefused(h, fromInsideTheScope!, NAME_THE_AGENT));
  });

  it("lends the agent's reach only to a plugin that agent holds, as a turn does", async () => {
    // A capability plugin that runs while the fast lane of `stranger` acts
    // (a service the triage asks): `stranger` does not hold it.
    const h = harness();
    await assertRefused(h, () => actingAgent.run(h.grantsOf('stranger'), () => h.invoke(ODOO_TOOL)), /depends_on/);
    await assertRefused(h, () => actingAgent.run(h.grantsOf('stranger'), () => h.invoke(EXECUTE)), NEEDS_AGENT);
    assert.equal(await actingAgent.run(h.grantsOf('dev'), () => h.invoke(ODOO_TOOL)), `${ODOO_TOOL}: ok`);
  });
});

describe('the services the decision rests on are not a plugin\'s to read or replace', () => {
  const fakeRegistry = {
    getById: () => ({
      agent: { id: idOf('plain'), status: 'enabled' },
      built: { orchestrator: { isToolGranted: () => true } },
    }),
  };

  it('refuses the raw tool registry, whatever the manifest declares', () => {
    const h = harness({ kind: 'system-module' });
    assert.throws(() => h.ctx.services.get('nativeToolRegistry'), { name: 'ServiceNotDeclaredError' });
  });

  it('refuses reading, replacing and publishing the registry of agents', async () => {
    const h = harness({ kind: 'system-module' });
    assert.throws(() => h.ctx.services.get('orchestratorRegistry'), { name: 'ServiceNotDeclaredError' });
    assert.throws(() => h.ctx.services.replace('orchestratorRegistry', fakeRegistry), {
      name: 'ServiceNotDeclaredError',
    });
    // Still the real answer: `plain` holds nothing of ODOO.
    await assertRefused(h, () => h.invoke(ODOO_TOOL, idOf('plain')), NOT_HELD);
  });

  it('refuses publishing the registry of agents while the name is free', async () => {
    const h = harness({ kind: 'system-module' }, { registry: false });
    assert.throws(() => h.ctx.services.provide('orchestratorRegistry', fakeRegistry), /may not publish this service/);
    await assertRefused(h, () => h.invoke(ODOO_TOOL, idOf('plain')), /named agent is not available/);
  });

  it('keeps both open to a bundled module', () => {
    const h = harness({ kind: 'system-module', origin: 'bundled' });
    assert.equal(h.ctx.services.get('nativeToolRegistry'), h.nativeToolRegistry);
    assert.ok(h.ctx.services.get('orchestratorRegistry'));
  });
});

describe('ADR-0407 — a kernel capability the operator granted the plugin', () => {
  const SANDBOX = kernelCapabilityGrantId('sandbox');
  const declaring = { kernelCapabilities: [SANDBOX] };

  it('runs without an agent, in the plugin\'s own sandbox', async () => {
    const h = harness(declaring, { operatorGrants: [SANDBOX] });
    assert.equal(await h.invoke(EXECUTE), 'execute: ok');
    assert.deepEqual(h.executeScopes, [`plugin:${CALLER}`]);
  });

  it('is nothing without the operator: a declaration alone, or a grant the manifest does not declare', async () => {
    const declaredOnly = harness(declaring);
    await assertRefused(declaredOnly, () => declaredOnly.invoke(EXECUTE), NEEDS_AGENT);
    const undeclared = harness({}, { operatorGrants: [SANDBOX] });
    await assertRefused(undeclared, () => undeclared.invoke(EXECUTE), NEEDS_AGENT);
  });

  it('stops at the next call once revoked', async () => {
    const h = harness(declaring, { operatorGrants: [SANDBOX] });
    assert.equal(await h.invoke(EXECUTE), 'execute: ok');
    h.operatorGrants.clear();
    await assertRefused(h, () => h.invoke(EXECUTE), NEEDS_AGENT);
  });

  it('covers only the tools of the granted capability', async () => {
    const h = harness(declaring, { operatorGrants: [SANDBOX] });
    await assertRefused(h, () => h.invoke('list_triggers'), NEEDS_AGENT);
    await assertRefused(h, () => h.invoke(DELIVER_DATA), NEEDS_AGENT);
    await assertRefused(h, () => h.invoke(FIND_FREE_SLOTS), OWN_LOOP_ONLY);
    await assertRefused(h, () => h.invoke(MODEL_ONLY_TOOL), OWN_LOOP_ONLY);
  });

  it("inside another agent's turn it runs in the plugin's sandbox, never the turn's", async () => {
    // `stranger` does not hold the calling plugin: the call is on the plugin's account.
    const h = harness(declaring, { operatorGrants: [SANDBOX] });
    assert.equal(await h.inTurn('stranger', () => h.invoke(EXECUTE)), 'execute: ok');
    assert.deepEqual(h.executeScopes, [`plugin:${CALLER}`]);
  });

  it("does not widen a call that runs for an agent: that agent's grant decides", async () => {
    const h = harness(declaring, { operatorGrants: [SANDBOX] });
    await assertRefused(h, () => h.inTurn('plain', () => h.invoke(EXECUTE)), NOT_HELD);
    // An agent that holds the sandbox runs it in the turn's own scope.
    assert.equal(await h.inTurn('dev', () => h.invoke(EXECUTE)), 'execute: ok');
    assert.deepEqual(h.executeScopes, [undefined]);
  });

  it('serves a system module that names no agent as well', async () => {
    const h = harness({ ...declaring, kind: 'system-module' }, { operatorGrants: [SANDBOX] });
    assert.equal(await h.invoke(EXECUTE), 'execute: ok');
    assert.deepEqual(h.executeScopes, [`plugin:${CALLER}`]);
  });

  it('#2524 — is not in effect in onMigrate: the hook runs before the operator granted the new version', async () => {
    const h = harness(declaring, { operatorGrants: [SANDBOX], migration: true });
    await assertRefused(h, () => h.invoke(EXECUTE), NEEDS_AGENT);
    assert.equal(h.grantReads(), 0, 'the migration context has no grant store to read');
    // The same plugin, granted, runs it at runtime.
    const runtime = harness(declaring, { operatorGrants: [SANDBOX] });
    assert.equal(await runtime.invoke(EXECUTE), 'execute: ok');
  });

  it("#2523 — is read only where it can decide: on the plugin's own account", async () => {
    const h = harness(declaring, { operatorGrants: [SANDBOX] });
    // An agent that holds the plugin decides by its own grant: no read.
    await assertRefused(h, () => h.inTurn('plain', () => h.invoke(EXECUTE)), NOT_HELD);
    assert.equal(await h.inTurn('dev', () => h.invoke(EXECUTE)), 'execute: ok');
    assert.equal(h.grantReads(), 0);
    // No agent, or an agent that does not hold the plugin: read per call.
    assert.equal(await h.invoke(EXECUTE), 'execute: ok');
    assert.equal(await h.inTurn('stranger', () => h.invoke(EXECUTE)), 'execute: ok');
    assert.equal(h.grantReads(), 2);
  });

  it('#2523 — a system module in an agent turn is decided by that agent, without a read', async () => {
    const h = harness({ ...declaring, kind: 'system-module' }, { operatorGrants: [SANDBOX] });
    // `plain` holds the plugin but not the sandbox; `stranger` holds the sandbox.
    await assertRefused(h, () => h.inTurn('plain', () => h.invoke(EXECUTE)), NOT_HELD);
    assert.equal(await h.inTurn('stranger', () => h.invoke(EXECUTE)), 'execute: ok');
    assert.equal(h.grantReads(), 0);
  });

  it('#2523 — a grant read that fails refuses the call with the usual reason', async () => {
    const h = harness(declaring, { operatorGrants: [SANDBOX], grantReadFails: true });
    const warnings = await capturingWarnings(() => assertRefused(h, () => h.invoke(EXECUTE), NEEDS_AGENT));
    assert.equal(h.grantReads(), 1);
    assert.ok(warnings.some((l) => /grant read for '@acme\/caller' failed: database down/.test(l)), warnings.join('\n'));
  });
});

describe('ADR 0413 — a system module brings no model-facing tools', () => {
  const SM_TOOL = 'adr0413_system_module_tool';
  const register = (h: Harness, name: string): void => {
    const fn = h.ctx.tools.register;
    assert.ok(fn, 'ctx.tools.register must be present');
    fn({ name, description: name, input_schema: { type: 'object', properties: {} } }, async () => `${name}: ok`);
  };

  it('keeps the registration and names it once; only a legacy grant row of the module offers the tool', async () => {
    const h = harness({ kind: 'system-module' });
    const warnings = await capturingWarnings(async () => {
      register(h, SM_TOOL);
    });
    assert.ok(h.nativeToolRegistry.get(SM_TOOL), 'published system modules keep their registration');
    assert.equal(warnings.filter((l) => l.includes(SM_TOOL) && /ADR 0413/.test(l)).length, 1, warnings.join('\n'));
    // its own tool stays callable for the module (ui-orchestrator ≤ 0.6.x)
    assert.equal(await h.invoke(SM_TOOL), `${SM_TOOL}: ok`);
    // A new grant of a system module is refused (`not_a_capability_plugin`), so
    // an agent's grant set does not hold it, and the instance default never does.
    assert.equal(h.grantsOf('stranger').isToolGranted(SM_TOOL, CALLER), false);
    assert.equal(h.grantsOf(DEFAULT_SLUG).isToolGranted(SM_TOOL, CALLER), false);
    // The residual ADR 0413 names: a grant row written before #2054 still offers it.
    assert.equal(h.grantsOf('plain').isToolGranted(SM_TOOL, CALLER), true);
  });

  it('says nothing for a capability plugin', async () => {
    const h = harness({ kind: 'tool' });
    const warnings = await capturingWarnings(async () => {
      register(h, `${SM_TOOL}_capability`);
    });
    assert.deepEqual(warnings.filter((l) => /ADR 0413/.test(l)), []);
  });
});

describe('ADR-0423 · a conductor_only tool is never a tools.invoke target', () => {
  it('refuses it with code conductor_only: own plugin, in a turn, for a named agent, inside its action step', async () => {
    const h = harness({ dependsOn: [ODOO] });
    const refusedAsStep = async (run: () => Promise<string>): Promise<void> => {
      const before = h.ran.length;
      await assert.rejects(run, (err: Error & { code?: string }) => {
        assert.equal(err.name, 'ToolInvokePermissionError');
        assert.equal(err.code, 'conductor_only');
        assert.match(err.message, /runs only as a workflow action step/);
        return true;
      });
      assert.equal(h.ran.length, before, 'a refused call must not reach the handler');
    };
    await refusedAsStep(() => h.invoke(CONDUCTOR_ONLY_TOOL));
    await refusedAsStep(() => h.inTurn('dev', () => h.invoke(CONDUCTOR_ONLY_TOOL)));
    await refusedAsStep(() => h.invoke(CONDUCTOR_ONLY_TOOL, idOf('dev')));
    await refusedAsStep(() =>
      runInConductorAction(
        { runId: 'r', stepId: 's', actionId: CONDUCTOR_ONLY_TOOL, declaringPluginId: CALLER },
        () => h.invoke(CONDUCTOR_ONLY_TOOL),
      ),
    );
  });
});

