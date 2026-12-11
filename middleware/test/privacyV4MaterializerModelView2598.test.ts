/**
 * #2598 — a render's model view (`MaterializeResult.modelText`,
 * `PrivacyRenderedAnswer.modelText`): the same answer the person gets, with
 * every cell of a `sensitive-masked` column as `[masked]` and every
 * `safe-cleartext` cell as rendered. A team lead reads it in place of the
 * member's closing sentence; it never holds a value the shield kept from the
 * member's model.
 *
 * All names are fictional.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { createDatasetStore } from '@idaria/plugin-privacy-shield/dist/v4/datasetStore.js';
import { createShapeClassifier } from '@idaria/plugin-privacy-shield/dist/v4/shapeClassifier.js';
import { buildDigest } from '@idaria/plugin-privacy-shield/dist/v4/digest.js';
import { materialize } from '@idaria/plugin-privacy-shield/dist/v4/materializer.js';
import { joinRenderedAnswers } from '@idaria/plugin-privacy-shield/dist/v4/renderedAnswers.js';
import { createPrivacyShieldService } from '@idaria/plugin-privacy-shield/dist/index.js';

const OPPORTUNITIES = [
  { contact: 'Jana Beispiel', expected_revenue: 12000, deadline: '2027-01-15' },
  { contact: 'Olaf Muster', expected_revenue: 4500, deadline: '2027-02-01' },
  { contact: null, expected_revenue: 800, deadline: '2027-03-01' },
];
const NAMES = /Jana Beispiel|Olaf Muster/;

const cols = (...fields: string[]) => fields.map((field) => ({ field, label: field }));

function storeWith(rows: readonly Record<string, unknown>[]) {
  const store = createDatasetStore({ classify: createShapeClassifier(), buildDigest, turnId: 'turn-2598' });
  const { datasetId } = store.internToolResult('crm.lead', rows);
  return { store, datasetId };
}

describe('#2598 — Materializer model view', () => {
  it('table: masked column as [masked] in every row, safe columns and prose as rendered', () => {
    const { store, datasetId } = storeWith(OPPORTUNITIES);
    const out = materialize(store, {
      datasetId,
      columns: cols('contact', 'expected_revenue', 'deadline'),
      format: 'table',
      prose: 'Open opportunities:',
    });
    assert.match(out.text, NAMES, 'the person gets the real values');
    assert.doesNotMatch(out.modelText, NAMES);
    assert.ok(out.modelText.startsWith('Open opportunities:\n\n| contact | expected_revenue | deadline |'));
    assert.ok(out.modelText.includes('| [masked] | 12000 | 2027-01-15 |'));
    // An empty masked cell is masked too: the Digest never says which rows hold a value.
    assert.ok(out.modelText.includes('| [masked] | 800 | 2027-03-01 |'));
    assert.equal(out.modelText.split('[masked]').length - 1, 3);
  });

  it('list and scalar follow the same rule', () => {
    const { store, datasetId } = storeWith(OPPORTUNITIES);
    const list = materialize(store, { datasetId, columns: cols('contact', 'expected_revenue'), format: 'list' });
    assert.ok(list.modelText.includes('- contact: [masked], expected_revenue: 12000'));
    assert.doesNotMatch(list.modelText, NAMES);
    const masked = materialize(store, { datasetId, columns: cols('contact'), format: 'scalar' });
    assert.equal(masked.modelText, '[masked]');
    const safe = materialize(store, { datasetId, columns: cols('expected_revenue'), format: 'scalar' });
    assert.equal(safe.modelText, safe.text);
  });

  it('a render of safe columns only is the same text; an empty one too', () => {
    const { store, datasetId } = storeWith(OPPORTUNITIES);
    const safe = materialize(store, { datasetId, columns: cols('expected_revenue', 'deadline'), format: 'table' });
    assert.equal(safe.modelText, safe.text);
    const empty = storeWith([]);
    const none = materialize(empty.store, { datasetId: empty.datasetId, columns: cols('contact'), format: 'table', prose: 'P' });
    assert.equal(none.modelText, none.text);
  });

  it('keeps the truncation footer of a capped render', () => {
    const rows = Array.from({ length: 4 }, (_, i) => ({ contact: `Person ${String(i)} Beispiel`, expected_revenue: i }));
    const { store, datasetId } = storeWith(rows);
    const out = materialize(store, { datasetId, columns: cols('contact', 'expected_revenue'), format: 'table' }, { maxRows: 2 });
    assert.ok(out.modelText.endsWith(out.text.slice(out.text.lastIndexOf('\n\n'))), 'same footer');
    assert.doesNotMatch(out.modelText, /Beispiel/);
  });
});

describe('#2598 — joined renders and the service', () => {
  it('joins model views like texts, and only when every render has one', () => {
    const a = { text: 'A real', modelText: 'A model', maskedValues: [], prose: '' };
    const b = { text: 'B real', modelText: 'B model', maskedValues: [], prose: '' };
    assert.equal(joinRenderedAnswers([a, b])?.modelText, 'A model\n\nB model');
    assert.equal(joinRenderedAnswers([a, { text: 'C', maskedValues: [], prose: '' }])?.modelText, undefined);
  });

  it('the rendered answer the kernel takes carries the model view', async () => {
    const svc = createPrivacyShieldService();
    const turnId = 'turn-2598-svc';
    const interned = await svc.internToolResultV4({
      turnId,
      toolName: 'crm_list',
      rawResult: JSON.stringify(OPPORTUNITIES),
    } as never);
    await svc.runV4Tool({
      turnId,
      toolName: 'v4_render_answer',
      input: { datasetId: interned.datasetId, columns: cols('contact', 'expected_revenue'), format: 'table' },
    } as never);
    const answer = await svc.takeRenderedAnswerV4(turnId);
    assert.ok(answer?.modelText);
    assert.match(answer.text, NAMES);
    assert.doesNotMatch(answer.modelText, NAMES);
    assert.ok(answer.modelText.includes('| [masked] | 12000 |'));
  });
});
