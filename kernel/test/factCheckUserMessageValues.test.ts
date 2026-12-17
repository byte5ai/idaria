// A value the user wrote in the message needs no fetching. The trace
// cross-check must not withhold an answer as `tool_not_called` when its Odoo
// claim only repeats such a value; the message is its evidence instead.
import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import {
  FactCheckPipeline,
  type Claim,
  type ClaimExtraction,
  type ClaimVerdict,
  type ClaimExtractor,
  type DeterministicChecker,
  type EvidenceJudge,
  type HardClaim,
  type FactCheckInput,
} from '../packages/harness-fact-check/src/index.js';
import { userMessageStates } from '../packages/harness-fact-check/src/userMessageValues.js';
import { summarise } from '../packages/harness-agent-runtime/src/factCheckVerdicts.js';

const USER =
  'Ich habe die Rechnung RG-2026-0815 von Büro Krause über 1.234,56 € bekommen, fällig am 15.10.2026. ' +
  'Fass mir in einem Satz zusammen, was ich bis wann zahlen muss.';

const claim = (over: Partial<HardClaim> & Pick<HardClaim, 'id' | 'text' | 'type'>): HardClaim => ({
  expectedSource: 'odoo',
  relatedEntities: [],
  ...over,
});

const ID = claim({ id: 'c_001', text: 'RG-2026-0815', type: 'id', value: 'RG-2026-0815', odooRecord: { model: 'account.move', ref: 'RG-2026-0815' } });
const AMOUNT = claim({ id: 'c_002', text: '1.234,56 Euro', type: 'amount', value: 1234.56, unit: '€' });
const DATE = claim({ id: 'c_003', text: '15. Oktober 2026', type: 'date', value: '2026-10-15' });

type Check = (c: HardClaim) => ClaimVerdict;

/** The record could not settle the claim: no anchor, no reader, no field. */
const noRecord: Check = (c) => ({ status: 'unverified', claim: c, reason: 'amount claim without odoo id' });

const pipeline = (
  claims: Claim[],
  check: Check = noRecord,
  onExists: (c: Claim) => void = () => undefined,
): FactCheckPipeline =>
  new FactCheckPipeline({
    extractor: {
      extract: (): Promise<ClaimExtraction> => Promise.resolve({ claims, gaps: [] }),
    } as unknown as ClaimExtractor,
    deterministic: {
      checkAll: (cs: HardClaim[]) => Promise.resolve(cs.map(check)),
      check: (c: HardClaim) => Promise.resolve(check(c)),
      checkRecordExists: (c: Claim) => {
        onExists(c);
        return Promise.resolve({ status: 'verified', claim: c, source: 'odoo' });
      },
    } as unknown as DeterministicChecker,
    judge: {
      checkAll: (cs: Claim[]) =>
        Promise.resolve(cs.map((c) => ({ status: 'unverified', claim: c, reason: 'no excerpt' }))),
      check: () => Promise.reject(new Error('unused')),
    } as unknown as EvidenceJudge,
    log: () => undefined,
  });

const input = (answer: string, userMessage = USER): FactCheckInput => ({
  runId: 'r',
  userMessage,
  answer,
  domainToolsCalled: [],
});

const SUMMARY = 'Du musst die Rechnung RG-2026-0815 über 1.234,56 Euro bis zum 15. Oktober 2026 bezahlen.';

describe('fact check verifies values from the user message against it', () => {
  it('confirms a summary of the user message, with the message as source', async () => {
    const verdict = await pipeline([ID, AMOUNT, DATE]).verify(input(SUMMARY));
    assert.equal(verdict.status, 'approved');
    assert.ok(verdict.claims.every((c) => c.status === 'verified' && c.source === 'user_message'));
    const summary = summarise(verdict, 0, 'enforce');
    assert.equal(summary.withheldCause, undefined);
    assert.equal(summary.contradictionCount, 0);
    assert.equal(summary.unverifiedCount, 0);
  });

  it('re-reads the record and lets it decide where it can', async () => {
    const verdict = await pipeline([ID, AMOUNT], (c) =>
      c.type === 'id'
        ? { status: 'verified', claim: c, source: 'odoo' }
        : { status: 'unverified', claim: c, reason: 'x' },
    ).verify(input(SUMMARY));
    assert.equal(verdict.status, 'approved');
    const bySource = new Map(verdict.claims.map((c) => [c.claim.id, c.status === 'verified' ? c.source : c.status]));
    assert.equal(bySource.get('c_001'), 'odoo');
    assert.equal(bySource.get('c_002'), 'user_message');
  });

  it('blocks a user-written value the record contradicts', async () => {
    const asked = 'Ich habe 1.234,56 € überwiesen, wie hoch ist der offene Betrag von RG-2026-0815?';
    const open = claim({
      id: 'c_005',
      text: '1.234,56 €',
      type: 'amount',
      value: 1234.56,
      odooRecord: { model: 'account.move', id: 7 },
    });
    const verdict = await pipeline([open], (c) => ({
      status: 'contradicted',
      claim: c,
      truth: 2469.12,
      source: 'odoo',
    })).verify(input('Der offene Betrag von RG-2026-0815 ist 1.234,56 €.', asked));
    assert.equal(verdict.status, 'blocked');
    const summary = summarise(verdict, 0, 'enforce');
    assert.equal(summary.contradictionCount, 1);
    assert.notEqual(summary.withheldCause, 'tool_not_called');
  });

  it('keeps a reference the user wrote that is not in Odoo', async () => {
    const verdict = await pipeline([ID], (c) => ({
      status: 'contradicted',
      claim: c,
      truth: null,
      source: 'odoo',
      detail: 'no account.move with name|ref="RG-2026-0815"',
    })).verify(input(SUMMARY));
    assert.equal(verdict.status, 'approved');
    const [only] = verdict.claims;
    assert.ok(only?.status === 'verified' && only.source === 'user_message');
  });

  it('still checks that the record of an anchored soft claim exists', async () => {
    const paid: Claim = {
      id: 'c_006',
      text: 'RG-2026-0815 ist bezahlt',
      type: 'qualitative',
      expectedSource: 'odoo',
      relatedEntities: [],
      odooRecord: { model: 'account.move', ref: 'RG-2026-0815' },
    };
    const existence: string[] = [];
    await pipeline([ID, paid], noRecord, (c) => existence.push(c.id)).verify(
      input('RG-2026-0815 ist bezahlt.'),
    );
    assert.deepEqual(existence, ['c_006']);
  });

  it('still withholds a value the user never wrote', async () => {
    const other = claim({ id: 'c_004', text: '2.469,12 €', type: 'amount', value: 2469.12 });
    const verdict = await pipeline([ID, other]).verify(
      input('RG-2026-0815 ist mit 2.469,12 € offen.'),
    );
    assert.equal(verdict.status, 'blocked');
    assert.equal(summarise(verdict, 0, 'enforce').withheldCause, 'tool_not_called');
    const byId = new Map(verdict.claims.map((c) => [c.claim.id, c.status]));
    assert.equal(byId.get('c_001'), 'verified');
    assert.equal(byId.get('c_004'), 'contradicted');
  });

  it('checks a claim as before when the turn read Odoo', async () => {
    const verdict = await pipeline([ID], (c) => ({ status: 'verified', claim: c, source: 'odoo' })).verify({
      ...input('RG-2026-0815'),
      domainToolsCalled: ['query_odoo_accounting'],
    });
    assert.equal(verdict.status, 'approved');
  });
});

describe('userMessageStates', () => {
  const base = { relatedEntities: [], expectedSource: 'odoo' as const };
  const c = (over: Pick<Claim, 'text' | 'type'> & Partial<Claim>): Claim => ({ id: 'c', ...base, ...over });

  it('finds the claim text as a whole token sequence only', () => {
    assert.equal(userMessageStates(c({ text: 'rg-2026-0815', type: 'id' }), USER), true);
    assert.equal(userMessageStates(c({ text: 'RG-2026-081', type: 'id' }), USER), false);
    assert.equal(userMessageStates(c({ text: '15', type: 'amount' }), 'Im Jahr 2015 kostete es mehr.'), false);
  });

  it('cuts no fragment out of a reference, number or date the user wrote', () => {
    for (const [text, type] of [
      ['2026', 'amount'],
      ['1.234', 'amount'],
      ['56', 'amount'],
      ['10', 'amount'],
      ['15.10.', 'date'],
      ['0815', 'id'],
      ['2026', 'id'],
      ['RG-2026', 'id'],
    ] as const) {
      assert.equal(userMessageStates(c({ text, type }), USER), false, text);
    }
    assert.equal(userMessageStates(c({ text: '42', type: 'id', value: 42 }), 'Betrag 1.042 €, Beleg INV/42.'), false);
  });

  it('still finds a value that sentence punctuation follows', () => {
    assert.equal(userMessageStates(c({ text: '15.10.2026', type: 'date' }), 'Fällig am 15.10.2026.'), true);
    assert.equal(userMessageStates(c({ text: 'RG-2026-0815', type: 'id' }), 'Rechnung RG-2026-0815, bitte prüfen.'), true);
  });

  it('reads amounts in German and English notation', () => {
    assert.equal(userMessageStates(c({ text: '1,234.56 EUR', type: 'amount', value: 1234.56 }), USER), true);
    assert.equal(userMessageStates(c({ text: '1.234,56 €', type: 'amount', value: 1234.56 }), 'It was 1,234.56 EUR.'), true);
    assert.equal(userMessageStates(c({ text: '1.234 €', type: 'amount', value: 1234 }), 'Es sind 1.234 €.'), true);
    assert.equal(userMessageStates(c({ text: '815 €', type: 'amount', value: 815 }), USER), false);
    assert.equal(userMessageStates(c({ text: '2026 €', type: 'amount', value: 2026 }), USER), false);
  });

  it('reads dates written as dd.mm.yyyy or yyyy-mm-dd', () => {
    assert.equal(userMessageStates(c({ text: '15. Oktober', type: 'date', value: '2026-10-15' }), USER), true);
    assert.equal(userMessageStates(c({ text: '15. Oktober', type: 'date', value: '2026-10-15' }), 'fällig 2026-10-15'), true);
    assert.equal(userMessageStates(c({ text: '16. Oktober', type: 'date', value: '2026-10-16' }), USER), false);
  });

  it('never takes an aggregate as given', () => {
    assert.equal(userMessageStates(c({ text: '1.234,56 €', type: 'aggregate', value: 1234.56 }), USER), false);
  });

  it('takes nothing from an empty message', () => {
    assert.equal(userMessageStates(c({ text: 'RG-2026-0815', type: 'id' }), '  '), false);
  });
});
