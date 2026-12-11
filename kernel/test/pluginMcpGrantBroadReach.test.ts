/**
 * #2054 — spec 2042 §5.7: a plugin MCP grant (`PUT /plugin-mcp-grants`) makes
 * the server reachable for every agent that holds the plugin. When that gives
 * one of them every connected system, the grant needs `confirmBroadReach` and
 * is audited per agent; an agent without the plugin is never asked about.
 */

import { strict as assert } from 'node:assert';
import { afterEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

import express from 'express';

import type { AgentGraphStore, ConfigStore, AgentRuntimeRegistry } from '@idaria/orchestrator';

import type { AuditEntryInput } from '../src/auth/adminAuditLog.js';
import type { InstalledRegistry } from '../src/plugins/installedRegistry.js';
import type { PluginCatalog } from '../src/plugins/manifestLoader.js';
import { createAgentBuilderRouter } from '../src/routes/agentBuilder.js';
import { listenLoopback } from './_helpers/listenLoopback.js';
import { signIn } from './_helpers/requestIdentity.js';

const ODOO = '@acme/integration-odoo';
const JIRA = '00000000-0000-4000-8000-0000000000a1';

interface Harness {
  base: string;
  audits: AuditEntryInput[];
  writes: string[];
  close(): Promise<void>;
}

interface ServerOpts {
  /** ADR-0418 — the server is reserved for plugins. */
  pluginOnly?: boolean;
  /** ADR-0418 — the plugin's grant on the server already names tools. */
  existingTools?: string[];
}

async function harness(
  holders: string[],
  instanceDefault?: string,
  leadForEveryone = false,
  serverOpts: ServerOpts = {},
): Promise<Harness> {
  const audits: AuditEntryInput[] = [];
  const writes: string[] = [];
  const agents = [
    { id: 'a-sales', slug: 'sales', name: 'Sales', status: 'enabled' },
    { id: 'a-hr', slug: 'hr', name: 'HR', status: 'enabled' },
    { id: 'a-lead', slug: 'management', name: 'Management', status: 'enabled', availableToEveryone: leadForEveryone },
  ];
  const rows = holders.map((agentId) => ({ agentId, pluginId: ODOO, config: {}, enabled: true }));
  const config = {
    listAgents: () => Promise.resolve(agents),
    listAllAgentPlugins: () => Promise.resolve(rows),
    getAgentById: (id: string) => Promise.resolve(agents.find((a) => a.id === id)),
  } as unknown as ConfigStore;
  const graph = {
    listMcpServers: () =>
      Promise.resolve([
        { id: JIRA, name: 'jira', status: 'enabled', discoveredTools: [], pluginOnly: serverOpts.pluginOnly === true },
      ]),
    listToolGrantsForAgent: () => Promise.resolve([]),
    listPluginMcpGrantsForPlugins: () => Promise.resolve([]),
    listGrantedServerIdsForPlugin: () => Promise.resolve([]),
    getPluginMcpGrant: () =>
      Promise.resolve(
        serverOpts.existingTools
          ? { pluginId: ODOO, mcpServerId: JIRA, grantedBy: 'op', grantedAt: new Date(0), tools: serverOpts.existingTools }
          : null,
      ),
    upsertPluginMcpGrant: (pluginId: string, serverId: string) => {
      writes.push(`${pluginId}->${serverId}`);
      return Promise.resolve();
    },
  } as unknown as AgentGraphStore;
  const catalog = {
    get: (id: string) =>
      id === ODOO
        ? { plugin: { id: ODOO, name: 'Odoo', kind: 'integration' }, manifest: { capabilities: [{ side_effects: 'read' }] } }
        : undefined,
    list: () => [{ plugin: { id: ODOO, name: 'Odoo', kind: 'integration' }, manifest: {} }],
  } as unknown as PluginCatalog;
  const installed = { list: () => [{ id: ODOO, status: 'active' }] } as unknown as InstalledRegistry;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    signIn(req, { sub: 'user-1' });
    next();
  });
  app.use(
    '/builder',
    createAgentBuilderRouter({
      getConfigStore: () => config,
      getGraphStore: () => graph,
      getRegistry: () =>
        ({ reload: () => Promise.resolve(), instanceDefaultSlug: () => instanceDefault }) as unknown as AgentRuntimeRegistry,
      listMcpPluginCandidates: () => [{ id: ODOO, name: 'Odoo', mcp: true, serversHint: [] }],
      getReachPluginSources: () => ({ catalog, installed }),
      // ADR-0384 — sales is a member of management.
      agentTeams: {
        membersOf: () => Promise.resolve([]),
        leadsOf: (agentId: string) =>
          Promise.resolve(agentId === 'a-sales' ? [{ leadAgentId: 'a-lead', memberAgentId: 'a-sales' }] : []),
      } as never,
      recordAudit: (entry) => {
        audits.push(entry);
        return Promise.resolve();
      },
    }),
  );
  const server: Server = await listenLoopback(app);
  return {
    base: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/builder`,
    audits,
    writes,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function put(h: Harness, body: Record<string, unknown>) {
  const res = await fetch(`${h.base}/plugin-mcp-grants`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

describe('#2054 — a plugin MCP grant is checked for every agent holding the plugin', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    await h?.close();
    h = undefined;
  });

  it('409 when it makes a holder reach every connected system; confirmed: written and audited', async () => {
    h = await harness(['a-sales']);
    const refused = await put(h, { pluginId: ODOO, mcpServerId: JIRA });
    assert.equal(refused.status, 409);
    assert.equal(refused.json['error'], 'broad_reach_confirmation_required');
    assert.deepEqual(refused.json['slugs'], ['sales']);
    // Every check of every agent the one confirmation would cover.
    assert.deepEqual(
      (refused.json['changes'] as { change: string; slug: string }[]).map((c) => [c.change, c.slug]),
      [['grant', 'sales']],
    );
    assert.deepEqual(h.writes, [], 'nothing written');

    // ADR-0388 — the token is over the checks of every holder; another one holds the grant again.
    const stale = await put(h, { pluginId: ODOO, mcpServerId: JIRA, confirmBroadReach: true, confirmToken: 'brc3:other' });
    assert.equal(stale.status, 409);
    assert.equal(stale.json['staleConfirmation'], true);
    assert.equal(stale.json['confirmToken'], refused.json['confirmToken']);
    assert.deepEqual(stale.json['slugs'], ['sales']);
    assert.deepEqual(h.writes, [], 'nothing written');

    const ok = await put(h, {
      pluginId: ODOO,
      mcpServerId: JIRA,
      confirmBroadReach: true,
      confirmToken: refused.json['confirmToken'],
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(h.writes, [`${ODOO}->${JIRA}`]);
    assert.deepEqual(h.audits.map((a) => [a.action, a.target]), [
      ['mcp_server.plugin_grant_change', `mcp-server:${JIRA}`],
      ['agent.broad_reach_grant', 'agent:a-sales'],
    ]);
  });

  it('no agent holds the plugin: nothing to confirm', async () => {
    h = await harness([]);
    const ok = await put(h, { pluginId: ODOO, mcpServerId: JIRA });
    assert.equal(ok.status, 200);
    assert.deepEqual(h.audits.map((row) => row.action), ['mcp_server.plugin_grant_change']);
  });

  it('#2459 2h / ADR-0401 — the instance default holding the plugin is asked about like any holder', async () => {
    h = await harness(['a-sales'], 'sales');
    const refused = await put(h, { pluginId: ODOO, mcpServerId: JIRA });
    assert.equal(refused.status, 409);
    assert.deepEqual(refused.json['slugs'], ['sales']);
    assert.equal(refused.json['error'], 'broad_reach_confirmation_required', 'a confirmation, not a base-only refusal');
  });

  it('#2459 2g — a confirmToken that is no string or too long answers 400, nothing written', async () => {
    h = await harness(['a-sales']);
    for (const confirmToken of [42, 'x'.repeat(201)]) {
      const bad = await put(h, { pluginId: ODOO, mcpServerId: JIRA, confirmBroadReach: true, confirmToken });
      assert.equal(bad.status, 400);
      assert.equal(bad.json['error'], 'invalid_confirm_token');
    }
    assert.deepEqual(h.writes, []);
  });

  it('#2459 N6b — a member of a lead everyone may use: member_grant through the agent builder route', async () => {
    h = await harness(['a-sales'], undefined, true);
    const refused = await put(h, { pluginId: ODOO, mcpServerId: JIRA });
    assert.equal(refused.status, 409);
    const changes = refused.json['changes'] as { change: string; slug: string; leads?: string[]; exposed?: { grants: string[] }[] }[];
    const memberGrant = changes.find((c) => c.change === 'member_grant');
    assert.ok(memberGrant, 'the team check is named next to the broad one');
    assert.equal(memberGrant.slug, 'sales');
    assert.deepEqual(memberGrant.leads, ['management']);
    assert.deepEqual(memberGrant.exposed?.[0]?.grants, [`plugin-mcp:${ODOO}/${JIRA}`]);
    assert.deepEqual(h.writes, []);
    const ok = await put(h, { pluginId: ODOO, mcpServerId: JIRA, confirmBroadReach: true, confirmToken: refused.json['confirmToken'] });
    assert.equal(ok.status, 200);
    assert.deepEqual(h.writes, [`${ODOO}->${JIRA}`]);
    assert.ok(h.audits.some((a) => a.action === 'agent.broad_reach_grant'));
  });

  it('#2459 N6b — the lead not available to everyone: no team check', async () => {
    h = await harness(['a-sales'], undefined, false);
    const refused = await put(h, { pluginId: ODOO, mcpServerId: JIRA });
    assert.deepEqual((refused.json['changes'] as { change: string }[]).map((c) => c.change), ['grant']);
  });
});

describe('ADR-0418 — the server-wide plugin grant route', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    await h?.close();
    h = undefined;
  });

  it('refuses a server reserved for plugins: its tools are granted by name elsewhere', async () => {
    h = await harness([], undefined, false, { pluginOnly: true });
    const r = await put(h, { pluginId: ODOO, mcpServerId: JIRA });
    assert.equal(r.status, 409);
    assert.equal(r.json['error'], 'mcp_server_plugin_only');
    assert.equal(r.json['code'], 'use_plugin_grants');
    assert.deepEqual(h.writes, []);
  });

  it('never widens a grant that names tools to the whole server', async () => {
    h = await harness([], undefined, false, { existingTools: ['read_a'] });
    const r = await put(h, { pluginId: ODOO, mcpServerId: JIRA });
    assert.equal(r.status, 409);
    assert.equal(r.json['error'], 'plugin_grant_has_tool_list');
    assert.deepEqual(h.writes, []);
  });
});
