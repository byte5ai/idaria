import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import { answerInternalError, describeInternalError, WRITE_FAILED_TEXT } from '../src/routes/internalErrorAnswer.js';

/** #2730 — the answer carries the code and the fixed text; the cause goes to the log. */
void describe('answerInternalError', () => {
  void it('answers code and fixed text, logs the cause, keeps extra fields', () => {
    let status = 0;
    let body: unknown;
    const res = {
      status(s: number) {
        status = s;
        return this;
      },
      json(b: unknown) {
        body = b;
        return this;
      },
    };
    const logged: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void logged.push(args);
    try {
      answerInternalError(
        res as never,
        // an extra field cannot overwrite code or message
        { code: 'settings.write_failed', text: WRITE_FAILED_TEXT, extra: { errors: [], code: 'x', message: 'y' } },
        new Error('internal-detail'),
        'admin-settings',
      );
    } finally {
      console.error = original;
    }
    assert.equal(status, 500);
    assert.deepEqual(body, { errors: [], code: 'settings.write_failed', message: WRITE_FAILED_TEXT });
    assert.equal(logged.length, 1);
    assert.match(String(logged[0]?.join(' ')), /\[admin-settings\] settings\.write_failed: Error: internal-detail/);
  });

  void it('names the driver code, never the detail', () => {
    const pgError = Object.assign(new Error('deadlock detected'), {
      code: '40P01',
      detail: 'Process 1 waits for ShareLock on row (secret-value)',
    });
    const line = describeInternalError(pgError);
    assert.equal(line, 'Error(40P01): deadlock detected');
    assert.doesNotMatch(line, /secret-value/);
    assert.equal(describeInternalError('plain'), 'plain');
  });
});
