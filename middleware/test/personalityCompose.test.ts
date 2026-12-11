import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { composePersonalitySection } from '../src/plugins/personalityCompose.js';
import { FAMILY_DEFAULTS } from '../src/plugins/personalityDelta.js';

/**
 * Phase 3 / OB-67 Slice 9 — XML <personality> section composer tests.
 */
describe('composePersonalitySection', () => {
  it('returns empty string when personality is undefined', () => {
    assert.equal(composePersonalitySection({ personality: undefined, family: 'sonnet' }), '');
  });

  it('returns empty string for all-neutral axes + no notes', () => {
    // value ~= family default → neutral
    const out = composePersonalitySection({
      personality: { axes: { directness: FAMILY_DEFAULTS.sonnet.directness } },
      family: 'sonnet',
    });
    assert.equal(out, '');
  });

  it('emits only significant deltas (skips neutral)', () => {
    const out = composePersonalitySection({
      personality: {
        axes: {
          // sonnet directness 55 → 60 = +5 (neutral, skip)
          directness: 60,
          // sonnet sarcasm 15 → 90 = +75 (strong, emit)
          sarcasm: 90,
        },
      },
      family: 'sonnet',
    });
    assert.match(out, /<personality>/);
    assert.match(out, /sarcasm:.*ironic/);
    assert.doesNotMatch(out, /directness:/);
    assert.match(out, /<\/personality>/);
  });

  it('renders a sarcasm-90 hotelagent the way a Builder operator would expect', () => {
    const out = composePersonalitySection({
      personality: {
        axes: { sarcasm: 90, directness: 80, warmth: 20 },
        custom_notes: 'Antworte auf Deutsch wenn der User auf Deutsch schreibt.',
      },
      family: 'sonnet',
    });
    assert.match(out, /sarcasm:.*wry|sarcasm:.*ironic|sarcasm:.*biting/);
    assert.match(out, /directness:.*direct/);
    assert.match(out, /warmth:.*cool|warmth:.*distance/);
    assert.match(out, /Personal notes from the operator/);
    assert.match(out, /Antworte auf Deutsch/);
  });

  it('emits notes-only section when no axes are significant', () => {
    const out = composePersonalitySection({
      personality: { custom_notes: 'Antworte stets auf Deutsch.' },
      family: 'sonnet',
    });
    assert.match(out, /<personality>/);
    assert.match(out, /Personal notes from the operator/);
    assert.match(out, /Antworte stets auf Deutsch\./);
    assert.doesNotMatch(out, /traits, relative/);
  });

  it('different families produce different output for the same axis value', () => {
    const sonnetOut = composePersonalitySection({
      personality: { axes: { conciseness: 50 } },
      family: 'sonnet',
    });
    const haikuOut = composePersonalitySection({
      personality: { axes: { conciseness: 50 } },
      family: 'haiku',
    });
    // Sonnet conciseness 45 → +5 = neutral → empty
    // Haiku conciseness 65 → -15 = neutral too (boundary)
    // → both empty in this exact configuration
    assert.equal(sonnetOut, '');
    assert.equal(haikuOut, '');

    // Move to a value that crosses for Haiku but not Sonnet:
    // value 30 → Sonnet -15 (neutral), Haiku -35 (strong)
    const sonnetOut2 = composePersonalitySection({
      personality: { axes: { conciseness: 30 } },
      family: 'sonnet',
    });
    const haikuOut2 = composePersonalitySection({
      personality: { axes: { conciseness: 30 } },
      family: 'haiku',
    });
    assert.equal(sonnetOut2, '');
    assert.match(haikuOut2, /conciseness:.*expansive|conciseness:.*more elaboration/);
  });

  it('determinism: same input → byte-identical output', () => {
    const input = {
      personality: { axes: { sarcasm: 80, directness: 75 }, custom_notes: 'note' },
      family: 'sonnet' as const,
    };
    assert.equal(
      composePersonalitySection(input),
      composePersonalitySection(input),
    );
  });

  it('trims custom_notes whitespace', () => {
    const out = composePersonalitySection({
      personality: { custom_notes: '   leading and trailing   ' },
      family: 'sonnet',
    });
    assert.match(out, /^<personality>/);
    assert.match(out, /leading and trailing/);
    assert.doesNotMatch(out, / {3}leading/);
  });

  it('output is well-formed XML (single open + single close)', () => {
    const out = composePersonalitySection({
      personality: { axes: { sarcasm: 90 }, custom_notes: 'note' },
      family: 'sonnet',
    });
    const opens = (out.match(/<personality>/g) ?? []).length;
    const closes = (out.match(/<\/personality>/g) ?? []).length;
    assert.equal(opens, 1);
    assert.equal(closes, 1);
  });
});
