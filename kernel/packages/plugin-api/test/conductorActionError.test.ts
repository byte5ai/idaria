import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  CONDUCTOR_ACTION_ERROR_CODES,
  CONDUCTOR_ACTION_ERROR_NAME,
  ConductorActionError,
  conductorActionErrorCode,
} from '../src/conductorActionError.js';

describe('conductorActionErrorCode', () => {
  it('reads the code of a ConductorActionError', () => {
    for (const code of CONDUCTOR_ACTION_ERROR_CODES) {
      assert.equal(conductorActionErrorCode(new ConductorActionError(code, 'x')), code);
    }
  });

  it('recognises an error of another copy of the package by name and code', () => {
    const foreign = Object.assign(new Error('sign in again'), {
      name: CONDUCTOR_ACTION_ERROR_NAME,
      code: 'auth_required',
    });
    assert.equal(conductorActionErrorCode(foreign), 'auth_required');
  });

  it('names no code for anything else', () => {
    assert.equal(conductorActionErrorCode(new Error('boom')), undefined);
    assert.equal(conductorActionErrorCode(Object.assign(new Error('x'), { code: 'auth_required' })), undefined);
    assert.equal(
      conductorActionErrorCode(Object.assign(new Error('x'), { name: CONDUCTOR_ACTION_ERROR_NAME, code: 'nope' })),
      undefined,
    );
    assert.equal(conductorActionErrorCode('auth_required'), undefined);
    assert.equal(conductorActionErrorCode(null), undefined);
  });

  it('names no code when reading the thrown value throws', () => {
    const hostile = Object.defineProperty({}, 'name', {
      get() {
        throw new Error('getter');
      },
    });
    assert.equal(conductorActionErrorCode(hostile), undefined);
    const hostileCode = Object.defineProperty({ name: CONDUCTOR_ACTION_ERROR_NAME }, 'code', {
      get() {
        throw new Error('getter');
      },
    });
    assert.equal(conductorActionErrorCode(hostileCode), undefined);
  });
});
