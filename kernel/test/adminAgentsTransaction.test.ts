/**
 * ADR 0482 (AUT-114) — the agent administration routes commit a change, its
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
import type { AgentEndOfService, EndOfServiceReport } from '../src/platform/agentEndOfService.js';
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
  /** The agent's routines that are still active. */
  activeRoutines: number;
  /**
   * What a read outside a step answers for `alice`, laid over the stored row:
   * the agent as it was before a concurrent request's change committed.
   */
  staleRead?: Partial<Agent>;
  /** The same for the grants a read outside a step lists. */
  stalePlugins?: State['plugins'];
  /** The same for the bindings a read outside a step lists. */
  staleBindings?: { channelType: string; channelKey: string; agentId: string }[];
  /**
   * What the read inside the step lists, when another request's change of a
   * key commits between that read and this step's delete.
   */
  bindingsReadInStep?: { channelType: string; channelKey: string; agentId: string }[];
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
    activeRoutines: 2,
  };
}

/** A config store over `state`; every write records whether it got the step. */
function fakeStore(get: () => State, txSeen: string[]) {
  const note = (what: string, tx: unknown) => {
    txSeen.push(`${what}:${tx === undefined ? 'no-tx' : 'tx'}`);
  };
  const live = () => get().agents.filter((a) => !get().deleted.includes(a.id));
  return {
    getAgentBySlug: async (slug: string) => {
      const agent = live().find((a) => a.slug === slug);
      return agent ? { ...agent, ...get().staleRead } : undefined;
    },
    getAgentById: async (id: string) => {
      const agent = live().find((a) => a.id === id);
      return agent ? { ...agent } : undefined;
    },
    lockAgentRows: async (agentIds: readonly string[], tx?: Transaction) => {
      if (agentIds.length > 0) note(`lock(${agentIds.join(',')})`, tx);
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
    listAgentPlugins: async (agentId: string, tx?: Transaction) =>
      ((tx === undefined ? get().stalePlugins : undefined) ?? get().plugins).filter((p) => p.agentId === agentId),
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
    listChannelBindingsForAgent: async (agentId: string, tx?: Transaction) =>
      ((tx === undefined ? get().staleBindings : get().bindingsReadInStep) ?? get().bindings).filter((b) => b.agentId === agentId),
    removeChannelBinding: async (channelType: string, channelKey: string, tx?: Transaction, only?: { ofAgent: string }) => {
      note('removeChannelBinding', tx);
      const removed = get().bindings.find(
        (b) => b.channelType === channelType && b.channelKey === channelKey && (!only || b.agentId === only.ofAgent),
      );
      get().bindings = get().bindings.filter((b) => b !== removed);
      return removed;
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
  let auditEntries: AuditEntryInput[];
  let failOn: string | undefined;
  let txSeen: string[];
  let teamEdges: { leadAgentId: string; memberAgentId: string }[];
  let teamChanged: number;
  /** What the end of service did, in order. */
  let service: string[];

  /** An end of service whose routines live in `state`, so a rollback restores them. */
  const endOfService: AgentEndOfService = {
    run: async (agent, reason, _actor, opts) => {
      service.push(`run(${agent.slug},${reason},${opts?.routines ?? 'own'}) while ${String(state.agents.find((a) => a.id === agent.id)?.status)}`);
      // Left to itself it pauses the routines outside any step.
      if (opts?.routines !== 'with_status_change') state.activeRoutines = 0;
      const report: EndOfServiceReport = {
        agentId: agent.id, agentSlug: agent.slug, agentName: agent.name, blueprint: 'standard', reason,
        processOutcome: 'not_supported', processes: [], subscriptionsEnded: [], scopesEnded: 0,
        reservationsReleased: [], noticesOwed: 0, routinesPaused: 0,
      };
      return report;
    },
    pauseRoutines: async (_agent, _reason, tx) => {
      service.push(`pauseRoutines:${tx === undefined ? 'no-tx' : 'tx'}`);
      const paused = state.activeRoutines;
      state.activeRoutines = 0;
      return paused;
    },
  };

  beforeEach(async () => {
    state = seed();
    reloads = 0;
    audits = [];
    auditEntries = [];
    failOn = undefined;
    txSeen = [];
    teamChanged = 0;
    service = [];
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
        endOfService,
        onTeamChanged: () => {
          teamChanged += 1;
        },
        recordAudit: async (entry: AuditEntryInput, tx?: Transaction) => {
          if (failOn !== undefined && entry.action === failOn) throw new Error('audit insert failed');
          audits.push({ action: entry.action, tx: tx !== undefined });
          auditEntries.push(entry);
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
    assert.deepEqual(txSeen, ['claim:tx', 'lock(a1):tx', 'updateAgent:tx']);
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
    assert.deepEqual(txSeen, ['lock(a1):tx', 'claim:tx', 'removeChannelBinding:tx', 'createChannelBinding:tx']);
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
    assert.deepEqual(txSeen, ['lock(a1):tx', 'deleteAgent:tx', 'removeTeamEdges:tx']);
    assert.deepEqual(audits, [
      { action: 'agent.team_change', tx: true },
      { action: 'agent.delete', tx: true },
    ]);
    assert.equal(teamChanged, 1);
    assert.equal(reloads, 1);
  });

  it('DELETE of a member: its row and its lead\'s row are taken in one lock before the tombstone is written', async () => {
    state.agents.push({ ...state.agents[0]!, id: 'a2', slug: 'bob', name: 'Bob' });
    const res = await send('DELETE', '/bob');
    assert.equal(res.status, 200);
    assert.deepEqual(txSeen, ['lock(a2,a1):tx', 'deleteAgent:tx', 'removeTeamEdges:tx', 'claim:tx']);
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

  describe('the audit row compares against the row the step replaces', () => {
    it('PUT fast-lane: a value a concurrent request changed in between is audited, not taken for unchanged', async () => {
      // The route read `true`; another request committed `false` before this
      // step got the row.
      state.agents[0]!.fastLane = false;
      state.staleRead = { fastLane: true };
      const res = await send('PUT', '/alice/fast-lane', { enabled: true });
      assert.equal(res.status, 200);
      assert.deepEqual(txSeen, ['claim:tx', 'lock(a1):tx', 'updateAgent:tx']);
      assert.deepEqual(auditEntries.map((e) => ({ action: e.action, before: e.before, after: e.after })), [
        { action: 'agent.fast_lane_change', before: { enabled: false }, after: { enabled: true } },
      ]);
    });

    it('PUT fast-lane: a value that is already there writes no audit row', async () => {
      state.staleRead = { fastLane: false };
      const res = await send('PUT', '/alice/fast-lane', { enabled: true });
      assert.equal(res.status, 200);
      assert.deepEqual(auditEntries, []);
    });

    it('PATCH: name and status `before` come from the row the step replaces', async () => {
      state.agents[0]!.name = 'Alicia';
      state.agents[0]!.status = 'disabled';
      state.staleRead = { name: 'Alice', status: 'enabled' };
      const res = await send('PATCH', '/alice', { name: 'Alice', status: 'enabled' });
      assert.equal(res.status, 200);
      assert.equal(txSeen[0], 'lock(a1):tx');
      const update = auditEntries.find((e) => e.action === 'agent.update');
      assert.equal((update?.before as { name: string }).name, 'Alicia');
      assert.equal((update?.before as { status: string }).status, 'disabled');
      const status = auditEntries.find((e) => e.action === 'agent.disable');
      assert.deepEqual(status?.before, { status: 'disabled' });
    });

    it('PUT agent-to-agent, upload-ingest and auto-memory read the replaced value in the step', async () => {
      Object.assign(state.agents[0]!, { agentToAgent: 'on', uploadIngest: 'on', autoMemory: true });
      state.staleRead = { agentToAgent: 'off', uploadIngest: 'off', autoMemory: false } as Partial<Agent>;
      assert.equal((await send('PUT', '/alice/agent-to-agent', { mode: 'off' })).status, 200);
      assert.equal((await send('PUT', '/alice/upload-ingest', { upload_ingest: 'off' })).status, 200);
      assert.equal((await send('PUT', '/alice/auto-memory', { enabled: false })).status, 200);
      assert.deepEqual(auditEntries.map((e) => [e.action, e.before]), [
        ['agent.peer_mode_change', { mode: 'on' }],
        ['agent.upload_ingest_change', { upload_ingest: 'on' }],
        ['agent.auto_memory_change', { enabled: true }],
      ]);
    });
  });

  describe('end of service and the status change', () => {
    it('PATCH disable: the routines pause in the step, counted on the audit row and in the answer', async () => {
      const res = await send('PATCH', '/alice', { status: 'disabled' });
      assert.equal(res.status, 200);
      assert.deepEqual(service, ['run(alice,agent_disabled,with_status_change) while enabled', 'pauseRoutines:tx']);
      assert.equal(state.activeRoutines, 0);
      assert.equal(((await res.json()) as { end_of_service: { routines_paused: number } }).end_of_service.routines_paused, 2);
      const row = auditEntries.find((e) => e.action === 'agent.disable');
      assert.equal((row?.after as { routines_paused: number }).routines_paused, 2);
    });

    it('PATCH disable: a failed audit row → 500, the agent stays enabled and its routines active', async () => {
      failOn = 'agent.disable';
      const res = await send('PATCH', '/alice', { status: 'disabled' });
      assert.equal(res.status, 500);
      assert.equal(state.agents[0]?.status, 'enabled');
      assert.equal(state.activeRoutines, 2);
      assert.equal(reloads, 0);
    });

    it('DELETE: a failed audit row → 500, the routines stay active', async () => {
      failOn = 'agent.delete';
      const res = await send('DELETE', '/alice');
      assert.equal(res.status, 500);
      assert.deepEqual(state.deleted, []);
      assert.equal(state.activeRoutines, 2);
    });

    it('DELETE: the routines pause in the step that writes the tombstone', async () => {
      const res = await send('DELETE', '/alice');
      assert.equal(res.status, 200);
      assert.deepEqual(service, ['run(alice,agent_deleted,with_status_change) while enabled', 'pauseRoutines:tx']);
      assert.equal(((await res.json()) as { end_of_service: { routines_paused: number } }).end_of_service.routines_paused, 2);
    });

    it('PATCH disable: an agent a concurrent request enabled after the route read it is taken out of service before it is disabled', async () => {
      // The route reads `disabled`; the enable commits before this step gets the row.
      state.staleRead = { status: 'disabled' };
      const res = await send('PATCH', '/alice', { status: 'disabled' });
      assert.equal(res.status, 200);
      assert.deepEqual(service, ['run(alice,agent_disabled,with_status_change) while enabled', 'pauseRoutines:tx']);
      assert.equal(state.agents[0]?.status, 'disabled');
      assert.deepEqual(audits.map((a) => a.action), ['agent.disable']);
      assert.equal(typeof ((await res.json()) as { end_of_service?: object }).end_of_service, 'object');
    });

    it('PATCH disable of an agent that is disabled already ends nothing', async () => {
      state.agents[0]!.status = 'disabled';
      const res = await send('PATCH', '/alice', { status: 'disabled' });
      assert.equal(res.status, 200);
      assert.deepEqual(service, []);
      assert.equal(state.activeRoutines, 2);
    });
  });

  describe('context memory `off` and an enabled grant never commit together', () => {
    const mode = () => (state.agents[0] as { contextMemory?: string }).contextMemory;

    it('PUT context-memory off: a grant enabled after the route could have read the grants refuses the switch', async () => {
      Object.assign(state.agents[0]!, { contextMemory: 'members' });
      state.stalePlugins = [];
      const res = await send('PUT', '/alice/context-memory', { mode: 'off', shared: true });
      assert.equal(res.status, 409);
      assert.equal(((await res.json()) as { error: string }).error, 'context_memory_required');
      assert.deepEqual(txSeen, ['lock(a1):tx']);
      assert.equal(mode(), 'members');
      assert.deepEqual(state.revisions, {});
      assert.equal(reloads, 0);
    });

    it('PUT context-memory off: without an enabled grant the switch commits', async () => {
      Object.assign(state.agents[0]!, { contextMemory: 'members' });
      state.plugins = [{ agentId: 'a1', pluginId: 'old-tool', config: {}, enabled: false }];
      const res = await send('PUT', '/alice/context-memory', { mode: 'off', shared: true });
      assert.equal(res.status, 200);
      assert.deepEqual(txSeen, ['lock(a1):tx', 'claim:tx', 'updateAgent:tx']);
      assert.equal(mode(), 'off');
    });

    it('PATCH plugins: enabling a grant on an agent a concurrent request switched to off is refused', async () => {
      Object.assign(state.agents[0]!, { contextMemory: 'off' });
      state.staleRead = { contextMemory: 'members' } as Partial<Agent>;
      const res = await send('PATCH', '/alice/plugins', { id: 'new-tool', enabled: true });
      assert.equal(res.status, 409);
      assert.equal(((await res.json()) as { error: string }).error, 'context_memory_required');
      assert.deepEqual(txSeen, ['lock(a1):tx']);
      assert.deepEqual(state.plugins.map((p) => p.pluginId), ['old-tool']);
      assert.deepEqual(auditEntries, []);
      assert.equal(reloads, 0);
    });

    it('PUT plugins: a set that enables a further grant under off is refused, the old set stays', async () => {
      Object.assign(state.agents[0]!, { contextMemory: 'off' });
      state.staleRead = { contextMemory: 'members' } as Partial<Agent>;
      const res = await send('PUT', '/alice/plugins', { plugins: [{ id: 'old-tool' }, { id: 'new-tool' }] });
      assert.equal(res.status, 409);
      assert.equal(((await res.json()) as { error: string }).error, 'context_memory_required');
      assert.deepEqual(state.plugins.map((p) => p.pluginId), ['old-tool']);
      assert.deepEqual(state.revisions, {});
    });

    it('under off a grant that is enabled already can be written again, disabled and removed', async () => {
      Object.assign(state.agents[0]!, { contextMemory: 'off' });
      assert.equal((await send('PUT', '/alice/plugins', { plugins: [{ id: 'old-tool', config: { a: 1 } }] })).status, 200);
      assert.equal((await send('PATCH', '/alice/plugins', { id: 'old-tool', enabled: false })).status, 200);
      assert.equal((await send('PUT', '/alice/plugins', { plugins: [] })).status, 200);
      assert.deepEqual(state.plugins, []);
    });
  });

  describe('PUT bindings reads the agent\'s bindings inside the step', () => {
    it('clears a binding a concurrent request added after the route could have read the set', async () => {
      state.staleBindings = [];
      const res = await send('PUT', '/alice/bindings', { bindings: [] });
      assert.equal(res.status, 200);
      assert.deepEqual(txSeen, ['lock(a1):tx', 'claim:tx', 'removeChannelBinding:tx']);
      assert.deepEqual(state.bindings, []);
      assert.deepEqual(auditEntries.map((e) => [e.action, e.target]), [['channel.binding_change', 'slack:C-old']]);
    });

    it('leaves a key that names another agent by the time of the delete, without an audit row', async () => {
      state.bindingsReadInStep = [...state.bindings];
      state.bindings = [{ channelType: 'slack', channelKey: 'C-old', agentId: 'a2' }];
      const res = await send('PUT', '/alice/bindings', { bindings: [] });
      assert.equal(res.status, 200);
      assert.deepEqual(state.bindings, [{ channelType: 'slack', channelKey: 'C-old', agentId: 'a2' }]);
      assert.deepEqual(auditEntries, []);
    });

    it('a set that is empty inside the step is cleared without a removal', async () => {
      state.staleBindings = [...state.bindings];
      state.bindings = [];
      const res = await send('PUT', '/alice/bindings', { bindings: [] });
      assert.equal(res.status, 200);
      assert.deepEqual(txSeen, ['lock(a1):tx', 'claim:tx']);
      assert.deepEqual(auditEntries, []);
    });
  });
});
