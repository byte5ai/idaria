/**
 * ADR-0393, end to end — the fast lane of an agent runs a read query through
 * the fast-lane module's `ctx.tools.invoke` before the agent's turn exists.
 * The kernel wrapper states the agent, and the kernel checks that agent's
 * grant on the call: the wrapper's own `permittedTools` is deliberately wrong
 * here, so the kernel is the only line under test.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import Anthropic from '@anthropic-ai/sdk';
import type { ChatAgent, ChatTurnInput, SemanticAnswer } from '@idaria/channel-sdk';
import { type AgentTurnGrants } from '@idaria/orchestrator';
import { InMemoryNudgeRegistry } from '@idaria/plugin-api';
import type { EntityRefBus, KnowledgeGraph, MemoryStore } from '@idaria/plugin-api';

import type { AgentRuntimeDeps } from '../packages/harness-agent-runtime/src/buildAgentRuntime.js';
import { NativeToolRegistry } from '../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import { buildForAgent } from '../packages/harness-agent-runtime/src/registry/applyDiff.js';
import type { AgentRow } from '../packages/harness-agent-runtime/src/registry/configStore.js';
import { createFastLaneService } from '../packages/harness-plugin-fast-lane/src/service.js';
import type { Plugin } from '../src/api/admin-v1.js';
import { ServiceRegistry } from '../src/platform/serviceRegistry.js';
import type { PluginCatalog, PluginCatalogEntry } from '../src/plugins/manifestLoader.js';
import { withRouterPlanner } from './_helpers/fastLaneRouterPlanner.js';
import { wrapChatAgentWithFastLane } from './_helpers/kernelBuiltHolders.js';
import { createPluginContext } from './_helpers/kernelBuiltFactories.js';

type CtxOpts = Parameters<typeof createPluginContext>[0];

const FAST_LANE = '@idaria/fast-path';
const ODOO = '@idaria/integration-odoo';
const RUNTIME = { model: 'm', maxTokens: 100, maxToolIterations: 4 };

const EMPLOYEES = [
  { id: 1, name: 'Anna Schmidt', department_id: [3, 'Sales'], birthday: '1990-01-12' },
  { id: 2, name: 'Peter Wagner', department_id: [4, 'R&D'], birthday: '1985-01-30' },
];
const PLAN = JSON.stringify({
  decision: 'deterministic',
  fetch: {
    tool: 'odoo_query',
    input: { model: 'hr.employee', fields: ['name', 'department_id', 'birthday'], limit: 100 },
    map: { name: 'name', department: 'department_id.1', birthday: 'birthday' },
    rowKey: 'id',
    filter: [{ field: 'birthday', datePart: 'month', eq: 1 }],
  },
  labels: { name: 'Name', department: 'Abteilung', birthday: 'Geburtstag' },
  summary: '{count} Mitarbeitende haben im Januar Geburtstag.',
  locale: 'de-DE',
});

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

function fastLaneCatalog(): PluginCatalog {
  const entry = {
    plugin: {
      id: FAST_LANE,
      kind: 'system-function',
      name: FAST_LANE,
      version: '0.7.0',
      domain: 'idaria.fast-lane',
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
    } as unknown as Plugin,
    manifest: {},
    source_path: '/abs/fast-lane/manifest.yaml',
    source_kind: 'manifest-v1',
    origin: 'bundled',
  } as unknown as PluginCatalogEntry;
  return {
    list: () => [entry],
    get: (id: string) => (id === FAST_LANE ? entry : undefined),
    isBundledId: (id: string) => id === FAST_LANE,
  } as unknown as PluginCatalog;
}

interface World {
  /** How often the Odoo handler really ran. */
  readonly queries: { count: number };
  /** The fast lane of an agent; `grantsFor` undefined = a wrapper that states no agent. */
  readonly ask: (grantsFor: string | undefined) => Promise<{ answer: string; agentTurns: number }>;
}

function world(): World {
  const nativeToolRegistry = new NativeToolRegistry();
  const queries = { count: 0 };
  nativeToolRegistry.register('odoo_query', {
    spec: { name: 'odoo_query', description: 'Odoo read', input_schema: { type: 'object', properties: {} } },
    handler: async () => {
      queries.count += 1;
      return JSON.stringify({ model: 'hr.employee', scope: 'hr', count: 2, truncated: false, records: EMPLOYEES });
    },
    agentId: ODOO,
  });

  const deps = {
    client: new Anthropic({ apiKey: 'test-key' }),
    knowledgeGraph: {} as KnowledgeGraph,
    memoryStore: {} as MemoryStore,
    entityRefBus: {} as EntityRefBus,
    nativeToolRegistry,
    nudgeRegistry: new InMemoryNudgeRegistry(),
    responseGuard: () => undefined,
    privacyShield: () => undefined,
    assistantIdentity: 'You are the platform assistant.',
  } as unknown as AgentRuntimeDeps;
  const grants: Record<string, AgentTurnGrants> = {
    sales: buildForAgent(agentRow('sales'), deps, RUNTIME, undefined, [ODOO]).agentRuntime,
    plain: buildForAgent(agentRow('plain'), deps, RUNTIME, undefined, []).agentRuntime,
  };

  // The fast-lane module's own plugin context: its `tools.invoke` is the call
  // the kernel decides on.
  const ctx = createPluginContext({
    agentId: FAST_LANE,
    vault: { get: async () => undefined, listKeys: async () => [] } as unknown as CtxOpts['vault'],
    registry: { has: () => true, list: () => [], get: () => ({ config: {} }) } as unknown as CtxOpts['registry'],
    catalog: fastLaneCatalog(),
    serviceRegistry: new ServiceRegistry(),
    nativeToolRegistry: nativeToolRegistry as unknown as CtxOpts['nativeToolRegistry'],
    routeRegistry: { register: () => () => {}, disposeBySource: () => 0 } as unknown as CtxOpts['routeRegistry'],
    jobScheduler: { register: () => () => {}, stopForPlugin: () => {} } as unknown as CtxOpts['jobScheduler'],
    notificationRouter: {} as unknown as CtxOpts['notificationRouter'],
    uiRouteCatalog: {} as unknown as CtxOpts['uiRouteCatalog'],
    logger: () => {},
  });
  const invoke = ctx.tools.invoke?.bind(ctx.tools);
  assert.ok(invoke, 'ctx.tools.invoke must be present');

  const service = createFastLaneService({
    config: { get: () => undefined },
    llm: withRouterPlanner({ complete: () => Promise.resolve({ text: PLAN }) }),
    model: 'class:fast',
    invoke,
    privacyShield: () => undefined,
    privacyForced: () => false,
    log: () => {},
  });

  const ask = async (grantsFor: string | undefined): Promise<{ answer: string; agentTurns: number }> => {
    let agentTurns = 0;
    const inner = {
      chat: async (): Promise<SemanticAnswer> => {
        agentTurns += 1;
        return { text: 'the agent answered' } as SemanticAnswer;
      },
      chatStream: async function* () {},
    } as unknown as ChatAgent;
    const agent = wrapChatAgentWithFastLane(inner, {
      fastLaneService: () => service,
      // Wrong on purpose for `plain`: the wrapper's own check is not the line.
      permittedTools: () => new Set(['odoo_query']),
      privacyShielded: () => false,
      ...(grantsFor !== undefined ? { agentSlug: grantsFor, grants: grants[grantsFor] } : {}),
      log: () => {},
    });
    const answer = await agent.chat({
      userMessage: 'Wer hat im Januar Geburtstag?',
      sessionScope: '3f2a6c1e-8a4b-4c1d-9e2f-1a2b3c4d5e6f',
    } as ChatTurnInput);
    return { answer: answer.text, agentTurns };
  };
  return { queries, ask };
}

describe("an agent's fast lane runs its query inside that agent's grant", () => {
  it('answers from data when the agent holds the tool', async () => {
    const w = world();
    const out = await w.ask('sales');
    assert.match(out.answer, /2 Mitarbeitende haben im Januar Geburtstag/);
    assert.match(out.answer, /Anna Schmidt/);
    assert.equal(out.agentTurns, 0, 'the fast lane answered; the agent was not asked');
    assert.equal(w.queries.count, 1);
  });

  it('runs nothing for an agent that does not hold the tool, and the agent answers', async () => {
    const w = world();
    const out = await w.ask('plain');
    assert.equal(w.queries.count, 0, 'the kernel refused the call');
    assert.equal(out.agentTurns, 1, 'a refused query is a miss (ADR-0074)');
    assert.equal(out.answer, 'the agent answered');
  });

  it('runs nothing for a wrapper that states no agent', async () => {
    const w = world();
    const original = console.warn;
    console.warn = (): void => {};
    try {
      const out = await w.ask(undefined);
      assert.equal(w.queries.count, 0);
      assert.equal(out.agentTurns, 1);
    } finally {
      console.warn = original;
    }
  });
});
