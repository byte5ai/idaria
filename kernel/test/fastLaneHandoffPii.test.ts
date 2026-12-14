/**
 * #2704 — an over-long fast-lane output is shortened by whole records, never
 * cut mid-text, so the Privacy Shield still sees the tool's shape and the
 * declared `piiFields` mask their columns in the replayed tool result. Output
 * that cannot be shortened that way is omitted (fail closed).
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  nonPersonalFieldRule,
  parseNonPersonalFields,
} from '@idaria/plugin-privacy-shield/dist/nonPersonalFields.js';
import { buildDigest } from '@idaria/plugin-privacy-shield/dist/v4/digest.js';
import { createDatasetStore } from '@idaria/plugin-privacy-shield/dist/v4/datasetStore.js';
import { createShapeClassifier } from '@idaria/plugin-privacy-shield/dist/v4/shapeClassifier.js';

import {
  FAST_LANE_HANDOFF_MAX_OUTPUT_CHARS,
  FAST_LANE_HANDOFF_OMITTED_ERROR,
  FAST_LANE_HANDOFF_OMITTED_OUTPUT,
  fastLaneCallOf,
  fastLaneToolResultNote,
} from '../packages/harness-agent-runtime/src/fastLaneHandoff.js';

const MAX = FAST_LANE_HANDOFF_MAX_OUTPUT_CHARS;
const DEPARTMENTS = ['Research', 'Sales', 'Logistics'];

/** 100 fictional partner records, well over the hand-off limit as JSON. */
const RECORDS = Array.from({ length: 100 }, (_, i) => ({
  id: i + 1,
  department_id: [i % 3, DEPARTMENTS[i % 3]],
  note: `Fictional record ${String(i + 1)} `.padEnd(160, '.'),
}));

const PII_FIELDS = [{ path: 'records[].department_id[1]', idPath: 'records[].department_id[0]' }] as const;

function callFor(output: string, reason = 'truncated') {
  return fastLaneCallOf({ tool: 'odoo_query', input: { model: 'res.partner', limit: 100 }, output, rows: 100 }, reason);
}

describe('fast-lane hand-off keeps an over-long JSON result valid (#2704)', () => {
  const output = JSON.stringify({ model: 'res.partner', scope: 'accounting', count: 100, truncated: true, records: RECORDS });

  it('precondition: the output is over the limit', () => {
    assert.ok(output.length > MAX);
  });

  it('drops trailing records whole and keeps the envelope', () => {
    const call = callFor(output);
    assert.equal(call.truncated, true);
    assert.ok(call.output.length <= MAX);
    const parsed = JSON.parse(call.output) as { count: number; truncated: boolean; model: string; records: unknown[] };
    assert.equal(parsed.model, 'res.partner');
    assert.equal(parsed.truncated, true);
    assert.ok(parsed.records.length > 0 && parsed.records.length < RECORDS.length);
    assert.equal(parsed.count, parsed.records.length);
    assert.deepEqual(parsed.records, RECORDS.slice(0, parsed.records.length));
  });

  it('a declared person field stays masked in the replayed result, even where the administrator cleared it', () => {
    const rule = nonPersonalFieldRule(parseNonPersonalFields('odoo_query:department_id').entries);
    const classify = createShapeClassifier(rule === undefined ? {} : { nonPersonal: rule });
    const store = createDatasetStore({ classify, buildDigest, turnId: 't-2704' });
    const call = callFor(output);

    const declared = store.internToolResult(call.tool, call.output, call.input, PII_FIELDS);
    const field = store.get(declared.datasetId)!.schema.fields.find((f) => f.path === 'department_id');
    assert.equal(field?.classification, 'sensitive-masked', 'the declaration did not reach the shortened result');
    for (const label of DEPARTMENTS) {
      assert.ok(!JSON.stringify(declared.digest).includes(label), `a declared value (${label}) reached the digest`);
    }
  });

  it('keeps a top-level array as an array of whole items', () => {
    const call = callFor(JSON.stringify(RECORDS));
    const parsed = JSON.parse(call.output) as unknown[];
    assert.ok(call.output.length <= MAX);
    assert.deepEqual(parsed, RECORDS.slice(0, parsed.length));
  });

  it('leaves a result under the limit untouched', () => {
    const small = JSON.stringify({ records: RECORDS.slice(0, 2) });
    const call = callFor(small);
    assert.equal(call.output, small);
    assert.equal(call.truncated, undefined);
  });

  it('keeps an Odoo pair and an empty list beside the records, like the shield', () => {
    const raw = JSON.stringify({ partner_id: [3, 'Example GmbH'], warnings: [], count: 100, records: RECORDS });
    const parsed = JSON.parse(callFor(raw).output) as { partner_id: unknown; warnings: unknown; records: unknown[] };
    assert.deepEqual(parsed.partner_id, [3, 'Example GmbH']);
    assert.deepEqual(parsed.warnings, []);
    assert.deepEqual(parsed.records, RECORDS.slice(0, parsed.records.length));
  });

  it('passes pretty-printed JSON that fits once compacted whole, not marked truncated', () => {
    const small = { count: 30, records: RECORDS.slice(0, 30) };
    const pretty = JSON.stringify(small, null, 8);
    assert.ok(pretty.length > MAX && JSON.stringify(small).length <= MAX, 'precondition');
    const call = callFor(pretty);
    assert.equal(call.output, JSON.stringify(small));
    assert.equal(call.truncated, undefined);
  });

  it('an omitted result gets a note that says so, not "work with this result"', () => {
    const note = fastLaneToolResultNote(callFor('x'.repeat(MAX + 1)));
    assert.match(note, /liegt dir nicht vor/);
    assert.doesNotMatch(note, /arbeite mit diesem Ergebnis/);
  });

  it('an over-long error output stays an error, without its text', () => {
    const call = callFor(`Error: odoo_failed — ${'trace line\n'.repeat(2000)}`, 'tool-error');
    assert.equal(call.output, FAST_LANE_HANDOFF_OMITTED_ERROR);
    assert.ok(call.output.startsWith('Error:'));
    assert.match(fastLaneToolResultNote(call), /meldete einen Fehler/);
  });

  it('omits what cannot be shortened by whole records (fail closed)', () => {
    const cases = [
      'Name: Matthias Bärwald\n'.repeat(1000),
      JSON.stringify({ summary: { text: 'x'.repeat(MAX) }, records: RECORDS }),
      JSON.stringify({ a: RECORDS, b: RECORDS }),
      JSON.stringify({ records: [{ id: 1, note: 'x'.repeat(MAX) }, ...RECORDS] }),
      JSON.stringify('x'.repeat(MAX + 1)),
      // not all records: a shortened prefix would take another shape in the shield
      JSON.stringify({ count: 101, records: [...RECORDS, null] }),
      JSON.stringify([...RECORDS, 'tail']),
    ];
    for (const raw of cases) {
      const call = callFor(raw);
      assert.equal(call.output, FAST_LANE_HANDOFF_OMITTED_OUTPUT);
      assert.equal(call.truncated, true);
      assert.ok(!call.output.startsWith('Error:'));
    }
  });
});
