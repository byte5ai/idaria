/**
 * The notice a user reads when the fact check withheld an answer in
 * `enforce` mode. Text-only channels render nothing else, so the sentence has
 * to carry both halves on its own: that the answer was withheld, and why —
 * in words that are true for the cause and never stronger — plus what to do
 * next. DE by default, EN on request, plain text.
 *
 * The production incident (2026-10-07): three Teams answers withheld for
 * missing `[ref:…]` markers told the user "Die Faktenprüfung hat einen
 * Widerspruch gefunden" — no source had contradicted anything.
 */

import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import {
  composeFactCheckBlockedText,
  type FactCheckWithheldCause,
} from '@idaria/channel-sdk';

const contradicted = (n: number) => ({
  badge: 'failed' as const,
  contradictionCount: n,
  withheldCause: 'contradicted' as const,
});
const withCause = (withheldCause: FactCheckWithheldCause) => ({
  badge: 'unverified' as const,
  contradictionCount: 0,
  withheldCause,
});

const CONTRADICTION_WORDS = /Widerspruch|widersprech|widerspricht|contradict/i;

describe('composeFactCheckBlockedText', () => {
  it('names one or several contradictions, in German by default', () => {
    const one = composeFactCheckBlockedText(undefined, contradicted(1));
    assert.match(one, /^Diese Antwort wurde zurückgehalten/);
    assert.match(one, /einen Widerspruch zu den Quelldaten gefunden/);
    assert.match(one, /Stelle die Frage erneut/);
    assert.match(composeFactCheckBlockedText('de', contradicted(2)), /2 Widersprüche zu den Quelldaten/);
  });

  it('switches to English for an English locale', () => {
    assert.match(
      composeFactCheckBlockedText('en', contradicted(1)),
      /^This answer was withheld: .*a contradiction with the source data\./,
    );
    assert.match(composeFactCheckBlockedText('en-GB', contradicted(3)), /3 contradictions/);
    assert.match(composeFactCheckBlockedText('en', contradicted(1)), /Ask again/);
  });

  it('never calls a missing citation a contradiction, and says what happened', () => {
    const de = composeFactCheckBlockedText('de', withCause('citation_missing'));
    const en = composeFactCheckBlockedText('en', withCause('citation_missing'));
    assert.doesNotMatch(de, CONTRADICTION_WORDS, de);
    assert.doesNotMatch(en, CONTRADICTION_WORDS, en);
    assert.match(de, /keine Quellen/);
    assert.match(en, /without naming the sources/);
  });

  it('says no data was retrieved when the turn made no call for it — never "no access"', () => {
    const de = composeFactCheckBlockedText('de', withCause('tool_not_called'));
    assert.doesNotMatch(de, CONTRADICTION_WORDS, de);
    assert.doesNotMatch(de, /kein Zugriff|nicht erreichbar|technische/i, de);
    assert.match(de, /ohne dass die Daten in diesem Durchlauf abgerufen wurden/);
    assert.match(composeFactCheckBlockedText('en', withCause('tool_not_called')), /without the data having been retrieved/);
  });

  it('names a technical fault as such, with a retry-later next step', () => {
    const de = composeFactCheckBlockedText('de', withCause('check_failed'));
    assert.match(de, /technischen Störung nicht abgeschlossen/);
    assert.match(de, /wende dich an den Support/);
    assert.doesNotMatch(de, CONTRADICTION_WORDS, de);
    assert.match(composeFactCheckBlockedText('en', withCause('check_failed')), /technical fault/);
  });

  it('says unbacked claims could not be backed, and an unchecked answer was not checked', () => {
    const unbacked = composeFactCheckBlockedText('de', withCause('insufficient_evidence'));
    assert.match(unbacked, /nicht alle Angaben ließen sich mit den abgerufenen Daten belegen/i);
    assert.doesNotMatch(unbacked, CONTRADICTION_WORDS, unbacked);
    const unchecked = composeFactCheckBlockedText('de', withCause('not_checked'));
    assert.match(unchecked, /nicht übergeben werden/);
    assert.doesNotMatch(unchecked, /technische|Widerspruch/i, unchecked);
  });

  it('falls back to the counts for a summary built without a cause', () => {
    assert.match(
      composeFactCheckBlockedText('de', { badge: 'failed', contradictionCount: 1 }),
      /einen Widerspruch/,
    );
    assert.match(
      composeFactCheckBlockedText('de', { badge: 'unavailable', contradictionCount: 0 }),
      /technischen Störung/,
    );
    assert.match(
      composeFactCheckBlockedText('de', { badge: 'partial', contradictionCount: 0 }),
      /nicht alle Angaben/i,
    );
  });

  it('reads a count that is not a positive integer as no contradiction', () => {
    for (const n of [0, -1, 1.5, Number.NaN]) {
      const text = composeFactCheckBlockedText('de', { badge: 'failed', contradictionCount: n });
      assert.doesNotMatch(text, CONTRADICTION_WORDS, String(n));
    }
  });

  it('is one plain-text paragraph for every cause', () => {
    const causes: FactCheckWithheldCause[] = [
      'contradicted',
      'tool_not_called',
      'citation_missing',
      'insufficient_evidence',
      'check_failed',
      'not_checked',
    ];
    for (const locale of ['de', 'en']) {
      for (const cause of causes) {
        const text = composeFactCheckBlockedText(locale, withCause(cause));
        assert.doesNotMatch(text, /[<>*_`\n]/, text);
      }
    }
  });
});
