/**
 * MOD-48 — the administrator's last-turn outcome comes from the
 * outermost layer of every agent's chat agent, so a turn a person starts in a
 * channel whose plugin calls `chat()` directly (Telegram, Teams) counts like a
 * web chat turn. A turn that runs inside another turn (a consultation, a
 * helper) does not, nor does a turn a routine, a trigger, a workflow step, a
 * discussion or the Conductor builder starts.
 */

import { strict as assert } from 'node:assert';
import { afterEach, describe, it } from 'node:test';

import { ChatTurnError } from '@idaria/channel-sdk';
import type { ChatAgent, ChatStreamEvent, ChatTurnInput, SemanticAnswer } from '@idaria/channel-sdk';

import { withAgentTurnExecution } from '../packages/harness-agent-runtime/src/agentTurnExecution.js';
import {
  getLastTurnOutcome,
  recordTurnSuccess,
  resetLastTurnOutcome,
} from '../packages/harness-agent-runtime/src/lastTurnOutcome.js';
import { runWithLiveTurnOrigin, type LiveTurnOriginKind } from '../packages/harness-agent-runtime/src/liveTurns.js';
import { outsideAgentTurn } from '../packages/harness-agent-runtime/src/turnContext.js';
import { withTurnFailureCause } from '../packages/harness-agent-runtime/src/turnFailure.js';

afterEach(() => resetLastTurnOutcome());

const input = {
  userMessage: 'hi',
  origin: { channelType: 'telegram', chatId: '42' },
} as unknown as ChatTurnInput;

function answering(run: () => Promise<SemanticAnswer>): ChatAgent {
  return { chat: () => run() } as unknown as ChatAgent;
}

function streaming(events: readonly ChatStreamEvent[]): ChatAgent {
  return {
    async *chatStream(): AsyncGenerator<ChatStreamEvent> {
      for (const event of events) yield event;
    },
  } as unknown as ChatAgent;
}

async function drain(stream: AsyncGenerator<ChatStreamEvent>): Promise<void> {
  for await (const _event of stream) {
    // drained
  }
}

describe('last-turn outcome of a direct chat() turn', () => {
  it('an answered turn records ok', async () => {
    const agent = withAgentTurnExecution(answering(async () => ({ text: 'answer' }) as SemanticAnswer), 'sales');
    await agent.chat(input);
    assert.equal(getLastTurnOutcome()?.status, 'ok');
  });

  it('a failed turn records failed with the class of the original error, and still throws', async () => {
    recordTurnSuccess(1);
    const failure = new ChatTurnError({
      correlationId: 'ref-1',
      stage: 'model',
      cause: new Error('invalid x-api-key'),
    });
    const agent = withAgentTurnExecution(answering(() => Promise.reject(failure)), 'sales');
    await assert.rejects(agent.chat(input), (err) => err === failure);
    const outcome = getLastTurnOutcome();
    assert.equal(outcome?.status, 'failed');
    assert.equal(outcome?.errorCode, 'agent_runtime_failure');
    assert.match(outcome?.errorMessage ?? '', /invalid x-api-key \(correlationId=ref-1\)/);
  });

  it('a degraded answer records failed, naming the committed tools and the reference', async () => {
    recordTurnSuccess(1);
    const agent = withAgentTurnExecution(
      answering(async () =>
        ({ text: 'notice', degraded: true, committedTools: ['send_mail'], correlationId: 'ref-2' }) as SemanticAnswer,
      ),
      'sales',
    );
    await agent.chat(input);
    const outcome = getLastTurnOutcome();
    assert.equal(outcome?.status, 'failed');
    assert.match(outcome?.errorMessage ?? '', /turn incomplete after send_mail \(correlationId=ref-2\)/);
  });

  it('a turn inside another turn (a consultation, a helper) does not count, only the outermost', async () => {
    const inner = withAgentTurnExecution(answering(() => Promise.reject(new Error('colleague failed'))), 'colleague');
    const outer = withAgentTurnExecution(
      answering(async () => {
        await inner.chat(input).catch(() => undefined);
        assert.equal(getLastTurnOutcome(), undefined, 'the inner turn wrote the slot');
        return { text: 'answer' } as SemanticAnswer;
      }),
      'sales',
    );
    await outer.chat(input);
    assert.equal(getLastTurnOutcome()?.status, 'ok');
  });

  it('a consultation the broker runs outside the asker\'s agent turn still does not count', async () => {
    const colleague = withAgentTurnExecution(answering(() => Promise.reject(new Error('colleague failed'))), 'colleague');
    const outer = withAgentTurnExecution(
      answering(async () => {
        await outsideAgentTurn(() => colleague.chat(input)).catch(() => undefined);
        assert.equal(getLastTurnOutcome(), undefined, 'the consulted turn wrote the slot');
        return { text: 'answer' } as SemanticAnswer;
      }),
      'sales',
    );
    await outer.chat(input);
    assert.equal(getLastTurnOutcome()?.status, 'ok');
  });
});

describe('last-turn outcome of a streamed turn', () => {
  it('a stream that ends with done records ok', async () => {
    const agent = withAgentTurnExecution(streaming([{ type: 'done' } as ChatStreamEvent]), 'sales');
    await drain(agent.chatStream(input));
    assert.equal(getLastTurnOutcome()?.status, 'ok');
  });

  it('an error event records failed even though the stream completes, classified by its cause', async () => {
    recordTurnSuccess(1);
    const event = withTurnFailureCause(
      { type: 'error', message: 'Die Anfrage ist fehlgeschlagen.' } as ChatStreamEvent,
      new Error('CLI timed out after 600000ms'),
    );
    const agent = withAgentTurnExecution(streaming([event]), 'sales');
    await drain(agent.chatStream(input));
    const outcome = getLastTurnOutcome();
    assert.equal(outcome?.status, 'failed');
    assert.equal(outcome?.errorCode, 'cli_timeout');
  });

  it('a degraded done records failed', async () => {
    recordTurnSuccess(1);
    const agent = withAgentTurnExecution(
      streaming([{ type: 'done', degraded: true, committedTools: ['book_meeting'] } as unknown as ChatStreamEvent]),
      'sales',
    );
    await drain(agent.chatStream(input));
    assert.equal(getLastTurnOutcome()?.status, 'failed');
  });

  it('a stream its consumer closes before any terminal event records nothing', async () => {
    const agent = withAgentTurnExecution(
      streaming([{ type: 'text_delta', text: 'a' } as ChatStreamEvent, { type: 'done' } as ChatStreamEvent]),
      'sales',
    );
    const stream = agent.chatStream(input);
    await stream.next();
    await stream.return(undefined);
    assert.equal(getLastTurnOutcome(), undefined);
  });

  it('a stream inside another turn does not count', async () => {
    const inner = withAgentTurnExecution(
      streaming([{ type: 'error', message: 'colleague failed' } as ChatStreamEvent]),
      'colleague',
    );
    const outer = withAgentTurnExecution(
      answering(async () => {
        await drain(inner.chatStream(input));
        return { text: 'answer' } as SemanticAnswer;
      }),
      'sales',
    );
    await outer.chat(input);
    assert.equal(getLastTurnOutcome()?.status, 'ok');
  });
});

describe('which turns count as the last turn', () => {
  it('a web chat turn counts', async () => {
    const agent = withAgentTurnExecution(answering(async () => ({ text: 'answer' }) as SemanticAnswer), 'sales');
    await agent.chat({ userMessage: 'hi', origin: { channelType: 'http', chatId: 'acct-1' } } as unknown as ChatTurnInput);
    assert.equal(getLastTurnOutcome()?.status, 'ok');
  });

  for (const kind of ['routine', 'trigger', 'workflow', 'discussion'] as const satisfies readonly LiveTurnOriginKind[]) {
    it(`a turn a ${kind} starts in a channel room does not count, answered or failed`, async () => {
      const failing = withAgentTurnExecution(answering(() => Promise.reject(new Error('boom'))), 'sales');
      await assert.rejects(runWithLiveTurnOrigin({ kind, ref: 'x-1' }, () => failing.chat(input)));
      const streamed = withAgentTurnExecution(streaming([{ type: 'done' } as ChatStreamEvent]), 'sales');
      await runWithLiveTurnOrigin({ kind, ref: 'x-1' }, () => drain(streamed.chatStream(input)));
      assert.equal(getLastTurnOutcome(), undefined);
    });
  }

  it('a turn with no channel and no stated origin (the Conductor builder) does not count', async () => {
    const agent = withAgentTurnExecution(answering(() => Promise.reject(new Error('boom'))), 'builder');
    await assert.rejects(
      agent.chat({ userMessage: 'build', sessionScope: 'conductor-builder:builder:1' } as unknown as ChatTurnInput),
    );
    assert.equal(getLastTurnOutcome(), undefined);
  });
});
