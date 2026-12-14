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

/** One retired turn owned by a person, retired for `reason`; records every statement. */
function poolWith(reason: string | null): { pool: Pool; statements: string[] } {
  const statements: string[] = [];
  const pool = {
    query: (sql: string): Promise<QueryResult> => {
      statements.push(sql);
      const rows = /^\s*SELECT/.test(sql) ? [{ person: true, reason }] : [];
      return Promise.resolve({ command: '', rowCount: rows.length, oid: 0, rows, fields: [] } as unknown as QueryResult);
    },
  } as unknown as Pool;
  return { pool, statements };
}

function unretire(reason: string | null): Promise<{ outcome: string; updated: boolean }> {
  const { pool, statements } = poolWith(reason);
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
