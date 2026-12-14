/**
 * The administrator is `admin` in code — the avatar path stored with an
 * agent's answer in a web chat moved with the administrator routes. A chat
 * stored before the rename must keep working: it reads with the current path,
 * the stored document is rewritten once, and the client can save it again
 * (the chat route accepts only the kernel's current avatar path).
 *
 * The former path is spelled here only to store a chat in the old shape.
 */

import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';

import express from 'express';

import { InMemoryMemoryStore } from '@idaria/memory';
import { agentAvatarUrl, ChatSessionStore } from '@idaria/orchestrator';

import { createChatSessionsRouter } from '../src/routes/chatSessions.js';
import { listenLoopback } from './_helpers/listenLoopback.js';
import { signIn } from './_helpers/requestIdentity.js';

const ID = '04cd6537-9b80-4403-a213-d97260d7c9a3';
const T0 = 1_700_000_000_000;
const OLD_URL = '/api/v1/operator/agents/belegbert/identity/avatar?v=etag-1';
const NEW_URL = '/api/v1/admin/agents/belegbert/identity/avatar?v=etag-1';
const DOC = `/memories/chat-sessions/${ID}.json`;
const JOURNAL = `/memories/chat-sessions/${ID}.deliveries.jsonl`;

function speaker(avatarUrl: string): Record<string, unknown> {
  return { kind: 'agent', agentId: 'a-1', slug: 'belegbert', displayName: 'Belegbert', avatarUrl };
}

function oldChat(): Record<string, unknown> {
  return {
    id: ID,
    title: 'Belege',
    createdAt: T0,
    updatedAt: T0,
    ownerUserId: 'account-1',
    messages: [
      // The text mentions the old route; only the speaker's path may move.
      { id: 'u1', role: 'user', content: `Was ist ${OLD_URL}?`, startedAt: T0, finishedAt: T0 },
      {
        id: 'a1',
        role: 'assistant',
        content: 'Ein Avatar.',
        startedAt: T0,
        finishedAt: T0,
        speaker: speaker(OLD_URL),
        contributions: [{ id: 'c1', speaker: speaker(OLD_URL), text: 'Stimmt.', status: 'delivered' }],
      },
    ],
  };
}

async function storeWithOldChat(): Promise<{ memory: InMemoryMemoryStore; store: ChatSessionStore }> {
  const memory = new InMemoryMemoryStore();
  await memory.writeFile(DOC, JSON.stringify(oldChat(), null, 2));
  return { memory, store: new ChatSessionStore(memory) };
}

function avatarOf(message: unknown): unknown {
  return ((message as { speaker?: { avatarUrl?: unknown } }).speaker ?? {}).avatarUrl;
}

function contributionAvatars(message: unknown): unknown[] {
  return ((message as { contributions?: unknown[] }).contributions ?? []).map(avatarOf);
}

describe('web chats stored before the administrator routes moved', () => {
  it('the path the kernel writes today is the one the old path is moved to', () => {
    assert.equal(agentAvatarUrl('belegbert', 'etag-1'), NEW_URL);
  });

  it('a chat opened before the sweep reads with the current avatar path', async () => {
    const { store } = await storeWithOldChat();
    const chat = await store.get(ID);
    assert.equal(avatarOf(chat?.messages[1]), NEW_URL);
    assert.deepEqual(contributionAvatars(chat?.messages[1]), [NEW_URL]);
    assert.equal(chat?.messages[0]?.content, `Was ist ${OLD_URL}?`, 'message text is never rewritten');
  });

  it('the sweep of the first list rewrites the stored document once', async () => {
    const { memory, store } = await storeWithOldChat();
    await store.list();
    const stored = JSON.parse(await memory.readFile(DOC)) as { messages: unknown[] };
    assert.equal(avatarOf(stored.messages[1]), NEW_URL);
    assert.equal((stored.messages[0] as { content: string }).content, `Was ist ${OLD_URL}?`);

    const text = await memory.readFile(DOC);
    await new ChatSessionStore(memory).list();
    assert.equal(await memory.readFile(DOC), text, 'a second sweep changes nothing');
  });

  it('a delivery still in the journal is moved with the document', async () => {
    const { memory, store } = await storeWithOldChat();
    const delivery = { id: 'd1', role: 'assistant', content: 'Erinnerung', startedAt: T0, finishedAt: T0, speaker: speaker(OLD_URL) };
    await memory.writeFile(JOURNAL, `${JSON.stringify({ message: delivery, at: T0 + 5 })}\n`);

    await store.list();

    const stored = JSON.parse(await memory.readFile(DOC)) as { messages: unknown[] };
    assert.deepEqual(stored.messages.map(avatarOf), [undefined, NEW_URL, NEW_URL]);
    assert.equal(await memory.fileExists(JOURNAL), false, 'the journal was merged into the document');
  });

  it('a chat without an old path is not written by the sweep', async () => {
    const memory = new InMemoryMemoryStore();
    const chat = oldChat();
    const answer = (chat['messages'] as Record<string, unknown>[])[1]!;
    answer['speaker'] = speaker(NEW_URL);
    answer['contributions'] = [{ id: 'c1', speaker: speaker(NEW_URL), text: 'Stimmt.', status: 'delivered' }];
    const text = JSON.stringify(chat);
    await memory.writeFile(DOC, text);
    await new ChatSessionStore(memory).list();
    assert.equal(await memory.readFile(DOC), text);
  });

  it('the client can save an old chat again without losing its speakers', async () => {
    const { memory, store } = await storeWithOldChat();
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      signIn(req, { sub: 'account-1' });
      next();
    });
    app.use('/api/chat', createChatSessionsRouter({ getStore: () => store, legacyOwner: () => Promise.resolve('account-1') }));
    const server: Server = await listenLoopback(app);
    const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/chat/sessions/${ID}`;
    const put = (body: unknown): Promise<Response> =>
      fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const storedSpeakers = async (): Promise<unknown[]> =>
      (JSON.parse(await memory.readFile(DOC)) as { messages: unknown[] }).messages.map(avatarOf);
    try {
      const read = (await (await fetch(url)).json()) as { messages: unknown[] };
      assert.equal(avatarOf(read.messages[1]), NEW_URL);
      assert.deepEqual(contributionAvatars(read.messages[1]), [NEW_URL]);

      const saved = await put(read);
      assert.equal(saved.status, 200, await saved.text());
      assert.deepEqual(await storedSpeakers(), [undefined, NEW_URL], 'the speaker is kept');
      const kept = (JSON.parse(await memory.readFile(DOC)) as { messages: unknown[] }).messages[1];
      assert.deepEqual(contributionAvatars(kept), [NEW_URL], 'and so is what a colleague answered');

      // What the move prevents: the route drops a speaker whose path it does
      // not know, so a client sending the former path back loses it.
      const { ownerUserId: _owner, ...old } = oldChat();
      assert.equal((await put(old)).status, 200);
      assert.deepEqual(await storedSpeakers(), [undefined, undefined]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
