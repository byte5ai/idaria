// ADR-0418 — administrator routes of the curated catalog: the read-only test
// route's refusals (status + code table), the `plugin_only` switch's 409, and
// creation from an entry only after `verified`.

import { strict as assert } from 'node:assert';
import { afterEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

import express, { Router } from 'express';

import type { AgentGraphStore, McpCallResult, McpServerRow, PluginMcpGrantRow, ToolGrantRow } from '@idaria/orchestrator';

import { registerMcpCatalogRoutes } from '../src/routes/mcpCatalogRoutes.js';
import { McpCuratedCatalog } from '../src/services/mcpCuratedCatalog.js';
import type { DiscoveredAuth } from '../src/services/mcpAuthDiscovery.js';
import { listenLoopback } from './_helpers/listenLoopback.js';
import { inMemoryTransaction } from './_helpers/inMemoryTransaction.js';

const SERVER_ID = '00000000-0000-4000-8000-0000000000c1';

const CATALOG_DOC = {
  catalog_version: 1,
  servers: [
    {
      name: 'io.pleo/mcp',
      title: 'Pleo',
      remotes: [{ type: 'streamable-http', url: 'https://mcp.pleo.io/mcp' }],
      catalog: {
        id: 'pleo',
        aliases: ['pleo'],
        vendor: 'Pleo',
        vendor_verified: true,
        auth: { kind: 'oauth', issuer: 'https://mcp.pleo.io' },
        recommended_sign_in_mode: 'service',
        recommended_access: 'plugin_only',
        tools: { read: ['pleo_get_employees', 'pleo_search_company_expenses'], write: ['pleo_batch_add_receipts_to_expenses'] },
        test_tools: ['pleo_get_employees'],
        plugin: null,
      },
    },
  ],
};

const METADATA: DiscoveredAuth = {
  resource: { resource: 'https://mcp.pleo.io', authorizationServers: ['https://mcp.pleo.io'], scopesSupported: [], bearerMethods: [] },
  server: {
    issuer: 'https://mcp.pleo.io',
    authorizationEndpoint: 'https://mcp.pleo.io/oauth/authorize',
    tokenEndpoint: 'https://mcp.pleo.io/oauth/token',
    registrationEndpoint: 'https://mcp.pleo.io/oauth/register',
    revocationEndpoint: null,
    codeChallengeMethods: ['S256'],
    grantTypes: [],
    scopesSupported: [],
    issParameterSupported: false,
    clientIdMetadataDocumentSupported: false,
  },
};

function row(over: Partial<McpServerRow> = {}): McpServerRow {
  return {
    id: SERVER_ID,
    name: 'Pleo',
    transport: 'http',
    endpoint: 'https://mcp.pleo.io/mcp',
    headers: {},
    secretRef: null,
    status: 'enabled',
    lastDiscoveredAt: null,
    discoveredTools: [],
    createdAt: new Date(0),
    updatedAt: new Date(0),
    source: 'manual',
    mcpSourceId: null,
    license: null,
    author: null,
    sourceUrl: null,
    privacyBypass: false,
    kgIngest: false,
    configSchema: [],
    config: {},
    signInMode: 'service',
    catalogId: 'pleo',
    pluginOnly: false,
    ...over,
  } as McpServerRow;
}

interface Harness {
  base: string;
  calls: string[];
  created: unknown[];
  audits: string[];
  auditAfter: unknown[];
  pluginOnlyWrites: boolean[];
  /** ADR 0481 — epoch bumps inside the step, and follow-ups after the commit. */
  bumps: string[];
  afterCommits: number;
  /** The servers as stored (a rolled-back step puts them back). */
  servers: () => McpServerRow[];
}

let server: Server | undefined;
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

async function start(opts: {
  servers?: McpServerRow[];
  toolGrants?: Partial<ToolGrantRow>[];
  pluginGrants?: PluginMcpGrantRow[];
  workflows?: { slug: string; name: string }[];
  sourceDown?: boolean;
  metadata?: DiscoveredAuth | null;
  noCatalog?: boolean;
  failAudit?: boolean;
}): Promise<Harness> {
  let servers = opts.servers ?? [row()];
  const h: Harness = {
    base: '', calls: [], created: [], audits: [], auditAfter: [], pluginOnlyWrites: [],
    bumps: [], afterCommits: 0, servers: () => servers,
  };
  const graph = {
    listMcpServers: async () => servers,
    listAllToolGrants: async () => opts.toolGrants ?? [],
    listAllSkillToolBindings: async () => [],
    listPluginMcpGrants: async () => opts.pluginGrants ?? [],
    createMcpServer: async (input: Record<string, unknown>) => {
      h.created.push(input);
      const created = row({ id: '00000000-0000-4000-8000-0000000000c2', name: String(input['name']), pluginOnly: input['pluginOnly'] === true });
      servers = [...servers, created];
      return created;
    },
    setMcpServerPluginOnly: async (_id: string, value: boolean) => {
      h.pluginOnlyWrites.push(value);
      servers = servers.map((s) => ({ ...s, pluginOnly: value }));
    },
  } as unknown as AgentGraphStore;
  const catalog = new McpCuratedCatalog({
    listSources: async () => [{ name: 'idaria-public', url: 'https://registry.idaria.ai' }],
    fetchImpl: (async () => {
      if (opts.sourceDown) throw new TypeError('fetch failed');
      return new Response(JSON.stringify(CATALOG_DOC), { status: 200 });
    }) as typeof fetch,
    checkUrl: async () => null,
    discovery: { discover: async () => (opts.metadata === undefined ? METADATA : opts.metadata) },
    log: () => {},
  });
  const router = Router();
  registerMcpCatalogRoutes(router, {
    catalog: () => (opts.noCatalog ? undefined : catalog),
    graph: () => graph,
    agentSlugs: async () => new Map([['agent-1', 'belegbert']]),
    workflowsUsingServer: async () => opts.workflows ?? [],
    audit: async (_req, _id, action, _before, after) => {
      h.audits.push(action);
      h.auditAfter.push(after);
    },
    step: inMemoryTransaction(() => {
      const saved = servers;
      const bumps = h.bumps.length;
      return () => {
        servers = saved;
        h.bumps.length = bumps;
      };
    }),
    auditInStep: async (_req, _id, action, _before, after) => {
      if (opts.failAudit) throw new Error('audit down');
      h.audits.push(action);
      h.auditAfter.push(after);
    },
    bumpReachEpochs: async (serverId) => {
      h.bumps.push(serverId);
    },
    afterReachCommit: async () => {
      h.afterCommits += 1;
    },
    callTool: async (_cfg, toolName): Promise<McpCallResult> => {
      h.calls.push(toolName);
      return { text: 'ok', status: 'ok' } as McpCallResult;
    },
    toConfig: (r) => ({ id: r.id, name: r.name, transport: 'http', endpoint: r.endpoint ?? '' }) as never,
    node: (r) => ({ id: r.id, name: r.name, pluginOnly: r.pluginOnly === true, catalogId: r.catalogId ?? null }),
    fail: (res, err) => res.status(500).json({ error: 'internal', message: String(err) }),
  });
  const app = express();
  app.use(express.json());
  app.use('/api/v1/admin', router);
  server = app.listen(0, '127.0.0.1');
  await listenLoopback(server).catch(() => undefined);
  const { port } = server.address() as AddressInfo;
  h.base = `http://127.0.0.1:${String(port)}/api/v1/admin`;
  return h;
}

async function post(url: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
async function put(url: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('POST /mcp-servers/:id/catalog-test (only reads)', () => {
  it('calls a reading test tool of the entry and answers the typed status', async () => {
    const h = await start({});
    const r = await post(`${h.base}/mcp-servers/${SERVER_ID}/catalog-test`, { toolName: 'pleo_get_employees' });
    assert.equal(r.status, 200);
    assert.equal(r.body['status'], 'ok');
    assert.deepEqual(h.calls, ['pleo_get_employees']);
    assert.deepEqual(h.audits, ['mcp_server.catalog_test'], 'a sent test call is audited');
    assert.deepEqual(h.auditAfter, [{ catalogId: 'pleo', toolName: 'pleo_get_employees', status: 'ok' }], 'no arguments, no result');
  });

  it('refuses everything else before anything is sent', async () => {
    const cases: Array<[Parameters<typeof start>[0], string, number, string]> = [
      [{}, 'pleo_batch_add_receipts_to_expenses', 403, 'not_a_catalog_test_tool'],
      [{}, 'pleo_search_company_expenses', 403, 'not_a_catalog_test_tool'],
      [{}, 'not listed!', 400, 'invalid_tool_name'],
      [{ servers: [row({ catalogId: null })] }, 'pleo_get_employees', 409, 'mcp_server_not_from_catalog'],
      [{ servers: [row({ status: 'disabled' })] }, 'pleo_get_employees', 409, 'mcp_server_disabled'],
      [{ servers: [row({ endpoint: 'https://elsewhere.example/mcp' })] }, 'pleo_get_employees', 409, 'mcp_server_endpoint_mismatch'],
      [{ servers: [row({ catalogId: 'gone' })] }, 'pleo_get_employees', 404, 'catalog_entry_not_found'],
      [{ sourceDown: true }, 'pleo_get_employees', 503, 'catalog_unavailable'],
      [{ noCatalog: true }, 'pleo_get_employees', 503, 'no_catalog_source'],
      [{ servers: [] }, 'pleo_get_employees', 404, 'mcp_server_not_found'],
    ];
    for (const [opts, toolName, status, code] of cases) {
      const h = await start(opts);
      const r = await post(`${h.base}/mcp-servers/${SERVER_ID}/catalog-test`, { toolName });
      assert.equal(r.status, status, code);
      assert.equal(r.body['error'], code);
      assert.deepEqual(h.calls, [], `${code}: nothing sent`);
      assert.deepEqual(h.audits, [], `${code}: nothing audited`);
      await new Promise<void>((resolve) => server?.close(() => resolve()));
      server = undefined;
    }
  });
});

describe('PUT /mcp-servers/:id/plugin-only', () => {
  it('names agents and published workflows that would lose the server', async () => {
    const h = await start({
      toolGrants: [{ toolKind: 'mcp', mcpServerId: SERVER_ID, agentId: 'agent-1', helperId: null }],
      workflows: [{ slug: 'belege', name: 'Belege' }],
      pluginGrants: [{ pluginId: '@x/legacy', mcpServerId: SERVER_ID, grantedBy: 'op', grantedAt: new Date(0), tools: null }],
    });
    const r = await put(`${h.base}/mcp-servers/${SERVER_ID}/plugin-only`, { pluginOnly: true });
    assert.equal(r.status, 409);
    assert.equal(r.body['error'], 'mcp_server_has_other_holders');
    assert.deepEqual(r.body['agents'], ['belegbert']);
    assert.deepEqual(r.body['workflows'], [{ slug: 'belege', name: 'Belege' }]);
    assert.deepEqual(r.body['serverWidePluginGrants'], ['@x/legacy']);
    assert.deepEqual(h.pluginOnlyWrites, []);
  });

  it('switches a clean server and audits it; opening needs no check', async () => {
    const h = await start({});
    const r = await put(`${h.base}/mcp-servers/${SERVER_ID}/plugin-only`, { pluginOnly: true });
    assert.equal(r.status, 200);
    assert.equal(r.body['pluginOnly'], true);
    assert.deepEqual(h.audits, ['mcp_server.plugin_only_change']);
    const back = await put(`${h.base}/mcp-servers/${SERVER_ID}/plugin-only`, { pluginOnly: false });
    assert.equal(back.status, 200);
    assert.deepEqual(h.pluginOnlyWrites, [true, false]);
  });
});

describe('POST /mcp-servers/from-catalog', () => {
  it('creates a plugin-only server from a verified entry', async () => {
    const h = await start({ servers: [] });
    const r = await post(`${h.base}/mcp-servers/from-catalog`, { catalogId: 'pleo' });
    assert.equal(r.status, 201);
    assert.equal(r.body['verdict'], 'verified');
    assert.deepEqual((h.created[0] as Record<string, unknown>)['catalogId'], 'pleo');
    assert.deepEqual((h.created[0] as Record<string, unknown>)['pluginOnly'], true);
    assert.deepEqual((h.created[0] as Record<string, unknown>)['endpoint'], 'https://mcp.pleo.io/mcp');
  });

  it('refuses an entry whose metadata check is not verified', async () => {
    const h = await start({ servers: [], metadata: null });
    const r = await post(`${h.base}/mcp-servers/from-catalog`, { catalogId: 'pleo' });
    assert.equal(r.status, 409);
    assert.equal(r.body['error'], 'catalog_entry_not_verified');
    assert.deepEqual(h.created, []);
  });

  it('answers the catalog search with a typed status when the source is down', async () => {
    const h = await start({ sourceDown: true });
    const res = await fetch(`${h.base}/mcp-catalog?q=pleo`);
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as Record<string, unknown>)['status'], 'catalog_unavailable');
  });
});

describe('ADR 0481 · a catalog write is one step', () => {
  it('a failed audit write answers 500: no server, no switch, no refresh', async () => {
    const created = await start({ servers: [], failAudit: true });
    const r = await post(`${created.base}/mcp-servers/from-catalog`, { catalogId: 'pleo' });
    assert.equal(r.status, 500);
    assert.deepEqual(created.servers(), []);
    assert.deepEqual(created.bumps, []);
    assert.equal(created.afterCommits, 0);
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = undefined;

    const switched = await start({ failAudit: true });
    const p = await put(`${switched.base}/mcp-servers/${SERVER_ID}/plugin-only`, { pluginOnly: true });
    assert.equal(p.status, 500);
    assert.equal(switched.servers()[0]?.pluginOnly ?? false, false);
    assert.equal(switched.afterCommits, 0);
  });

  it('a committed switch bumps the epochs in the step and refreshes after it', async () => {
    const h = await start({});
    const p = await put(`${h.base}/mcp-servers/${SERVER_ID}/plugin-only`, { pluginOnly: true });
    assert.equal(p.status, 200);
    assert.deepEqual(h.bumps, [SERVER_ID]);
    assert.equal(h.afterCommits, 1);
  });
});
