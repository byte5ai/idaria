import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it } from 'node:test';

import express from 'express';

import type { AuditEntryInput } from '../src/auth/adminAuditLog.js';
import { createKeyedMutex } from '../src/platform/keyedMutex.js';
import { CommitOutcomeUnknownError } from '../src/platform/transaction.js';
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
    removeChannelBinding: async (channelType: string, channelKey: string, _tx?: unknown, only?: { ofAgent: string }) => {
      const removed = state.bindings.find(
        (b) => b.channelType === channelType && b.channelKey === channelKey && (!only || b.agentId === only.ofAgent),
      );
      state.bindings = state.bindings.filter((b) => b !== removed);
      return removed;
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
    lockMcpServer: async (id: string) => state.servers.some((s) => s['id'] === id),
    deleteMcpServer: async (id: string) => {
      state.servers = state.servers.filter((s) => s['id'] !== id);
    },
    listMcpToolVerdicts: async () => [],
    listMcpToolVerdictAcknowledgements: async () => [],
    listAllToolGrants: async () => state.grants,
    setMcpServerStatus: async (id: string, status: string) => {
      state.servers = state.servers.map((s) => (s['id'] === id ? { ...s, status } : s));
    },
    setMcpServerConfig: async (id: string, cfg: Record<string, unknown>) => {
      state.servers = state.servers.map((s) => (s['id'] === id ? { ...s, config: cfg } : s));
    },
    setMcpServerConfigSchema: async (id: string, configSchema: unknown) => {
      state.servers = state.servers.map((s) => (s['id'] === id ? { ...s, configSchema } : s));
    },
    setMcpServerHeaders: async (id: string, headers: Record<string, string>) => {
      state.servers = state.servers.map((s) => (s['id'] === id ? { ...s, headers } : s));
    },
    createMcpServer: async (input: Record<string, unknown>) => {
      if (state.servers.some((s) => s['name'] === input['name'])) {
        throw Object.assign(new Error('duplicate key'), { code: '23505', constraint: 'mcp_servers_name_key' });
      }
      const row = { ...serverRow(), configSchema: [], config: {}, ...input };
      state.servers.push(row);
      return row;
    },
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

describe('ADR 0482 · removing a channel line ends its room access in the same step', () => {
  const EDGE = 'channel_bind:teams:chat-1';
  const unbindingRoomAccess = (calls: string[], fail = false): AgentBuilderRouterOptions['roomAccess'] => () => ({
    onBound: async () => ({ status: 'granted', covered: 0, notCovered: 0 }),
    onUnbound: async (_type, chatId, agentId, _actor, tx) => {
      if (fail) throw new Error('room access audit down');
      calls.push(`unbound ${chatId} ${agentId} ${tx === undefined ? 'outside the step' : 'in the step'}`);
      return async () => {
        calls.push('room index reload');
      };
    },
  });

  it('the access ends for the agent the removed row named, and its index reloads before the registry', async () => {
    const calls: string[] = [];
    const h = await start({ roomAccess: unbindingRoomAccess(calls) });
    h.failAudit.value = false;
    h.state.bindings.push({ channelType: 'teams', channelKey: 'chat-1', agentId: AGENT_ID });
    const res = await send(`${h.url}/agents/sales/graph/edges/${encodeURIComponent(EDGE)}?kind=channel_bind`, 'DELETE');
    assert.equal(res.status, 204);
    assert.deepEqual(h.state.bindings, []);
    assert.deepEqual(calls, [`unbound chat-1 ${AGENT_ID} in the step`, 'room index reload']);
    assert.deepEqual(h.audits.map((a) => a.before), [{ agentId: AGENT_ID }]);
    assert.equal(h.reloads, 1);
  });

  it('a line whose room is bound to another agent by now removes nothing there', async () => {
    const calls: string[] = [];
    const h = await start({ roomAccess: unbindingRoomAccess(calls) });
    h.failAudit.value = false;
    // The line is still drawn on this agent's canvas; the key names another agent.
    const moved = { channelType: 'teams', channelKey: 'chat-1', agentId: 'other-agent' };
    h.state.bindings.push(moved);
    const res = await send(`${h.url}/agents/sales/graph/edges/${encodeURIComponent(EDGE)}?kind=channel_bind`, 'DELETE');
    assert.equal(res.status, 204);
    assert.deepEqual(h.state.bindings, [moved], 'the other agent keeps its binding');
    assert.deepEqual(calls, [], 'and its room access');
    assert.deepEqual(h.audits, []);
  });

  it('a room access that cannot be ended keeps the binding and reloads nothing', async () => {
    const h = await start({ roomAccess: unbindingRoomAccess([], true) });
    h.failAudit.value = false;
    h.state.bindings.push({ channelType: 'teams', channelKey: 'chat-1', agentId: AGENT_ID });
    const res = await send(`${h.url}/agents/sales/graph/edges/${encodeURIComponent(EDGE)}?kind=channel_bind`, 'DELETE');
    assert.equal(res.status, 500);
    assert.equal(h.state.bindings.length, 1);
    assert.equal(h.reloads, 0);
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

  it('PUT config: the Vault delete of one save does not remove the secret a later save stored', async () => {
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

  it('PUT config: a Vault that refuses to delete the secret of a dropped field answers 500 and nothing changed', async () => {
    let refuse = true;
    const vault = new Map<string, string>([[`${SERVER_ID}:api_key`, 'old-secret']]);
    const refused = await start({
      mcpConfig: {
        getSecret: async (id, key) => vault.get(`${id}:${key}`),
        setSecret: async (id, key, value) => {
          vault.set(`${id}:${key}`, value);
        },
        deleteSecret: async (id, key) => {
          if (refuse && key === 'api_key') throw new Error('vault refuses');
          vault.delete(`${id}:${key}`);
        },
        secretsSet: async () => ({}),
        secretValuesFor: async () => [],
        getConfigHeaders: async () => ({}),
        getConfigEnv: async () => ({}),
      },
    });
    refused.failAudit.value = false;
    const body = { schema: [], config: { region: 'us' }, secrets: { other_key: 'fresh' } };
    const res = await send(`${refused.url}/mcp-servers/${SERVER_ID}/config`, 'PUT', body);
    assert.equal(res.status, 500);
    assert.deepEqual(refused.state.servers[0]?.['config'], { region: 'eu' }, 'the step did not run');
    assert.deepEqual(refused.audits, []);
    assert.equal(vault.get(`${SERVER_ID}:api_key`), 'old-secret', 'the secret is still there for the retry');
    assert.equal(vault.has(`${SERVER_ID}:other_key`), false, 'the secret written before the refusal is removed again');
    assert.equal(refused.reloads, 0);

    // The same save again, with the Vault back: the stored schema still names the field.
    refuse = false;
    const retry = await send(`${refused.url}/mcp-servers/${SERVER_ID}/config`, 'PUT', body);
    assert.equal(retry.status, 200);
    assert.equal(vault.has(`${SERVER_ID}:api_key`), false);
    assert.equal(vault.get(`${SERVER_ID}:other_key`), 'fresh');
  });

  it('PUT config: a failed step puts the secret of a dropped field back', async () => {
    const h = await start();
    const res = await send(`${h.url}/mcp-servers/${SERVER_ID}/config`, 'PUT', { schema: [] });
    assert.equal(res.status, 500);
    assert.equal(h.vault.get(`${SERVER_ID}:api_key`), 'old-secret');
  });

  it('PUT config: a save that waited for another drops the secret of the field that one added', async () => {
    let writeReached: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => {
      writeReached = resolve;
    });
    let finishWrite: () => void = () => undefined;
    const writeMayFinish = new Promise<void>((resolve) => {
      finishWrite = resolve;
    });
    const vault = new Map<string, string>();
    const h = await start({
      mcpConfig: {
        getSecret: async (id, key) => vault.get(`${id}:${key}`),
        setSecret: async (id, key, value) => {
          writeReached();
          await writeMayFinish;
          vault.set(`${id}:${key}`, value);
        },
        deleteSecret: async (id, key) => {
          vault.delete(`${id}:${key}`);
        },
        secretsSet: async () => ({}),
        secretValuesFor: async () => [],
        getConfigHeaders: async () => ({}),
        getConfigEnv: async () => ({}),
      },
    });
    h.failAudit.value = false;
    Object.assign(h.state.servers[0]!, { transport: 'stdio', endpoint: 'npx -y some-mcp', configSchema: [] });
    const field = { key: 'API_KEY', label: 'API key', secret: true, required: false };
    const addsTheField = send(`${h.url}/mcp-servers/${SERVER_ID}/config`, 'PUT', {
      schema: [field],
      secrets: { API_KEY: 's3cret' },
    });
    await reached;
    // Arrives while the stored schema is still empty.
    const emptiesTheSchema = send(`${h.url}/mcp-servers/${SERVER_ID}/config`, 'PUT', { schema: [] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    finishWrite();
    assert.equal((await addsTheField).status, 200);
    assert.equal((await emptiesTheSchema).status, 200);
    assert.deepEqual(h.state.servers[0]?.['configSchema'], []);
    assert.equal(vault.size, 0, 'no secret is left for a field the schema does not name');
  });

  it('PUT headers: a save that waited for another drops the secret of the header that one added', async () => {
    let writeReached: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => {
      writeReached = resolve;
    });
    let finishWrite: () => void = () => undefined;
    const writeMayFinish = new Promise<void>((resolve) => {
      finishWrite = resolve;
    });
    const vault = new Map<string, string>();
    const h = await start({
      mcpConfig: {
        getSecret: async (id, key) => vault.get(`${id}:${key}`),
        setSecret: async (id, key, value) => {
          writeReached();
          await writeMayFinish;
          vault.set(`${id}:${key}`, value);
        },
        deleteSecret: async (id, key) => {
          vault.delete(`${id}:${key}`);
        },
        secretsSet: async () => ({}),
        secretValuesFor: async () => [],
        getConfigHeaders: async () => ({}),
        getConfigEnv: async () => ({}),
      },
    });
    h.failAudit.value = false;
    Object.assign(h.state.servers[0]!, { configSchema: [] });
    const addsTheHeader = send(`${h.url}/mcp-servers/${SERVER_ID}/headers`, 'PUT', {
      headers: [{ name: 'X-Api-Key', value: 's3cret', secret: true }],
    });
    await reached;
    const clearsTheHeaders = send(`${h.url}/mcp-servers/${SERVER_ID}/headers`, 'PUT', { headers: [] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    finishWrite();
    assert.equal((await addsTheHeader).status, 200);
    assert.equal((await clearsTheHeaders).status, 200);
    assert.deepEqual(h.state.servers[0]?.['headers'], {});
    assert.equal(vault.size, 0, 'no secret is left for a header that is gone');
    assert.deepEqual(h.audits.at(-1)?.before, { headers: ['X-Api-Key'] }, 'the audit row names the headers the save replaced');
  });

  describe('POST /mcp-servers with headers', () => {
    const BODY = {
      name: 'crm-mcp',
      transport: 'http',
      endpoint: 'https://crm.example/mcp',
      headers: [
        { name: 'X-Api-Key', value: 's3cret', secret: true },
        { name: 'X-Tenant', value: 'acme' },
      ],
    };

    it('a failed step stores no server and no secret, and the same request then creates it whole', async () => {
      const h = await start();
      const before = h.vault.size;
      const refused = await send(`${h.url}/mcp-servers`, 'POST', BODY);
      assert.equal(refused.status, 500);
      assert.equal(h.state.servers.length, 1, 'no server row');
      assert.equal(h.vault.size, before, 'the header secret is removed again');

      h.failAudit.value = false;
      const retry = await send(`${h.url}/mcp-servers`, 'POST', BODY);
      assert.equal(retry.status, 200);
      const created = h.state.servers.find((s) => s['name'] === 'crm-mcp');
      assert.deepEqual(created?.['headers'], { 'X-Api-Key': '{header_x_api_key}', 'X-Tenant': 'acme' });
      assert.deepEqual(
        (created?.['configSchema'] as Array<{ key: string; secret: boolean }>).map((f) => [f.key, f.secret]),
        [['header_x_api_key', true]],
      );
      assert.equal(h.vault.get(`${String(created?.['id'])}:header_x_api_key`), 's3cret', 'the secret sits under the id the row got');
      assert.deepEqual(h.audits.map((a) => a.action), ['mcp_server.create']);
    });

    it('a secret header without a value is refused before anything is stored', async () => {
      const h = await start();
      h.failAudit.value = false;
      const res = await send(`${h.url}/mcp-servers`, 'POST', {
        ...BODY,
        headers: [{ name: 'X-Api-Key', secret: true }],
      });
      assert.equal(res.status, 400);
      assert.equal(((await res.json()) as { code: string }).code, 'header_secret_required');
      assert.equal(h.state.servers.length, 1);
    });
  });

  describe('POST /mcp-sources with a token', () => {
    const SOURCE = { name: 'private', url: 'http://10.0.0.5/', authKind: 'bearer', token: 't0ken' };

    function sources(tokenStore: { refuse: boolean }) {
      const rows: Array<Record<string, unknown>> = [];
      const tokens = new Map<string, string>();
      const options: Partial<AgentBuilderRouterOptions> = {
        getGraphStore: () =>
          ({
            createMcpSource: async (input: Record<string, unknown>) => {
              if (rows.some((row) => row['name'] === input['name'])) {
                throw Object.assign(new Error('duplicate key'), { code: '23505' });
              }
              const row = { id: 'generated-by-the-database', ...input };
              rows.push(row);
              return row;
            },
          }) as never,
        mcpSourceSecrets: {
          getToken: async (id) => tokens.get(id),
          setToken: async (id, value) => {
            if (tokenStore.refuse) throw new Error('vault down');
            tokens.set(id, value);
          },
          deleteToken: async (id) => {
            tokens.delete(id);
          },
        },
      };
      return { rows, tokens, options };
    }

    it('a Vault that refuses the token answers 500 with no source stored, and the retry creates it', async () => {
      const tokenStore = { refuse: true };
      const { rows, tokens, options } = sources(tokenStore);
      const h = await start(options);
      h.failAudit.value = false;
      const refused = await send(`${h.url}/mcp-sources`, 'POST', SOURCE);
      assert.equal(refused.status, 500);
      assert.deepEqual(rows, []);
      assert.deepEqual(h.audits, []);

      tokenStore.refuse = false;
      const retry = await send(`${h.url}/mcp-sources`, 'POST', SOURCE);
      assert.equal(retry.status, 200);
      const created = (await retry.json()) as { id: string; hasToken: boolean };
      assert.equal(created.hasToken, true);
      assert.equal(rows.length, 1);
      assert.equal(tokens.get(created.id), 't0ken', 'the token sits under the id the row got');
    });

    it('a commit whose outcome is unknown keeps the token', async () => {
      const { tokens, options } = sources({ refuse: false });
      const h = await start({
        ...options,
        transaction: async () => {
          throw new CommitOutcomeUnknownError(new Error('connection lost'));
        },
      });
      assert.equal((await send(`${h.url}/mcp-sources`, 'POST', SOURCE)).status, 500);
      assert.deepEqual([...tokens.values()], ['t0ken']);
    });

    it('a failed step removes the token again', async () => {
      const { tokens, options } = sources({ refuse: false });
      const h = await start(options);
      const res = await send(`${h.url}/mcp-sources`, 'POST', SOURCE);
      assert.equal(res.status, 500);
      assert.equal(tokens.size, 0);
    });
  });

  describe('a save of a server that is deleted before its step', () => {
    /** The Vault write sits between the read of the server and the step: the server goes there. */
    async function deletedMeanwhile(): Promise<Harness> {
      const h: Harness = await start({
        mcpConfig: {
          getSecret: async (id, key) => h.vault.get(`${id}:${key}`),
          setSecret: async (id, key, value) => {
            h.vault.set(`${id}:${key}`, value);
            h.state.servers.splice(0);
          },
          deleteSecret: async (id, key) => {
            h.vault.delete(`${id}:${key}`);
          },
          secretsSet: async () => ({}),
          secretValuesFor: async () => [],
          getConfigHeaders: async () => ({}),
          getConfigEnv: async () => ({}),
        },
      });
      h.failAudit.value = false;
      return h;
    }

    it('PUT config answers 404, writes no audit row and leaves no secret of the server', async () => {
      const h = await deletedMeanwhile();
      const res = await send(`${h.url}/mcp-servers/${SERVER_ID}/config`, 'PUT', {
        config: { region: 'us' },
        secrets: { api_key: 'new-secret', other_key: 'fresh' },
      });
      assert.equal(res.status, 404);
      assert.deepEqual(h.audits, []);
      assert.deepEqual(h.state.epochs, []);
      assert.deepEqual([...h.vault], [], 'the secret from before the save does not come back');
      assert.equal(h.reloads, 0);
    });

    it('PUT headers answers 404, writes no audit row and takes its secret back', async () => {
      const h = await deletedMeanwhile();
      const res = await send(`${h.url}/mcp-servers/${SERVER_ID}/headers`, 'PUT', {
        headers: [{ name: 'X-Api-Key', value: 's3cret', secret: true }],
      });
      assert.equal(res.status, 404);
      assert.deepEqual(h.audits, []);
      assert.deepEqual(h.state.epochs, []);
      assert.equal(h.vault.has(`${SERVER_ID}:header_x_api_key`), false);
      assert.equal(h.reloads, 0);
    });
  });

  it('PUT config: a server deleted while a failed save puts its secrets back keeps none of them', async () => {
    const h: Harness = await start({
      mcpConfig: {
        getSecret: async (id, key) => h.vault.get(`${id}:${key}`),
        setSecret: async (id, key, value) => {
          // The restore: the deletion of another process commits and cleans up before it.
          if (value === 'old-secret') {
            h.state.servers.splice(0);
            h.vault.clear();
          }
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
    });
    // The audit row of the save fails: an ordinary rollback.
    const res = await send(`${h.url}/mcp-servers/${SERVER_ID}/config`, 'PUT', { secrets: { api_key: 'new-secret' } });
    assert.equal(res.status, 500);
    assert.deepEqual([...h.vault], []);
  });

  it('POST /mcp-servers: a commit whose outcome is unknown keeps the header secret', async () => {
    const h = await start({
      transaction: async () => {
        throw new CommitOutcomeUnknownError(new Error('connection lost'));
      },
    });
    const res = await send(`${h.url}/mcp-servers`, 'POST', {
      name: 'crm-mcp',
      transport: 'http',
      endpoint: 'https://crm.example/mcp',
      headers: [{ name: 'X-Api-Key', value: 's3cret', secret: true }],
    });
    assert.equal(res.status, 500);
    assert.ok([...h.vault.values()].includes('s3cret'));
  });

  it('PUT config: a commit whose outcome is unknown keeps the secrets the stored schema may name', async () => {
    const h = await start({
      transaction: async () => {
        throw new CommitOutcomeUnknownError(new Error('connection lost'));
      },
    });
    const res = await send(`${h.url}/mcp-servers/${SERVER_ID}/config`, 'PUT', {
      secrets: { api_key: 'new-secret' },
    });
    assert.equal(res.status, 500);
    assert.equal(h.vault.get(`${SERVER_ID}:api_key`), 'new-secret');
  });

  it('DELETE /mcp-servers/:id waits for a config save and removes the secret that save stored', async () => {
    let writeReached: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => {
      writeReached = resolve;
    });
    let finishWrite: () => void = () => undefined;
    const writeMayFinish = new Promise<void>((resolve) => {
      finishWrite = resolve;
    });
    const vault = new Map<string, string>();
    const h = await start({
      mcpConfig: {
        getSecret: async (id, key) => vault.get(`${id}:${key}`),
        setSecret: async (id, key, value) => {
          writeReached();
          await writeMayFinish;
          vault.set(`${id}:${key}`, value);
        },
        deleteSecret: async (id, key) => {
          vault.delete(`${id}:${key}`);
        },
        secretsSet: async () => ({}),
        secretValuesFor: async () => [],
        getConfigHeaders: async () => ({}),
        getConfigEnv: async () => ({}),
      },
    });
    h.failAudit.value = false;
    Object.assign(h.state.servers[0]!, { transport: 'stdio', endpoint: 'npx -y some-mcp', configSchema: [] });
    const addsTheField = send(`${h.url}/mcp-servers/${SERVER_ID}/config`, 'PUT', {
      schema: [{ key: 'API_KEY', label: 'API key', secret: true, required: false }],
      secrets: { API_KEY: 's3cret' },
    });
    await reached;
    // Arrives while the stored schema names no secret field.
    const deletes = send(`${h.url}/mcp-servers/${SERVER_ID}`, 'DELETE');
    await new Promise((resolve) => setTimeout(resolve, 20));
    finishWrite();
    assert.equal((await addsTheField).status, 200);
    assert.equal((await deletes).status, 204);
    assert.deepEqual(h.state.servers, []);
    assert.equal(vault.size, 0, 'no secret is left of the deleted server');
    assert.deepEqual(h.audits.map((a) => a.action), ['mcp_server.config_change', 'mcp_server.delete']);
  });

  describe('DELETE /mcp-servers/:id and the users\' authorizations', () => {
    function authorized(h: { current?: Harness }, calls: string[]): Partial<AgentBuilderRouterOptions> {
      return {
        mcpOAuth: {
          authorizationsOf: async () => [{ userKey: 'alice' }],
          disconnectAll: async (_server: unknown, opts: { authorizations: Array<{ userKey: string }> }) => {
            calls.push(`disconnect ${opts.authorizations.map((a) => a.userKey).join(',')} with ${String(h.current?.state.servers.length)} server rows`);
            return opts.authorizations.map((a) => ({ userKey: a.userKey, revocation: 'revoked' }));
          },
          issuerFor: async () => null,
          purgeTokens: async () => {
            calls.push('purge');
          },
        } as never,
        auditMcpOAuthDisconnect: async (entry) => {
          calls.push(`audit ${entry.identity} ${entry.cause}`);
        },
      };
    }

    it('a delete whose audit row fails keeps the server and every authorization', async () => {
      const calls: string[] = [];
      const ref: { current?: Harness } = {};
      const h = (ref.current = await start(authorized(ref, calls)));
      const res = await send(`${h.url}/mcp-servers/${SERVER_ID}`, 'DELETE');
      assert.equal(res.status, 500);
      assert.equal(h.state.servers.length, 1);
      assert.deepEqual(calls, [], 'no user was disconnected from the retained server');
    });

    it('a committed delete ends the authorizations read in its step, after the commit', async () => {
      const calls: string[] = [];
      const ref: { current?: Harness } = {};
      const h = (ref.current = await start(authorized(ref, calls)));
      h.failAudit.value = false;
      const res = await send(`${h.url}/mcp-servers/${SERVER_ID}`, 'DELETE');
      assert.equal(res.status, 204);
      assert.deepEqual(calls, ['disconnect alice with 0 server rows', 'audit alice server_delete']);
    });

    it('authorizations that cannot be ended after the commit do not fail the delete', async () => {
      const calls: string[] = [];
      const ref: { current?: Harness } = {};
      const options = authorized(ref, calls);
      Object.assign(options.mcpOAuth as object, {
        disconnectAll: async () => {
          throw new Error('vault down');
        },
      });
      const h = (ref.current = await start(options));
      h.failAudit.value = false;
      assert.equal((await send(`${h.url}/mcp-servers/${SERVER_ID}`, 'DELETE')).status, 204);
      assert.deepEqual(h.state.servers, []);
      // The same delete again finds no server and removes what the vault still holds.
      assert.equal((await send(`${h.url}/mcp-servers/${SERVER_ID}`, 'DELETE')).status, 204);
      assert.deepEqual(calls, ['purge']);
    });
  });

  it('PUT /mcp-oauth-clients: a commit whose outcome is unknown keeps the staged secret', async () => {
    let restored = 0;
    let retired = 0;
    const h = await start({
      transaction: async () => {
        throw new CommitOutcomeUnknownError(new Error('connection lost'));
      },
      mcpOAuth: {
        withClientLock: createKeyedMutex(),
        stageManualClientSecret: async () => ({
          secretRef: 'ref',
          restore: async () => {
            restored += 1;
          },
          retire: async () => {
            retired += 1;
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
    assert.equal(restored, 0, 'the stored client may name the staged secret');
    assert.equal(retired, 0, 'and may still name the one before it');
  });

  it('PUT /mcp-oauth-clients: a client row that cannot be written runs the Vault compensation', async () => {
    let restored = 0;
    let retired = 0;
    const h = await start({
      mcpOAuth: {
        withClientLock: createKeyedMutex(),
        stageManualClientSecret: async () => ({
          secretRef: 'ref',
          restore: async () => {
            restored += 1;
          },
          retire: async () => {
            retired += 1;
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
    assert.equal(retired, 0, 'the secret the committed client names stays');
  });

  it('PUT /mcp-oauth-clients: a committed save retires the replaced secret after its step, a Vault refusal there is no error', async () => {
    const order: string[] = [];
    const h = await start({
      mcpOAuth: {
        withClientLock: createKeyedMutex(),
        stageManualClientSecret: async () => ({
          secretRef: 'ref',
          restore: async () => {
            order.push('restore');
          },
          retire: async () => {
            order.push('retire');
            throw new Error('vault refuses');
          },
        }),
        setManualClient: async () => {
          order.push('row');
        },
      } as never,
    });
    h.failAudit.value = false;
    const res = await send(`${h.url}/mcp-oauth-clients`, 'PUT', {
      issuer: 'https://login.example.com',
      clientId: 'client-1',
      clientSecret: 's3cret',
    });
    assert.equal(res.status, 200);
    assert.deepEqual(order, ['row', 'retire']);
    assert.equal(h.audits.length, 1);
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
        withClientLock: createKeyedMutex(),
        stageManualClientSecret: async (_issuer: string, next: string) => {
          const previous = secret.value;
          secret.value = next;
          return {
            secretRef: 'ref',
            restore: async () => {
              secret.value = previous;
            },
            retire: async () => undefined,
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
        withClientLock: createKeyedMutex(),
        stageManualClientSecret: async () => ({
          secretRef: 'ref',
          restore: async () => {
            restored += 1;
          },
          retire: async () => undefined,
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
