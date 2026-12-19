/**
 * A turn the server writes into a stored web chat shows what a turn the
 * browser saved shows: the agent as speaker, the tool trace and how long the
 * turn took. The chat route notes speaker and tool events while it drains
 * the stream, the session logger writes them with the mirrored turn, and
 * what reaches the stream after the mirror is written once the turn ends.
 */
import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, it } from 'node:test';

import express from 'express';

import type { ChatAgent, ChatStreamEvent, SemanticAnswer } from '@idaria/channel-sdk';
import { InMemoryMemoryStore } from '@idaria/memory';
import {
  ChatMirrorTrace,
  ChatSessionStore,
  SessionLogger,
  runWithChatMirrorTrace,
} from '@idaria/orchestrator';
import type { ChatMessage, ChatSession } from '@idaria/orchestrator';
import { withAgentTurnExecution } from '@idaria/orchestrator/dist/agentTurnExecution.js';

import { createChatRouter } from './_helpers/kernelBuiltFactories.js';
import { listenLoopback } from './_helpers/listenLoopback.js';
import { routeTurnFrom } from './_helpers/webRouteTurn.js';

const WEB_ID = '7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const SLUG = 'research';
const QUESTION = 'Search the per diem rates for Austria.';
const ANSWER = 'Here is the table.';
const SPEAKER = { kind: 'agent', agentId: `id-${SLUG}`, slug: SLUG, displayName: SLUG } as const;

function emptyChat(): ChatSession {
  return { id: WEB_ID, title: 'T', createdAt: 1, updatedAt: 1, messages: [] };
}

async function setup(): Promise<{ chats: ChatSessionStore; logger: SessionLogger }> {
  const memory = new InMemoryMemoryStore();
  const chats = new ChatSessionStore(memory);
  await chats.save(emptyChat());
  return { chats, logger: new SessionLogger(memory, undefined, chats) };
}

/** An agent that logs its turn the way the agent runtime does: after its
 *  tools, before `done`. One tool result reaches the stream only after that. */
function loggingAgent(logger: SessionLogger): ChatAgent {
  const logTurn = () =>
    logger.log({ scope: WEB_ID, userMessage: QUESTION, assistantAnswer: ANSWER, toolCalls: 2, iterations: 3 });
  return withAgentTurnExecution(
    {
      async chat(): Promise<SemanticAnswer> {
        await sleep(15);
        await logTurn();
        return { text: ANSWER } as SemanticAnswer;
      },
      async *chatStream(): AsyncGenerator<ChatStreamEvent> {
        yield { type: 'tool_use', id: 'c1', name: 'web_search', input: { q: 'per diem' } };
        yield { type: 'sub_iteration', parentId: 'c1', iteration: 1 };
        yield { type: 'sub_tool_use', parentId: 'c1', id: 's1', name: 'fetch', input: { url: 'x' } };
        yield { type: 'sub_tool_result', parentId: 'c1', id: 's1', output: 'page', durationMs: 4, isError: false };
        yield { type: 'tool_result', id: 'c1', output: 'rows', durationMs: 7 };
        yield { type: 'tool_use', id: 'c2', name: 'download', input: {} };
        await sleep(15);
        await logTurn();
        yield { type: 'tool_result', id: 'c2', output: '', durationMs: 9, isError: true };
        yield { type: 'done', answer: ANSWER, toolCalls: 2, iterations: 3 } as ChatStreamEvent;
      },
    } as unknown as ChatAgent,
    SLUG,
  );
}

async function withChatServer<T>(agent: ChatAgent, fn: (base: string) => Promise<T>): Promise<T> {
  const app = express();
  app.use(express.json());
  app.use(createChatRouter({ routeTurn: routeTurnFrom((slug) => (slug === SLUG ? agent : undefined), () => SLUG) }));
  const server: Server = await listenLoopback(app);
  try {
    const { port } = server.address() as AddressInfo;
    return await fn(`http://127.0.0.1:${String(port)}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function post(base: string, path: string): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: QUESTION, sessionId: WEB_ID }),
  });
}

async function mirrored(chats: ChatSessionStore): Promise<{ question: ChatMessage; answer: ChatMessage }> {
  const messages = (await chats.get(WEB_ID))?.messages ?? [];
  assert.equal(messages.length, 2, 'one question and one answer');
  return { question: messages[0]!, answer: messages[1]! };
}

describe('web chat: a turn the server writes into the chat', () => {
  it('a streamed turn shows the speaker, the tool trace and its duration', async () => {
    const { chats, logger } = await setup();
    const before = Date.now();
    await withChatServer(loggingAgent(logger), async (base) => {
      const res = await post(base, '/chat/stream');
      assert.equal(res.status, 200);
      await res.text();
    });

    const { question, answer } = await mirrored(chats);
    assert.ok(answer.id.startsWith('srv-a-'));
    assert.equal(answer.content, ANSWER);
    assert.deepEqual(answer.speaker, SPEAKER);
    assert.deepEqual(answer.telemetry, { tool_calls: 2, iterations: 3 });

    const tools = answer.tools ?? [];
    assert.deepEqual(
      tools.map((t) => [t.id, t.name, t.output, t.durationMs, t.isError]),
      [
        ['c1', 'web_search', 'rows', 7, false],
        // Its result reached the stream after the turn was mirrored.
        ['c2', 'download', '', 9, true],
      ],
    );
    assert.deepEqual(tools[0]?.input, { q: 'per diem' });
    assert.deepEqual(
      tools[0]?.subEvents?.map((e) => [e.kind, e.id, e.name, e.output, e.iteration]),
      [
        ['iteration', undefined, undefined, undefined, 1],
        ['tool_use', 's1', 'fetch', undefined, undefined],
        ['tool_result', 's1', undefined, 'page', undefined],
      ],
    );

    // Both messages start when the turn started, not when it was logged.
    assert.ok(answer.startedAt >= before);
    assert.ok((answer.finishedAt ?? 0) - answer.startedAt >= 10, 'the duration is the turn, not the log write');
    assert.equal(question.startedAt, answer.startedAt);
    assert.equal(question.speaker, undefined);
  });

  it('a buffered turn shows the speaker and its duration', async () => {
    const { chats, logger } = await setup();
    await withChatServer(loggingAgent(logger), async (base) => {
      const res = await post(base, '/chat');
      assert.equal(res.status, 200);
      await res.json();
    });

    const { answer } = await mirrored(chats);
    assert.deepEqual(answer.speaker, SPEAKER);
    assert.equal(answer.tools, undefined);
    assert.ok((answer.finishedAt ?? 0) - answer.startedAt >= 10);
  });

  it('a turn logged outside a web chat request is mirrored as before', async () => {
    const { chats, logger } = await setup();
    await logger.log({ scope: WEB_ID, userMessage: QUESTION, assistantAnswer: ANSWER });

    const { answer } = await mirrored(chats);
    assert.equal(answer.speaker, undefined);
    assert.equal(answer.tools, undefined);
    assert.ok((answer.finishedAt ?? 0) >= answer.startedAt);
  });
});

describe('ChatMirrorTrace', () => {
  it('takes the speaker a `done` names and ignores a result without its call', () => {
    const trace = new ChatMirrorTrace(SPEAKER, () => 42);
    trace.note({ type: 'tool_result', id: 'gone', output: 'x', durationMs: 1 });
    trace.note({ type: 'tool_use', id: 'c1', name: 'web_search', input: {} });
    trace.note({ type: 'done', answer: '', toolCalls: 1, iterations: 1, speaker: { kind: 'system' } } as ChatStreamEvent);

    assert.deepEqual(trace.shown(), {
      speaker: { kind: 'system' },
      tools: [{ id: 'c1', name: 'web_search', input: {}, startedAt: 42, subEvents: [] }],
    });
  });

  it('writes after the mirror only what changed, and nothing without a mirror', async () => {
    const written: unknown[] = [];
    const trace = new ChatMirrorTrace(SPEAKER);
    await trace.settle();

    trace.mirrored(trace.shown(), (shown) => {
      written.push(shown);
      return Promise.resolve();
    });
    await trace.settle();
    assert.deepEqual(written, []);

    trace.note({ type: 'tool_use', id: 'c1', name: 'web_search', input: {} });
    await trace.settle();
    await trace.settle();
    assert.equal(written.length, 1);
  });
});

describe('completeServerTurn', () => {
  it('leaves a chat alone whose mirrored message is gone', async () => {
    const { chats, logger } = await setup();
    const trace = new ChatMirrorTrace(SPEAKER);
    await runWithChatMirrorTrace(trace, () => logger.log({ scope: WEB_ID, userMessage: QUESTION, assistantAnswer: ANSWER }));
    await chats.resetMessages(WEB_ID);

    trace.note({ type: 'tool_use', id: 'c1', name: 'web_search', input: {} });
    await trace.settle();
    assert.deepEqual((await chats.get(WEB_ID))?.messages, []);
  });
});
