/**
 * The record of server-rendered answers: a channel hands back the text it
 * delivered, and a model reads the model view in its place.
 *
 * All values are synthetic.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { RenderedAnswerReplay } from '../packages/harness-agent-runtime-extras/src/renderedAnswerReplay.js';

const DELIVERED = [
  'Hier sind die Treffer.',
  '',
  '| Hotel | Adresse | Preis |',
  '| --- | --- | --- |',
  '| Haus Beispiel | Musterweg 8, Testdorf | 66 $ |',
  '| Pension Probe | Am Platz 2, Testdorf | 72 $ |',
].join('\n');
const MODEL_VIEW = [
  'Hier sind die Treffer.',
  '',
  '| Hotel | Adresse | Preis |',
  '| --- | --- | --- |',
  '| [masked] | [masked] | [masked] |',
  '| [masked] | [masked] | [masked] |',
].join('\n');
const HIDDEN = ['Haus Beispiel', 'Musterweg 8', '66 $', 'Pension Probe', 'Am Platz 2', '72 $'];

function assertNothingHidden(text: string): void {
  for (const value of HIDDEN) assert.equal(text.includes(value), false, `"${value}" is still in: ${text}`);
}

describe('rendered answers come back as their model view', () => {
  it('replaces the delivered text as a whole', () => {
    const record = new RenderedAnswerReplay();
    record.remember('chat-1', DELIVERED, MODEL_VIEW);
    assert.deepEqual(record.modelViewOf(DELIVERED, 'chat-1'), { text: MODEL_VIEW, replaced: true });
  });

  it('finds the delivered text between text the channel added', () => {
    const record = new RenderedAnswerReplay();
    record.remember('chat-1', `${DELIVERED}\n`, MODEL_VIEW);
    const view = record.modelViewOf(`Vorspann\n\n${DELIVERED}\n\nEine Datei kam nicht an.`, 'chat-1');
    assert.equal(view.text, `Vorspann\n\n${MODEL_VIEW}\n\nEine Datei kam nicht an.`);
  });

  it('replaces the value lines of a rendered answer the channel changed', () => {
    const record = new RenderedAnswerReplay();
    record.remember('chat-1', DELIVERED, MODEL_VIEW);
    const changed = DELIVERED.replace('Hier sind die Treffer.', 'Treffer:').replace(/\n/g, '\n  ');
    const view = record.modelViewOf(changed, 'chat-1');
    assert.equal(view.replaced, true);
    assertNothingHidden(view.text);
    assert.ok(view.text.includes('| Hotel | Adresse | Preis |'), 'lines the model may read stay');
  });

  it('masks the value lines of an answer whose cells break lines', () => {
    const record = new RenderedAnswerReplay();
    record.remember('chat-1', 'Notiz:\nerste Zeile geheim\nzweite Zeile geheim', 'Notiz:\n[masked]');
    const view = record.modelViewOf('Notiz:\nzweite Zeile geheim\nangefügt', 'chat-1');
    assert.equal(view.text, 'Notiz:\n[masked]\nangefügt');
  });

  it('leaves an answer that is no rendered answer of the chat as it is', () => {
    const record = new RenderedAnswerReplay();
    record.remember('chat-1', DELIVERED, MODEL_VIEW);
    assert.deepEqual(record.modelViewOf('Das Wetter ist gut.', 'chat-1'), {
      text: 'Das Wetter ist gut.',
      replaced: false,
    });
    assert.equal(record.modelViewOf(DELIVERED, 'chat-2').replaced, false);
  });

  it('looks in every chat when the caller names none', () => {
    const record = new RenderedAnswerReplay();
    record.remember('chat-1', DELIVERED, MODEL_VIEW);
    record.remember('chat-2', 'Summe: 2.873,19 €', 'Summe: [masked]');
    assert.equal(record.modelViewOf(DELIVERED).text, MODEL_VIEW);
    assert.equal(record.modelViewOf('Summe: 2.873,19 €').text, 'Summe: [masked]');
  });

  it('keeps nothing for an answer that equals its model view', () => {
    const record = new RenderedAnswerReplay();
    record.remember('chat-1', 'Keine Zeilen.', 'Keine Zeilen.');
    assert.equal(record.modelViewOf('Keine Zeilen.', 'chat-1').replaced, false);
  });

  it('drops the oldest rendered answer of a chat and the chat written longest ago', () => {
    const record = new RenderedAnswerReplay({ maxPerScope: 2, maxScopes: 2 });
    record.remember('chat-1', 'Wert A1', '[masked]');
    record.remember('chat-1', 'Wert A2', '[masked]');
    record.remember('chat-1', 'Wert A3', '[masked]');
    assert.equal(record.modelViewOf('Wert A1', 'chat-1').replaced, false);
    assert.equal(record.modelViewOf('Wert A3', 'chat-1').replaced, true);
    record.remember('chat-2', 'Wert B', '[masked]');
    record.remember('chat-1', 'Wert A4', '[masked]');
    record.remember('chat-3', 'Wert C', '[masked]');
    assert.equal(record.modelViewOf('Wert B', 'chat-2').replaced, false);
    assert.equal(record.modelViewOf('Wert A4', 'chat-1').replaced, true);
  });
});
