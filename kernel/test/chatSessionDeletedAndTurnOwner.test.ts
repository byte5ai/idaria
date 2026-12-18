/**
 * Two rules of a web chat's lifetime on the server.
 *
 * A chat its owner deleted stays deleted: a tab that still shows it gets
 * `410 chat_deleted` for a turn and for a save, and the chat is not created
 * again. Another account learns nothing (`404 not_found`).
 *
 * A chat started through the chat API alone is stored on its first turn, with
 * the caller as owner and the pin to the answering agent, so it is owned and
 * pinned like a chat the web client saved first.
 */
import { strict as assert } from 'node:assert';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

import express from 'express';
import { InMemoryMemoryStore } from '@idaria/memory';
import {
  ChatSessionDeletedError,
  ChatSessionNotOwnedError,
  ChatSessionStore,
  type ChatAgent,
  type ChatSession,
  type SessionConfigSnapshot,
} from '@idaria/orchestrator';

import { createChatSessionsRouter } from '../src/routes/chatSessions.js';
import { chatSessionRefusal, chatSessionUse } from '../src/routes/chatSessionAccess.js';
import { listenLoopback } from './_helpers/listenLoopback.js';
import { routeTurnFrom } from './_helpers/webRouteTurn.js';
import { createChatRouter } from './_helpers/kernelBuiltFactories.js';
import { signIn, signedInRequest } from './_helpers/requestIdentity.js';

const ANNA = 'anna@example.com';
const BEN = 'ben@example.com';
const CHAT = '0f8e2c1a-1b2c-4d5e-8f90-123456789abc';

function snapshotFor(slug: string): SessionConfigSnapshot {
  return { agentSlug: slug, agentId: `id-${slug}`, pluginIds: [], toolIds: [], memoryScope: [], capturedAt: 1 };
}

function clientCopy(id: string, title = 'Travel costs'): ChatSession {
  return {
    id,
    title,
    createdAt: 1,
    updatedAt: 2,
    messages: [{ id: 'm1', role: 'user', content: 'I will send you my travel costs.', startedAt: 1 }],
  };
}

const init = (slug: string, title = 'first message') => ({
  title,
  snapshot: () => Promise.resolve(snapshotFor(slug)),
});

describe('ChatSessionStore · a deleted chat', () => {
  let store: ChatSessionStore;

  beforeEach(() => {
    store = new ChatSessionStore(new InMemoryMemoryStore());
  });

  it('refuses the owner’s save of a chat they deleted and does not create it again', async () => {
    await store.saveFromClient(clientCopy(CHAT), { viewer: ANNA, legacyOwner: undefined });
    await store.delete(CHAT, { deletedBy: ANNA });

    await assert.rejects(
      store.saveFromClient(clientCopy(CHAT), { viewer: ANNA, legacyOwner: undefined }),
      ChatSessionDeletedError,
    );
    assert.equal(await store.get(CHAT), null);
    assert.deepEqual(await store.list({ viewer: ANNA, legacyOwner: undefined }), []);
  });

  it('answers another account like a chat that is not theirs', async () => {
    await store.saveFromClient(clientCopy(CHAT), { viewer: ANNA, legacyOwner: undefined });
    await store.delete(CHAT, { deletedBy: ANNA });

    assert.equal(await store.deletionSeenBy(CHAT, ANNA), 'deleted');
    assert.equal(await store.deletionSeenBy(CHAT, BEN), 'hidden');
    await assert.rejects(
      store.saveFromClient(clientCopy(CHAT), { viewer: BEN, legacyOwner: undefined }),
      ChatSessionNotOwnedError,
    );
    assert.equal(await store.get(CHAT), null);
  });

  it('remembers only a chat that was stored', async () => {
    await store.delete(CHAT, { deletedBy: ANNA });
    assert.equal(await store.deletionSeenBy(CHAT, ANNA), null);
    const stored = await store.saveFromClient(clientCopy(CHAT), { viewer: ANNA, legacyOwner: undefined });
    assert.equal(stored.ownerUserId, ANNA);
  });

  it('leaves the id free after a removal that is not the owner’s delete', async () => {
    await store.saveFromClient(clientCopy(CHAT), { viewer: ANNA, legacyOwner: undefined });
    await store.delete(CHAT);
    assert.equal(await store.deletionSeenBy(CHAT, ANNA), null);
    await store.saveFromClient(clientCopy(CHAT), { viewer: ANNA, legacyOwner: undefined });
    assert.notEqual(await store.get(CHAT), null);
  });

  it('does not open a deleted chat for a turn', async () => {
    await store.saveFromClient(clientCopy(CHAT), { viewer: ANNA, legacyOwner: undefined });
    await store.delete(CHAT, { deletedBy: ANNA });

    assert.deepEqual(await store.openForTurn(CHAT, { viewer: ANNA, legacyOwner: undefined }, init('a')), {
      kind: 'deleted',
    });
    assert.deepEqual(await store.openForTurn(CHAT, { viewer: BEN, legacyOwner: undefined }, init('a')), {
      kind: 'not_owned',
    });
    assert.equal(await store.get(CHAT), null);
  });

  it('keeps the marker out of the chat list', async () => {
    await store.saveFromClient(clientCopy(CHAT), { viewer: ANNA, legacyOwner: undefined });
    await store.saveFromClient(clientCopy('other-chat'), { viewer: ANNA, legacyOwner: undefined });
    await store.delete(CHAT, { deletedBy: ANNA });
    const listed = await store.list({ viewer: ANNA, legacyOwner: undefined });
    assert.deepEqual(listed.map((s) => s.id), ['other-chat']);
  });
});

describe('ChatSessionStore.openForTurn', () => {
  let store: ChatSessionStore;

  beforeEach(() => {
    store = new ChatSessionStore(new InMemoryMemoryStore());
  });

  it('creates a chat that is not stored yet, owned by the caller and pinned', async () => {
    const opening = await store.openForTurn(CHAT, { viewer: ANNA, legacyOwner: undefined }, init('agent-1', 'Which receipts?'));
    assert.equal(opening.kind, 'ok');
    assert.equal(opening.kind === 'ok' && opening.created, true);

    const stored = await store.get(CHAT);
    assert.equal(stored?.ownerUserId, ANNA);
    assert.equal(stored?.snapshot?.agentSlug, 'agent-1');
    assert.equal(stored?.title, 'Which receipts?');
    assert.deepEqual(stored?.messages, []);
  });

  it('keeps the first pin and the first owner', async () => {
    await store.openForTurn(CHAT, { viewer: ANNA, legacyOwner: undefined }, init('agent-1'));

    const again = await store.openForTurn(CHAT, { viewer: ANNA, legacyOwner: undefined }, init('agent-2'));
    assert.equal(again.kind === 'ok' && again.snapshot.agentSlug, 'agent-1');
    assert.equal(again.kind === 'ok' && again.created, false);

    assert.deepEqual(await store.openForTurn(CHAT, { viewer: BEN, legacyOwner: undefined }, init('agent-1')), {
      kind: 'not_owned',
    });
    assert.equal((await store.get(CHAT))?.ownerUserId, ANNA);
  });

  it('pins a stored chat without a pin and leaves its content alone', async () => {
    await store.saveFromClient(clientCopy(CHAT), { viewer: ANNA, legacyOwner: undefined });
    const opening = await store.openForTurn(CHAT, { viewer: ANNA, legacyOwner: undefined }, init('agent-1'));
    assert.equal(opening.kind === 'ok' && opening.created, false);
    const stored = await store.get(CHAT);
    assert.equal(stored?.snapshot?.agentSlug, 'agent-1');
    assert.equal(stored?.title, 'Travel costs');
    assert.equal(stored?.messages.length, 1);
  });

  it('creates nothing without an account or for an id a new chat may not have', async () => {
    assert.deepEqual(await store.openForTurn(CHAT, { viewer: undefined, legacyOwner: undefined }, init('a')), {
      kind: 'missing',
    });
    assert.deepEqual(await store.openForTurn('Upper-Case', { viewer: ANNA, legacyOwner: undefined }, init('a')), {
      kind: 'missing',
    });
    assert.equal(await store.get(CHAT), null);
    assert.equal(await store.get('Upper-Case'), null);
  });

  it('mirrors the turn into the created chat and keeps it through the purge of leaked transcripts', async () => {
    // Not a web-shaped id: with only server-written messages the document
    // has the shape of a leaked transcript, and its owner tells it apart.
    const id = 'api-chat-1';
    await store.openForTurn(id, { viewer: ANNA, legacyOwner: undefined }, init('agent-1'));
    await store.appendTurnFromServer(id, {
      userMessage: 'Which receipts do I need?',
      assistantMessage: 'The originals.',
      startedAt: 10,
      finishedAt: 20,
    });
    assert.deepEqual(await store.purgeServerMirrored(), []);
    const stored = await store.get(id);
    assert.deepEqual(stored?.messages.map((m) => m.content), ['Which receipts do I need?', 'The originals.']);
  });
});

describe('chatSessionUse · a deleted chat', () => {
  it('answers the owner `deleted` and everyone else `not_found`', async () => {
    const store = new ChatSessionStore(new InMemoryMemoryStore());
    await store.saveFromClient(clientCopy(CHAT), { viewer: ANNA, legacyOwner: undefined });
    await store.delete(CHAT, { deletedBy: ANNA });

    assert.equal(await chatSessionUse(signedInRequest({ sub: ANNA }), store, CHAT, undefined), 'deleted');
    assert.equal(await chatSessionUse(signedInRequest({ sub: BEN }), store, CHAT, undefined), 'not_found');
    assert.equal(await chatSessionUse(signedInRequest(undefined), store, CHAT, undefined), 'not_found');
  });

  it('maps `deleted` to 410 chat_deleted', () => {
    const refusal = chatSessionRefusal('deleted', CHAT);
    assert.equal(refusal.status, 410);
    assert.equal(refusal.error, 'chat_deleted');
  });
});

describe('chat routes · deleted chats and chats started through the chat API', () => {
  let server: Server;
  let base: string;
  let store: ChatSessionStore;
  let agentRuns: string[];

  const agent = (slug: string): ChatAgent =>
    ({
      chat: () => {
        agentRuns.push(slug);
        return Promise.resolve({ kind: 'message', text: `hello from ${slug}` });
      },
      chatStream: async function* () {
        agentRuns.push(slug);
        return undefined;
      },
    }) as unknown as ChatAgent;

  const agents = new Map<string, ChatAgent>();

  const call = (account: string, method: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-test-account': account },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  const errorOf = async (res: Response): Promise<string | undefined> =>
    ((await res.json()) as { error?: string }).error;

  before(async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const sub = req.header('x-test-account');
      signIn(req, sub ? { sub } : undefined);
      next();
    });
    app.use(
      '/api',
      createChatRouter({
        legacyChatOwner: () => Promise.resolve(undefined),
        getChatSessionStore: () => store,
        routeTurn: routeTurnFrom((slug) => agents.get(slug)),
        snapshotForAgent: (slug) => snapshotFor(slug),
      }),
    );
    app.use(
      '/api/chat',
      createChatSessionsRouter({ getStore: () => store, legacyOwner: () => Promise.resolve(undefined) }),
    );
    server = await listenLoopback(app);
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/chat`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    store = new ChatSessionStore(new InMemoryMemoryStore());
    agentRuns = [];
    agents.clear();
    agents.set('agent-1', agent('agent-1'));
    agents.set('agent-2', agent('agent-2'));
  });

  it('refuses a turn and a save from a tab that still shows a chat deleted elsewhere', async () => {
    // Tab 1 creates the chat and runs its first turn.
    assert.equal((await call(ANNA, 'PUT', `/sessions/${CHAT}`, clientCopy(CHAT))).status, 200);
    assert.equal(
      (await call(ANNA, 'POST', '', { sessionId: CHAT, agentSlug: 'agent-1', message: 'I will send my costs.' })).status,
      200,
    );
    // Tab 2 deletes it.
    assert.equal((await call(ANNA, 'DELETE', `/sessions/${CHAT}`)).status, 200);
    agentRuns = [];

    // Tab 1, not reloaded: the next turn carries no agent and the save its old copy.
    const turn = await call(ANNA, 'POST', '', { sessionId: CHAT, message: 'Here they are.' });
    assert.equal(turn.status, 410);
    assert.equal(await errorOf(turn), 'chat_deleted');
    const stream = await call(ANNA, 'POST', '/stream', { sessionId: CHAT, message: 'Here they are.' });
    assert.equal(stream.status, 410);
    assert.equal(await errorOf(stream), 'chat_deleted');
    const save = await call(ANNA, 'PUT', `/sessions/${CHAT}`, clientCopy(CHAT));
    assert.equal(save.status, 410);
    assert.equal(await errorOf(save), 'chat_deleted');

    assert.deepEqual(agentRuns, []);
    assert.equal(await store.get(CHAT), null);
    const list = (await (await call(ANNA, 'GET', '/sessions')).json()) as { sessions: unknown[] };
    assert.deepEqual(list.sessions, []);
    assert.equal((await call(ANNA, 'GET', `/sessions/${CHAT}`)).status, 404);
  });

  it('tells another account nothing about a deleted chat', async () => {
    await call(ANNA, 'PUT', `/sessions/${CHAT}`, clientCopy(CHAT));
    await call(ANNA, 'DELETE', `/sessions/${CHAT}`);

    const turn = await call(BEN, 'POST', '', { sessionId: CHAT, agentSlug: 'agent-1', message: 'hello' });
    assert.equal(turn.status, 404);
    assert.equal(await errorOf(turn), 'not_found');
    const save = await call(BEN, 'PUT', `/sessions/${CHAT}`, clientCopy(CHAT));
    assert.equal(save.status, 404);
    assert.deepEqual(agentRuns, []);
    assert.equal(await store.get(CHAT), null);
  });

  it('keeps deleting a missing or already deleted chat idempotent', async () => {
    assert.equal((await call(ANNA, 'DELETE', `/sessions/${CHAT}`)).status, 200);
    // Never stored: the id is still free.
    assert.equal((await call(ANNA, 'PUT', `/sessions/${CHAT}`, clientCopy(CHAT))).status, 200);
    assert.equal((await call(ANNA, 'DELETE', `/sessions/${CHAT}`)).status, 200);
    assert.equal((await call(ANNA, 'DELETE', `/sessions/${CHAT}`)).status, 200);
    assert.equal((await call(ANNA, 'PUT', `/sessions/${CHAT}`, clientCopy(CHAT))).status, 410);
  });

  it('stores a chat started through POST /chat with its owner and agent pin', async () => {
    const first = await call(ANNA, 'POST', '', {
      sessionId: CHAT,
      agentSlug: 'agent-1',
      message: 'Which receipts do I need for a travel expense report?',
    });
    assert.equal(first.status, 200);

    const got = await call(ANNA, 'GET', `/sessions/${CHAT}`);
    assert.equal(got.status, 200);
    const body = (await got.json()) as ChatSession;
    assert.equal(body.snapshot?.agentSlug, 'agent-1');
    assert.equal(body.title, 'Which receipts do I need for a travel expense report?');
    assert.equal('ownerUserId' in body, false);
    assert.equal((await store.get(CHAT))?.ownerUserId, ANNA);

    const otherAgent = await call(ANNA, 'POST', '', { sessionId: CHAT, agentSlug: 'agent-2', message: 'And abroad?' });
    assert.equal(otherAgent.status, 409);
    assert.equal(await errorOf(otherAgent), 'agent_mismatch');

    const otherAccount = await call(BEN, 'POST', '', { sessionId: CHAT, agentSlug: 'agent-1', message: 'My last question?' });
    assert.equal(otherAccount.status, 404);
    assert.equal(await errorOf(otherAccount), 'not_found');
    assert.equal((await call(BEN, 'GET', `/sessions/${CHAT}`)).status, 404);

    assert.deepEqual(agentRuns, ['agent-1']);
  });

  it('stores a chat started through POST /chat/stream the same way', async () => {
    const first = await call(ANNA, 'POST', '/stream', { sessionId: CHAT, agentSlug: 'agent-1', message: 'Hello there' });
    assert.equal(first.status, 200);
    await first.text();

    const stored = await store.get(CHAT);
    assert.equal(stored?.ownerUserId, ANNA);
    assert.equal(stored?.snapshot?.agentSlug, 'agent-1');

    const otherAgent = await call(ANNA, 'POST', '/stream', { sessionId: CHAT, agentSlug: 'agent-2', message: 'again' });
    assert.equal(otherAgent.status, 409);
    const otherAccount = await call(BEN, 'POST', '/stream', { sessionId: CHAT, agentSlug: 'agent-1', message: 'again' });
    assert.equal(otherAccount.status, 404);
  });

  it('stores nothing for a turn no agent answers', async () => {
    const notice = await call(ANNA, 'POST', '', { sessionId: CHAT, message: 'hello' });
    assert.equal(notice.status, 200);
    assert.equal(await store.get(CHAT), null);
  });

  it('lets the web client save the chat after the turn created it, keeping pin and owner', async () => {
    await call(ANNA, 'POST', '', { sessionId: CHAT, agentSlug: 'agent-1', message: 'Hello' });
    const save = await call(ANNA, 'PUT', `/sessions/${CHAT}`, clientCopy(CHAT, 'Renamed'));
    assert.equal(save.status, 200);
    const stored = await store.get(CHAT);
    assert.equal(stored?.title, 'Renamed');
    assert.equal(stored?.ownerUserId, ANNA);
    assert.equal(stored?.snapshot?.agentSlug, 'agent-1');
  });

  it('cuts the title of a created chat to one short line', async () => {
    await call(ANNA, 'POST', '', {
      sessionId: CHAT,
      agentSlug: 'agent-1',
      message: `\n  ${'word '.repeat(40)}\nsecond line`,
    });
    const title = (await store.get(CHAT))?.title ?? '';
    assert.equal(Array.from(title).length, 60);
    assert.equal(title.endsWith('…'), true);
    assert.equal(title.includes('second'), false);
  });
});
