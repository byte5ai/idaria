/**
 * Spec 2042 §5.10 — a column a tool declared as PII keeps its class in every
 * dataset a verb derives from it. A verb re-classifies its output rows; the
 * declaration only ever adds masking, so it is applied there as well.
 *
 * All names and figures are fictional.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { buildDigest } from '@idaria/plugin-privacy-shield/dist/v4/digest.js';
import { createDatasetStore } from '@idaria/plugin-privacy-shield/dist/v4/datasetStore.js';
import { createShapeClassifier } from '@idaria/plugin-privacy-shield/dist/v4/shapeClassifier.js';
import { createVerbEngine } from '@idaria/plugin-privacy-shield/dist/v4/verbs/index.js';
import type { DatasetRow } from '@idaria/plugin-privacy-shield/dist/v4/types.js';

/** Numbers the classifier alone would show in clear. */
const ROWS: DatasetRow[] = Array.from({ length: 12 }, (_, i) => ({
  id: i + 1,
  level: i % 2 === 0 ? 1 : 2,
  bonus: 50_000 + i * 1_111,
}));
const DECLARED = [{ path: '[].bonus', idPath: '[].id' }];
const BONUS_VALUES = ROWS.map((r) => String(r.bonus));

function harness() {
  const classify = createShapeClassifier();
  const store = createDatasetStore({ classify, buildDigest, turnId: 't-declared' });
  const engine = createVerbEngine({ store, classify });
  const { datasetId } = store.internToolResult('hr_bonus', ROWS, undefined, DECLARED);
  return { store, engine, src: datasetId };
}

function classOf(store: ReturnType<typeof harness>['store'], datasetId: string, path: string): string | undefined {
  return store.get(datasetId)?.schema.fields.find((f) => f.path === path)?.classification;
}

function assertNoValue(digest: unknown): void {
  const text = JSON.stringify(digest);
  for (const value of BONUS_VALUES) assert.ok(!text.includes(value), `declared value ${value} reached the digest`);
}

describe('declared PII through the verbs', () => {
  it('precondition: undeclared, the classifier shows the column in clear', () => {
    const classify = createShapeClassifier();
    const store = createDatasetStore({ classify, buildDigest, turnId: 't-plain' });
    const { datasetId } = store.internToolResult('hr_bonus', ROWS);
    assert.equal(classOf(store, datasetId, 'bonus'), 'safe-cleartext');
  });

  it('filter, sort, top_n, select and distinct keep it masked', () => {
    const { store, engine, src } = harness();
    assert.equal(classOf(store, src, 'bonus'), 'sensitive-masked');
    const filtered = engine.filter(src, { op: 'eq', field: 'level', value: 1 });
    const sorted = engine.sort(filtered.datasetId, 'id', 'desc');
    const top = engine.topN(sorted.datasetId, 3, 'id', 'desc');
    const selected = engine.select(top.datasetId, ['id', 'bonus']);
    const distinct = engine.distinct(src, ['level']);
    for (const r of [filtered, sorted, top, selected, distinct]) {
      assert.equal(classOf(store, r.datasetId, 'bonus'), 'sensitive-masked', `after ${r.datasetId}`);
      assertNoValue(r.digest);
    }
  });

  it('a masked column cannot be aggregated after a filter either', () => {
    const { engine, src } = harness();
    const filtered = engine.filter(src, { op: 'eq', field: 'level', value: 1 });
    assert.throws(() => engine.aggregate(filtered.datasetId, { ops: [{ fn: 'sum', field: 'bonus', alias: 'total' }] }));
  });

  it('join keeps the class from either side', () => {
    const { store, engine, src } = harness();
    const depts = store.internToolResult('hr_depts', [
      { level: 1, floor: 2 },
      { level: 2, floor: 3 },
    ]);
    const joined = engine.join(depts.datasetId, src, { left: 'level', right: 'level' });
    assert.equal(classOf(store, joined.datasetId, 'bonus'), 'sensitive-masked');
    assertNoValue(joined.digest);
  });

  it('union keeps it, also under a new name', () => {
    const { store, engine, src } = harness();
    const other = store.internToolResult('hr_other', [{ id: 99, level: 1, extra: 1 }]);
    const merged = engine.union(other.datasetId, src, { renameRight: { bonus: 'amount' } });
    assert.equal(classOf(store, merged.datasetId, 'amount'), 'sensitive-masked');
    assertNoValue(merged.digest);
  });

  it('join keeps it with the declared side on the left', () => {
    const { store, engine, src } = harness();
    const depts = store.internToolResult('hr_depts', [{ level: 1, floor: 2 }]);
    const joined = engine.join(src, depts.datasetId, { left: 'level', right: 'level' });
    assert.equal(classOf(store, joined.datasetId, 'bonus'), 'sensitive-masked');
    assertNoValue(joined.digest);
  });

  it('a swapped union rename masks the column that holds the declared values', () => {
    const { store, engine, src } = harness();
    const other = store.internToolResult('hr_other', [{ id: 99, level: 1, bonus: 7 }]);
    const merged = engine.union(other.datasetId, src, { renameRight: { bonus: 'id', id: 'bonus' } });
    assert.equal(classOf(store, merged.datasetId, 'id'), 'sensitive-masked');
  });

  it('a column named like an inherited object property is kept too', () => {
    const classify = createShapeClassifier();
    const store = createDatasetStore({ classify, buildDigest, turnId: 't-proto' });
    const engine = createVerbEngine({ store, classify });
    const rows = ROWS.map((r) => ({ id: r.id, level: r.level, toString: r.bonus }));
    const { datasetId } = store.internToolResult('hr_bonus', rows, undefined, [{ path: '[].toString', idPath: '[].id' }]);
    const plain = store.internToolResult('hr_plain', [{ id: 1, floor: 2 }]);
    const joined = engine.join(plain.datasetId, datasetId, { left: 'id', right: 'id' });
    const merged = engine.union(plain.datasetId, datasetId);
    assert.equal(classOf(store, joined.datasetId, 'toString'), 'sensitive-masked');
    assert.equal(classOf(store, merged.datasetId, 'toString'), 'sensitive-masked');
    assertNoValue(joined.digest);
    assertNoValue(merged.digest);
  });

  it('an envelope result keeps it after a filter', () => {
    const classify = createShapeClassifier();
    const store = createDatasetStore({ classify, buildDigest, turnId: 't-env' });
    const engine = createVerbEngine({ store, classify });
    const { datasetId } = store.internToolResult('hr_bonus', { records: ROWS, total: ROWS.length }, undefined, [
      { path: 'records[].bonus', idPath: 'records[].id' },
    ]);
    const filtered = engine.filter(datasetId, { op: 'eq', field: 'level', value: 1 });
    assert.equal(classOf(store, filtered.datasetId, 'bonus'), 'sensitive-masked');
    assertNoValue(filtered.digest);
  });
});
