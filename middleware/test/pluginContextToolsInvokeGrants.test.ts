/**
 * ADR-0393 (#2417) — `ctx.tools.invoke` runs a tool only inside someone's
 * grant. Real orchestrators answer the grant question here, so the rule is
 * the one the model's tool loop uses (ADR-0366), base-only default included.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import Anthropic from '@anthropic-ai/sdk';
import { actingAgent, turnContext } from '@idaria/orchestrator';
import { InMemoryNudgeRegistry } from '@idaria/plugin-api';
import type { EntityRefBus, KnowledgeGraph, MemoryStore } from '@idaria/plugin-api';

import type { OrchestratorDeps } from '../packages/harness-orchestrator/src/buildOrchestrator.js';
import { kernelCapabilityGrantId } from '../packages/harness-orchestrator/src/kernelCapabilities.js';
import { NativeToolRegistry } from '../packages/harness-orchestrator/src/nativeToolRegistry.js';
import { buildForAgent } from '../packages/harness-orchestrator/src/registry/applyDiff.js';
import type { AgentRow } from '../packages/harness-orchestrator/src/registry/configStore.js';
import type { Plugin } from '../src/api/admin-v1.js';
import type { PluginCatalog, PluginCatalogEntry } from '../src/plugins/manifestLoader.js';
import { createPluginContext } from '../src/platform/pluginContext.js';
import { ServiceRegistry } from '../src/platform/serviceRegistry.js';

type CtxOpts = Parameters<typeof createPluginContext>[0];

const CALLER = '@acme/caller';
const ODOO = '@idaria/integration-odoo';
const ODOO_TOOL = 'odoo_version';
const OWN_TOOL = 'caller_read';
const EXECUTE = 'execute';
const FIND_FREE_SLOTS = 'find_free_slots';
const DELIVER_DATA = 'deliver_data';
const MEMORY = 'memory';
const MODEL_ONLY_TOOL = 'credential_request';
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
  readonly kernelCapabilities?: readonly string[];
}

let rowSeq = 0;
function agentRow(slug: string): AgentRow {
  rowSeq += 1;
  return {
    id: `00000000-0000-0000-0000-${rowSeq.toString().padStart(12, '0')}`,
    slug,
    name: slug,
    description: null,
    privacyProfile: 'default',
    status: 'enabled',
    createdAt: new Date(0),
    updatedAt: new Date(0),
  } as AgentRow;
}

function catalogFor(manifest: CallerManifest, callerInCatalog: boolean): PluginCatalog {
  const entryOf = (id: string, over: Partial<Plugin>): PluginCatalogEntry =>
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
        ...over,
      } as unknown as Plugin,
      manifest: {},
      source_path: `/abs/${id}/manifest.yaml`,
      source_kind: 'manifest-v1',
      origin: 'installed',
    }) as unknown as PluginCatalogEntry;
  const entries = new Map<string, PluginCatalogEntry>([
    [
      CALLER,
      entryOf(CALLER, {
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
      }),
    ],
    [ODOO, entryOf(ODOO, {})],
  ]);
  if (!callerInCatalog) entries.delete(CALLER);
  return {
    list: () => [...entries.values()],
    get: (id: string) => entries.get(id),
  } as unknown as PluginCatalog;
}

interface Harness {
  /** `agentId`: the agent the plugin names for the call (`options.agentId`). */
  readonly invoke: (name: string, agentId?: string) => Promise<string>;
  /** Names of the handlers that ran, in order. */
  readonly ran: string[];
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

function harness(
  manifest: CallerManifest = {},
  opts: { registry?: boolean; inCatalog?: boolean } = {},
): Harness {
  const nativeToolRegistry = new NativeToolRegistry();
  const ran: string[] = [];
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
  tool(OWN_TOOL, CALLER);
  tool(EXECUTE);
  tool(FIND_FREE_SLOTS);
  tool(DELIVER_DATA);
  // The provider's root-bound handler: `invoke('memory')` must never reach it.
  tool(MEMORY);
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
  const everything = [CALLER, ODOO, kernelCapabilityGrantId('sandbox')];
  const served = (slug: string, grantIds: string[], status = 'enabled'): [string, ServedAgent] => {
    const agent = { ...agentRow(slug), id: AGENT_IDS[slug] ?? `id-of-${slug}`, status } as AgentRow;
    return [slug, { agent, built: buildForAgent(agent, deps, RUNTIME, undefined, grantIds) }];
  };
  const agents = new Map<string, ServedAgent>([
    // holds the calling plugin and nothing else
    served('plain', [CALLER]),
    served('dev', everything),
    // the instance default: its grant rows are stored and not used
    served(DEFAULT_SLUG, everything),
    served('paused', everything, 'disabled'),
  ]);

  const serviceRegistry = new ServiceRegistry();
  if (opts.registry !== false) {
    serviceRegistry.provide('orchestratorRegistry', {
      get: (slug: string) => agents.get(slug),
      getById: (id: string) => [...agents.values()].find((a) => a.agent.id === id),
    });
  }

  const ctx = createPluginContext({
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
  });
  const invoke = (name: string, agentId?: string): Promise<string> => {
    const fn = ctx.tools.invoke;
    assert.ok(fn, 'ctx.tools.invoke must be present');
    return agentId === undefined ? fn(name, SECRET_INPUT) : fn(name, SECRET_INPUT, { agentId });
  };
  return { invoke, ran };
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

function inTurn<T>(agentSlug: string, fn: () => Promise<T>): Promise<T> {
  return turnContext.run({ turnId: 't-2417', turnDate: '2026-12-07', agentSlug }, fn);
}

async function assertRefused(h: Harness, run: () => Promise<string>, rule: RegExp): Promise<void> {
  const before = h.ran.length;
  await assert.rejects(run, (err: Error) => {
    assert.equal(err.name, 'ToolInvokePermissionError');
    assert.match(err.message, /plugin '@acme\/caller' may not invoke/);
    assert.match(err.message, rule);
    return true;
  });
  assert.equal(h.ran.length, before, 'a refused call must not reach the handler');
}

describe("inside an agent's turn, the agent's grant decides", () => {
  it('refuses a kernel capability the agent does not hold', async () => {
    const h = harness();
    await assertRefused(h, () => inTurn('plain', () => h.invoke(EXECUTE)), /does not hold it/);
  });

  it('runs a kernel capability and a plugin tool the agent holds', async () => {
    const h = harness();
    assert.equal(await inTurn('dev', () => h.invoke(EXECUTE)), 'execute: ok');
    assert.equal(await inTurn('dev', () => h.invoke(ODOO_TOOL)), `${ODOO_TOOL}: ok`);
  });

  it("refuses another plugin's tool the agent was not granted", async () => {
    const h = harness();
    await assertRefused(h, () => inTurn('plain', () => h.invoke(ODOO_TOOL)), /does not hold it/);
  });

  it('keeps the instance default on the base modules, whatever its grant rows say', async () => {
    const h = harness();
    await assertRefused(h, () => inTurn(DEFAULT_SLUG, () => h.invoke(EXECUTE)), /does not hold it/);
    await assertRefused(h, () => inTurn(DEFAULT_SLUG, () => h.invoke(ODOO_TOOL)), /does not hold it/);
    assert.equal(await inTurn(DEFAULT_SLUG, () => h.invoke(DELIVER_DATA)), 'deliver_data: ok');
  });

  it('is not widened by the manifest of the calling plugin', async () => {
    const h = harness({ kind: 'system-module', dependsOn: [ODOO], kernelCapabilities: ['sandbox'] });
    await assertRefused(h, () => inTurn('plain', () => h.invoke(EXECUTE)), /does not hold it/);
    await assertRefused(h, () => inTurn('plain', () => h.invoke(ODOO_TOOL)), /does not hold it/);
  });

  it('treats an agent the kernel cannot resolve as base only', async () => {
    for (const h of [harness(), harness({}, { registry: false })]) {
      const slug = 'not-in-the-registry';
      await assertRefused(h, () => inTurn(slug, () => h.invoke(EXECUTE)), /does not hold it/);
      await assertRefused(h, () => inTurn(slug, () => h.invoke(ODOO_TOOL)), /does not hold it/);
      assert.equal(await inTurn(slug, () => h.invoke(DELIVER_DATA)), 'deliver_data: ok');
    }
  });

  it("always runs the plugin's own tool", async () => {
    const h = harness();
    assert.equal(await inTurn('plain', () => h.invoke(OWN_TOOL)), `${OWN_TOOL}: ok`);
    assert.equal(await inTurn(DEFAULT_SLUG, () => h.invoke(OWN_TOOL)), `${OWN_TOOL}: ok`);
    assert.equal(await h.invoke(OWN_TOOL), `${OWN_TOOL}: ok`);
  });
});

describe("outside a turn, the plugin's manifest decides", () => {
  it('refuses a kernel capability the manifest does not declare', async () => {
    const h = harness();
    await assertRefused(h, () => h.invoke(EXECUTE), /'sandbox' under permissions\.kernel_capabilities/);
    await assertRefused(h, () => h.invoke(FIND_FREE_SLOTS), /'calendar' under permissions\.kernel_capabilities/);
  });

  it('runs exactly the declared kernel capability', async () => {
    const h = harness({ kernelCapabilities: ['sandbox'] });
    assert.equal(await h.invoke(EXECUTE), 'execute: ok');
    await assertRefused(h, () => h.invoke(FIND_FREE_SLOTS), /'calendar'/);
  });

  it('gives a system module no undeclared kernel capability', async () => {
    const h = harness({ kind: 'system-module' });
    await assertRefused(h, () => h.invoke(EXECUTE), /permissions\.kernel_capabilities/);
  });

  it('runs a base module', async () => {
    const h = harness();
    assert.equal(await h.invoke(DELIVER_DATA), 'deliver_data: ok');
  });

  it("runs another plugin's tool only for a declared dependant", async () => {
    const stranger = harness();
    await assertRefused(stranger, () => stranger.invoke(ODOO_TOOL), /depends_on/);
    for (const kind of ['integration', 'system-module']) {
      const dependant = harness({ kind, dependsOn: [ODOO] });
      assert.equal(await dependant.invoke(ODOO_TOOL), `${ODOO_TOOL}: ok`);
    }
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

  it('gets no kernel capability, with or without an agent', async () => {
    const h = systemModule();
    for (const name of [EXECUTE, FIND_FREE_SLOTS]) {
      await assertRefused(h, () => h.invoke(name), /permissions\.kernel_capabilities/);
      await assertRefused(h, () => inTurn('plain', () => h.invoke(name)), /does not hold it/);
      await assertRefused(h, () => h.invoke(name, idOf('plain')), /does not hold it/);
    }
  });

  it('gets no memory outside its own declared scope', async () => {
    const h = systemModule();
    await assertRefused(h, () => h.invoke(MEMORY), /permissions\.memory/);
    await assertRefused(h, () => inTurn('dev', () => h.invoke(MEMORY)), /permissions\.memory/);
    await assertRefused(h, () => h.invoke(MEMORY, idOf('dev')), /permissions\.memory/);
  });

  it("gets no tool that runs only as the agent's own tool call", async () => {
    const h = systemModule();
    const rule = /only as the agent's own tool call/;
    await assertRefused(h, () => h.invoke(MODEL_ONLY_TOOL), rule);
    await assertRefused(h, () => inTurn('dev', () => h.invoke(MODEL_ONLY_TOOL)), rule);
    await assertRefused(h, () => h.invoke(MODEL_ONLY_TOOL, idOf('dev')), rule);
  });
});

describe('a system module that names the agent it acts for', () => {
  const systemModule = (): Harness => harness({ kind: 'system-module' });

  it("runs what that agent holds and nothing it does not hold", async () => {
    const h = systemModule();
    assert.equal(await h.invoke(ODOO_TOOL, idOf('dev')), `${ODOO_TOOL}: ok`);
    assert.equal(await h.invoke(EXECUTE, idOf('dev')), 'execute: ok');
    await assertRefused(h, () => h.invoke(ODOO_TOOL, idOf('plain')), /does not hold it/);
    await assertRefused(h, () => h.invoke(EXECUTE, idOf('plain')), /does not hold it/);
  });

  it('keeps the instance default on the base modules', async () => {
    const h = systemModule();
    await assertRefused(h, () => h.invoke(ODOO_TOOL, idOf(DEFAULT_SLUG)), /does not hold it/);
    await assertRefused(h, () => h.invoke(EXECUTE, idOf(DEFAULT_SLUG)), /does not hold it/);
    assert.equal(await h.invoke(DELIVER_DATA, idOf(DEFAULT_SLUG)), 'deliver_data: ok');
  });

  it('is refused for an agent the kernel does not serve: unknown, disabled, a slug, an empty id', async () => {
    const h = systemModule();
    const rule = /named agent is not available/;
    await assertRefused(h, () => h.invoke(ODOO_TOOL, 'a0000000-0000-4000-8000-00000000ffff'), rule);
    await assertRefused(h, () => h.invoke(ODOO_TOOL, idOf('paused')), rule);
    await assertRefused(h, () => h.invoke(ODOO_TOOL, 'dev'), rule);
    await assertRefused(h, () => h.invoke(ODOO_TOOL, '  '), rule);
    await assertRefused(h, () => h.invoke(DELIVER_DATA, 'dev'), rule);
  });

  it('is refused without a registry', async () => {
    const h = harness({ kind: 'system-module' }, { registry: false });
    await assertRefused(h, () => h.invoke(ODOO_TOOL, idOf('dev')), /named agent is not available/);
  });

  it('wins over the turn the call happens to run inside', async () => {
    const h = systemModule();
    await assertRefused(h, () => inTurn('dev', () => h.invoke(ODOO_TOOL, idOf('plain'))), /does not hold it/);
    assert.equal(await inTurn('plain', () => h.invoke(ODOO_TOOL, idOf('dev'))), `${ODOO_TOOL}: ok`);
  });

  it("still runs its own tool", async () => {
    const h = systemModule();
    assert.equal(await h.invoke(OWN_TOOL, idOf('plain')), `${OWN_TOOL}: ok`);
  });
});

describe('naming an agent is not open to other plugins', () => {
  it('is decided by the installed manifest kind', async () => {
    for (const kind of ['integration', 'tool', 'channel', 'model', 'archetype']) {
      // Even with every declaration a manifest can carry, and for an agent
      // that holds the plugin itself.
      const h = harness({ kind, dependsOn: [ODOO], kernelCapabilities: ['sandbox'] });
      for (const name of [ODOO_TOOL, EXECUTE, DELIVER_DATA, OWN_TOOL]) {
        await assertRefused(h, () => h.invoke(name, idOf('dev')), /only a system module may name an agent/);
      }
    }
  });

  it('gives a plugin missing from the catalogue nothing', async () => {
    const h = harness({ kind: 'system-module' }, { inCatalog: false });
    await assertRefused(h, () => h.invoke(ODOO_TOOL, idOf('dev')), /only a system module may name an agent/);
    await assertRefused(h, () => h.invoke(ODOO_TOOL), /depends_on/);
    await assertRefused(h, () => h.invoke(EXECUTE), /permissions\.kernel_capabilities/);
  });
});

describe('kernel code that states the agent it acts for (the fast lane)', () => {
  it("is checked against that agent's grant", async () => {
    const h = harness({ kind: 'system-module' });
    await assertRefused(h, () => actingAgent.run('plain', () => h.invoke(ODOO_TOOL)), /does not hold it/);
    await assertRefused(h, () => actingAgent.run(DEFAULT_SLUG, () => h.invoke(ODOO_TOOL)), /does not hold it/);
    assert.equal(await actingAgent.run('dev', () => h.invoke(ODOO_TOOL)), `${ODOO_TOOL}: ok`);
  });

  it('wins over the turn it happens to run inside', async () => {
    const h = harness({ kind: 'system-module' });
    await assertRefused(
      h,
      () => inTurn('dev', () => actingAgent.run('plain', () => h.invoke(ODOO_TOOL))),
      /does not hold it/,
    );
    assert.equal(
      await inTurn('plain', () => actingAgent.run('dev', () => h.invoke(ODOO_TOOL))),
      `${ODOO_TOOL}: ok`,
    );
  });

  it('treats an agent the kernel cannot resolve as base only', async () => {
    const h = harness({ kind: 'system-module' });
    await assertRefused(h, () => actingAgent.run('gone', () => h.invoke(ODOO_TOOL)), /does not hold it/);
    assert.equal(await actingAgent.run('gone', () => h.invoke(DELIVER_DATA)), 'deliver_data: ok');
  });
});
