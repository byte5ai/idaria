// ADR-0418 — a server reserved for plugins (`plugin_only`) and plugin grants
// with a tool list: the runtime call guard, the plugin accessor, the Conductor
// action catalog and invoker, and the consent rules of the tool grants.

import { afterEach, describe, it, mock } from 'node:test';
import { strict as assert } from 'node:assert';

import { turnContext, type AgentGraphStore, type McpCallResult, type McpServerRow, type PluginMcpGrantRow } from '@idaria/orchestrator';

import {
  isMcpGrantHiddenFromAgents,
  isMcpServerPluginOnly,
  mcpReachDenial,
  runtimeMcpCallDenial,
} from '../src/services/mcpGrantPolicy.js';
import { createPluginMcpAccessor } from '../src/platform/pluginContext.js';
import { createMcpActionInvoker, listMcpActions } from '../src/conductor/mcpActionInvoker.js';
import {
  checkMcpToolRequest,
  createPluginMcpToolGrantStore,
  mcpToolGap,
  parseMcpToolsBody,
  pruneMcpToolGrantsForVersion,
  readMcpToolSnapshot,
  type PluginMcpToolGrantStore,
} from '../src/plugins/pluginMcpToolGrants.js';
import { readMcpDependencies } from '../src/plugins/mcpDependencies.js';
import type { Transaction } from '../src/platform/transaction.js';
import { CURRENT_VERIFIER_VERSION } from '../src/services/skillVerdict.js';
import { mcpGrantPolicy, refreshMcpGrantPolicyFrom, resetMcpGrantPolicyForTests } from './_helpers/kernelModuleHandles.js';

const RESERVED = '00000000-0000-4000-8000-00000000000a';
const OPEN = '00000000-0000-4000-8000-00000000000b';
const PLUGIN = '@idaria/integration-pleo';

function server(over: Partial<McpServerRow> = {}): McpServerRow {
  return {
    id: RESERVED,
    name: 'Pleo',
    transport: 'http',
    endpoint: 'https://mcp.pleo.io/mcp',
    headers: {},
    secretRef: null,
    status: 'enabled',
    lastDiscoveredAt: null,
    discoveredTools: [{ name: 'read_a' }, { name: 'read_b' }, { name: 'write_c' }],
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
    pluginOnly: true,
    ...over,
  } as McpServerRow;
}

function grant(over: Partial<PluginMcpGrantRow> = {}): PluginMcpGrantRow {
  return { pluginId: PLUGIN, mcpServerId: RESERVED, grantedBy: 'op', grantedAt: new Date(0), tools: ['read_a'], ...over };
}

function graphWith(servers: McpServerRow[], grants: PluginMcpGrantRow[]): AgentGraphStore {
  return {
    listMcpToolVerdicts: async () => [],
    listMcpToolVerdictAcknowledgements: async () => [],
    listMcpServers: async () => servers,
    listPluginMcpGrants: async () => grants,
  } as unknown as AgentGraphStore;
}

afterEach(() => resetMcpGrantPolicyForTests());

describe('reach check of a plugin_only server', () => {
  it('lets only a plugin through, and only for a listed tool', async () => {
    await refreshMcpGrantPolicyFrom(graphWith([server(), server({ id: OPEN, pluginOnly: false })], [grant()]));
    assert.equal(isMcpServerPluginOnly(RESERVED), true);
    assert.equal(mcpReachDenial(RESERVED, 'read_a', { kind: 'plugin', id: PLUGIN }), null);
    assert.match(mcpReachDenial(RESERVED, 'write_c', { kind: 'plugin', id: PLUGIN }) ?? '', /not on the tool list/);
    assert.match(mcpReachDenial(RESERVED, 'read_a', { kind: 'plugin', id: '@other/plugin' }) ?? '', /not on the tool list/);
    for (const kind of ['agent', 'skill', 'helper', undefined]) {
      assert.match(mcpReachDenial(RESERVED, 'read_a', { kind, id: PLUGIN }) ?? '', /reserved for plugins/, String(kind));
    }
    assert.equal(mcpReachDenial(OPEN, 'write_c', { kind: 'agent', id: 'x' }), null);
  });

  it('agent hydration leaves a reserved server out, whatever grant rows exist', async () => {
    await refreshMcpGrantPolicyFrom(graphWith([server(), server({ id: OPEN, pluginOnly: false })], [grant()]));
    assert.equal(isMcpGrantHiddenFromAgents(RESERVED, 'read_a'), true);
    assert.equal(isMcpGrantHiddenFromAgents(RESERVED, 'unknown_tool'), true);
    assert.equal(isMcpGrantHiddenFromAgents(OPEN, 'read_a'), false);
  });

  it('a server-wide grant never opens a reserved server', async () => {
    await refreshMcpGrantPolicyFrom(graphWith([server()], [grant({ tools: null })]));
    assert.notEqual(mcpReachDenial(RESERVED, 'read_a', { kind: 'plugin', id: PLUGIN }), null);
  });

  it('the runtime guard reads the caller from the turn context', async () => {
    const clean = {
      serverId: RESERVED,
      toolName: 'read_a',
      verifierVersion: CURRENT_VERIFIER_VERSION,
      contentHash: 'h',
      severity: 'no_signals',
      riskCodes: [],
      computedAt: new Date(0),
    };
    await refreshMcpGrantPolicyFrom({
      ...graphWith([server()], [grant()]),
      listMcpToolVerdicts: async () => [clean],
      listMcpToolVerdictAcknowledgements: async () => [],
      listMcpServers: async () => [server()],
      listPluginMcpGrants: async () => [grant()],
    } as unknown as AgentGraphStore);
    const asPlugin = await turnContext.run(
      { turnId: 't', turnDate: '2026-12-08', mcpCallerKind: 'plugin', mcpCallerId: PLUGIN },
      async () => runtimeMcpCallDenial(RESERVED, 'read_a'),
    );
    const asAgent = await turnContext.run(
      { turnId: 't', turnDate: '2026-12-08', agentSlug: 'belegbert' },
      async () => runtimeMcpCallDenial(RESERVED, 'read_a'),
    );
    assert.equal(asPlugin, null);
    assert.match(asAgent ?? '', /reserved for plugins/);
    // No turn context at all (a Conductor action, a job): refused.
    assert.match(runtimeMcpCallDenial(RESERVED, 'read_a') ?? '', /reserved for plugins/);
  });
});

describe('plugin accessor with a tool list', () => {
  function registry(row: Partial<McpServerRow>, tools: readonly string[] | null, calls: string[]) {
    const service = {
      listServers: async () => [server(row)],
      listGrantedServerIds: async () => [RESERVED],
      grantedToolsFor: async () => tools,
      listTools: async () => [{ name: 'read_a' }, { name: 'read_b' }, { name: 'write_c' }],
      callTool: async (_cfg: unknown, toolName: string) => {
        calls.push(toolName);
        return 'ok';
      },
    };
    return { get: <T,>(name: string) => (name === 'mcp' ? (service as T) : undefined) };
  }

  it('lists and calls only the granted tools, refusing others before sending', async () => {
    const calls: string[] = [];
    const accessor = createPluginMcpAccessor(PLUGIN, registry({}, ['read_a'], calls));
    assert.deepEqual((await accessor.listTools(RESERVED)).map((t) => t.name), ['read_a']);
    assert.equal(await accessor.callTool(RESERVED, 'read_a', {}), 'ok');
    await assert.rejects(accessor.callTool(RESERVED, 'write_c', {}), /not on the tool list/);
    assert.deepEqual(calls, ['read_a']);
  });

  it('refuses a reserved server to a server-wide grant', async () => {
    const calls: string[] = [];
    const accessor = createPluginMcpAccessor(PLUGIN, registry({ pluginOnly: true }, null, calls));
    await assert.rejects(accessor.callTool(RESERVED, 'read_a', {}), /reserved for plugins/);
    await assert.rejects(accessor.listTools(RESERVED), /reserved for plugins/);
    assert.deepEqual(calls, []);
  });

  it('keeps a server-wide grant on an open server as before', async () => {
    const calls: string[] = [];
    const accessor = createPluginMcpAccessor(PLUGIN, registry({ pluginOnly: false }, null, calls));
    assert.equal(await accessor.callTool(RESERVED, 'write_c', {}), 'ok');
  });
});

describe('Conductor actions on a reserved server', () => {
  it('are absent from the catalog and refused by the invoker, also under service', async () => {
    assert.deepEqual(listMcpActions([server()]), []);
    let sent = false;
    const invoke = createMcpActionInvoker({
      listServers: async () => [server()],
      getMcp: () => ({
        callToolResult: async (): Promise<McpCallResult> => {
          sent = true;
          return { text: 'x', status: 'ok' } as McpCallResult;
        },
      }),
      toConfig: (row) => ({ id: row.id, name: row.name, transport: 'http', endpoint: row.endpoint ?? '' }) as never,
      dispatchDenial: () => null,
    });
    await assert.rejects(invoke(`mcp:${RESERVED}:read_a`, {}), /reserved for plugins/);
    assert.equal(sent, false);
  });
});

describe('consent to MCP tools (grants surface)', () => {
  function store(servers: McpServerRow[], grants: PluginMcpGrantRow[] = []): PluginMcpToolGrantStore & { log: string[] } {
    const log: string[] = [];
    let rows = [...grants];
    return {
      log,
      listServers: async () => servers,
      listForPlugin: async (id) => rows.filter((g) => g.pluginId === id),
      setTools: async (pluginId, serverId, tools) => {
        log.push(`set ${serverId} ${tools.join(',')}`);
        rows = [...rows.filter((g) => !(g.pluginId === pluginId && g.mcpServerId === serverId)), grant({ mcpServerId: serverId, tools: [...tools] })];
      },
      revoke: async (pluginId, serverId) => {
        log.push(`revoke ${serverId}`);
        rows = rows.filter((g) => !(g.pluginId === pluginId && g.mcpServerId === serverId));
      },
    };
  }
  const DEPS = [{ catalog_id: 'pleo', tools: ['read_a', 'read_b'] }];

  it('parses mcp_tools strictly', () => {
    assert.ok('code' in parseMcpToolsBody({}));
    assert.ok('code' in parseMcpToolsBody([{ server_id: 'x', tools: [] }]));
    assert.ok('code' in parseMcpToolsBody([{ server_id: RESERVED, tools: ['bad name!'] }]));
    assert.deepEqual(parseMcpToolsBody([{ server_id: RESERVED, tools: ['read_a', 'read_a'] }]), [
      { serverId: RESERVED, tools: ['read_a'] },
    ]);
  });

  it('never exceeds the declaration, and requires it on a reserved server', async () => {
    const s = store([server(), server({ id: OPEN, pluginOnly: false, catalogId: null })]);
    assert.equal(await checkMcpToolRequest(s, PLUGIN, true, DEPS, [{ serverId: RESERVED, tools: ['read_a'] }]), null);
    assert.equal(
      (await checkMcpToolRequest(s, PLUGIN, true, DEPS, [{ serverId: RESERVED, tools: ['write_c'] }]))?.code,
      'runtime.mcp_tool_not_declared',
    );
    assert.equal(
      (await checkMcpToolRequest(s, PLUGIN, true, [], [{ serverId: RESERVED, tools: ['read_a'] }]))?.code,
      'runtime.mcp_dependency_required',
    );
    assert.equal(
      (await checkMcpToolRequest(s, PLUGIN, false, DEPS, [{ serverId: RESERVED, tools: ['read_a'] }]))?.code,
      'runtime.mcp_not_declared',
    );
    assert.equal(
      (await checkMcpToolRequest(s, PLUGIN, true, DEPS, [{ serverId: OPEN, tools: ['nope'] }]))?.code,
      'runtime.mcp_tool_unknown',
    );
    assert.equal(
      (await checkMcpToolRequest(undefined, PLUGIN, true, DEPS, [{ serverId: RESERVED, tools: ['read_a'] }]))?.status,
      503,
    );
    // A revoke needs no declaration.
    assert.equal(await checkMcpToolRequest(s, PLUGIN, true, [], [{ serverId: RESERVED, tools: [] }]), null);
  });

  it('an empty list ends a tool list, never a server-wide grant', async () => {
    const s = store([server({ id: OPEN, pluginOnly: false, catalogId: 'pleo' })], [grant({ mcpServerId: OPEN, tools: null })]);
    assert.equal(
      (await checkMcpToolRequest(s, PLUGIN, true, DEPS, [{ serverId: OPEN, tools: [] }]))?.code,
      'runtime.mcp_grant_server_wide',
    );
  });

  it('reports declared tools without a grant in missing[]', async () => {
    const s = store([server()], [grant({ tools: ['read_a'] })]);
    assert.deepEqual(await mcpToolGap(s, PLUGIN, DEPS), [
      { kind: 'mcp_tools', catalog_id: 'pleo', server_id: RESERVED, tools: ['read_b'] },
    ]);
    assert.deepEqual(await mcpToolGap(store([]), PLUGIN, DEPS), [
      { kind: 'mcp_tools', catalog_id: 'pleo', server_id: null, tools: ['read_a', 'read_b'] },
    ]);
  });

  it('a server-wide grant covers an open server, but not a reserved one', async () => {
    const open = store([server({ id: OPEN, pluginOnly: false })], [grant({ mcpServerId: OPEN, tools: null })]);
    assert.deepEqual(await mcpToolGap(open, PLUGIN, DEPS), []);
    const reserved = store([server()], [grant({ tools: null })]);
    assert.deepEqual(await mcpToolGap(reserved, PLUGIN, DEPS), [
      { kind: 'mcp_tools', catalog_id: 'pleo', server_id: RESERVED, tools: ['read_a', 'read_b'] },
    ]);
  });

  it('an update keeps only tools both versions declare and deletes an empty grant', async () => {
    const s = store([server()], [grant({ tools: ['read_a', 'read_b'] })]);
    await pruneMcpToolGrantsForVersion(s, PLUGIN, DEPS, [{ catalog_id: 'pleo', tools: ['read_a', 'write_c'] }]);
    assert.deepEqual(s.log, [`set ${RESERVED} read_a`]);
    await pruneMcpToolGrantsForVersion(s, PLUGIN, [{ catalog_id: 'pleo', tools: ['read_a'] }], []);
    assert.deepEqual(s.log.at(-1), `revoke ${RESERVED}`);
  });

  it('an ingest of a plugin that is not installed keeps no tool grant', async () => {
    const s = store([server()], [grant()]);
    await pruneMcpToolGrantsForVersion(s, PLUGIN, null, DEPS);
    assert.deepEqual(s.log, [`revoke ${RESERVED}`]);
  });
});

describe('audit snapshot of a plugin\'s MCP tool grants', () => {
  it('reads the grants and the servers on the step\'s transaction, so the step needs no second connection', async () => {
    const step = { db: { query: async () => ({ rows: [] }) }, afterCommit: () => undefined } as unknown as Transaction;
    const readOn: Array<Transaction | undefined> = [];
    const s: PluginMcpToolGrantStore = {
      listServers: async (tx) => {
        readOn.push(tx);
        return [server()];
      },
      listForPlugin: async (_id, tx) => {
        readOn.push(tx);
        return [grant()];
      },
      setTools: async () => undefined,
      revoke: async () => undefined,
    };
    const snapshot = await readMcpToolSnapshot(s, PLUGIN, step);
    assert.equal(snapshot.length, 1);
    assert.deepEqual(readOn, [step, step]);
  });
});

describe('reach-policy refresh after a grant change inside a step', () => {
  it('policyRefreshed settles only after the refresh that followed the commit', async () => {
    const effects: Array<() => void> = [];
    const step = { db: { query: async () => ({ rows: [] }) }, afterCommit: (e: () => void) => effects.push(e) } as unknown as Transaction;
    let finishRefresh: () => void = () => undefined;
    let refreshed = false;
    const graph = {
      listMcpServers: async () => [],
      listPluginMcpGrantsForPlugins: async () => [],
      upsertPluginMcpGrant: async () => undefined,
      deletePluginMcpGrant: async () => true,
    };
    const s = createPluginMcpToolGrantStore(graph as never, () =>
      new Promise<void>((resolve) => {
        finishRefresh = () => {
          refreshed = true;
          resolve();
        };
      }),
    );
    await s.setTools(PLUGIN, RESERVED, ['read_a'], 'admin@example.com', step);
    assert.equal(effects.length, 1, 'the refresh waits for the commit');
    for (const effect of effects) effect();
    let settled = false;
    const waiting = s.policyRefreshed!().then(() => {
      settled = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, false);
    finishRefresh();
    await waiting;
    assert.equal(refreshed, true);
  });

  it('a refresh that fails after the commit closes the plugin\'s tool lists, reports it and retries', async () => {
    const OTHER = '@idaria/integration-other';
    const servers = [server()];
    // The table after the commit: the plugin's grant is revoked.
    const committed = [grant({ pluginId: OTHER })];
    await refreshMcpGrantPolicyFrom(graphWith(servers, [grant(), grant({ pluginId: OTHER })]));
    assert.equal(mcpReachDenial(RESERVED, 'read_a', { kind: 'plugin', id: PLUGIN }), null);

    const effects: Array<() => void> = [];
    const step = { db: { query: async () => ({ rows: [] }) }, afterCommit: (e: () => void) => effects.push(e) } as unknown as Transaction;
    let policyReadable = false;
    let attempts = 0;
    const s = createPluginMcpToolGrantStore(
      {
        listMcpServers: async () => servers,
        listPluginMcpGrantsForPlugins: async () => [],
        upsertPluginMcpGrant: async () => undefined,
        deletePluginMcpGrant: async () => true,
      },
      async () => {
        attempts += 1;
        if (!policyReadable) throw new Error('policy tables unreadable');
        await refreshMcpGrantPolicyFrom(graphWith(servers, committed));
      },
      { onRefreshFailed: (pluginId) => mcpGrantPolicy.closePluginToolLists(pluginId), retryDelaysMs: [5] },
    );
    const errors = mock.method(console, 'error', () => undefined);
    try {
      await s.revoke(PLUGIN, RESERVED, step);
      assert.equal(s.policyPending!(PLUGIN), false, 'nothing is pending before the commit');
      for (const effect of effects) effect();
      await s.policyRefreshed!();

      assert.equal(s.policyPending!(PLUGIN), true, 'committed, not yet published');
      assert.match(
        mcpReachDenial(RESERVED, 'read_a', { kind: 'plugin', id: PLUGIN }) ?? '',
        /not on the tool list/,
        'the revoked tool is refused although the refresh failed',
      );
      assert.equal(mcpReachDenial(RESERVED, 'read_a', { kind: 'plugin', id: OTHER }), null, 'other plugins keep their lists');

      policyReadable = true;
      const failedAttempts = attempts;
      while (s.policyPending!(PLUGIN)) await new Promise((resolve) => setTimeout(resolve, 5));
      assert.ok(attempts > failedAttempts, 'the refresh was retried');
      assert.match(mcpReachDenial(RESERVED, 'read_a', { kind: 'plugin', id: PLUGIN }) ?? '', /not on the tool list/);
      assert.equal(mcpReachDenial(RESERVED, 'read_a', { kind: 'plugin', id: OTHER }), null);
    } finally {
      errors.mock.restore();
    }
  });

  it('a revocation with an unknown commit outcome is reconciled from the table or closed', async () => {
    const OTHER = '@idaria/integration-other';
    const servers = [server()];
    await refreshMcpGrantPolicyFrom(graphWith(servers, [grant(), grant({ pluginId: OTHER })]));
    // The table after a step whose commit went through unanswered.
    const committed = [grant({ pluginId: OTHER })];
    const effects: Array<() => void> = [];
    const step = { db: { query: async () => ({ rows: [] }) }, afterCommit: (e: () => void) => effects.push(e) } as unknown as Transaction;
    let policyReadable = true;
    const s = createPluginMcpToolGrantStore(
      {
        listMcpServers: async () => servers,
        listPluginMcpGrantsForPlugins: async () => [],
        upsertPluginMcpGrant: async () => undefined,
        deletePluginMcpGrant: async () => true,
      },
      async () => {
        if (!policyReadable) throw new Error('policy tables unreadable');
        await refreshMcpGrantPolicyFrom(graphWith(servers, committed));
      },
      { onRefreshFailed: (pluginId) => mcpGrantPolicy.closePluginToolLists(pluginId), retryDelaysMs: [5] },
    );
    const errors = mock.method(console, 'error', () => undefined);
    try {
      // The step's effects never run: the runner threw instead.
      await s.revoke(PLUGIN, RESERVED, step);
      assert.equal(mcpReachDenial(RESERVED, 'read_a', { kind: 'plugin', id: PLUGIN }), null, 'the list before the change still answers');
      await s.reconcilePolicy!(PLUGIN, async () => true);
      assert.match(mcpReachDenial(RESERVED, 'read_a', { kind: 'plugin', id: PLUGIN }) ?? '', /not on the tool list/);
      assert.equal(s.policyPending!(PLUGIN), false);

      // The same with a policy that cannot be read: closed, pending, retried.
      await refreshMcpGrantPolicyFrom(graphWith(servers, [grant(), grant({ pluginId: OTHER })]));
      policyReadable = false;
      await s.reconcilePolicy!(PLUGIN, async () => true);
      assert.equal(s.policyPending!(PLUGIN), true);
      assert.match(mcpReachDenial(RESERVED, 'read_a', { kind: 'plugin', id: PLUGIN }) ?? '', /not on the tool list/);
      assert.equal(mcpReachDenial(RESERVED, 'read_a', { kind: 'plugin', id: OTHER }), null, 'other plugins keep their lists');
      policyReadable = true;
      while (s.policyPending!(PLUGIN)) await new Promise((resolve) => setTimeout(resolve, 5));
      assert.match(mcpReachDenial(RESERVED, 'read_a', { kind: 'plugin', id: PLUGIN }) ?? '', /not on the tool list/);
    } finally {
      errors.mock.restore();
    }
  });

  it('a revocation that commits after the reconcile asked stays closed across every refresh', async () => {
    const OTHER = '@idaria/integration-other';
    const servers = [server()];
    let table = [grant(), grant({ pluginId: OTHER })];
    const publish = (): Promise<void> => refreshMcpGrantPolicyFrom(graphWith(servers, table));
    await publish();
    let ended = false;
    const s = createPluginMcpToolGrantStore(
      {
        listMcpServers: async () => servers,
        listPluginMcpGrantsForPlugins: async () => [],
        upsertPluginMcpGrant: async () => undefined,
        deletePluginMcpGrant: async () => true,
      },
      publish,
      {
        onRefreshFailed: (pluginId) => mcpGrantPolicy.closePluginToolLists(pluginId),
        holdToolLists: (pluginId) => mcpGrantPolicy.holdPluginToolLists(pluginId),
        retryDelaysMs: [5],
      },
    );
    const reach = (id: string): string | null => mcpReachDenial(RESERVED, 'read_a', { kind: 'plugin', id });
    const errors = mock.method(console, 'error', () => undefined);
    try {
      await s.reconcilePolicy!(PLUGIN, async () => ended);
      assert.equal(s.policyPending!(PLUGIN), true);
      assert.notEqual(reach(PLUGIN), null);
      // Any other refresh reads the row the open transaction has not removed yet.
      await publish();
      assert.notEqual(reach(PLUGIN), null, 'another refresh does not open the lists');
      assert.equal(reach(OTHER), null);

      table = [grant({ pluginId: OTHER })];
      ended = true;
      while (s.policyPending!(PLUGIN)) await new Promise((resolve) => setTimeout(resolve, 5));
      assert.notEqual(reach(PLUGIN), null, 'the committed revocation is published');

      // The same with a transaction that rolls back: the list on record answers again.
      table = [grant(), grant({ pluginId: OTHER })];
      ended = false;
      await s.reconcilePolicy!(PLUGIN, async () => ended);
      assert.notEqual(reach(PLUGIN), null);
      ended = true;
      while (s.policyPending!(PLUGIN)) await new Promise((resolve) => setTimeout(resolve, 5));
      assert.equal(reach(PLUGIN), null);
    } finally {
      errors.mock.restore();
    }
  });

  it('a failed refresh after a grant keeps the tool closed until the retry publishes it', async () => {
    const servers = [server()];
    await refreshMcpGrantPolicyFrom(graphWith(servers, []));
    let policyReadable = false;
    const s = createPluginMcpToolGrantStore(
      {
        listMcpServers: async () => servers,
        listPluginMcpGrantsForPlugins: async () => [],
        upsertPluginMcpGrant: async () => undefined,
        deletePluginMcpGrant: async () => true,
      },
      async () => {
        if (!policyReadable) throw new Error('policy tables unreadable');
        await refreshMcpGrantPolicyFrom(graphWith(servers, [grant()]));
      },
      { onRefreshFailed: (pluginId) => mcpGrantPolicy.closePluginToolLists(pluginId), retryDelaysMs: [5] },
    );
    const errors = mock.method(console, 'error', () => undefined);
    try {
      // Without a step the write still throws, and the plugin is reported.
      await assert.rejects(s.setTools(PLUGIN, RESERVED, ['read_a'], 'admin@example.com'), /policy tables unreadable/);
      assert.equal(s.policyPending!(PLUGIN), true);
      assert.notEqual(mcpReachDenial(RESERVED, 'read_a', { kind: 'plugin', id: PLUGIN }), null);
      policyReadable = true;
      while (s.policyPending!(PLUGIN)) await new Promise((resolve) => setTimeout(resolve, 5));
      assert.equal(mcpReachDenial(RESERVED, 'read_a', { kind: 'plugin', id: PLUGIN }), null);
    } finally {
      errors.mock.restore();
    }
  });
});

describe('mcp_dependencies manifest block', () => {
  it('reads a valid block and needs permissions.mcp', () => {
    assert.deepEqual(readMcpDependencies([{ catalog_id: 'pleo', tools: ['a', 'b'] }], true), {
      dependencies: [{ catalog_id: 'pleo', tools: ['a', 'b'] }],
    });
    assert.ok('error' in readMcpDependencies([{ catalog_id: 'pleo', tools: ['a'] }], false));
  });

  it('rejects malformed blocks instead of completing them', () => {
    for (const raw of [
      'pleo',
      [{ catalog_id: 'Pleo!', tools: ['a'] }],
      [{ catalog_id: 'pleo', tools: [] }],
      [{ catalog_id: 'pleo', tools: ['a', 'a'] }],
      [{ catalog_id: 'pleo', tools: ['a'], extra: 1 }],
      [{ catalog_id: 'pleo', tools: ['a'] }, { catalog_id: 'pleo', tools: ['b'] }],
    ]) {
      assert.ok('error' in readMcpDependencies(raw, true), JSON.stringify(raw));
    }
    assert.deepEqual(readMcpDependencies(undefined, false), { dependencies: [] });
  });
});
