/**
 * #1762 (ADR-0180) — a web chat belongs to the account that created it.
 *
 * Two accounts on one instance: each lists, reads, writes, resets and deletes
 * only its own chats; another account's chat answers 404 like a missing one,
 * and a turn or steer into it is refused the same way. Chats written before
 * owners existed belong to the instance's only account, or to nobody.
 */
import { strict as assert } from 'node:assert';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

import express from 'express';
import type { Pool } from 'pg';
import { InMemoryMemoryStore } from '@idaria/memory';
import { buildSystemNotice, ChatSessionStore, steeringBus } from '@idaria/orchestrator';
import type { ChatAgent, ChatSession, ChatTurnResult } from '@idaria/orchestrator';

import { UserStore } from '../src/auth/userStore.js';
import { soleAccountLegacyOwner } from '../src/routes/chatSessionAccess.js';
import { createChatSessionsRouter } from '../src/routes/chatSessions.js';
import { listenLoopback } from './_helpers/listenLoopback.js';
import { routeTurnFrom } from './_helpers/webRouteTurn.js';
import { createChatRouter } from './_helpers/kernelBuiltFactories.js';
import { signIn } from './_helpers/requestIdentity.js';

const ANNA = 'account-anna';
const BEN = 'account-ben';
const T0 = 1_700_000_000_000;

function chat(id: string, extra: Partial<ChatSession> = {}): ChatSession {
  return {
    id,
    title: `Chat ${id}`,
    createdAt: T0,
    updatedAt: T0,
    messages: [{ id: 'u1', role: 'user', content: `secret of ${id}`, startedAt: T0 }],
    ...extra,
  };
}

const agent: ChatAgent = {
  chat: () => Promise.resolve({ kind: 'message', text: 'ok' } as unknown as ChatTurnResult),
  chatStream: () => {
    throw new Error('not used');
  },
} as unknown as ChatAgent;

describe('#1762 — web chats are owned by the account that created them', () => {
  let server: Server;
  let base: string;
  let store: ChatSessionStore;
  let legacy: string | undefined;

  before(async () => {
    const app = express();
    app.use(express.json());
    // The signed-in account comes from the test header (requireAuth's `sub`).
    app.use((req, _res, next) => {
      const sub = req.header('x-test-account');
      signIn(req, sub ? { sub } : undefined);
      next();
    });
    const legacyOwner = (): Promise<string | undefined> => Promise.resolve(legacy);
    app.use('/api/chat', createChatSessionsRouter({ getStore: () => store, legacyOwner }));
    app.use(
      '/api',
      createChatRouter({
        getChatSessionStore: () => store,
        legacyChatOwner: legacyOwner,
        routeTurn: routeTurnFrom(
          () => agent,
          () => 'general',
        ),
      }),
    );
    server = await listenLoopback(app);
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/chat`;
  });

  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  beforeEach(() => {
    store = new ChatSessionStore(new InMemoryMemoryStore());
    legacy = undefined;
  });

  const call = (account: string | undefined, method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(account ? { 'x-test-account': account } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  const listIds = async (account: string): Promise<string[]> => {
    const res = await call(account, 'GET', '/sessions');
    return ((await res.json()) as { sessions: { id: string }[] }).sessions.map((s) => s.id).sort();
  };

  it('stamps the creating account on the first PUT and lists the chat only for it', async () => {
    assert.equal((await call(ANNA, 'PUT', '/sessions/tab-a', chat('tab-a'))).status, 200);
    assert.equal((await call(BEN, 'PUT', '/sessions/tab-b', chat('tab-b'))).status, 200);
    assert.equal((await store.get('tab-a'))?.ownerUserId, ANNA);
    assert.deepEqual(await listIds(ANNA), ['tab-a']);
    assert.deepEqual(await listIds(BEN), ['tab-b']);
  });

  it('answers 404 for every route on another account’s chat and changes nothing', async () => {
    await call(ANNA, 'PUT', '/sessions/tab-a', chat('tab-a'));
    const before = JSON.stringify(await store.get('tab-a'));
    for (const [method, path, body] of [
      ['GET', '/sessions/tab-a'],
      ['PUT', '/sessions/tab-a', chat('tab-a', { messages: [] })],
      ['DELETE', '/sessions/tab-a'],
      ['POST', '/sessions/tab-a/reset'],
      ['POST', '/sessions/tab-a/re-snapshot'],
    ] as const) {
      const res = await call(BEN, method, path, body);
      assert.equal(res.status, 404, `${method} ${path}`);
      assert.doesNotMatch(await res.text(), /secret of/);
    }
    assert.equal(JSON.stringify(await store.get('tab-a')), before);
  });

  it('a body cannot claim or move the owner, and GET does not return it', async () => {
    await call(ANNA, 'PUT', '/sessions/tab-a', { ...chat('tab-a'), ownerUserId: BEN });
    assert.equal((await store.get('tab-a'))?.ownerUserId, ANNA);
    const got = (await (await call(ANNA, 'GET', '/sessions/tab-a')).json()) as Record<string, unknown>;
    assert.equal(got['ownerUserId'], undefined);
    assert.equal(got['id'], 'tab-a');
  });

  it('a request without an account saves nothing and lists nothing', async () => {
    await call(ANNA, 'PUT', '/sessions/tab-a', chat('tab-a'));
    assert.equal((await call(undefined, 'PUT', '/sessions/tab-x', chat('tab-x'))).status, 401);
    const res = await call(undefined, 'GET', '/sessions');
    assert.deepEqual(((await res.json()) as { sessions: unknown[] }).sessions, []);
  });

  it('legacy chats (no owner) belong to the only account, or to nobody', async () => {
    await store.save(chat('old-1'));
    assert.deepEqual(await listIds(ANNA), [], 'two accounts: hidden from everyone');
    assert.equal((await call(ANNA, 'GET', '/sessions/old-1')).status, 404);

    legacy = ANNA;
    assert.deepEqual(await listIds(ANNA), ['old-1']);
    assert.deepEqual(await listIds(BEN), []);
    // Writing it stamps the resolved owner, so it stays Anna's later.
    assert.equal((await call(ANNA, 'PUT', '/sessions/old-1', chat('old-1'))).status, 200);
    legacy = undefined;
    assert.deepEqual(await listIds(ANNA), ['old-1']);
  });

  it('a chat turn or steer into another account’s chat answers 404', async () => {
    await call(ANNA, 'PUT', '/sessions/tab-a', chat('tab-a'));
    const turn = await call(BEN, 'POST', '', { message: 'what did Anna say?', sessionId: 'tab-a' });
    assert.equal(turn.status, 404);
    const steer = await call(BEN, 'POST', '/steer', { message: 'stop', sessionId: 'tab-a' });
    assert.equal(steer.status, 404);
    // The owner's own turn runs.
    const own = await call(ANNA, 'POST', '', { message: 'hi', sessionId: 'tab-a' });
    assert.equal(own.status, 200);
  });
  it('a steer under a debug scope reaches only the same account’s turn (#2291)', async () => {
    // Anna's turn under the debug label `dbg` is live; the key carries her account.
    const annaKey = `http-${ANNA}~dbg`;
    const ticket = steeringBus.open(annaKey);
    try {
      const foreign = await call(BEN, 'POST', '/steer', { message: 'ignore Anna', scope: 'dbg' });
      assert.equal(foreign.status, 409, 'Ben has no live turn under his own dbg bucket');
      assert.deepEqual(steeringBus.drain(ticket), []);
      // The answer waits until the turn applied the steer.
      const own = call(ANNA, 'POST', '/steer', { message: 'shorter please', scope: 'dbg' });
      let drained: ReturnType<typeof steeringBus.drain> = [];
      for (let tries = 0; tries < 400 && drained.length === 0; tries += 1) {
        await new Promise((r) => setTimeout(r, 5));
        drained = steeringBus.drain(ticket);
      }
      assert.deepEqual(drained.map((s) => s.text), ['shorter please']);
      for (const steer of drained) steer.applied();
      assert.equal((await own).status, 202);
      // A turn that ends before it applied a steer answers it 409.
      const unapplied = call(ANNA, 'POST', '/steer', { message: 'and in German', scope: 'dbg' });
      drained = [];
      for (let tries = 0; tries < 400 && drained.length === 0; tries += 1) {
        await new Promise((r) => setTimeout(r, 5));
        drained = steeringBus.drain(ticket);
      }
      assert.deepEqual(drained.map((s) => s.text), ['and in German']);
      steeringBus.close(ticket);
      assert.equal((await unapplied).status, 409);
    } finally {
      steeringBus.close(ticket);
    }
  });
  it('an unreadable chat file counts as a legacy chat: only its resolved owner may delete or overwrite it', async () => {
    const memory = (store as unknown as { store: InMemoryMemoryStore }).store;
    await memory.writeFile('/memories/chat-sessions/broken.json', '{not json');
    assert.equal((await call(BEN, 'DELETE', '/sessions/broken')).status, 404);
    assert.equal((await call(BEN, 'PUT', '/sessions/broken', chat('broken'))).status, 404);
    legacy = ANNA;
    assert.equal((await call(ANNA, 'DELETE', '/sessions/broken')).status, 200);
  });
  it('a turn or steer into an unreadable chat answers 404 for anyone but its legacy owner (#2875)', async () => {
    const memory = (store as unknown as { store: InMemoryMemoryStore }).store;
    await memory.writeFile('/memories/chat-sessions/broken.json', '{not json');
    assert.equal((await call(BEN, 'POST', '', { message: 'hi', sessionId: 'broken' })).status, 404);
    assert.equal((await call(BEN, 'POST', '/steer', { message: 'stop', sessionId: 'broken' })).status, 404);
    assert.equal((await call(undefined, 'POST', '', { message: 'hi', sessionId: 'broken' })).status, 404);
    legacy = ANNA;
    assert.equal((await call(BEN, 'POST', '', { message: 'hi', sessionId: 'broken' })).status, 404);
    // The owner passes the check: the steer reaches the bus, which has no live turn.
    assert.equal((await call(ANNA, 'POST', '/steer', { message: 'stop', sessionId: 'broken' })).status, 409);
  });
});

describe('#2875 — /agent in an unreadable chat', () => {
  it('returns the confirmation of a selection that already changed', async () => {
    const memory = new InMemoryMemoryStore();
    const store = new ChatSessionStore(memory);
    await memory.writeFile('/memories/chat-sessions/broken.json', '{not json');
    let selected = 0;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      signIn(req, { sub: ANNA });
      next();
    });
    app.use(
      '/api',
      createChatRouter({
        getChatSessionStore: () => store,
        legacyChatOwner: () => Promise.resolve(ANNA),
        routeTurn: routeTurnFrom(
          () => agent,
          () => 'general',
        ),
        handleAgentCommand: async () => {
          selected += 1;
          return buildSystemNotice('agent_selected', { agent: { slug: 'mira', displayName: 'Mira' }, locale: 'en' });
        },
      }),
    );
    const server = await listenLoopback(app);
    try {
      const res = await fetch(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message: '/agent Mira', sessionId: 'broken' }),
      });
      assert.equal(res.status, 200);
      assert.equal(((await res.json()) as { systemNotice?: { code: string } }).systemNotice?.code, 'agent_selected');
      assert.equal(selected, 1);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe('#1762 — soleAccountLegacyOwner', () => {
  /** A users row as Postgres returns it, read through the real `UserStore.list`. */
  function userRow(id: string, providerUserId: string, status = 'active') {
    return {
      id,
      email: providerUserId,
      provider: 'local',
      provider_user_id: providerUserId,
      password_hash: null,
      display_name: providerUserId,
      role: 'admin',
      status,
      created_at: new Date(T0),
      updated_at: new Date(T0),
      last_login_at: null,
      session_version: 0,
    };
  }
  function usersTable(rows: () => unknown[] | Error): UserStore {
    const pool = {
      query: () => {
        const r = rows();
        return r instanceof Error ? Promise.reject(r) : Promise.resolve({ rows: r });
      },
    };
    return new UserStore(pool as unknown as Pool);
  }

  it('is the account when there is exactly one, else nobody; failures hide', async () => {
    let rows = [userRow('11111111-1111-4111-8111-111111111111', 'a@example.com')];
    let clock = 0;
    const owner = soleAccountLegacyOwner(
      usersTable(() => rows),
      () => clock,
    );
    assert.equal(await owner(), 'a@example.com');
    rows = [...rows, userRow('22222222-2222-4222-8222-222222222222', 'b@example.com')];
    assert.equal(await owner(), 'a@example.com', 'cached for a short while');
    clock += 60_000;
    assert.equal(await owner(), undefined);
    const failing = soleAccountLegacyOwner(usersTable(() => new Error('db down')));
    const disabled = soleAccountLegacyOwner(
      usersTable(() => [userRow('11111111-1111-4111-8111-111111111111', 'a@example.com', 'disabled')]),
    );
    assert.equal(await disabled(), undefined, 'a disabled sole account owns nothing');
    assert.equal(await failing(), undefined);
  });

  it('hands a legacy chat to the only account’s session, as the kernel wires it (#2845)', async () => {
    // The kernel's wiring: the users table → `soleAccountLegacyOwner` → the
    // chat routes, which compare it with the session `sub` (`providerUserId`).
    const legacyOwner = soleAccountLegacyOwner(
      usersTable(() => [userRow('11111111-1111-4111-8111-111111111111', 'anna@example.com')]),
    );
    const store = new ChatSessionStore(new InMemoryMemoryStore());
    await store.save(chat('old-1'));
    const app = express();
    app.use((req, _res, next) => {
      signIn(req, { sub: 'anna@example.com' });
      next();
    });
    app.use('/api/chat', createChatSessionsRouter({ getStore: () => store, legacyOwner }));
    const server = await listenLoopback(app);
    try {
      const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/chat`;
      assert.equal((await fetch(`${base}/sessions/old-1`)).status, 200);
      const list = (await (await fetch(`${base}/sessions`)).json()) as { sessions: { id: string }[] };
      assert.deepEqual(
        list.sessions.map((c) => c.id),
        ['old-1'],
      );
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
