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

import type { ConfigStore, AgentRuntimeRegistry } from '@idaria/orchestrator';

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
        bindings = bindings.filter((b) => !(b.channelType === channelType && b.channelKey === channelKey));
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
        bindings = bindings.filter((b) => !(b.channelType === channelType && b.channelKey === channelKey));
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
        bindings = bindings.filter((b) => !(b.channelType === channelType && b.channelKey === channelKey));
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
