/**
 * A turn the person stopped before it began runs no fast-lane triage (a model
 * call): the agent behind the fast lane ends it as stopped.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { ChatAgent, ChatStreamEvent, ChatTurnInput } from '@idaria/channel-sdk';
import { turnContext, type TurnContextValue } from '../packages/harness-agent-runtime/src/turnContext.js';
import { TurnStoppedError } from '../packages/harness-agent-runtime/src/turnStop.js';
import { wrapChatAgentWithFastLane } from './_helpers/kernelBuiltHoldersSrc.js';

const TURN = { userMessage: 'How many open invoices?', sessionScope: 'http-1' } as ChatTurnInput;

describe('the fast lane after a stop', () => {
  it('runs no triage and hands the turn to the agent', async () => {
    let triaged = 0;
    let reachedAgent = 0;
    const inner = {
      chat: async () => ({ text: 'unused' }),
      chatStream: async function* (): AsyncGenerator<ChatStreamEvent> {
        reachedAgent += 1;
        yield { type: 'done', answer: '', toolCalls: 0, iterations: 0, stopped: true };
      },
    } as unknown as ChatAgent;
    const agent = wrapChatAgentWithFastLane(inner, {
      fastLaneService: () => ({
        channelEnabled: () => true,
        triageChatTurn: async () => {
          triaged += 1;
          return { kind: 'agent', reason: 'router:agent', ms: 1 };
        },
      }),
      permittedTools: () => new Set(['odoo_query']),
      privacyShielded: () => false,
      agentSlug: 'buchhaltung',
      log: () => {},
    });
    const stop = new AbortController();
    stop.abort(new TurnStoppedError());
    const events: ChatStreamEvent[] = [];
    const outer = { abortSignal: stop.signal } as unknown as TurnContextValue;
    for await (const ev of turnContext.runGenerator(outer, () => agent.chatStream(TURN))) events.push(ev);
    assert.equal(triaged, 0);
    assert.equal(reachedAgent, 1);
    const last = events.at(-1);
    assert.equal(last?.type === 'done' && last.stopped, true);
  });
});
