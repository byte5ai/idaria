import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  hasKeptData,
  KeptDataTimeoutError,
  NO_KEPT_DATA,
  withKeptDataBudget,
} from '../src/platform/pluginKeptData.js';

/** #2650 (ADR 0441 §3) — what counts as kept data, and the time budget. */
describe('#2650 — kept data summary', () => {
  it('counts memory trees, kernel rows and files; unknown counts fail closed', () => {
    assert.equal(hasKeptData(NO_KEPT_DATA), false);
    assert.equal(hasKeptData({ ...NO_KEPT_DATA, memory_trees: [{ path: '/memories/x', kind: 'claimed_tree' }] }), true);
    assert.equal(hasKeptData({ ...NO_KEPT_DATA, kernel_tables: [{ name: 't', rows: 0, estimated: false }] }), false);
    // A stale planner estimate of 0 must not hide rows.
    assert.equal(hasKeptData({ ...NO_KEPT_DATA, kernel_tables: [{ name: 't', rows: 0, estimated: true }] }), true);
    assert.equal(hasKeptData({ ...NO_KEPT_DATA, kernel_tables: [{ name: 't', rows: 2, estimated: true }] }), true);
    assert.equal(hasKeptData({ ...NO_KEPT_DATA, kernel_tables: [{ name: 't', rows: null, estimated: true }] }), true);
    assert.equal(hasKeptData({ ...NO_KEPT_DATA, object_files: null }), true);
    assert.equal(hasKeptData({ ...NO_KEPT_DATA, object_files: 1 }), true);
  });

  it('rejects a read that overruns its budget', async () => {
    await assert.rejects(
      withKeptDataBudget(new Promise((r) => setTimeout(r, 200)), 10),
      KeptDataTimeoutError,
    );
    assert.equal(await withKeptDataBudget(Promise.resolve(7), 1000), 7);
  });
});
