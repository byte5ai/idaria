/**
 * ADR 0482 (AUT-59) — the agent administration routes commit a change, its
 * revision claim and its audit rows as one step. When the audit row cannot be
 * written the route answers 500, nothing it wrote stays (the in-memory
 * transaction restores the fakes like a rollback), and the registry is not
 * reloaded. On success every audit row is written inside the step.
 */

import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, it } from 'node:test';

import express from 'express';

import type { AgentRuntimeRegistry, ChatSessionStore, ConfigStore } from '@idaria/orchestrator';

import type { AuditEntryInput } from '../src/auth/adminAuditLog.js';
import type { Transaction } from '../src/platform/transaction.js';
import { createAdminAgentsRouter } from '../src/routes/adminAgents.js';
import { inMemoryTransaction } from './_helpers/inMemoryTransaction.js';
import { signIn } from './_helpers/requestIdentity.js';

interface Agent {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  privacyProfile: 'default';
  status: 'enabled' | 'disabled';
  blueprint: string;
  fastLane?: boolean;
  availableToEveryone?: boolean;
  availableChannels?: string[] | null;
  createdAt: Date;
  updatedAt: Date;
}

interface State {
  agents: Agent[];
  revisions: Record<string, Record<string, number>>;
  plugins: { agentId: string; pluginId: string; config: Record<string, unknown>; enabled: boolean }[];
  bindings: { channelType: string; channelKey: string; agentId: string }[];
  principals: { agentId: string; principal: string }[];
  deleted: string[];
}

function seed(): State {
  const now = new Date(0);
  return {
    agents: [
      {
        id: 'a1', slug: 'alice', name: 'Alice', description: null, privacyProfile: 'default',
        status: 'enabled', blueprint: 'standard', fastLane: true, createdAt: now, updatedAt: now,
      },
    ],
    revisions: {},
    plugins: [{ agentId: 'a1', pluginId: 'old-tool', config: {}, enabled: true }],
    bindings: [{ channelType: 'slack', channelKey: 'C-old', agentId: 'a1' }],
    principals: [],
    deleted: [],
  };
}

/** A config store over `state`; every write records whether it got the step. */
function fakeStore(get: () => State, txSeen: string[]) {
  const note = (what: string, tx: unknown) => {
    txSeen.push(`${what}:${tx === undefined ? 'no-tx' : 'tx'}`);
  };
  const live = () => get().agents.filter((a) => !get().deleted.includes(a.id));
  return {
    getAgentBySlug: async (slug: string) => live().find((a) => a.slug === slug),
    getAgentById: async (id: string) => live().find((a) => a.id === id),
    lockAgentRows: async (agentIds: readonly string[], tx?: Transaction) => {
      if (agentIds.length > 0) note(`lockLeads(${agentIds.join(',')})`, tx);
    },
    claimConfigRevision: async (agentId: string, resource: string, _expected?: number, tx?: Transaction) => {
      note('claim', tx);
      const revs = (get().revisions[agentId] ??= {});
      revs[resource] = (revs[resource] ?? 0) + 1;
      return revs[resource];
    },
    updateAgent: async (id: string, patch: Partial<Agent>, tx?: Transaction) => {
      note('updateAgent', tx);
      const agent = get().agents.find((a) => a.id === id)!;
      Object.assign(agent, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
      return agent;
    },
    listAgentPlugins: async (agentId: string) => get().plugins.filter((p) => p.agentId === agentId),
    removeAgentPlugin: async (agentId: string, pluginId: string, tx?: Transaction) => {
      note('removeAgentPlugin', tx);
      get().plugins = get().plugins.filter((p) => !(p.agentId === agentId && p.pluginId === pluginId));
    },
    upsertAgentPlugin: async (
      agentId: string,
      input: { pluginId: string; config?: Record<string, unknown>; enabled?: boolean },
      tx?: Transaction,
    ) => {
      note('upsertAgentPlugin', tx);
      const row = { agentId, pluginId: input.pluginId, config: input.config ?? {}, enabled: input.enabled ?? true };
      get().plugins = [...get().plugins.filter((p) => !(p.agentId === agentId && p.pluginId === input.pluginId)), row];
      return row;
    },
    listChannelBindingsForAgent: async (agentId: string) => get().bindings.filter((b) => b.agentId === agentId),
    removeChannelBinding: async (channelType: string, channelKey: string, tx?: Transaction) => {
      note('removeChannelBinding', tx);
      get().bindings = get().bindings.filter((b) => !(b.channelType === channelType && b.channelKey === channelKey));
    },
    createChannelBinding: async (agentId: string, input: { channelType: string; channelKey: string }, tx?: Transaction) => {
      note('createChannelBinding', tx);
      const row = { ...input, agentId };
      get().bindings = [...get().bindings, row];
      return row;
    },
    resolveBinding: async (channelType: string, channelKey: string) =>
      get().bindings.find((b) => b.channelType === channelType && b.channelKey === channelKey),
    deleteAgent: async (id: string, _by?: string, tx?: Transaction) => {
      note('deleteAgent', tx);
      get().deleted = [...get().deleted, id];
      return { id, slug: 'alice', name: 'Alice', blueprint: 'standard', deletedAt: new Date(0).toISOString(), deletedBy: null };
    },
    routing: {
      listAvailabilityPrincipals: async () => get().principals,
      setAvailability: async (
        agentId: string,
        availability: { everyone: boolean; channels: string[] | null; principals: string[] },
        tx?: Transaction,
      ) => {
        note('setAvailability', tx);
        const agent = get().agents.find((a) => a.id === agentId)!;
        agent.availableToEveryone = availability.everyone;
        agent.availableChannels = availability.channels;
        get().principals = [
          ...get().principals.filter((p) => p.agentId !== agentId),
          ...availability.principals.map((principal) => ({ agentId, principal })),
        ];
      },
    },
  };
}

describe('admin agents: one step per change (ADR 0482)', () => {
  let server: Server;
  let base: string;
  let state: State;
  let reloads: number;
  let audits: { action: string; tx: boolean }[];
  let failOn: string | undefined;
  let txSeen: string[];
  let teamEdges: { leadAgentId: string; memberAgentId: string }[];
  let teamChanged: number;

  beforeEach(async () => {
    state = seed();
    reloads = 0;
    audits = [];
    failOn = undefined;
    txSeen = [];
    teamChanged = 0;
    teamEdges = [{ leadAgentId: 'a1', memberAgentId: 'a2' }];
    const store = fakeStore(() => state, txSeen);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      signIn(req, { email: 'admin@example.com' });
      next();
    });
    app.use(
      '/agents',
      createAdminAgentsRouter({
        getConfigStore: () => store as unknown as ConfigStore,
        getRegistry: () =>
          ({
            reload: async () => {
              reloads += 1;
              return { actions: [] };
            },
            instanceDefaultSlug: () => undefined,
            list: () => [],
            get: () => undefined,
          }) as unknown as AgentRuntimeRegistry,
        getChatSessionStore: () => ({}) as unknown as ChatSessionStore,
        agentTeams: {
          listEdges: async () => teamEdges as never,
          leadIdsInStep: async (agentId: string) =>
            teamEdges.filter((e) => e.memberAgentId === agentId).map((e) => e.leadAgentId),
          removeAgent: async (agentId: string, tx?: Transaction) => {
            txSeen.push(`removeTeamEdges:${tx === undefined ? 'no-tx' : 'tx'}`);
            const removed = teamEdges.filter((e) => e.leadAgentId === agentId || e.memberAgentId === agentId);
            teamEdges = teamEdges.filter((e) => !removed.includes(e));
            return removed as never;
          },
        },
        onTeamChanged: () => {
          teamChanged += 1;
        },
        recordAudit: async (entry: AuditEntryInput, tx?: Transaction) => {
          if (failOn !== undefined && entry.action === failOn) throw new Error('audit insert failed');
          audits.push({ action: entry.action, tx: tx !== undefined });
        },
        transaction: inMemoryTransaction(() => {
          const before = structuredClone(state);
          const edges = [...teamEdges];
          return () => {
            state = before;
            teamEdges = edges;
          };
        }),
      }),
    );
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/agents`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  it('PUT fast-lane: revision, column and audit row commit together', async () => {
    const res = await send('PUT', '/alice/fast-lane', { enabled: false });
    assert.equal(res.status, 200);
    assert.deepEqual(audits, [{ action: 'agent.fast_lane_change', tx: true }]);
    assert.deepEqual(txSeen, ['claim:tx', 'updateAgent:tx']);
    assert.equal(reloads, 1);
  });

  it('PUT fast-lane: a failed audit row → 500, column and revision unchanged, no reload', async () => {
    failOn = 'agent.fast_lane_change';
    const res = await send('PUT', '/alice/fast-lane', { enabled: false });
    assert.equal(res.status, 500);
    assert.equal(state.agents[0]?.fastLane, true);
    assert.deepEqual(state.revisions, {});
    assert.equal(reloads, 0);
  });

  it('PUT plugins: a failed audit row → 500, the old grant set stays, no reload', async () => {
    failOn = 'agent.plugin_change';
    const res = await send('PUT', '/alice/plugins', { plugins: [{ id: 'new-tool' }] });
    assert.equal(res.status, 500);
    assert.deepEqual(state.plugins.map((p) => p.pluginId), ['old-tool']);
    assert.deepEqual(state.revisions, {});
    assert.equal(reloads, 0);
  });

  it('PUT bindings: every removed and created binding and its audit row in one step', async () => {
    const res = await send('PUT', '/alice/bindings', { bindings: [{ channel_type: 'slack', channel_key: 'C-new' }] });
    assert.equal(res.status, 200);
    assert.deepEqual(txSeen, ['claim:tx', 'removeChannelBinding:tx', 'createChannelBinding:tx']);
    assert.deepEqual(audits, [
      { action: 'channel.binding_change', tx: true },
      { action: 'channel.binding_change', tx: true },
    ]);
  });

  it('PUT bindings: a failed audit row → 500, the old binding stays', async () => {
    failOn = 'channel.binding_change';
    const res = await send('PUT', '/alice/bindings', { bindings: [{ channel_type: 'slack', channel_key: 'C-new' }] });
    assert.equal(res.status, 500);
    assert.deepEqual(state.bindings, [{ channelType: 'slack', channelKey: 'C-old', agentId: 'a1' }]);
    assert.equal(reloads, 0);
  });

  it('PUT availability: a failed audit row → 500, availability unchanged, no reload', async () => {
    failOn = 'agent.availability_change';
    const res = await send('PUT', '/alice/availability', { everyone: false, channels: null, principals: ['user:bob@example.com'] });
    assert.equal(res.status, 500);
    assert.deepEqual(state.principals, []);
    assert.equal(state.agents[0]?.availableToEveryone, undefined);
    assert.equal(reloads, 0);
  });

  it('DELETE: tombstone, team edges and audit rows in one step; the team notice after the commit', async () => {
    state.agents.push({ ...state.agents[0]!, id: 'a2', slug: 'bob', name: 'Bob' });
    const res = await send('DELETE', '/alice');
    assert.equal(res.status, 200);
    assert.deepEqual(txSeen, ['deleteAgent:tx', 'removeTeamEdges:tx']);
    assert.deepEqual(audits, [
      { action: 'agent.team_change', tx: true },
      { action: 'agent.delete', tx: true },
    ]);
    assert.equal(teamChanged, 1);
    assert.equal(reloads, 1);
  });

  it('DELETE of a member: its lead\'s row is locked before the edge goes and the lead\'s revision is claimed', async () => {
    state.agents.push({ ...state.agents[0]!, id: 'a2', slug: 'bob', name: 'Bob' });
    const res = await send('DELETE', '/bob');
    assert.equal(res.status, 200);
    assert.deepEqual(txSeen, ['deleteAgent:tx', 'lockLeads(a1):tx', 'removeTeamEdges:tx', 'claim:tx']);
  });

  it('DELETE: a failed audit row → 500, no tombstone, the team edges stay, no notice', async () => {
    state.agents.push({ ...state.agents[0]!, id: 'a2', slug: 'bob', name: 'Bob' });
    failOn = 'agent.delete';
    const res = await send('DELETE', '/alice');
    assert.equal(res.status, 500);
    assert.deepEqual(state.deleted, []);
    assert.deepEqual(teamEdges, [{ leadAgentId: 'a1', memberAgentId: 'a2' }]);
    assert.equal(teamChanged, 0);
    assert.equal(reloads, 0);
  });
});
