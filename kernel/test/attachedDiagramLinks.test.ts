import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import { withoutAttachedDiagramLinks } from '../packages/harness-agent-runtime/src/attachedDiagramLinks.js';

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
