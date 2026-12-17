/**
 * A stopped turn's text still passes the identity guard; when the guard
 * withholds it, the `done` that carries the guard's notice stays marked
 * `stopped`, so the chat records the turn as stopped.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { ChatAgent, ChatStreamEvent, SemanticAnswer } from '@idaria/channel-sdk';
import type { AgentSpeaker } from '@idaria/plugin-api';

import type { GuardDirectoryEntry } from '../packages/harness-agent-runtime/src/identityGuard/deterministic.js';
import { IdentityGuard, type IdentityJudge } from '../packages/harness-agent-runtime/src/identityGuard/guard.js';
import { AgentAnswerEmitter } from '../packages/harness-agent-runtime/src/management/answerEmitter.js';
import { withIdentityGuard } from './_helpers/kernelBuiltHoldersSrc.js';

const theo: AgentSpeaker = { kind: 'agent', agentId: 'id-theo', slug: 'theo', displayName: 'Theo' };
const directory: GuardDirectoryEntry[] = [
  { agentId: 'id-theo', slug: 'theo', displayName: 'Theo' },
  { agentId: 'id-mira', slug: 'mira', displayName: 'Mira' },
];

describe('a stopped turn behind the identity guard', () => {
  it('keeps the stopped mark when the guard withholds its text', async () => {
    const judge: IdentityJudge = { judge: () => Promise.resolve({ verdict: 'block', reason: 'speaks as Mira' }) };
    const emitter = new AgentAnswerEmitter({
      speaker: theo,
      guard: () => new IdentityGuard({ speaker: theo, directory, judge }),
      locale: () => 'en',
    });
    const text = 'Mira is of the view that the discount is fine.';
    const inner = {
      chat: (): Promise<SemanticAnswer> => Promise.reject(new Error('streamed only')),
      async *chatStream(): AsyncGenerator<ChatStreamEvent> {
        yield { type: 'text_delta', text };
        yield { type: 'done', answer: text, toolCalls: 0, iterations: 1, stopped: true };
      },
    } as unknown as ChatAgent;
    const out: ChatStreamEvent[] = [];
    for await (const event of withIdentityGuard(inner, emitter).chatStream({ userMessage: 'x', sessionScope: 's' } as never)) {
      out.push(event);
    }
    const done = out.find((e) => e.type === 'done');
    assert.ok(done && done.type === 'done');
    assert.equal(done.stopped, true);
    assert.ok(done.systemNotice, 'the guard withheld the text');
    assert.equal(done.answer.includes('discount'), false);
  });
});
