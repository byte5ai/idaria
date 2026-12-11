/**
 * #2317 (ADR-0278) — the chat's data block (a chat's routine
 * deliveries) is masked like a caller hint, but a block that cannot be masked
 * is left out of the turn instead of failing it.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { wireChatContextHint } from '../packages/harness-agent-runtime/src/agentRuntime.js';

type Handle = Parameters<typeof wireChatContextHint>[0];

const handle = (outcome: 'masked' | 'blocked' | 'throws'): Handle =>
  ({
    maskUserPrompt: (text: string) => {
      if (outcome === 'throws') return Promise.reject(new Error('privacy service down'));
      return Promise.resolve(
        outcome === 'masked'
          ? { outcome: 'masked', maskedText: text.replace('Alice', '«PERSON_1»') }
          : { outcome: 'blocked', reason: 'residual-leak' },
      );
    },
  }) as unknown as Handle;

describe('wireChatContextHint (#2317)', () => {
  it('masks the block through the turn', async () => {
    assert.equal(await wireChatContextHint(handle('masked'), 'report for Alice'), 'report for «PERSON_1»');
  });

  it('drops a block whose masking is blocked, and one whose masking throws — the turn goes on', async () => {
    assert.equal(await wireChatContextHint(handle('blocked'), 'report for Alice'), undefined);
    assert.equal(await wireChatContextHint(handle('throws'), 'report for Alice'), undefined);
  });

  it('passes the block through unprotected turns and ignores an empty one', async () => {
    assert.equal(await wireChatContextHint(undefined, 'report'), 'report');
    assert.equal(await wireChatContextHint(handle('masked'), '   '), undefined);
  });
});
