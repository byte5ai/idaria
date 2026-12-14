import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { parseToolEmittedClarifyingQuestion } from '@idaria/orchestrator';

import {
  CLARIFYING_QUESTION_KEY,
  RETIRED_CLARIFYING_QUESTION_KEY,
  retiredClarifyingQuestionKeyMessage,
  usesRetiredClarifyingQuestionKey,
} from '../packages/harness-agent-runtime/src/retiredClarifyingQuestionKey.js';

// A plugin tool asks the person a clarifying question by returning the key
// `_pendingClarifyingQuestion`. The key it used before the hard cut is read
// under no alias: no card, and the log names the key to write.

const PAYLOAD = { question: 'Which John?', options: [{ label: 'John A', value: 'a' }, { label: 'John B', value: 'b' }] };

describe('the retired in-band key of a clarifying question', () => {
  it('raises no card under the old key and one under the new key', () => {
    const old = JSON.stringify({ ok: true, _pendingUserChoice: PAYLOAD });
    assert.equal(parseToolEmittedClarifyingQuestion(old), undefined);
    const current = JSON.stringify({ ok: true, [CLARIFYING_QUESTION_KEY]: PAYLOAD });
    assert.deepEqual(parseToolEmittedClarifyingQuestion(current), PAYLOAD);
  });

  it('is recognised in a JSON object only, and named with its successor', () => {
    assert.equal(RETIRED_CLARIFYING_QUESTION_KEY, '_pendingUserChoice');
    assert.equal(usesRetiredClarifyingQuestionKey(JSON.stringify({ ok: true, _pendingUserChoice: PAYLOAD })), true);
    assert.equal(usesRetiredClarifyingQuestionKey(JSON.stringify({ ok: true, [CLARIFYING_QUESTION_KEY]: PAYLOAD })), false);
    assert.equal(usesRetiredClarifyingQuestionKey('the text _pendingUserChoice in prose'), false);
    assert.equal(usesRetiredClarifyingQuestionKey(JSON.stringify({ note: '_pendingUserChoice' })), false);
    assert.match(
      retiredClarifyingQuestionKeyMessage(),
      /still carries _pendingUserChoice, which is called _pendingClarifyingQuestion: .*rename the key in the plugin/,
    );
  });
});
