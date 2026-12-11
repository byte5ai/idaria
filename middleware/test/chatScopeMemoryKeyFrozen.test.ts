/**
 * Wave R3 — the channel memory key of a chat did not move with the rename.
 *
 * The scope kind of a chat is `'chat'` in code. The memory key of the channel
 * axis is derived from a hashed tuple whose first part was the former kind
 * literal; that literal is part of the digest AND of the readable stem. A new
 * literal would give every existing chat a new key and orphan its channel
 * memory (file tree and knowledge-graph partition), and a hash cannot be
 * migrated in SQL. `CHAT_SCOPE_MEMORY_KEY_KIND` therefore keeps the stored
 * bytes.
 *
 * The expected keys below were produced by the code BEFORE the rename
 * (commit 3dbcc67b2, `{ kind: 'conversation', conversationId, channelId? }`).
 * They are literals on purpose: a test that rebuilt them through the constant
 * would follow a change of the constant instead of catching it.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  CHAT_SCOPE_MEMORY_KEY_KIND,
  memoryAxesForOrigin,
  type TurnOrigin,
} from '../packages/harness-channel-sdk/src/turnOrigin.js';

describe('wave R3 — frozen name: the memory key of a chat scope', () => {
  it('the literal that enters the hash is byte-identical to the former kind', () => {
    assert.equal(CHAT_SCOPE_MEMORY_KEY_KIND, 'conversation');
  });

  it('a Teams chat with a stated channel id keeps its key (digest and stem)', () => {
    const origin: TurnOrigin = {
      channelType: 'teams',
      scope: { kind: 'chat', channelId: 'msteams', chatId: '19:abc@thread.v2' },
    };
    const axes = memoryAxesForOrigin(origin);
    assert.deepEqual(axes.narrowest, {
      axis: 'channel',
      ctxKey: 'teams~conversation-msteams-19-abc-thread-v2-eb5afa122be0e320',
    });
    assert.deepEqual(axes.patterns, ['channel:teams~conversation-msteams-19-abc-thread-v2-eb5afa122be0e320:*']);
  });

  it('a chat without a channel id keeps its key', () => {
    const origin: TurnOrigin = {
      channelType: 'telegram',
      scope: { kind: 'chat', chatId: '-1001234567890' },
    };
    assert.deepEqual(memoryAxesForOrigin(origin).narrowest, {
      axis: 'channel',
      ctxKey: 'telegram~conversation--1001234567890-0fcddcb4398e2b3f',
    });
  });

  it('a group scope is unaffected and still differs from a chat that spells the same id', () => {
    const group = memoryAxesForOrigin({ channelType: 'teams', scope: { kind: 'group', groupRef: 'x' } });
    const chat = memoryAxesForOrigin({ channelType: 'teams', scope: { kind: 'chat', chatId: 'group:x' } });
    assert.notEqual(group.narrowest?.ctxKey, chat.narrowest?.ctxKey);
  });
});
