/**
 * The web chat's server-side stop: `POST /api/chat/stop` and the chat reset
 * abort the running streamed turn of that chat with a `TurnStoppedError` on
 * the turn's abort signal; a closed connection (reload, closed tab) does not.
 */
import { strict as assert } from 'node:assert';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

import express from 'express';
import { InMemoryMemoryStore } from '@idaria/memory';
import { ChatSessionStore, isTurnStoppedError, turnContext } from '@idaria/orchestrator';
import type { ChatAgent, ChatSession, ChatStreamEvent } from '@idaria/orchestrator';

import { createChatSessionsRouter } from '../src/routes/chatSessions.js';
import { CHAT_RESET_STOP_WAIT_MS, RunningChatTurns } from '../src/routes/chatTurnStop.js';
import { listenLoopback } from './_helpers/listenLoopback.js';
import { routeTurnFrom } from './_helpers/webRouteTurn.js';
import { createChatRouter } from './_helpers/kernelBuiltFactories.js';
import { signIn } from './_helpers/requestIdentity.js';

const ANNA = 'account-anna';
const BEN = 'account-ben';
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

/** What the scripted agent saw of its turn. */
interface Seen {
  signal?: AbortSignal;
  started: Promise<void>;
  markStarted: () => void;
}

function newSeen(): Seen {
  let markStarted: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  return { started, markStarted };
}

/**
 * Streams one delta, then waits for the turn's abort signal (or 2 s) and ends
 * with a stopped `done` when it was stopped, an ordinary one otherwise.
 */
function waitingAgent(seen: () => Seen, holdsContentUntilVerdict = false): ChatAgent {
  return {
    holdsContentUntilVerdict,
    chat: () => {
      throw new Error('not used');
    },
    chatStream: () =>
      (async function* gen(): AsyncGenerator<ChatStreamEvent> {
        const current = seen();
        current.signal = turnContext.current()?.abortSignal;
        yield { type: 'text_delta', text: 'partial' };
        current.markStarted();
        await new Promise<void>((resolve) => {
          if (current.signal?.aborted === true) {
            resolve();
            return;
          }
          const timer = setTimeout(resolve, 2_000);
          current.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            resolve();
          });
        });
        const stopped = current.signal?.aborted === true && isTurnStoppedError(current.signal.reason);
        yield {
          type: 'done',
          answer: stopped ? 'partial' : 'full answer',
          toolCalls: 0,
          iterations: 1,
          ...(stopped ? { stopped: true as const } : {}),
        };
      })(),
  } as unknown as ChatAgent;
}

describe('web chat stop', () => {
  let server: Server;
  let base: string;
  let store: ChatSessionStore;
  let seen: Seen;
  let holds = false;
  /** Runs while the route resolves the turn's agent, before the turn starts. */
  let onRoute: (() => void) | undefined;
  const turns = new RunningChatTurns();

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
        stopRunningTurn: (id) => turns.stop(id, CHAT_RESET_STOP_WAIT_MS),
      }),
    );
    app.use(
      '/api',
      createChatRouter({
        getChatSessionStore: () => store,
        runningTurns: turns,
        routeTurn: routeTurnFrom(
          () => waitingAgent(() => seen, holds),
          () => 'general',
          () => onRoute?.(),
        ),
      }),
    );
    server = await listenLoopback(app);
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api`;
  });

  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  beforeEach(async () => {
    store = new ChatSessionStore(new InMemoryMemoryStore());
    seen = newSeen();
    holds = false;
    onRoute = undefined;
    await store.saveFromClient(chat('tab-a'), { viewer: ANNA, legacyOwner: undefined });
  });

  const post = (account: string, path: string, body: unknown, signal?: AbortSignal) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-account': account },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });

  const events = async (res: Response): Promise<Array<Record<string, unknown>>> =>
    (await res.text())
      .split('\n')
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as Record<string, unknown>);

  it('stops the running turn; the stream ends with the stopped done', async () => {
    const streaming = post(ANNA, '/chat/stream', { message: 'go', sessionId: 'tab-a' });
    await seen.started;
    const stop = await post(ANNA, '/chat/stop', { sessionId: 'tab-a' });
    assert.equal(stop.status, 200);
    assert.deepEqual(await stop.json(), { status: 'stopped' });
    assert.equal(seen.signal?.aborted, true);
    assert.ok(isTurnStoppedError(seen.signal?.reason));
    assert.equal((seen.signal?.reason as { keepText: boolean }).keepText, true);
    const done = (await events(await streaming)).find((e) => e['type'] === 'done');
    assert.equal(done?.['stopped'], true);
    assert.equal(done?.['answer'], 'partial');
    assert.equal(turns.isRunning('tab-a'), false);
  });

  it('keeps no text of a turn whose agent holds its text until a verdict', async () => {
    holds = true;
    const streaming = post(ANNA, '/chat/stream', { message: 'go', sessionId: 'tab-a' });
    await seen.started;
    await post(ANNA, '/chat/stop', { sessionId: 'tab-a' });
    assert.equal((seen.signal?.reason as { keepText: boolean }).keepText, false);
    await (await streaming).text();
  });

  it('stops a turn whose stop arrives while its agent is still being resolved', async () => {
    let stopped: Promise<Response> | undefined;
    onRoute = () => {
      stopped = post(ANNA, '/chat/stop', { sessionId: 'tab-a' });
    };
    const done = (await events(await post(ANNA, '/chat/stream', { message: 'go', sessionId: 'tab-a' }))).find(
      (e) => e['type'] === 'done',
    );
    assert.deepEqual(await stopped?.then((r) => r.json()), { status: 'stopped' });
    assert.ok(isTurnStoppedError(seen.signal?.reason), 'the stop reached the turn');
    assert.equal(done?.['stopped'], true);
  });

  it('answers not_running when no turn runs', async () => {
    const stop = await post(ANNA, '/chat/stop', { sessionId: 'tab-a' });
    assert.deepEqual(await stop.json(), { status: 'not_running' });
  });

  it('refuses to stop a turn in another account’s chat', async () => {
    const streaming = post(ANNA, '/chat/stream', { message: 'go', sessionId: 'tab-a' });
    await seen.started;
    const stop = await post(BEN, '/chat/stop', { sessionId: 'tab-a' });
    assert.equal(stop.status, 404);
    assert.equal(seen.signal?.aborted, false);
    await post(ANNA, '/chat/stop', { sessionId: 'tab-a' });
    await (await streaming).text();
  });

  it('a closed connection does not stop the turn', async () => {
    const client = new AbortController();
    const streaming = post(ANNA, '/chat/stream', { message: 'go', sessionId: 'tab-a' }, client.signal);
    await seen.started;
    const res = await streaming;
    client.abort();
    await res.text().catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(seen.signal?.aborted, false, 'a reload or closed tab keeps the turn running');
    assert.equal(turns.isRunning('tab-a'), true);
    await post(ANNA, '/chat/stop', { sessionId: 'tab-a' });
  });

  it('a chat reset stops the running turn before it clears the chat', async () => {
    const streaming = post(ANNA, '/chat/stream', { message: 'go', sessionId: 'tab-a' });
    await seen.started;
    const reset = await post(ANNA, '/chat/sessions/tab-a/reset', {});
    assert.equal(reset.status, 200);
    assert.ok(isTurnStoppedError(seen.signal?.reason));
    assert.equal(turns.isRunning('tab-a'), false, 'the turn ended before the reset answered');
    assert.equal((await store.get('tab-a'))?.messages.length, 0);
    await (await streaming).text();
  });
});
