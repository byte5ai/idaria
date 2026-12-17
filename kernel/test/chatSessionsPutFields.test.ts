/**
 * What a web chat `PUT` keeps of the client's document. The admin UI PUTs the
 * whole chat after every turn, and a browser without a local copy shows only
 * what the server kept (zod strips every key the schema does not name).
 *
 * #3239: the model a turn ran on and its suggestion cards (nudges) are kept,
 * so a second device shows them too.
 *
 * idaria-admin#138: a title cut inside an emoji is stored as well-formed
 * text, so a strict JSON parser can still read the session list.
 */
import { strict as assert } from 'node:assert';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

import express from 'express';
import { InMemoryMemoryStore } from '@idaria/memory';
import { ChatSessionStore } from '@idaria/orchestrator';

import { createChatSessionsRouter } from '../src/routes/chatSessions.js';
import { listenLoopback } from './_helpers/listenLoopback.js';
import { signIn } from './_helpers/requestIdentity.js';

const ID = 'tab-fields';
const T0 = 1_700_000_000_000;

type StoredMessage = Record<string, unknown>;

describe('PUT /sessions/:id keeps the display fields of a turn', () => {
  let server: Server;
  let base: string;
  let store: ChatSessionStore;

  before(async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      signIn(req, { sub: 'account-1' });
      next();
    });
    app.use(
      '/api/chat',
      createChatSessionsRouter({ getStore: () => store, legacyOwner: () => Promise.resolve('account-1') }),
    );
    server = await listenLoopback(app);
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/chat`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    store = new ChatSessionStore(new InMemoryMemoryStore());
  });

  /** PUT a one-turn chat from the browser, then read it as a second device does. */
  async function putThenGet(
    assistant: StoredMessage,
    title = 'Reisekosten',
  ): Promise<{ title: string; messages: StoredMessage[] }> {
    const put = await fetch(`${base}/sessions/${ID}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: ID,
        title,
        createdAt: T0,
        updatedAt: T0 + 10,
        messages: [
          { id: 'u1', role: 'user', content: 'Frage', startedAt: T0 },
          { id: 'a1', role: 'assistant', content: 'Antwort', startedAt: T0 + 1, finishedAt: T0 + 2, ...assistant },
        ],
      }),
    });
    assert.equal(put.status, 200);
    const res = await fetch(`${base}/sessions/${ID}`);
    assert.equal(res.status, 200);
    const body = JSON.parse(await res.text()) as { title: string; messages: StoredMessage[] };
    return body;
  }

  it('#3239 — keeps the model and the suggestion cards, without the card action', async () => {
    const { messages } = await putThenGet({
      model: 'claude-sonnet-5-5',
      nudges: [
        {
          id: 'toolu_1',
          nudgeId: 'palaia.process-promote',
          text: 'Diesen Ablauf als Prozess speichern?',
          cta: { label: 'Speichern', toolName: 'palaia_process', arguments: { a: 1 } },
        },
      ],
    });
    const answer = messages[1];
    assert.equal(answer?.['model'], 'claude-sonnet-5-5');
    assert.deepEqual(answer?.['nudges'], [
      { id: 'toolu_1', nudgeId: 'palaia.process-promote', text: 'Diesen Ablauf als Prozess speichern?' },
    ]);
  });

  it('#3239 — drops a malformed model or nudge list, keeps the turn', async () => {
    const { messages } = await putThenGet({
      model: 42,
      nudges: [{ id: 'toolu_1', text: 'no nudgeId' }],
    });
    const answer = messages[1];
    assert.equal(answer?.['content'], 'Antwort');
    assert.equal('model' in (answer ?? {}), false);
    assert.equal('nudges' in (answer ?? {}), false);
  });

  it('idaria-admin#138 — stores a title with a lone surrogate as well-formed text', async () => {
    // The admin UI cut "… Kranich 🧾 …" after the emoji's high surrogate.
    const cut = 'Bitte prüfe die Reisekosten vom März fürs Projekt Kranich \ud83e…';
    const { title } = await putThenGet({}, cut);
    assert.equal(title, 'Bitte prüfe die Reisekosten vom März fürs Projekt Kranich \uFFFD…');
    assert.ok(!/[\uD800-\uDFFF]/u.test(title), 'no lone surrogate left');
    const list = await fetch(`${base}/sessions`);
    // A strict parser: a lone surrogate in the raw JSON would be `\ud83e` here.
    assert.ok(!/\\ud83e/i.test(await list.text()));
  });

  it('idaria-admin#138 — keeps an emoji that is whole', async () => {
    const { title } = await putThenGet({}, 'Projekt Kranich 🧾');
    assert.equal(title, 'Projekt Kranich 🧾');
  });
});
