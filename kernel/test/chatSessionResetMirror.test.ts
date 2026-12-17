/**
 * A reset web chat stays empty. The stream route drains a turn after the
 * browser hung up, so a turn that was running when the user reset the chat
 * still ends on the server, and the session logger mirrors it. The mirror
 * leaves out a turn that began before the reset; a turn that began after it
 * is written as before.
 */
import { strict as assert } from 'node:assert';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, it } from 'node:test';

import type { ChatAgent, ChatStreamEvent, ChatTurnInput, SemanticAnswer } from '@idaria/channel-sdk';
import { InMemoryMemoryStore } from '@idaria/memory';
import { ChatSessionStore, SessionLogger } from '@idaria/orchestrator';
import type { ChatSession } from '@idaria/orchestrator';
import { withAgentTurnExecution } from '@idaria/orchestrator/dist/agentTurnExecution.js';

const WEB_ID = '5b0f1c6e-2f43-4d8e-9a51-0c7e3d2b9f10';
const QUESTION = 'Search the per diem rates for Austria.';
const ANSWER = 'Here is the table.';

function emptyChat(): ChatSession {
  return { id: WEB_ID, title: 'T', createdAt: 1, updatedAt: 1, messages: [] };
}

function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/** A chat agent that runs a tool, waits at `held`, then logs its turn the way
 *  the agent runtime does before its `done`. */
function loggingAgent(logger: SessionLogger, held: Promise<void>): ChatAgent {
  const logTurn = () => logger.log({ scope: WEB_ID, userMessage: QUESTION, assistantAnswer: ANSWER });
  return {
    async chat(): Promise<SemanticAnswer> {
      await held;
      await logTurn();
      return { text: ANSWER } as SemanticAnswer;
    },
    async *chatStream(): AsyncGenerator<ChatStreamEvent> {
      yield { type: 'tool_use', id: 'c1', name: 'web_search', input: {} };
      await held;
      await logTurn();
      yield { type: 'tool_result', id: 'c1', output: 'rows', durationMs: 1 };
      yield { type: 'text_delta', text: ANSWER };
    },
  } as unknown as ChatAgent;
}

const input = { userMessage: QUESTION, sessionScope: WEB_ID } as ChatTurnInput;

async function setup(): Promise<{ chats: ChatSessionStore; agent: ChatAgent; release: () => void }> {
  const memory = new InMemoryMemoryStore();
  const chats = new ChatSessionStore(memory);
  await chats.save(emptyChat());
  const held = gate();
  const agent = withAgentTurnExecution(loggingAgent(new SessionLogger(memory, undefined, chats), held.promise), 'research');
  return { chats, agent, release: held.open };
}

async function drain(stream: AsyncGenerator<ChatStreamEvent>): Promise<void> {
  for await (const _event of stream) {
    // drained like the stream route does after the client hung up
  }
}

describe('web chat reset — a turn running during the reset is not written back', () => {
  it('a streamed turn that began before the reset leaves the chat empty', async () => {
    const { chats, agent, release } = await setup();
    const stream = agent.chatStream(input);
    assert.equal((await stream.next()).value?.type, 'tool_use');

    await sleep(2);
    await chats.resetMessages(WEB_ID);
    release();
    await drain(stream);

    const after = await chats.get(WEB_ID);
    assert.deepEqual(after?.messages, []);
    assert.ok(after?.resetAt !== undefined);
  });

  it('a non-streamed turn that began before the reset leaves the chat empty', async () => {
    const { chats, agent, release } = await setup();
    const answered = agent.chat(input);

    await sleep(2);
    await chats.resetMessages(WEB_ID);
    release();
    await answered;

    assert.deepEqual((await chats.get(WEB_ID))?.messages, []);
  });

  it('a turn that began after the reset is mirrored', async () => {
    const { chats, agent, release } = await setup();
    await chats.resetMessages(WEB_ID);
    await sleep(2);

    release();
    await drain(agent.chatStream(input));

    assert.deepEqual(
      (await chats.get(WEB_ID))?.messages.map((m) => [m.role, m.content]),
      [
        ['user', QUESTION],
        ['assistant', ANSWER],
      ],
    );
  });
});

describe('appendTurnFromServer — the reset boundary', () => {
  const turn = { userMessage: QUESTION, assistantMessage: ANSWER, startedAt: 5_000, finishedAt: 5_100 };

  async function resetChat(): Promise<{ chats: ChatSessionStore; resetAt: number }> {
    const chats = new ChatSessionStore(new InMemoryMemoryStore());
    await chats.save(emptyChat());
    const reset = await chats.resetMessages(WEB_ID);
    assert.ok(reset?.resetAt !== undefined);
    return { chats, resetAt: reset.resetAt };
  }

  it('drops a turn that began before the reset', async () => {
    const { chats, resetAt } = await resetChat();
    await chats.appendTurnFromServer(WEB_ID, { ...turn, beganAt: resetAt - 1 });
    assert.deepEqual((await chats.get(WEB_ID))?.messages, []);
  });

  it('appends a turn that began at or after the reset', async () => {
    const { chats, resetAt } = await resetChat();
    await chats.appendTurnFromServer(WEB_ID, { ...turn, beganAt: resetAt });
    assert.equal((await chats.get(WEB_ID))?.messages.length, 2);
  });

  it('appends a turn whose start is unknown', async () => {
    const { chats } = await resetChat();
    await chats.appendTurnFromServer(WEB_ID, turn);
    assert.equal((await chats.get(WEB_ID))?.messages.length, 2);
  });

  it('appends to a chat that was never reset', async () => {
    const chats = new ChatSessionStore(new InMemoryMemoryStore());
    await chats.save(emptyChat());
    await chats.appendTurnFromServer(WEB_ID, { ...turn, beganAt: 1 });
    assert.equal((await chats.get(WEB_ID))?.messages.length, 2);
  });
});
