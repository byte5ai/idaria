import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { agentAutoMemoryGate } from '@idaria/orchestrator-extras/dist/agentAutoMemory.js';

// #2610 / ADR-0428 — the extras' reader of `agents.auto_memory` fails closed.
describe('#2610 · agentAutoMemoryGate (orchestrator-extras)', () => {
  const poolAnswering = (rows: unknown[] | Error) => ({
    query: (sql: string, params: unknown[]) => {
      assert.match(sql, /deleted_at/, 'reads only a live agent row');
      assert.deepEqual(params, ['hr']);
      return rows instanceof Error ? Promise.reject(rows) : Promise.resolve({ rows });
    },
  });

  it('true only for an explicit true', async () => {
    assert.equal(await agentAutoMemoryGate(poolAnswering([{ auto_memory: true }]) as never, () => {})('hr'), true);
  });

  for (const [label, answer] of [
    ['off', [{ auto_memory: false }]],
    ['no live row', []],
    ['non-boolean', [{ auto_memory: 't' }]],
    ['query fails', new Error('connection refused')],
  ] as const) {
    it(`${label} → off`, async () => {
      const logs: string[] = [];
      const allowed = await agentAutoMemoryGate(poolAnswering(answer as never) as never, (m) => logs.push(m))('hr');
      assert.equal(allowed, false);
      if (label !== 'off') assert.equal(logs.length, 1, 'an unreadable switch is logged');
    });
  }

  it('an empty slug is off without a query', async () => {
    const pool = { query: () => assert.fail('no query for an empty slug') };
    assert.equal(await agentAutoMemoryGate(pool as never, () => {})(''), false);
  });
});
