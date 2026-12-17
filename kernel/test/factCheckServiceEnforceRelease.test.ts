/**
 * What `enforce` releases as text. The fact check judges `done.answer`; the
 * text deltas the agent runtime streamed can say more than that answer. A
 * response it discards and re-runs — a pure-text answer that skipped an
 * obligatory helper consult (#332 layer 3), a file it announced but did
 * not build — has already been streamed as deltas when it is discarded, and
 * its text is not in `done.answer`. So a released turn never replays the raw
 * deltas: it carries the text of `done.answer` (without the disclosure block
 * a first turn folds into it) as one delta, right before `done`. The same
 * holds for turns released without a verdict.
 */

import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type { ChatStreamEvent } from '../packages/harness-channel-sdk/src/chatAgent.js';
import { createFactCheckHarness } from './_helpers/factCheckServiceHarness.js';
import type { ScriptedVerdict } from './_helpers/factCheckServiceHarness.js';
import { AMOUNT_TEXT, approved, blocked, unavailable } from './_helpers/factCheckVerdictFixtures.js';
import {
  ANSWER,
  DISCLOSURE,
  DISCLOSURE_BLOCK,
  deltasOf,
  done,
  doneOf,
  releasedAs,
  turn,
} from './_helpers/factCheckStreamScript.js';
import type { DoneEvent } from './_helpers/factCheckStreamScript.js';

/** The figure of the response the agent runtime discarded. */
const DISCARDED = '7.000.000 €';

const FINAL = `Laut Buchhaltung beträgt der Umsatz im dritten Quartal ${AMOUNT_TEXT}.`;

/** A turn whose first response is streamed, then discarded and re-run. */
function rerunTurn(terminal: DoneEvent): ChatStreamEvent[] {
  return [
    { type: 'iteration_start', iteration: 1 },
    { type: 'text_delta', text: `Der Umsatz beträgt ${DISCARDED}.` },
    { type: 'iteration_start', iteration: 2 },
    { type: 'tool_use', id: 't1', name: 'ask_buchhaltung', input: { question: 'Umsatz Q3' } },
    { type: 'tool_result', id: 't1', output: `Umsatz Q3: ${AMOUNT_TEXT}`, durationMs: 900 },
    { type: 'iteration_start', iteration: 3 },
    { type: 'text_delta', text: 'Laut Buchhaltung beträgt der Umsatz im dritten Quartal ' },
    { type: 'text_delta', text: `${AMOUNT_TEXT}.` },
    terminal,
  ];
}

async function runEnforced(verdicts: readonly ScriptedVerdict[], script: ChatStreamEvent[]) {
  const h = createFactCheckHarness({ mode: 'enforce', streams: [script], verdicts });
  return { h, events: await h.stream() };
}

const factCheckEventOf = (events: readonly ChatStreamEvent[]) =>
  events.find((e): e is Extract<ChatStreamEvent, { type: 'fact-check' }> => e.type === 'fact-check');

describe('FactCheckService.chatStream — enforce releases the text the verdict is about', () => {
  it('a response the agent runtime discarded never reaches the client, even when the final answer is approved', async () => {
    const script = rerunTurn(done({}, FINAL));
    const { events, h } = await runEnforced([approved()], script);
    assert.equal(h.verifyInputs[0]?.answer, FINAL, 'the verdict is about the final answer');
    assert.equal(JSON.stringify(events).includes(DISCARDED), false, 'the discarded figure leaked');
    assert.deepEqual(deltasOf(events), [FINAL]);
    const summary = factCheckEventOf(events);
    assert.ok(summary);
    assert.deepEqual(events, [...releasedAs(script, { ...done({}, FINAL), factCheck: summary.summary }), summary]);
  });

  it('the released delta is the answer without the disclosure block the turn folded', async () => {
    const folded = done({ aiDisclosure: DISCLOSURE }, `${ANSWER}\n\n${DISCLOSURE_BLOCK}`);
    const { events } = await runEnforced([approved()], turn(folded));
    assert.deepEqual(deltasOf(events), [ANSWER]);
    assert.equal(doneOf(events)?.answer, `${ANSWER}\n\n${DISCLOSURE_BLOCK}`, 'done.answer unchanged');

    // A turn whose answer is the disclosure block alone streams no delta.
    const onlyBlock = done({ aiDisclosure: DISCLOSURE }, DISCLOSURE_BLOCK);
    const bare = await runEnforced([approved()], turn(onlyBlock));
    assert.deepEqual(deltasOf(bare.events), []);
    assert.equal(doneOf(bare.events)?.answer, DISCLOSURE_BLOCK);
  });

  it('a later turn that did not fold the disclosure releases its answer whole', async () => {
    const unfolded = done({ aiDisclosure: DISCLOSURE });
    const { events } = await runEnforced([approved()], turn(unfolded));
    assert.deepEqual(deltasOf(events), [ANSWER]);
  });
});

describe('FactCheckService.chatStream — enforce releases without a verdict carry their own answer', () => {
  it('a choice card releases its own text, not the response streamed before it', async () => {
    const card = done(
      { pendingClarifyingQuestion: { question: 'Welches Quartal?', options: [{ label: 'Q3', value: 'q3' }] } },
      'Welches Quartal meinst du?',
    );
    const script = rerunTurn(card);
    const { events, h } = await runEnforced([blocked()], script);
    assert.equal(h.verifyInputs.length, 0, 'released without a verdict');
    assert.equal(JSON.stringify(events).includes(DISCARDED), false, 'the discarded figure leaked');
    assert.deepEqual(deltasOf(events), ['Welches Quartal meinst du?']);
    assert.deepEqual(events, releasedAs(script, card));
  });

  it('a degraded turn releases the server notice, not the partial text it streamed', async () => {
    const notice = 'Die Anfrage wurde nicht abgeschlossen. Bereits ausgeführt: create_invoice.';
    const degraded = done({ degraded: true, committedTools: ['create_invoice'], correlationId: 'corr-2' }, notice);
    const { events, h } = await runEnforced([blocked()], rerunTurn(degraded));
    assert.equal(h.verifyInputs.length, 0, 'released without a verdict');
    assert.equal(JSON.stringify(events).includes(DISCARDED), false, 'the partial figure leaked');
    assert.deepEqual(deltasOf(events), [notice]);
    assert.equal(doneOf(events)?.answer, notice);
  });
});

describe('FactCheckService — a card turn that built files is judged before they go out', () => {
  const XLSX = {
    kind: 'file' as const,
    url: '/files/office/fahrten-oktober.xlsx',
    altText: 'fahrten-oktober.xlsx',
    mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
  const CHOICE = { question: 'Auch als Word?', options: [{ label: 'Ja', value: 'ja' }] };
  const MCP_CARD = {
    correlationId: 'corr-1',
    serverId: 'srv-crm',
    serverName: 'Kunden-CRM',
    toolName: 'create_ticket',
    fields: [{ name: 'ticketTitle', required: true }],
  };
  const PROSE = `Die Excel ist fertig, Summe ${AMOUNT_TEXT}.`;

  for (const [label, card] of [
    ['choice card', { pendingClarifyingQuestion: CHOICE }],
    ['MCP input form', { pendingMcpInput: MCP_CARD }],
  ] as const) {
    it(`stream, ${label}: a releasing verdict delivers the card with its files and the badge`, async () => {
      const terminal = done({ ...card, fileAttachments: [XLSX] } as Partial<DoneEvent>, PROSE);
      const { events, h } = await runEnforced([approved()], turn(terminal));
      assert.equal(h.verifyInputs.length, 1, 'judged like an answer');
      assert.equal(h.verifyInputs[0]?.answer, PROSE);
      const out = doneOf(events);
      assert.deepEqual(out?.fileAttachments, [XLSX]);
      assert.ok(out?.pendingClarifyingQuestion ?? out?.pendingMcpInput, 'the card goes out');
      assert.ok(out?.factCheck, 'the verdict rides on done');
    });

    it(`stream, ${label}: a withholding verdict withholds the card and its files`, async () => {
      const terminal = done({ ...card, fileAttachments: [XLSX] } as Partial<DoneEvent>, PROSE);
      const { events, h } = await runEnforced([unavailable()], turn(terminal));
      assert.equal(h.verifyInputs.length, 1);
      const out = doneOf(events);
      assert.equal(out?.answerSource, 'fact-check-blocked');
      assert.equal(out?.fileAttachments, undefined);
      assert.equal(out?.pendingClarifyingQuestion, undefined);
      assert.equal(out?.pendingMcpInput, undefined);
      assert.equal(JSON.stringify(events).includes(XLSX.url), false, 'the file leaked');
      assert.deepEqual(
        h.discardedMcpInputs,
        'pendingMcpInput' in card ? [MCP_CARD.correlationId] : [],
        'a withheld form leaves no parked call behind',
      );
    });
  }

  it('stream, MCP input form: a releasing verdict keeps its parked call', async () => {
    const terminal = done({ pendingMcpInput: MCP_CARD, fileAttachments: [XLSX] } as Partial<DoneEvent>, PROSE);
    const { h } = await runEnforced([approved()], turn(terminal));
    assert.deepEqual(h.discardedMcpInputs, []);
  });

  it('chat(): a withheld MCP input form leaves no parked call behind', async () => {
    const result = {
      answer: PROSE,
      toolCalls: 2,
      iterations: 1,
      pendingMcpInput: MCP_CARD,
      fileAttachments: [XLSX],
    };
    const released = createFactCheckHarness({ mode: 'enforce', results: [result], verdicts: [approved()] });
    await released.service.chat({ userMessage: 'Ticket bitte', sessionScope: 's-m1' });
    assert.deepEqual(released.discardedMcpInputs, []);

    const withheld = createFactCheckHarness({ mode: 'enforce', results: [result], verdicts: [unavailable()] });
    const no = await withheld.service.chat({ userMessage: 'Ticket bitte', sessionScope: 's-m2' });
    assert.equal(no.interactive, undefined);
    assert.deepEqual(withheld.discardedMcpInputs, [MCP_CARD.correlationId]);
  });

  it('stream: a diagram beside a choice card is judged the same way', async () => {
    const diagram = { url: '/files/diagrams/d.png', altText: 'Fahrten', diagramKind: 'mermaid', cacheHit: false };
    const terminal = done(
      { pendingClarifyingQuestion: CHOICE, attachments: [diagram] } as Partial<DoneEvent>,
      PROSE,
    );
    const { events, h } = await runEnforced([blocked()], turn(terminal));
    assert.ok(h.verifyInputs.length >= 1, 'judged like an answer');
    assert.equal(doneOf(events)?.answerSource, 'fact-check-blocked');
    assert.equal(JSON.stringify(events).includes(diagram.url), false, 'the diagram leaked');
  });

  it('chat(): a choice card with a file goes out only on a releasing verdict', async () => {
    const result = {
      answer: PROSE,
      toolCalls: 2,
      iterations: 1,
      pendingClarifyingQuestion: CHOICE,
      fileAttachments: [XLSX],
    };
    const released = createFactCheckHarness({ mode: 'enforce', results: [result], verdicts: [approved()] });
    const ok = await released.service.chat({ userMessage: 'Excel bitte', sessionScope: 's-c1' });
    assert.equal(released.verifyInputs.length, 1);
    assert.equal(ok.attachments?.[0]?.url, XLSX.url);
    assert.ok(ok.interactive, 'the card goes out');

    const withheld = createFactCheckHarness({ mode: 'enforce', results: [result], verdicts: [unavailable()] });
    const no = await withheld.service.chat({ userMessage: 'Excel bitte', sessionScope: 's-c2' });
    assert.equal(withheld.verifyInputs.length, 1);
    assert.equal(no.attachments, undefined);
    assert.equal(no.interactive, undefined);
  });

  it('a choice card without files still needs no verdict', async () => {
    const result = { answer: '', toolCalls: 1, iterations: 1, pendingClarifyingQuestion: CHOICE };
    const h = createFactCheckHarness({ mode: 'enforce', results: [result], verdicts: [blocked()] });
    const answer = await h.service.chat({ userMessage: 'Hallo', sessionScope: 's-c3' });
    assert.equal(h.verifyInputs.length, 0);
    assert.ok(answer.interactive);
  });
});

describe('#1877 — a model_unavailable notice passes the fact check unchecked', () => {
  const notice = {
    code: 'model_unavailable' as const,
    text: 'Pia kann gerade nicht antworten.',
    locale: 'de',
  };
  for (const mode of ['shadow', 'enforce'] as const) {
    it(`${mode}: chat() answers with the system notice, the pipeline is never asked`, async () => {
      const h = createFactCheckHarness({
        mode,
        results: [{ answer: notice.text, toolCalls: 0, iterations: 0, systemNotice: notice }],
        verdicts: [approved()],
      });
      const answer = await h.service.chat({ userMessage: 'Hallo', sessionScope: 's-n' });
      assert.equal(answer.systemNotice?.code, 'model_unavailable');
      assert.equal(answer.speaker?.kind, 'system');
      assert.equal(answer.text, notice.text);
      assert.equal(h.verifyInputs.length, 0);
    });
  }
});
