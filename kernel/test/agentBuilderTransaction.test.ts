import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it } from 'node:test';

import express from 'express';

import type { AuditEntryInput } from '../src/auth/adminAuditLog.js';
import { createAgentBuilderRouter, type AgentBuilderRouterOptions } from '../src/routes/agentBuilder.js';
import { inMemoryTransaction } from './_helpers/inMemoryTransaction.js';

/**
 * ADR 0482 — the Agent Builder and MCP Control Center routes run each
 * business step in one transaction: the rows, their audit row and the epoch
 * bumps commit together. These tests fail the audit write and check that the
 * answer is 500, nothing stored changed (the fake rollback puts the state
 * back), and nothing that follows the commit ran (registry reload, room
 * access). Where a step has a Vault write before it, the compensation puts
 * the Vault back.
 */

const AGENT_ID = '11111111-1111-4111-8111-111111111111';
const SERVER_ID = '22222222-2222-4222-8222-222222222222';
const GRANT_ID = '33333333-3333-4333-8333-333333333333';

interface State {
  helpers: Array<Record<string, unknown>>;
  bindings: Array<{ channelType: string; channelKey: string; agentId: string }>;
  servers: Array<Record<string, unknown>>;
  grants: Array<Record<string, unknown>>;
  epochs: string[];
  oauthClients: Array<{ issuer: string; clientId: string }>;
}

function serverRow(): Record<string, unknown> {
  return {
    id: SERVER_ID,
    name: 'odoo-mcp',
    transport: 'http',
    endpoint: 'https://odoo.example/mcp',
    status: 'enabled',
    lastDiscoveredAt: null,
    discoveredTools: [],
    signInMode: 'service',
    source: 'manual',
    mcpSourceId: null,
    license: null,
    author: null,
    sourceUrl: null,
    privacyBypass: false,
    kgIngest: false,
    configSchema: [{ key: 'api_key', label: 'API key', secret: true, required: false }],
    config: { region: 'eu' },
    headers: {},
    pluginOnly: false,
  };
}

interface Harness {
  url: string;
  state: State;
  audits: AuditEntryInput[];
  reloads: number;
  roomCalls: string[];
  vault: Map<string, string>;
  failAudit: { value: boolean };
}

let server: Server | undefined;
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

async function start(over: Partial<AgentBuilderRouterOptions> = {}): Promise<Harness> {
  let state: State = {
    helpers: [],
    bindings: [],
    servers: [serverRow()],
    grants: [
      {
        id: GRANT_ID, agentId: AGENT_ID, helperId: null, toolKind: 'mcp', toolRef: 'read_ticket',
        mcpServerId: SERVER_ID, config: {}, createdAt: new Date(0), grantEpoch: null,
      },
    ],
    epochs: [],
    oauthClients: [],
  };
  const h: Harness = {
    url: '',
    get state() {
      return state;
    },
    audits: [],
    reloads: 0,
    roomCalls: [],
    vault: new Map([[`${SERVER_ID}:api_key`, 'old-secret']]),
    failAudit: { value: true },
  } as Harness;
  const agent = { id: AGENT_ID, slug: 'sales', name: 'Sales', status: 'enabled' };
  const config = {
    getAgentBySlug: async (slug: string) => (slug === 'sales' ? agent : undefined),
    listAgents: async () => [agent],
    listAgentPlugins: async () => [],
    listAllAgentPlugins: async () => [],
    createChannelBinding: async (agentId: string, input: { channelType: string; channelKey: string }) => {
      state.bindings.push({ ...input, agentId });
      return { ...input, agentId };
    },
  };
  const graph = {
    listAllHelpers: async () => state.helpers,
    createHelper: async (input: Record<string, unknown>) => {
      const row = { id: 'h-1', ...input, parentAgentId: AGENT_ID };
      state.helpers.push(row);
      return row;
    },
    listMcpServers: async () => state.servers,
    listMcpToolVerdicts: async () => [],
    listMcpToolVerdictAcknowledgements: async () => [],
    listAllToolGrants: async () => state.grants,
    setMcpServerStatus: async (id: string, status: string) => {
      state.servers = state.servers.map((s) => (s['id'] === id ? { ...s, status } : s));
    },
    setMcpServerConfig: async (id: string, cfg: Record<string, unknown>) => {
      state.servers = state.servers.map((s) => (s['id'] === id ? { ...s, config: cfg } : s));
    },
    setMcpServerConfigSchema: async () => undefined,
    deleteToolGrant: async (id: string) => {
      state.grants = state.grants.filter((g) => g['id'] !== id);
    },
    bumpMcpGrantEpoch: async (id: string) => {
      state.epochs.push(`grant:${id}`);
      return 0;
    },
    bumpSkillBindingEpoch: async (id: string) => {
      state.epochs.push(`skill:${id}`);
      return 0;
    },
    getMcpOAuthClient: async (issuer: string) => state.oauthClients.find((c) => c.issuer === issuer),
    listMcpToolVerdictsForServer: async () => [],
  };
  const app = express();
  app.use(express.json());
  app.use(
    '/api/v1/admin',
    createAgentBuilderRouter({
      getConfigStore: () => config as never,
      getGraphStore: () => graph as never,
      getRegistry: () =>
        ({
          get: () => undefined,
          reload: async () => {
            h.reloads += 1;
            return {};
          },
        }) as never,
      recordAudit: async (entry) => {
        if (h.failAudit.value) throw new Error('audit down');
        h.audits.push(entry);
      },
      transaction: inMemoryTransaction(() => {
        const saved = structuredClone(state);
        return () => {
          state = saved;
        };
      }),
      roomAccess: () => ({
        onBound: async (place) => {
          h.roomCalls.push(`bound ${place.chatId}`);
          return { status: 'granted', covered: 1, notCovered: 0 };
        },
        onUnbound: async (_type, chatId) => {
          h.roomCalls.push(`unbound ${chatId}`);
        },
      }),
      mcpConfig: {
        getSecret: async (id, key) => h.vault.get(`${id}:${key}`),
        setSecret: async (id, key, value) => {
          h.vault.set(`${id}:${key}`, value);
        },
        deleteSecret: async (id, key) => {
          h.vault.delete(`${id}:${key}`);
        },
        secretsSet: async () => ({}),
        secretValuesFor: async () => [],
        getConfigHeaders: async () => ({}),
        getConfigEnv: async () => ({}),
      },
      ...over,
    }),
  );
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server!.once('listening', resolve));
  h.url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/v1/admin`;
  return h;
}

const send = (url: string, method: string, body?: unknown) =>
  fetch(url, {
    method,
    ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });

describe('ADR 0482 · Agent Builder steps', () => {
  it('a helper whose audit row fails is not created and nothing is reloaded', async () => {
    const h = await start();
    const res = await send(`${h.url}/agents/sales/helpers`, 'POST', { name: 'research' });
    assert.equal(res.status, 500);
    assert.deepEqual(h.state.helpers, []);
    assert.equal(h.reloads, 0);
  });

  it('a channel line whose audit row fails binds nothing and gives no room access', async () => {
    const h = await start();
    const res = await send(`${h.url}/agents/sales/graph/edges`, 'POST', {
      kind: 'channel_bind',
      source: 'channel:teams:chat-1',
      target: 'agent:sales',
    });
    assert.equal(res.status, 500);
    assert.deepEqual(h.state.bindings, []);
    assert.deepEqual(h.roomCalls, []);
    assert.equal(h.reloads, 0);
  });

  it('a committed channel line gives room access and reloads after the commit', async () => {
    const h = await start();
    h.failAudit.value = false;
    const res = await send(`${h.url}/agents/sales/graph/edges`, 'POST', {
      kind: 'channel_bind',
      source: 'channel:teams:chat-1',
      target: 'agent:sales',
    });
    assert.equal(res.status, 200);
    assert.equal(h.state.bindings.length, 1);
    assert.deepEqual(h.roomCalls, ['bound chat-1']);
    assert.equal(h.reloads, 1);
    assert.deepEqual(h.audits.map((a) => a.action), ['channel.binding_change']);
  });
});

describe('ADR 0482 · reads inside an Agent Builder step', () => {
  it('removing a tool line reads the grant on the step, not on a second connection', async () => {
    const readOn: unknown[] = [];
    const grant = {
      id: GRANT_ID, agentId: AGENT_ID, helperId: null, toolKind: 'mcp', toolRef: 'read_ticket',
      mcpServerId: SERVER_ID, config: {}, createdAt: new Date(0), grantEpoch: null,
    };
    const h = await start({
      getGraphStore: () =>
        ({
          listAllToolGrants: async (tx: unknown) => {
            readOn.push(tx);
            return [grant];
          },
          deleteToolGrant: async () => undefined,
        }) as never,
    });
    h.failAudit.value = false;
    const res = await send(`${h.url}/agents/sales/graph/edges/tool_grant:${GRANT_ID}?kind=tool_grant`, 'DELETE');
    assert.equal(res.status, 204);
    assert.equal(readOn.length, 1);
    assert.notEqual(readOn[0], undefined, 'the read got the step\'s transaction');
    assert.deepEqual(h.audits.map((a) => a.action), ['mcp_server.agent_grant_change']);
  });
});

describe('ADR 0482 · MCP Control Center steps', () => {
  it('PATCH /mcp-servers/:id: a failed audit row keeps the status and bumps no epoch', async () => {
    const h = await start();
    const res = await send(`${h.url}/mcp-servers/${SERVER_ID}`, 'PATCH', { status: 'disabled' });
    assert.equal(res.status, 500);
    assert.equal(h.state.servers[0]?.['status'], 'enabled');
    assert.deepEqual(h.state.epochs, []);
    assert.equal(h.reloads, 0);
  });

  it('PATCH /mcp-servers/:id: a committed change bumps both epochs in the step and reloads after it', async () => {
    const h = await start();
    h.failAudit.value = false;
    const res = await send(`${h.url}/mcp-servers/${SERVER_ID}`, 'PATCH', { status: 'disabled' });
    assert.equal(res.status, 200);
    assert.equal(h.state.servers[0]?.['status'], 'disabled');
    assert.deepEqual(h.state.epochs, [`grant:${SERVER_ID}`, `skill:${SERVER_ID}`]);
    assert.equal(h.reloads, 1);
  });

  it('DELETE /mcp-grants/:id: a failed audit row keeps the grant', async () => {
    const h = await start();
    const res = await send(`${h.url}/mcp-grants/${GRANT_ID}`, 'DELETE');
    assert.equal(res.status, 500);
    assert.equal(h.state.grants.length, 1);
    assert.deepEqual(h.state.epochs, []);
    assert.equal(h.reloads, 0);
  });

  it('PUT config: a failed step puts the Vault secret back and keeps the config', async () => {
    const h = await start();
    const res = await send(`${h.url}/mcp-servers/${SERVER_ID}/config`, 'PUT', {
      config: { region: 'us' },
      secrets: { api_key: 'new-secret', other_key: 'fresh' },
    });
    assert.equal(res.status, 500);
    assert.deepEqual(h.state.servers[0]?.['config'], { region: 'eu' });
    assert.equal(h.vault.get(`${SERVER_ID}:api_key`), 'old-secret', 'the overwritten secret is restored');
    assert.equal(h.vault.has(`${SERVER_ID}:other_key`), false, 'a new secret is removed again');
    assert.equal(h.reloads, 0);
  });

  it('PUT config: the Vault delete after one save does not remove the secret a later save stored', async () => {
    let deleteReached: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => {
      deleteReached = resolve;
    });
    let finishDelete: () => void = () => undefined;
    const deleteMayFinish = new Promise<void>((resolve) => {
      finishDelete = resolve;
    });
    const vault = new Map<string, string>([[`${SERVER_ID}:api_key`, 'old-secret']]);
    const h = await start({
      mcpConfig: {
        getSecret: async (id, key) => vault.get(`${id}:${key}`),
        setSecret: async (id, key, value) => {
          vault.set(`${id}:${key}`, value);
        },
        deleteSecret: async (id, key) => {
          deleteReached();
          await deleteMayFinish;
          vault.delete(`${id}:${key}`);
        },
        secretsSet: async () => ({}),
        secretValuesFor: async () => [],
        getConfigHeaders: async () => ({}),
        getConfigEnv: async () => ({}),
      },
    });
    h.failAudit.value = false;
    const dropsTheField = send(`${h.url}/mcp-servers/${SERVER_ID}/config`, 'PUT', { schema: [] });
    await reached;
    const storesItAgain = send(`${h.url}/mcp-servers/${SERVER_ID}/config`, 'PUT', { secrets: { api_key: 'again' } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    finishDelete();
    assert.equal((await dropsTheField).status, 200);
    assert.equal((await storesItAgain).status, 200);
    assert.equal(vault.get(`${SERVER_ID}:api_key`), 'again');
  });

  it('PUT /mcp-oauth-clients: a client row that cannot be written runs the Vault compensation', async () => {
    let restored = 0;
    const h = await start({
      mcpOAuth: {
        stageManualClientSecret: async () => ({
          secretRef: 'ref',
          restore: async () => {
            restored += 1;
          },
        }),
        setManualClient: async () => {
          throw new Error('client row refused');
        },
      } as never,
    });
    h.failAudit.value = false;
    const res = await send(`${h.url}/mcp-oauth-clients`, 'PUT', {
      issuer: 'https://login.example.com',
      clientId: 'client-1',
      clientSecret: 's3cret',
    });
    assert.equal(res.status, 500);
    assert.equal(restored, 1);
  });

  it('PUT /mcp-oauth-clients: a failed save does not put the old secret back over a later save of the issuer', async () => {
    const secret: { value: string | undefined } = { value: 'old' };
    let rowReached: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => {
      rowReached = resolve;
    });
    let refuseRow: () => void = () => undefined;
    const firstRow = new Promise<void>((_resolve, reject) => {
      refuseRow = () => reject(new Error('client row refused'));
    });
    let rows = 0;
    const h = await start({
      mcpOAuth: {
        stageManualClientSecret: async (_issuer: string, next: string) => {
          const previous = secret.value;
          secret.value = next;
          return {
            secretRef: 'ref',
            restore: async () => {
              secret.value = previous;
            },
          };
        },
        setManualClient: async () => {
          rows += 1;
          if (rows > 1) return;
          rowReached();
          await firstRow;
        },
      } as never,
    });
    h.failAudit.value = false;
    const put = (clientSecret: string) =>
      send(`${h.url}/mcp-oauth-clients`, 'PUT', { issuer: 'https://login.example.com', clientId: 'client-1', clientSecret });
    const refused = put('refused');
    await reached;
    const accepted = put('accepted');
    await new Promise((resolve) => setTimeout(resolve, 20));
    refuseRow();
    assert.equal((await refused).status, 500);
    assert.equal((await accepted).status, 200);
    assert.equal(secret.value, 'accepted');
  });

  it('PUT /mcp-oauth-clients: a failed step runs the Vault compensation', async () => {
    let restored = 0;
    const h = await start({
      mcpOAuth: {
        stageManualClientSecret: async () => ({
          secretRef: 'ref',
          restore: async () => {
            restored += 1;
          },
        }),
        setManualClient: async () => undefined,
      } as never,
    });
    const res = await send(`${h.url}/mcp-oauth-clients`, 'PUT', {
      issuer: 'https://login.example.com',
      clientId: 'client-1',
      clientSecret: 's3cret',
    });
    assert.equal(res.status, 500);
    assert.equal(restored, 1);
  });
});
