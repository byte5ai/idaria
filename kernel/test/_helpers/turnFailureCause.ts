/**
 * ADR-0404 — a failed turn rejects with a branded `ChatTurnError` whose
 * message is a fixed sentence; the original failure is its `cause`. Tests
 * that pin WHAT failed read the cause through these helpers.
 */
import { strict as assert } from 'node:assert';

import { isChatTurnError } from '../../packages/harness-channel-sdk/src/chatTurnError.js';

/** The original failure behind a branded turn failure (else `err` itself). */
export function causeOf(err: unknown): unknown {
  return isChatTurnError(err) ? ((err as { cause?: unknown }).cause ?? err) : err;
}

/** An `assert.rejects` validator: branded, and the cause's message matches `pattern`. */
export function rejectsWithCause(pattern: RegExp): (err: unknown) => true {
  return (err: unknown) => {
    assert.ok(isChatTurnError(err), `expected a ChatTurnError, got ${String(err)}`);
    const cause = causeOf(err);
    assert.match(cause instanceof Error ? cause.message : String(cause), pattern);
    return true;
  };
}
