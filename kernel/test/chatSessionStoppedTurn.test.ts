/**
 * A stopped web chat turn is the same in the chat and in the agent's memory:
 * the session logger mirrors the shown text, marked `stopped`, once (not as a
 * second copy of the question when the client already saved the same turn);
 * the transcript keeps the text with the stop marker; a client save keeps
 * the mark; and the CLI's replayed tail carries the marker too.
 */
import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import type { AddressInfo } from 'node:net';

import express from 'express';
import { InMemoryMemoryStore } from '@idaria/memory';
import { ChatSessionStore, SessionLogger } from '@idaria/orchestrator';
import type { ChatMessage } from '@idaria/orchestrator';
import { chatSessionTailTurns } from '../packages/harness-agent-runtime/src/chatSessionStore.js';
import { TOOL_RUNNING_AT_STOP } from '../packages/harness-agent-runtime/src/turnStop.js';

import { createChatSessionsRouter } from '../src/routes/chatSessions.js';
import { listenLoopback } from './_helpers/listenLoopback.js';
import { signIn } from './_helpers/requestIdentity.js';

const SESSION = '3f2a6c1e-8a4b-4c1d-9e2f-1a2b3c4d5e6f';
const MEMORY_TEXT = 'Two of three rates found.\n\n[The person stopped this turn before the answer was finished.]';

async function setup(messages: ChatMessage[] = []) {
  const memory = new InMemoryMemoryStore();
  const chats = new ChatSessionStore(memory);
  await chats.save({ id: SESSION, title: 't', createdAt: 1, updatedAt: 1, messages });
  const logger = new SessionLogger(memory, undefined, chats);
  return { memory, logger, chats };
}

describe('a stopped turn in the chat and in memory', () => {
  it('mirrors the shown text marked stopped, and the transcript keeps the marker', async () => {
    const { memory, logger, chats } = await setup([
      { id: 'u1', role: 'user', content: 'Rates for three countries?', startedAt: 1 },
    ]);
    await logger.log({
      scope: SESSION,
      userMessage: 'Rates for three countries?',
      assistantAnswer: MEMORY_TEXT,
      transcriptAnswer: 'Two of three rates found.',
      stopped: true,
      entityRefs: [],
    });
    const answer = (await chats.get(SESSION))?.messages.at(-1);
    assert.equal(answer?.content, 'Two of three rates found.');
    assert.equal(answer?.stopped, true);

    const days = (await memory.list(`/memories/sessions/${SESSION}`)).filter((e) => e.virtualPath.endsWith('.md'));
    assert.equal(days.length, 1);
    const transcript = await memory.readFile(days[0]!.virtualPath);
    assert.match(transcript, /The person stopped this turn/);
  });

  it('adds no second copy of the question when the client already saved the stopped turn', async () => {
    const { logger, chats } = await setup([
      { id: 'u1', role: 'user', content: 'Rates?', startedAt: 1 },
      { id: 'a1', role: 'assistant', content: 'Two of three rates found.', startedAt: 1, stopped: true },
    ]);
    await logger.log({
      scope: SESSION,
      userMessage: 'Rates?',
      assistantAnswer: MEMORY_TEXT,
      transcriptAnswer: 'Two of three rates found.',
      stopped: true,
      entityRefs: [],
    });
    const messages = (await chats.get(SESSION))?.messages ?? [];
    assert.deepEqual(
      messages.map((m) => m.id),
      ['u1', 'a1'],
    );
  });

  it('replaces the failed answer the client saved after its connection was cut, adding no second question', async () => {
    const { logger, chats } = await setup([
      { id: 'u1', role: 'user', content: 'Rates?', startedAt: 1 },
      { id: 'a1', role: 'assistant', content: 'Aborted.', startedAt: 1, error: true },
    ]);
    await logger.log({
      scope: SESSION,
      userMessage: 'Rates?',
      assistantAnswer: MEMORY_TEXT,
      transcriptAnswer: 'Two of three rates found.',
      stopped: true,
      entityRefs: [],
    });
    const messages = (await chats.get(SESSION))?.messages ?? [];
    assert.deepEqual(
      messages.map((m) => [m.id, m.content, m.stopped === true, m.error === true]),
      [
        ['u1', 'Rates?', false, false],
        ['a1', 'Two of three rates found.', true, false],
      ],
    );
  });

  it('drops a stopped turn that lands in a chat the person cleared meanwhile', async () => {
    const { logger, chats } = await setup([{ id: 'u1', role: 'user', content: 'Rates?', startedAt: 1 }]);
    await chats.resetMessages(SESSION);
    await logger.log({
      scope: SESSION,
      userMessage: 'Rates?',
      assistantAnswer: MEMORY_TEXT,
      transcriptAnswer: 'Two of three rates found.',
      stopped: true,
      entityRefs: [],
    });
    assert.deepEqual((await chats.get(SESSION))?.messages, []);
  });

  it('a client save keeps the stopped mark', async () => {
    const memory = new InMemoryMemoryStore();
    const chats = new ChatSessionStore(memory);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      signIn(req, { sub: 'account-1' });
      next();
    });
    app.use('/api/chat', createChatSessionsRouter({ getStore: () => chats, legacyOwner: () => Promise.resolve('account-1') }));
    const server = await listenLoopback(app);
    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${String(port)}/api/chat/sessions/${SESSION}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: SESSION,
          title: 't',
          createdAt: 1,
          updatedAt: 2,
          messages: [
            { id: 'u1', role: 'user', content: 'Rates?', startedAt: 1 },
            { id: 'a1', role: 'assistant', content: 'Two of three', startedAt: 1, stopped: true },
          ],
        }),
      });
      assert.equal(res.status, 200);
      assert.equal((await chats.get(SESSION))?.messages[1]?.stopped, true);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('the replayed tail carries the stop marker, also for a stopped turn without text', () => {
    const turns = chatSessionTailTurns(
      [
        { id: 'u1', role: 'user', content: 'Rates?', startedAt: 1 },
        {
          id: 'a1',
          role: 'assistant',
          content: 'Two of three',
          startedAt: 1,
          stopped: true,
          tools: [
            { id: 't1', name: 'web_search', output: 'results' },
            { id: 't2', name: 'create_routine', output: TOOL_RUNNING_AT_STOP, isError: true },
            { id: 't3', name: 'send_mail', output: 'Error: the person stopped this turn; this tool did not run.', isError: true },
          ],
        },
        { id: 'u2', role: 'user', content: 'Again?', startedAt: 2 },
        { id: 'a2', role: 'assistant', content: '', startedAt: 2, stopped: true },
      ],
      10,
    );
    assert.equal(turns.length, 2);
    assert.match(turns[0]!.assistantAnswer, /^Two of three\n\n\[The person stopped this turn/);
    assert.match(turns[0]!.assistantAnswer, /may have run: web_search, create_routine\.\]$/);
    assert.match(turns[1]!.assistantAnswer, /^\[The person stopped this turn/);
  });
});
