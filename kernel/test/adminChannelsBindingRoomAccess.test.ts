/**
 * ADR-0389 item 12 — drawing a binding gives the people of the chat
 * the agent there, given by the signed-in administrator. The binding is written
 * whatever the room access answers; the answer carries what it came to
 * (`roomAccess`, additive). Removing or re-pointing it ends the binding's
 * access for the agent it named.
 */

import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';

import express from 'express';

import type { ChatRoster } from '@idaria/channel-sdk';
import type { ConfigStore, AgentRuntimeRegistry } from '@idaria/orchestrator';

import {
  ManagementRouter,
  type RoutingAgentRecord,
  type RoutingView,
} from '../packages/harness-agent-runtime/src/routing/managementRouter.js';
import { RoomAccess } from '../src/agentTeams/roomAccess.js';
import { RoomAccessIndex } from '../src/agentTeams/roomAccessIndex.js';
import { sourceOf, type RoomAccessRow, type RoomAccessStore } from '../src/agentTeams/roomAccessStore.js';
import type { AuditEntryInput } from '../src/auth/adminAuditLog.js';
import { ChannelDirectoryRegistry } from '../src/channels/channelDirectoryRegistry.js';
import type { BindingRoomAccess, BindingRoomAccessResult } from '../src/routes/bindingRoomAccess.js';
import { createAdminChannelsRouter } from '../src/routes/adminChannels.js';
import { signIn } from './_helpers/requestIdentity.js';
import { inMemoryTransaction } from './_helpers/inMemoryTransaction.js';

const CHAT = '19:chat@thread.v2';

describe('a binding gives its room the agent (ADR-0389 item 12)', () => {
  let server: Server;
  let base: string;
  let bindings: Array<{ channelType: string; channelKey: string; agentId: string }> = [];
  const calls: string[] = [];
  let answer: BindingRoomAccessResult = { status: 'granted', covered: 3, notCovered: 1 };

  const roomAccess: BindingRoomAccess = {
    onBound: async (place, agent, admin) => {
      calls.push(`bound ${place.chatId} ${agent.slug} by ${admin ?? '-'}`);
      return answer;
    },
    onUnbound: async (_type, chatId, agentId) => {
      calls.push(`unbound ${chatId} ${agentId}`);
    },
  };

  before(async () => {
    const store = {
      listAgents: async () => [
        { id: 'a-mgmt', slug: 'management', name: 'Management', status: 'enabled' },
        { id: 'a-hr', slug: 'hr', name: 'HR', status: 'enabled' },
      ],
      listChannelBindings: async () => bindings,
      resolveBinding: async (channelType: string, channelKey: string) =>
        bindings.find((b) => b.channelType === channelType && b.channelKey === channelKey),
      getAgentBySlug: async (slug: string) =>
        slug === 'management' ? { id: 'a-mgmt', slug } : slug === 'hr' ? { id: 'a-hr', slug } : undefined,
      createChannelBinding: async (agentId: string, input: { channelType: string; channelKey: string }) => {
        bindings = [...bindings, { ...input, agentId }];
      },
      removeChannelBinding: async (channelType: string, channelKey: string) => {
        const removed = bindings.find((b) => b.channelType === channelType && b.channelKey === channelKey);
        bindings = bindings.filter((b) => b !== removed);
        return removed;
      },
      lockChannelKey: async () => undefined,
      listBots: async () => [],
    } as unknown as ConfigStore;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      signIn(req, { email: 'marta@example.org' });
      next();
    });
    app.use(
      '/api/v1/admin/channels',
      createAdminChannelsRouter({
        getConfigStore: () => store,
        getRegistry: () => ({ reload: async () => undefined }) as unknown as AgentRuntimeRegistry,
        getDirectoryRegistry: () => new ChannelDirectoryRegistry(),
        roomAccess: () => roomAccess,
      }),
    );
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/v1/admin/channels/binding`;
  });

  after(() => {
    server.close();
  });

  beforeEach(() => {
    bindings = [];
    calls.length = 0;
    answer = { status: 'granted', covered: 3, notCovered: 1 };
  });

  const put = async (slug: string | null): Promise<Record<string, unknown>> => {
    const res = await fetch(base, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel_type: 'teams', channel_key: CHAT, agent_slug: slug }),
    });
    assert.equal(res.status, 200);
    return (await res.json()) as Record<string, unknown>;
  };

  it('drawing the line covers the room and says so; the existing fields stay', async () => {
    const body = await put('management');
    assert.equal(body['bound_to'], 'management');
    assert.deepEqual(body['roomAccess'], { status: 'granted', covered: 3, notCovered: 1 });
    assert.deepEqual(calls, [`bound ${CHAT} management by user:marta@example.org`]);
  });

  it('the binding is written even when it gives nobody anything', async () => {
    answer = { status: 'inviter_not_available', covered: 0, notCovered: 0, detail: 'the administrator may not use the agent' };
    const body = await put('management');
    assert.equal(body['bound_to'], 'management');
    assert.equal((body['roomAccess'] as BindingRoomAccessResult).status, 'inviter_not_available');
    assert.equal(bindings.length, 1);
  });

  it('drawing it again gives the roster of now', async () => {
    await put('management');
    const body = await put('management');
    assert.equal(body['unchanged'], true);
    assert.equal(calls.filter((c) => c.startsWith('bound')).length, 2);
  });

  it('pointing it at another agent ends the first agent\'s access there', async () => {
    await put('management');
    await put('hr');
    assert.deepEqual(calls.slice(1), [`unbound ${CHAT} a-mgmt`, `bound ${CHAT} hr by user:marta@example.org`]);
  });

  it('clearing it, by PUT null or DELETE, ends the access', async () => {
    await put('management');
    await put(null);
    assert.equal(calls.at(-1), `unbound ${CHAT} a-mgmt`);
    await put('management');
    const res = await fetch(base, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel_type: 'teams', channel_key: CHAT }),
    });
    assert.equal(res.status, 200);
    assert.equal(calls.at(-1), `unbound ${CHAT} a-mgmt`);
  });
});

describe('ADR 0482 · a binding change is one step', () => {
  it('a failed audit write on a rebind answers 500, keeps the old agent and runs no follow-up', async () => {
    let bindings: Array<{ channelType: string; channelKey: string; agentId: string }> = [
      { channelType: 'teams', channelKey: CHAT, agentId: 'a-mgmt' },
    ];
    const calls: string[] = [];
    let reloads = 0;
    const store = {
      listAgents: async () => [],
      listChannelBindings: async () => bindings,
      resolveBinding: async (channelType: string, channelKey: string) =>
        bindings.find((b) => b.channelType === channelType && b.channelKey === channelKey),
      getAgentBySlug: async (slug: string) =>
        slug === 'management' ? { id: 'a-mgmt', slug } : slug === 'hr' ? { id: 'a-hr', slug } : undefined,
      createChannelBinding: async (agentId: string, input: { channelType: string; channelKey: string }) => {
        bindings = [...bindings, { ...input, agentId }];
      },
      removeChannelBinding: async (channelType: string, channelKey: string) => {
        const removed = bindings.find((b) => b.channelType === channelType && b.channelKey === channelKey);
        bindings = bindings.filter((b) => b !== removed);
        return removed;
      },
      lockChannelKey: async () => undefined,
      listBots: async () => [],
    } as unknown as ConfigStore;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      signIn(req, { email: 'marta@example.org' });
      next();
    });
    app.use(
      '/api/v1/admin/channels',
      createAdminChannelsRouter({
        getConfigStore: () => store,
        getRegistry: () => ({ reload: async () => { reloads += 1; } }) as unknown as AgentRuntimeRegistry,
        getDirectoryRegistry: () => new ChannelDirectoryRegistry(),
        getAudit: () => ({ record: async () => { throw new Error('audit down'); } }),
        roomAccess: () => ({
          onBound: async (place) => {
            calls.push(`bound ${place.chatId}`);
            return { status: 'granted', covered: 0, notCovered: 0 };
          },
          onUnbound: async (_type, chatId) => {
            calls.push(`unbound ${chatId}`);
          },
        }),
        transaction: inMemoryTransaction(() => {
          const saved = bindings;
          return () => {
            bindings = saved;
          };
        }),
      }),
    );
    const server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/v1/admin/channels/binding`;
    try {
      const rebind = await fetch(url, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channel_type: 'teams', channel_key: CHAT, agent_slug: 'hr' }),
      });
      assert.equal(rebind.status, 500);
      const drop = await fetch(url, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channel_type: 'teams', channel_key: CHAT }),
      });
      assert.equal(drop.status, 500);
      assert.deepEqual(bindings, [{ channelType: 'teams', channelKey: CHAT, agentId: 'a-mgmt' }]);
      assert.deepEqual(calls, []);
      assert.equal(reloads, 0);
    } finally {
      server.close();
    }
  });
});

describe('clearing a binding when the registry reload fails', () => {
  it('ends the room access before the reload, so the failed request leaves no grants a retry cannot find', async () => {
    let bindings: Array<{ channelType: string; channelKey: string; agentId: string }> = [
      { channelType: 'teams', channelKey: CHAT, agentId: 'a-mgmt' },
    ];
    const calls: string[] = [];
    const store = {
      listAgents: async () => [],
      listChannelBindings: async () => bindings,
      removeChannelBinding: async (channelType: string, channelKey: string) => {
        const removed = bindings.find((b) => b.channelType === channelType && b.channelKey === channelKey);
        bindings = bindings.filter((b) => b !== removed);
        return removed;
      },
      lockChannelKey: async () => undefined,
      listBots: async () => [],
    } as unknown as ConfigStore;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      signIn(req, { email: 'marta@example.org' });
      next();
    });
    app.use(
      '/api/v1/admin/channels',
      createAdminChannelsRouter({
        getConfigStore: () => store,
        getRegistry: () =>
          ({ reload: async () => { throw new Error('snapshot read failed'); } }) as unknown as AgentRuntimeRegistry,
        getDirectoryRegistry: () => new ChannelDirectoryRegistry(),
        roomAccess: () => ({
          onBound: async () => ({ status: 'granted', covered: 0, notCovered: 0 }),
          onUnbound: async (_type, chatId, agentId) => {
            calls.push(`unbound ${chatId} ${agentId}`);
          },
        }),
        transaction: inMemoryTransaction(),
      }),
    );
    const server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/v1/admin/channels/binding`;
    try {
      const cleared = await fetch(url, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channel_type: 'teams', channel_key: CHAT, agent_slug: null }),
      });
      assert.notEqual(cleared.status, 200);
      assert.deepEqual(bindings, []);
      assert.deepEqual(calls, [`unbound ${CHAT} a-mgmt`]);
    } finally {
      server.close();
    }
  });
});

describe('ADR 0482 · the room access of a removed binding ends in the binding change\'s step', () => {
  interface Harness {
    readonly url: string;
    readonly close: () => void;
    readonly calls: string[];
    readonly audits: Array<{ before: unknown; after: unknown }>;
    bindings: Array<{ channelType: string; channelKey: string; agentId: string }>;
  }

  /**
   * `seenBeforeTheStep` is what a read outside the step answers (the binding
   * as it was before a concurrent request re-pointed it); the step's own
   * reads and its delete go by `bindings`.
   */
  const start = async (opts: {
    failUnbound?: boolean;
    seenBeforeTheStep?: Array<{ channelType: string; channelKey: string; agentId: string }>;
  } = {}): Promise<Harness> => {
    const h: Harness = {
      url: '',
      close: () => undefined,
      calls: [],
      audits: [],
      bindings: [{ channelType: 'teams', channelKey: CHAT, agentId: 'a-mgmt' }],
    };
    const find = (rows: Harness['bindings'], channelType: string, channelKey: string) =>
      rows.find((b) => b.channelType === channelType && b.channelKey === channelKey);
    const store = {
      listAgents: async () => [],
      listChannelBindings: async () => opts.seenBeforeTheStep ?? h.bindings,
      resolveBinding: async (channelType: string, channelKey: string, tx?: unknown) =>
        find(tx === undefined ? (opts.seenBeforeTheStep ?? h.bindings) : h.bindings, channelType, channelKey),
      getAgentBySlug: async (slug: string) =>
        slug === 'management' ? { id: 'a-mgmt', slug } : slug === 'hr' ? { id: 'a-hr', slug } : undefined,
      lockChannelKey: async (channelType: string, channelKey: string) => {
        h.calls.push(`lock ${channelType}:${channelKey}`);
      },
      createChannelBinding: async (agentId: string, input: { channelType: string; channelKey: string }) => {
        h.bindings = [...h.bindings, { ...input, agentId }];
      },
      removeChannelBinding: async (channelType: string, channelKey: string) => {
        const removed = find(h.bindings, channelType, channelKey);
        h.bindings = h.bindings.filter((b) => b !== removed);
        return removed;
      },
      listBots: async () => [],
    } as unknown as ConfigStore;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      signIn(req, { email: 'marta@example.org' });
      next();
    });
    app.use(
      '/api/v1/admin/channels',
      createAdminChannelsRouter({
        getConfigStore: () => store,
        getRegistry: () => ({ reload: async () => { h.calls.push('registry reload'); } }) as unknown as AgentRuntimeRegistry,
        getDirectoryRegistry: () => new ChannelDirectoryRegistry(),
        getAudit: () => ({
          record: async (entry) => {
            h.audits.push({ before: entry.before, after: entry.after });
          },
        }),
        roomAccess: () => ({
          onBound: async (place, agent) => {
            h.calls.push(`bound ${place.chatId} ${agent.slug}`);
            return { status: 'inviter_not_available', covered: 0, notCovered: 0 };
          },
          onUnbound: async (_type, chatId, agentId, _actor, tx) => {
            if (opts.failUnbound) throw new Error('room access audit down');
            h.calls.push(`unbound ${chatId} ${agentId} ${tx === undefined ? 'outside the step' : 'in the step'}`);
            return async () => {
              h.calls.push('room index reload');
            };
          },
        }),
        transaction: inMemoryTransaction(() => {
          const saved = h.bindings;
          return () => {
            h.bindings = saved;
          };
        }),
      }),
    );
    const server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    return Object.assign(h, {
      url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/v1/admin/channels/binding`,
      close: () => { server.close(); },
    });
  };

  const send = (h: Harness, method: 'PUT' | 'DELETE', agentSlug?: string | null): Promise<Response> =>
    fetch(h.url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        channel_type: 'teams',
        channel_key: CHAT,
        ...(agentSlug !== undefined ? { agent_slug: agentSlug } : {}),
      }),
    });

  it('clear, DELETE and rebind: a room access that cannot be ended fails the request and keeps the binding', async () => {
    const h = await start({ failUnbound: true });
    try {
      assert.equal((await send(h, 'PUT', null)).status, 500);
      assert.equal((await send(h, 'DELETE')).status, 500);
      assert.equal((await send(h, 'PUT', 'hr')).status, 500);
      assert.deepEqual(h.bindings, [{ channelType: 'teams', channelKey: CHAT, agentId: 'a-mgmt' }]);
      assert.equal(h.calls.includes('registry reload'), false);
      assert.equal(h.calls.some((c) => c.startsWith('bound')), false);
    } finally {
      h.close();
    }
  });

  it('clear ends the access in the step and reloads the room index before the registry', async () => {
    const h = await start();
    try {
      assert.equal((await send(h, 'PUT', null)).status, 200);
      assert.deepEqual(h.calls, [`unbound ${CHAT} a-mgmt in the step`, 'room index reload', 'registry reload']);
    } finally {
      h.close();
    }
  });

  it('a rebind holds the channel key, ends the old agent\'s access in the step, then gives the new one', async () => {
    const h = await start();
    try {
      assert.equal((await send(h, 'PUT', 'hr')).status, 200);
      assert.deepEqual(h.calls, [
        `lock teams:${CHAT}`,
        `unbound ${CHAT} a-mgmt in the step`,
        'room index reload',
        'registry reload',
        `bound ${CHAT} hr`,
      ]);
      assert.deepEqual(h.audits, [{ before: { agentId: 'a-mgmt' }, after: { agentId: 'a-hr' } }]);
    } finally {
      h.close();
    }
  });

  it('audit row and room cleanup name the agent of the removed row, not one read before the step', async () => {
    // Another request re-pointed the chat from management to hr after this
    // request could have read it.
    const stale = [{ channelType: 'teams', channelKey: CHAT, agentId: 'a-mgmt' }];
    for (const method of ['DELETE', 'PUT'] as const) {
      const h = await start({ seenBeforeTheStep: stale });
      h.bindings = [{ channelType: 'teams', channelKey: CHAT, agentId: 'a-hr' }];
      try {
        assert.equal((await send(h, method, method === 'PUT' ? null : undefined)).status, 200);
        assert.deepEqual(h.audits, [{ before: { agentId: 'a-hr' }, after: { agentId: null } }]);
        assert.equal(h.calls[0], `unbound ${CHAT} a-hr in the step`);
        assert.deepEqual(h.bindings, []);
      } finally {
        h.close();
      }
    }
  });

  it('a rebind to the agent the key names by now writes nothing and still gives the roster of now', async () => {
    const h = await start({ seenBeforeTheStep: [{ channelType: 'teams', channelKey: CHAT, agentId: 'a-mgmt' }] });
    h.bindings = [{ channelType: 'teams', channelKey: CHAT, agentId: 'a-hr' }];
    try {
      const res = await send(h, 'PUT', 'hr');
      assert.equal(res.status, 200);
      assert.equal(((await res.json()) as { unchanged?: boolean }).unchanged, true);
      assert.deepEqual(h.audits, []);
      assert.deepEqual(h.calls, [`lock teams:${CHAT}`, `bound ${CHAT} hr`]);
    } finally {
      h.close();
    }
  });
});

describe('ADR-0389 item 12 · the access of a removed binding stays ended (the real room access behind the route)', () => {
  const MARTA = 'user:marta@example.org';
  const BOB = 'user:bob@example.org';
  type Binding = { channelType: string; channelKey: string; agentId: string };

  /**
   * The binding route over the real `RoomAccess`, index and router. Bindings
   * and access rows are in memory; a step that throws puts both back, as a
   * rollback does.
   */
  const start = async () => {
    const w = {
      bindings: [] as Binding[],
      rows: new Map<string, RoomAccessRow>(),
      /** Who may use the agent by its own availability. */
      mayUse: new Set([MARTA]),
      admin: 'marta@example.org',
      roster: (): ChatRoster => ({
        chatType: 'group',
        participants: ['marta', 'bob'].map((name) => ({
          userRef: { kind: 'teams-aad', id: `oid-${name}`, displayName: name, email: `${name}@example.org` },
        })),
        partial: false,
        status: 'complete',
      }),
      roomAuditFails: false,
      audits: [] as AuditEntryInput[],
    };
    const transaction = inMemoryTransaction(() => {
      const bindings = w.bindings;
      const rows = new Map(w.rows);
      return () => {
        w.bindings = bindings;
        w.rows = rows;
      };
    });
    const audit = {
      record: async (entry: AuditEntryInput) => {
        if (w.roomAuditFails && entry.action === 'agent.room_access') throw new Error('audit insert failed');
        w.audits.push(entry);
      },
    };
    const keyOf = (r: Pick<RoomAccessRow, 'chatId' | 'agentId' | 'principal' | 'how'>): string =>
      `${r.chatId}|${r.agentId}|${r.principal}|${sourceOf(r.how)}`;
    const open = (): RoomAccessRow[] => [...w.rows.values()].filter((r) => r.endedAt === null);
    const rooms: Pick<RoomAccessStore, 'openIn' | 'cover' | 'endIn' | 'endOfAgent' | 'listOpen' | 'lockRoster' | 'bindingNames'> = {
      listOpen: async () => open(),
      lockRoster: async () => undefined,
      bindingNames: async (channelType, channelKey, agentId) =>
        w.bindings.some((b) => b.channelType === channelType && b.channelKey === channelKey && b.agentId === agentId),
      openIn: async (place, agentId) =>
        open().filter((r) => place.rooms.includes(r.chatId) && (agentId === undefined || r.agentId === agentId)),
      cover: async (inputs) =>
        inputs.map((input) => {
          const row: RoomAccessRow = { ...input, createdAt: new Date(0), updatedAt: new Date(0), endedAt: null, endReason: null };
          w.rows.set(keyOf(row), row);
          return row;
        }),
      endIn: async (place, agentId, reason, principals, source) => {
        const ended: RoomAccessRow[] = [];
        for (const r of open()) {
          if (!place.rooms.includes(r.chatId) || (agentId !== undefined && r.agentId !== agentId)) continue;
          if (source !== undefined && sourceOf(r.how) !== source) continue;
          if (principals !== undefined && !principals.includes(r.principal)) continue;
          const next = { ...r, endedAt: new Date(1), endReason: reason };
          w.rows.set(keyOf(r), next);
          ended.push(next);
        }
        return ended;
      },
      endOfAgent: async () => [],
    };
    const index = new RoomAccessIndex({ store: rooms });
    const access = new RoomAccess({
      store: rooms,
      presence: { note: async () => undefined, noteUncovered: async () => undefined, presentIn: async () => [] },
      getRoster: async () => w.roster(),
      agentById: (id) => (id === 'a-mgmt' ? { id, slug: 'management' } : undefined),
      ownChannelKey: () => 'bot:mgmt',
      identityOwnerFor: () => undefined,
      mayGive: (_agentId, sender) => w.mayUse.has(sender.principal),
      onChanged: () => index.refresh(),
      audit: (entry) => audit.record(entry),
      transaction,
    });
    const find = (channelType: string, channelKey: string): Binding | undefined =>
      w.bindings.find((b) => b.channelType === channelType && b.channelKey === channelKey);
    const store = {
      listAgents: async () => [],
      listChannelBindings: async () => w.bindings,
      resolveBinding: async (channelType: string, channelKey: string) => find(channelType, channelKey),
      getAgentBySlug: async (slug: string) => (slug === 'management' ? { id: 'a-mgmt', slug } : undefined),
      lockChannelKey: async () => undefined,
      createChannelBinding: async (agentId: string, input: { channelType: string; channelKey: string }) => {
        w.bindings = [...w.bindings, { ...input, agentId }];
      },
      removeChannelBinding: async (channelType: string, channelKey: string) => {
        const removed = find(channelType, channelKey);
        w.bindings = w.bindings.filter((b) => b !== removed);
        return removed;
      },
      listBots: async () => [],
    } as unknown as ConfigStore;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      signIn(req, { email: w.admin });
      next();
    });
    app.use(
      '/api/v1/admin/channels',
      createAdminChannelsRouter({
        getConfigStore: () => store,
        getRegistry: () => ({ reload: async () => undefined }) as unknown as AgentRuntimeRegistry,
        getDirectoryRegistry: () => new ChannelDirectoryRegistry(),
        getAudit: () => audit,
        roomAccess: () => access,
        transaction,
      }),
    );
    const server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/v1/admin/channels/binding`;
    const put = (slug: string | null): Promise<Response> =>
      fetch(url, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channel_type: 'teams', channel_key: CHAT, agent_slug: slug }),
      });
    /** Is a message of `principal` in the chat answered by the agent the chat is bound to? */
    const served = (principal: string): boolean => {
      const record: RoutingAgentRecord = {
        id: 'a-mgmt',
        slug: 'management',
        displayName: 'Management',
        status: 'enabled',
        deleted: false,
        availableToEveryone: false,
        availableChannels: null,
        availablePrincipals: [...w.mayUse],
        bindable: true,
        defaultable: true,
      };
      const view: RoutingView = {
        agentById: (id) => (id === 'a-mgmt' ? record : undefined),
        agentBySlug: (slug) => (slug === 'management' ? record : undefined),
        identityOwner: () => undefined,
        bindingOwner: (channelType, key) => find(channelType, key)?.agentId,
        selectionOwner: () => undefined,
        defaultEntries: () => [],
      };
      return new ManagementRouter({
        view,
        roomAccess: (agentId, channelType, room, p) => index.giversOf(agentId, channelType, room, p),
      }).route({ channelType: 'teams', channelKey: CHAT, principal }).kind === 'agent';
    };
    const openPrincipals = (): string[] => open().map((r) => r.principal).sort();
    return { w, put, served, openPrincipals, close: () => { server.close(); } };
  };

  for (const refusal of ['roster_unavailable', 'inviter_not_available'] as const) {
    it(`a clear whose room-access audit row fails keeps binding and access; cleared again and rebound with ${refusal}, the person stays out`, async () => {
      const t = await start();
      try {
        const drawn = (await (await t.put('management')).json()) as { roomAccess?: unknown };
        assert.deepEqual(drawn.roomAccess, { status: 'granted', covered: 2, notCovered: 0 });
        assert.equal(t.served(BOB), true, 'the binding gave Bob the agent');

        // The clear ends the access in its step; the audit row of that end fails.
        t.w.roomAuditFails = true;
        assert.equal((await t.put(null)).status, 500);
        assert.equal(t.w.bindings.length, 1, 'the binding stays');
        assert.deepEqual(t.openPrincipals(), [BOB, MARTA], 'and so does the access it gave');

        // The retried clear finds the binding and ends the access.
        t.w.roomAuditFails = false;
        const cleared = await t.put(null);
        assert.equal(cleared.status, 200);
        assert.equal(((await cleared.json()) as { cleared: boolean }).cleared, true);
        assert.deepEqual(t.openPrincipals(), []);
        assert.equal(t.served(BOB), false);
        assert.ok(t.w.audits.some((a) => a.action === 'agent.room_access' && (a.after as { event?: string }).event === 'ended'));

        // Bound to the same agent again, and the new binding covers nobody.
        // Marta, who gave the old access, may still use the agent.
        if (refusal === 'roster_unavailable') {
          t.w.roster = () => {
            throw new Error('graph down');
          };
        } else {
          t.w.admin = 'olga@example.org';
        }
        const again = await t.put('management');
        assert.equal(again.status, 200);
        const body = (await again.json()) as { bound_to?: string; roomAccess?: { status: string } };
        assert.equal(body.bound_to, 'management');
        assert.equal(body.roomAccess?.status, refusal);
        assert.equal(t.w.mayUse.has(MARTA), true);
        assert.deepEqual(t.openPrincipals(), []);
        assert.equal(t.served(BOB), false, 'Bob is not let in by the access the removed binding gave');
      } finally {
        t.close();
      }
    });
  }
});
