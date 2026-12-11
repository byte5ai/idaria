/**
 * #914 follow-up — an agent's identity compiled into its system prompt.
 *
 * Four controls, one prompt. What is worth pinning is not the wording of the
 * sections (their own compilers own that, and their own suites test it) but
 * the ASSEMBLY: which sections appear, in what order, and when the whole
 * thing is nothing at all.
 *
 * The order is a contract, not a preference. `[instructions, personality,
 * boundaries, sycophancy]` is the section order the retired agent runtime
 * used for its helpers — who you are, how you sound, what you must not do, how not to
 * flatter. A prompt that put limits before character would read as an agent
 * apologising before it introduces itself.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  agentPersonalityFamilies,
  composeAgentIdentityPrompt,
  inferFamilyFromModel,
} from '../src/services/agentIdentityPrompt.js';
import { personalityBaseline } from '../src/plugins/personalityDelta.js';

const EMPTY = {
  instructions: null,
  personality: null,
  quality: null,
  family: 'sonnet' as const,
};

describe('agent identity → system prompt (#914)', () => {
  it('compiles to nothing when nothing is authored', () => {
    const out = composeAgentIdentityPrompt(EMPTY);
    // `null`, not `''`: the caller stores it, and NULL is what makes the
    // platform-wide assistant identity apply unchanged.
    assert.equal(out.text, null);
    assert.deepEqual(out.droppedBoundaryPresets, []);
  });

  it('compiles to nothing when the personality is all-neutral and empty', () => {
    const out = composeAgentIdentityPrompt({
      ...EMPTY,
      personality: { axes: { directness: 50, warmth: 50 } },
      quality: { boundaries: { presets: [], custom: [] } },
    });
    assert.equal(
      out.text,
      null,
      'axes at the family default say nothing the model does not already do',
    );
  });

  it('carries the administrator text through verbatim', () => {
    const out = composeAgentIdentityPrompt({
      ...EMPTY,
      instructions: '  You are the sales agent.  ',
    });
    assert.equal(out.text, 'You are the sales agent.');
  });

  it('assembles the sections in the documented order', () => {
    const out = composeAgentIdentityPrompt({
      instructions: 'You are the sales agent.',
      personality: {
        // Far enough from the Sonnet baseline to be emitted at all.
        axes: { directness: 95, sarcasm: 95 },
        custom_notes: 'Antworte auf Deutsch.',
      },
      quality: {
        sycophancy: 'high',
        boundaries: { presets: ['no-pii'], custom: ['Never quote prices.'] },
      },
      family: 'sonnet',
    });
    const text = out.text ?? '';

    const instructionsAt = text.indexOf('You are the sales agent.');
    const personalityAt = text.indexOf('<personality>');
    const boundariesAt = text.indexOf('## Boundaries');
    const sycophancyAt = text.toLowerCase().lastIndexOf('sycophancy');

    assert.ok(instructionsAt >= 0, 'instructions present');
    assert.ok(personalityAt > instructionsAt, 'personality follows the instructions');
    assert.ok(boundariesAt > personalityAt, 'boundaries follow the personality');
    assert.ok(
      sycophancyAt > boundariesAt,
      'the anti-flattery guard closes the prompt',
    );
    // The administrator's own note rides inside the personality section, not as a
    // fifth block — that is where its compiler puts it.
    assert.ok(text.includes('Antworte auf Deutsch.'));
    assert.ok(text.includes('Never quote prices.'));
  });

  it('reports boundary presets it could not resolve', () => {
    const out = composeAgentIdentityPrompt({
      ...EMPTY,
      quality: {
        boundaries: { presets: ['no-pii', 'from-the-future'], custom: [] },
      },
    });
    assert.deepEqual(out.droppedBoundaryPresets, ['from-the-future']);
    // The rules that DO resolve still apply — one unknown id does not void
    // the section.
    assert.ok((out.text ?? '').includes('## Boundaries'));
  });

  it('gives boundaries precedence over a later licensing rule (#1100)', () => {
    // Repro from #1100: a no-legal-advice boundary and sycophancy=high.
    // The high guard's "informational only" rule sits BELOW the boundary and
    // used to license the exact answer the boundary forbids. The composed
    // prompt must (a) declare that boundaries override the rest, and (b) carry
    // the licence rule's carve-out so the two no longer contradict.
    const out = composeAgentIdentityPrompt({
      instructions: 'You are the support agent.',
      personality: null,
      quality: {
        sycophancy: 'high',
        boundaries: { presets: ['no-legal-advice'], custom: [] },
      },
      family: 'sonnet',
    });
    const text = out.text ?? '';

    // (a) the precedence clause is present, inside the Boundaries section,
    //     ahead of the anti-sycophancy block that closes the prompt.
    const overrideAt = text.indexOf('override every other instruction');
    const boundariesAt = text.indexOf('## Boundaries');
    const sycophancyAt = text.indexOf('## Anti-Sycophancy Protocol');
    assert.ok(overrideAt >= 0, 'precedence clause present');
    assert.ok(boundariesAt >= 0 && boundariesAt < overrideAt, 'clause is in the Boundaries section');
    assert.ok(overrideAt < sycophancyAt, 'precedence is stated before the sycophancy block');

    // (b) the licence rule no longer contradicts the boundary — it defers.
    assert.match(text, /unless a Boundary above forbids/i);
  });

  it('emits different traits for different model families', () => {
    const personality = { axes: { conciseness: 85 } };
    const sonnet = composeAgentIdentityPrompt({
      ...EMPTY,
      personality,
      family: 'sonnet',
    });
    const haiku = composeAgentIdentityPrompt({
      ...EMPTY,
      personality,
      family: 'haiku',
    });
    // Haiku is already terse; the same slider therefore has less to say
    // about it. This is the whole reason the family is stored alongside the
    // compiled prompt.
    assert.notEqual(sonnet.text, haiku.text);
  });

  it('maps model ids onto their own family, never a guessed sonnet (#1893)', () => {
    assert.equal(inferFamilyFromModel('claude-haiku-4-5'), 'haiku');
    assert.equal(inferFamilyFromModel('anthropic:claude-opus-5'), 'opus');
    assert.equal(inferFamilyFromModel('claude-sonnet-5'), 'sonnet');
    assert.equal(inferFamilyFromModel('claude-fable-5-1'), 'fable');
    assert.equal(inferFamilyFromModel('opus-cli'), 'opus');
    assert.equal(inferFamilyFromModel('claude-3-instant'), 'anthropic-claude');
    assert.equal(inferFamilyFromModel('gpt-5.4'), 'openai-gpt');
    assert.equal(inferFamilyFromModel('openai:o3'), 'openai-gpt');
    assert.equal(inferFamilyFromModel('gemini-2.5-pro'), 'google-gemini');
    assert.equal(inferFamilyFromModel('gemma-3-27b'), 'google-gemma');
    assert.equal(inferFamilyFromModel('mistral-large-latest'), 'mistral');
    assert.equal(inferFamilyFromModel('deepseek-chat'), 'deepseek');
    assert.equal(inferFamilyFromModel('phi-4'), 'microsoft-phi');
    // Not a model: resolve first — unresolved, the neutral profile.
    assert.equal(inferFamilyFromModel(''), 'unknown');
    assert.equal(inferFamilyFromModel('auto'), 'unknown');
    assert.equal(inferFamilyFromModel('class:balanced'), 'unknown');
    assert.equal(inferFamilyFromModel('some-house-model'), 'unknown');
  });

  it('measures an auto agent against the model the registry resolves (#1893)', () => {
    const auto = { modelPolicy: { primary: 'auto' as const, fallback: 'none' as const } };
    assert.deepEqual(agentPersonalityFamilies(auto, 'claude-fable-5-1'), ['fable']);
    assert.deepEqual(agentPersonalityFamilies(auto, 'gpt-5'), ['openai-gpt']);
    // A class id in model_routing.main is not a model; unresolved → unknown.
    assert.deepEqual(
      agentPersonalityFamilies({ modelRouting: { main: 'class:balanced' } }),
      ['unknown'],
    );
    assert.deepEqual(agentPersonalityFamilies({}), ['unknown']);
    // An explicit primary outranks the resolved auto model.
    assert.deepEqual(
      agentPersonalityFamilies(
        { modelPolicy: { primary: { provider: 'anthropic', model: 'claude-haiku-4-5' }, fallback: 'none' } },
        'claude-opus-5',
      ),
      ['haiku'],
    );
  });

  it('a slider on its model baseline emits nothing, for every family (#1893)', () => {
    for (const family of ['sonnet', 'opus', 'haiku', 'fable', 'openai-gpt', 'unknown'] as const) {
      const composed = composeAgentIdentityPrompt({
        ...EMPTY,
        personality: { axes: { ...personalityBaseline(family) } },
        family,
      });
      assert.equal(composed.text, null, `${family}: the baseline itself is neutral`);
    }
  });

  it('Fable has its own baseline, derived from Opus (#1893)', () => {
    assert.deepEqual(personalityBaseline('fable'), personalityBaseline('opus'));
    assert.notDeepEqual(personalityBaseline('fable'), personalityBaseline('sonnet'));
  });
});
