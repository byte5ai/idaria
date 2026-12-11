/**
 * ADR-0404 — the channel SDK half of the `chat()` failure contract: the brand
 * guard adapters rely on, the safe surface of the error, and the degraded
 * fields `toSemanticAnswer` forwards.
 */
import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import {
  CHAT_TURN_ERROR_CODE,
  ChatTurnError,
  isChatTurnError,
} from '../packages/harness-channel-sdk/src/chatTurnError.js';
import { toSemanticAnswer } from '../packages/harness-channel-sdk/src/toSemanticAnswer.js';
import { turnErrorStage, turnFailureDetail, TurnLimitError } from '../packages/harness-agent-runtime/src/turnFailure.js';

describe('isChatTurnError', () => {
  it('recognises a branded plain object from another module copy', () => {
    assert.equal(isChatTurnError({ code: CHAT_TURN_ERROR_CODE, stage: 'model', correlationId: 'r' }), true);
  });

  it('accepts a stage it does not know (adapters show their internal wording)', () => {
    assert.equal(isChatTurnError({ code: CHAT_TURN_ERROR_CODE, stage: 'quota' }), true);
  });

  it('rejects an ordinary error and a malformed brand', () => {
    assert.equal(isChatTurnError(new Error('boom')), false);
    assert.equal(isChatTurnError({ code: CHAT_TURN_ERROR_CODE }), false);
    assert.equal(isChatTurnError({ code: CHAT_TURN_ERROR_CODE, stage: 'model', correlationId: 7 }), false);
    assert.equal(isChatTurnError(null), false);
  });
});

describe('ChatTurnError', () => {
  it('holds nothing of the original in its message; the original is `cause`', () => {
    const original = new Error('token sk-ant-XYZ for https://host.internal and mail a@b.de');
    const err = new ChatTurnError({ correlationId: 'turn-9', stage: 'internal', cause: original });
    assert.equal(err.message, 'The turn failed (stage internal, reference turn-9).');
    assert.equal((err as Error & { cause?: unknown }).cause, original);
    assert.equal(turnFailureDetail(err), original.message, 'operator records read the original');
  });
});

describe('turnErrorStage', () => {
  it('is limit for the iteration cap and internal for an unmarked error', () => {
    assert.equal(turnErrorStage(new TurnLimitError('cap')), 'limit');
    assert.equal(turnErrorStage(new Error('rate limit exceeded')), 'internal', 'never derived from text');
  });
});

describe('toSemanticAnswer — degraded fields (ADR-0404 2A)', () => {
  it('forwards degraded, a copy of committedTools and the reference', () => {
    const committedTools = ['tool_a'];
    const answer = toSemanticAnswer({
      answer: 'Dieser Turn wurde nicht abgeschlossen.',
      toolCalls: 1,
      iterations: 2,
      degraded: true,
      committedTools,
      correlationId: 'r-1',
    });
    assert.equal(answer.degraded, true);
    assert.deepEqual(answer.committedTools, ['tool_a']);
    assert.notEqual(answer.committedTools, committedTools);
    assert.equal(answer.correlationId, 'r-1');
  });

  it('adds nothing to an ordinary answer', () => {
    const answer = toSemanticAnswer({ answer: 'ok', toolCalls: 0, iterations: 1 });
    assert.equal('degraded' in answer, false);
    assert.equal('committedTools' in answer, false);
    assert.equal('correlationId' in answer, false);
  });
});
