import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import {
  DiagramLinkStreamFilter,
  withoutAttachedDiagramLinks,
} from '../packages/harness-agent-runtime/src/attachedDiagramLinks.js';

const URL_A = 'https://idaria.example/diagrams/dl/default%2F58a6b0f2.png?exp=1796987492&sig=6763ab';
const diagrams = [{ url: URL_A }];

describe('withoutAttachedDiagramLinks', () => {
  it('removes a Markdown image of an attached diagram', () => {
    const answer = `Hier das Diagramm:\n\n![Ablauf Urlaubsantrag](${URL_A})\n\nSag Bescheid, wenn du Änderungen willst.`;
    assert.equal(
      withoutAttachedDiagramLinks(answer, diagrams),
      'Hier das Diagramm:\n\nSag Bescheid, wenn du Änderungen willst.',
    );
  });

  it('matches by origin and path, whatever the signature and the encoding', () => {
    const copied = 'https://idaria.example/diagrams/dl/default/58a6b0f2.png?exp=1&sig=other';
    assert.equal(withoutAttachedDiagramLinks(`Hier:\n![x](${copied})`, diagrams), 'Hier:');
  });

  it('keeps the label of a link and drops a bare URL', () => {
    assert.equal(
      withoutAttachedDiagramLinks(`Siehe [das Diagramm](${URL_A}) oder ${URL_A} direkt.`, diagrams),
      'Siehe das Diagramm oder direkt.',
    );
    assert.equal(withoutAttachedDiagramLinks(`Hier: ${URL_A}.`, diagrams), 'Hier:.');
    assert.equal(withoutAttachedDiagramLinks(`Der Link \`${URL_A}\` gilt.`, diagrams), 'Der Link gilt.');
    assert.equal(withoutAttachedDiagramLinks(`Link: <${URL_A}>`, diagrams), 'Link:');
  });

  it('leaves other images, links and text unchanged', () => {
    const answer =
      'Text ![logo](https://cdn.example/logo.png) und [Doku](https://idaria.example/diagrams/dl/default%2Fother.png?sig=1)  \nzweite Zeile';
    assert.equal(withoutAttachedDiagramLinks(answer, diagrams), answer);
  });

  it('leaves the text away from a removed reference as written', () => {
    const answer = `  Einleitung\n\n\`\`\`\nx\n\n\n\ny\n   \n\`\`\`\n![a](${URL_A})\nEnde\n`;
    assert.equal(
      withoutAttachedDiagramLinks(answer, diagrams),
      '  Einleitung\n\n```\nx\n\n\n\ny\n   \n```\nEnde\n',
    );
  });

  it('returns the answer unchanged without diagrams', () => {
    const answer = `![x](${URL_A})`;
    assert.equal(withoutAttachedDiagramLinks(answer, undefined), answer);
    assert.equal(withoutAttachedDiagramLinks(answer, []), answer);
  });

  it('never leaves an empty answer', () => {
    assert.equal(withoutAttachedDiagramLinks(`![Ablauf](${URL_A})`, diagrams), 'Ablauf');
    assert.equal(withoutAttachedDiagramLinks(`![](${URL_A})`, diagrams), `![](${URL_A})`);
  });

  it('removes every attached diagram of the turn', () => {
    const urlB = 'https://idaria.example/diagrams/dl/default%2Fb.png?exp=2&sig=cd';
    const answer = `Erstes:\n![a](${URL_A})\nZweites:\n![b](${urlB})`;
    assert.equal(withoutAttachedDiagramLinks(answer, [...diagrams, { url: urlB }]), 'Erstes:\nZweites:');
  });
});

/** The preview `chunks` stream to, as one string, with the filter flushed at the end. */
function preview(chunks: readonly string[], known: readonly { url: string }[] = diagrams): string {
  const filter = new DiagramLinkStreamFilter(() => known);
  return chunks.map((chunk) => filter.push(chunk)).join('') + filter.flush();
}

/** `text` cut into pieces of `size` characters. */
function pieces(text: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

describe('DiagramLinkStreamFilter', () => {
  it('keeps an image of an attached diagram out of the preview, however the chunks fall', () => {
    const answer = `Hier das Diagramm:\n\n![Ablauf](${URL_A})\n\nFertig.`;
    for (const size of [1, 2, 3, 7, 50, answer.length]) {
      assert.equal(preview(pieces(answer, size)), 'Hier das Diagramm:\n\n\n\nFertig.', `chunk size ${String(size)}`);
    }
  });

  it('keeps the label of a link and drops a bare URL', () => {
    const answer = `Siehe [das Diagramm](${URL_A}) oder ${URL_A} direkt, <${URL_A}>.`;
    for (const size of [1, 4, answer.length]) {
      assert.equal(preview(pieces(answer, size)), 'Siehe das Diagramm oder  direkt, .');
    }
  });

  it('decides an image inside a link label first, as the final answer does', () => {
    const answer = `Vorher [![Ablauf](${URL_A})](${URL_A}) nachher.`;
    for (const size of [1, 2, 5, answer.length]) {
      assert.equal(preview(pieces(answer, size)), 'Vorher  nachher.', `chunk size ${String(size)}`);
    }
    const other = `[![Logo](https://cdn.example/l.png)](https://docs.example/a) Ende`;
    for (const size of [1, 4, other.length]) assert.equal(preview(pieces(other, size)), other);
  });

  it('drops the diagram URL from a label it keeps, as the final answer does', () => {
    const answer = `Siehe [${URL_A}](${URL_A}) und [${URL_A}](https://docs.example/a) dort.`;
    const expected = 'Siehe  und [](https://docs.example/a) dort.';
    for (const size of [1, 6, answer.length]) assert.equal(preview(pieces(answer, size)), expected);
    assert.equal(withoutAttachedDiagramLinks(answer, diagrams), 'Siehe und [](https://docs.example/a) dort.');
  });

  it('passes other text, images, links and brackets as written', () => {
    const answer =
      'Text ![logo](https://cdn.example/logo.png) und [1] eckig [Doku](https://docs.example/a) ' +
      'h ht http: <b> ! [offen\nhttps://other.example/x.';
    for (const size of [1, 3, answer.length]) assert.equal(preview(pieces(answer, size)), answer);
  });

  it('holds back only what may still become a reference', () => {
    const filter = new DiagramLinkStreamFilter(() => diagrams);
    assert.equal(filter.push('Hier: ![Abl'), 'Hier: ');
    assert.equal(filter.push(`auf](${URL_A}`), '');
    assert.equal(filter.push(') Ende'), ' Ende');
    assert.equal(filter.push(' und htt'), ' und ');
    assert.equal(filter.push('ps://docs.example/b '), 'https://docs.example/b ');
    assert.equal(filter.flush(), '');
  });

  it('releases an unfinished reference unchanged when the text ends', () => {
    const filter = new DiagramLinkStreamFilter(() => diagrams);
    assert.equal(filter.push('Hier: ![Ablauf]('), 'Hier: ');
    assert.equal(filter.flush(), '![Ablauf](');
  });

  it('asks for the diagrams only when a reference has to be decided, and each time', () => {
    let asked = 0;
    let known: { url: string }[] = [];
    const filter = new DiagramLinkStreamFilter(() => {
      asked += 1;
      return known;
    });
    assert.equal(filter.push('Nur Text, kein Link. '), 'Nur Text, kein Link. ');
    assert.equal(asked, 0);
    assert.equal(filter.push(`![a](${URL_A}) `), `![a](${URL_A}) `);
    known = diagrams;
    assert.equal(filter.push(`![b](${URL_A}) `), ' ');
    assert.equal(asked, 2);
  });
});
