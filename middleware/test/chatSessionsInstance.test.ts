/**
 * #2461 (ADR-0397) — the chat routes name the installation, and a write meant
 * for another installation is refused.
 *
 * The browser keys its chat cache by `instanceId` + `accountId` from the list.
 * A PUT carrying `x-idaria-instance` of another installation answers 409
 * `instance_mismatch` and stores nothing; a PUT without the header is unchanged.
 */
import { strict as assert } from 'node:assert';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

import express from 'express';
import { InMemoryMemoryStore } from '@idaria/memory';
import { ChatSessionStore } from '@idaria/orchestrator';
import type { ChatSession } from '@idaria/orchestrator';

import { createInstanceIdentity, type InstanceIdentity } from '../src/platform/instanceIdentity.js';
import { CHAT_INSTANCE_HEADER, createChatSessionsRouter } from '../src/routes/chatSessions.js';
import { listenLoopback } from './_helpers/listenLoopback.js';
import { signIn } from './_helpers/requestIdentity.js';

const ANNA = 'account-anna';
const HERE = '6f1c2b1e-0d1a-4c55-9a43-0a7f3c3e9b01';
const ELSEWHERE = '0b9e2f4c-1111-4d2e-8f00-5c6d7e8f9a0b';
const T0 = 1_700_000_000_000;

function chat(id: string): ChatSession {
  return {
    id,
    title: `Chat ${id}`,
    createdAt: T0,
    updatedAt: T0,
    messages: [{ id: 'u1', role: 'user', content: 'hello', startedAt: T0 }],
  };
}

describe('#2461 — chat routes and the installation id', () => {
  let server: Server;
  let base: string;
  let store: ChatSessionStore;
  let instance: InstanceIdentity;

  before(async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const sub = req.header('x-test-account');
      signIn(req, sub ? { sub } : undefined);
      next();
    });
    app.use(
      '/api/chat',
      createChatSessionsRouter({
        getStore: () => store,
        instance: { get: () => instance.get() },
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
    instance = { get: () => Promise.resolve(HERE) };
  });

  const put = (id: string, meantFor?: string) =>
    fetch(`${base}/sessions/${id}`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'x-test-account': ANNA,
        ...(meantFor !== undefined ? { [CHAT_INSTANCE_HEADER]: meantFor } : {}),
      },
      body: JSON.stringify(chat(id)),
    });

  it('names the installation and the caller in the list', async () => {
    const res = await fetch(`${base}/sessions`, { headers: { 'x-test-account': ANNA } });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { sessions: unknown[]; instanceId?: string; accountId?: string };
    assert.deepEqual(body, { sessions: [], instanceId: HERE, accountId: ANNA });
  });

  it('stores a write meant for this installation and acknowledges it with the id', async () => {
    const res = await put('tab-a', HERE);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; instanceId?: string; accountId?: string };
    assert.equal(body.instanceId, HERE);
    assert.equal(body.accountId, ANNA);
    assert.ok(await store.get('tab-a'));
  });

  it('refuses a write meant for another installation and stores nothing', async () => {
    const res = await put('tab-b', ELSEWHERE);
    assert.equal(res.status, 409);
    assert.equal(((await res.json()) as { error: string }).error, 'instance_mismatch');
    assert.equal(await store.get('tab-b'), null);
  });

  it('refuses an empty header as another installation', async () => {
    assert.equal((await put('tab-e', '')).status, 409);
    assert.equal(await store.get('tab-e'), null);
  });

  it('keeps a write without the header working (older clients)', async () => {
    assert.equal((await put('tab-c')).status, 200);
    assert.ok(await store.get('tab-c'));
  });

  it('fails closed when the id cannot be read', async () => {
    instance = { get: () => Promise.reject(new Error('db down')) };
    assert.equal((await put('tab-d', HERE)).status, 500);
    assert.equal(await store.get('tab-d'), null);
    const list = await fetch(`${base}/sessions`, { headers: { 'x-test-account': ANNA } });
    assert.equal(list.status, 500);
  });
});

describe('#2461 — createInstanceIdentity', () => {
  it('reads the id once and keeps it', async () => {
    let calls = 0;
    const identity = createInstanceIdentity({
      query: () => {
        calls += 1;
        return Promise.resolve({ rows: [{ instance_id: HERE }] });
      },
    });
    assert.equal(await identity.get(), HERE);
    assert.equal(await identity.get(), HERE);
    assert.equal(calls, 1);
  });

  it('repairs a missing row', async () => {
    const seen: string[] = [];
    let seeded = false;
    const identity = createInstanceIdentity({
      query: (sql) => {
        seen.push(sql.split(' ')[0] ?? '');
        if (sql.startsWith('INSERT')) seeded = true;
        return Promise.resolve({ rows: seeded ? [{ instance_id: HERE }] : [] });
      },
    });
    assert.equal(await identity.get(), HERE);
    assert.deepEqual(seen, ['SELECT', 'INSERT', 'SELECT']);
  });

  it('does not cache a failed read', async () => {
    let fail = true;
    const identity = createInstanceIdentity({
      query: () => (fail ? Promise.reject(new Error('down')) : Promise.resolve({ rows: [{ instance_id: HERE }] })),
    });
    await assert.rejects(identity.get());
    fail = false;
    assert.equal(await identity.get(), HERE);
  });

  it('without a database, keeps one id for the life of the process', async () => {
    const identity = createInstanceIdentity(undefined);
    const first = await identity.get();
    assert.match(first, /^[0-9a-f-]{36}$/);
    assert.equal(await identity.get(), first);
    assert.notEqual(await createInstanceIdentity(undefined).get(), first);
  });
});
