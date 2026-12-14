/**
 * #2874 / ADR-0263 (MEM-27) — an administrator may lift a promotion retirement
 * only when its stored reason is `memory_deleted` or `discretion`. `hygiene`,
 * a missing reason or any other stays retired, whatever the API caller sends;
 * before, `unretire` never read the reason and only the UI limited the button.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { Pool, QueryResult } from 'pg';
import type { KnowledgeGraph } from '@idaria/plugin-api';

import { createBulkPromotionService } from '../packages/harness-agent-runtime-extras/src/bulkPromotion.js';

/**
 * One retired turn owned by a person. Each read sees the next reason of
 * `reasons` (the last one repeats); the conditional UPDATE removes the marker
 * only when no new marker was written since the read (`changedAfterRead`
 * lists the reads after which a promotion run retired the turn anew).
 */
function poolWith(
  reasons: ReadonlyArray<string | null>,
  changedAfterRead: ReadonlySet<number> = new Set(),
): { pool: Pool; statements: string[] } {
  const statements: string[] = [];
  let reads = 0;
  const result = (rows: unknown[], rowCount: number) =>
    Promise.resolve({ command: '', rowCount, oid: 0, rows, fields: [] } as unknown as QueryResult);
  const pool = {
    query: (sql: string): Promise<QueryResult> => {
      statements.push(sql);
      if (/^\s*SELECT/.test(sql)) {
        const reason = reasons[Math.min(reads, reasons.length - 1)] ?? null;
        reads += 1;
        return result([{ person: true, reason, marker: { reason, at: `t${String(reads)}` } }], 1);
      }
      return result([], changedAfterRead.has(reads) ? 0 : 1);
    },
  } as unknown as Pool;
  return { pool, statements };
}

function unretire(
  reason: string | null,
  then?: { reasons: ReadonlyArray<string | null>; changedAfterRead: ReadonlySet<number> },
): Promise<{ outcome: string; updated: boolean }> {
  const { pool, statements } = poolWith(then ? [reason, ...then.reasons] : [reason], then?.changedAfterRead);
  const service = createBulkPromotionService({ pool, tenantId: 't1', kg: {} as KnowledgeGraph, log: () => {} });
  assert.ok(service.unretire);
  return service.unretire('turn:x').then((outcome) => ({
    outcome,
    updated: statements.some((sql) => /UPDATE graph_nodes/.test(sql)),
  }));
}

describe('#2874 — unretire lifts only memory_deleted and discretion', () => {
  for (const reason of ['memory_deleted', 'discretion']) {
    it(`lifts a ${reason} retirement`, async () => {
      assert.deepEqual(await unretire(reason), { outcome: 'unretired', updated: true });
    });
  }

  for (const reason of ['hygiene', 'no_person_owner', 'something_else', null]) {
    it(`refuses a ${String(reason)} retirement and changes nothing`, async () => {
      assert.deepEqual(await unretire(reason), { outcome: 'reason_not_liftable', updated: false });
    });
  }
});

describe('#3035 — unretire removes only the marker it checked', () => {
  it('a hygiene retirement written between check and removal stays, and the call is refused', async () => {
    // Read 1 sees memory_deleted; a promotion run then retires the turn for
    // hygiene, so the conditional removal finds a different marker; read 2
    // sees hygiene.
    const out = await unretire('memory_deleted', { reasons: ['hygiene'], changedAfterRead: new Set([1]) });
    assert.equal(out.outcome, 'reason_not_liftable');
  });

  it('the removal is conditional on the marker and the reason in SQL', async () => {
    const { pool, statements } = poolWith(['discretion']);
    const service = createBulkPromotionService({ pool, tenantId: 't1', kg: {} as KnowledgeGraph, log: () => {} });
    assert.equal(await service.unretire?.('turn:x'), 'unretired');
    const update = statements.find((sql) => /UPDATE graph_nodes/.test(sql)) ?? '';
    assert.match(update, /= \$3::jsonb/);
    assert.match(update, /->>'reason' = ANY\(\$4::text\[\]\)/);
  });
});
