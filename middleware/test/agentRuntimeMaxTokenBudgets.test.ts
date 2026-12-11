/**
 * #1210 — the agent runtime / helper output budgets are sized for THINKING
 * PLUS the reply, and the provider seam clamps them per model.
 *
 * Nothing asserted these numbers before, which is how `.env.example` came to
 * ship `AGENT_RUNTIME_MAX_TOKENS=4096` against a code default of `8192` and a
 * manifest help text claiming `4096` — three answers to one question, none of
 * them the one the running code used.
 *
 * The budget still lives in four places, and it has to: the plugin's
 * `DEFAULT_MAX_TOKENS` (the value the running agent runtime uses, and its floor),
 * the host's `AGENT_RUNTIME_MAX_TOKENS` schema default, `.env.example` and the
 * manifest help text. They cannot be collapsed into one import — the plugin
 * package is imported BY the app layer and may not import it back, and the env
 * example and manifest are text administrators read. So each copy is pinned here,
 * against the plugin's exported constant and against the frontier class's
 * registry `maxTokens` the number is derived from.
 */

import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import YAML from 'yaml';

import { DEFAULT_MAX_TOKENS } from '../packages/harness-agent-runtime/src/plugin.js';
import { ConfigSchema } from '../src/config.js';
import { BUILTIN_LLM_PROVIDERS } from '../src/platform/builtinLlmProviders.js';

const TEST_ROOT = fileURLToPath(new URL('.', import.meta.url));
const MIDDLEWARE_ROOT = join(TEST_ROOT, '..');

/** The budget a turn on the default `class:frontier` model gets. */
const AGENT_RUNTIME_BUDGET = 32_000;
/** Helpers answer one delegated question — half the agent runtime's. */
const HELPER_BUDGET = 16_000;

function schemaDefault(key: 'AGENT_RUNTIME_MAX_TOKENS' | 'HELPER_MAX_TOKENS'): number {
  return ConfigSchema.shape[key].parse(undefined) as number;
}

describe('#1210 agent runtime + helper output budgets', () => {
  it('the schema defaults are sized for thinking plus the reply', () => {
    assert.equal(schemaDefault('AGENT_RUNTIME_MAX_TOKENS'), AGENT_RUNTIME_BUDGET);
    assert.equal(schemaDefault('HELPER_MAX_TOKENS'), HELPER_BUDGET);
  });

  it('the plugin default (and its floor) is the same budget as the env default', () => {
    // The plugin's copy is the one a turn actually runs on: it floors whatever
    // the installed config says, so a drift here silently overrides the host's
    // schema default rather than conflicting with it visibly.
    assert.equal(DEFAULT_MAX_TOKENS, AGENT_RUNTIME_BUDGET);
    assert.equal(DEFAULT_MAX_TOKENS, schemaDefault('AGENT_RUNTIME_MAX_TOKENS'));
  });

  it('the agent runtime budget never overshoots the frontier class it resolves to', () => {
    // `AGENT_RUNTIME_MODEL` defaults to `class:frontier`; the budget is taken
    // from that class's own registry ceiling, so the default config asks for
    // everything the default model can give without ever overshooting it.
    assert.equal(ConfigSchema.shape.AGENT_RUNTIME_MODEL.parse(undefined), 'class:frontier');
    const anthropic = BUILTIN_LLM_PROVIDERS.find((p) => p.id === 'anthropic');
    assert.ok(anthropic, 'the bundled anthropic provider must exist');
    const seeded = (anthropic.models ?? []).filter((m) => m.class === 'frontier');
    assert.ok(seeded.length > 0, 'the anthropic seed must list a frontier model');
    for (const m of seeded) {
      // `>=`, not `===`: the invariant is that the default never OVERSHOOTS the
      // frontier ceiling (overshooting is the 400 the clamp exists to avoid).
      // A vendor raising Opus's output cap is not a defect in a config default.
      assert.ok(
        m.maxTokens >= AGENT_RUNTIME_BUDGET,
        `${m.id} caps output at ${m.maxTokens}, below the default AGENT_RUNTIME_MAX_TOKENS of ${AGENT_RUNTIME_BUDGET}`,
      );
    }
    // The seed is only what a cold boot uses; live discovery replaces it with
    // whatever `GET /v1/models` reports, filling gaps from these family rules.
    // They must carry the same ceiling or the budget goes stale on the next
    // Opus generation — the failure mode the class ref exists to avoid.
    const rules = (anthropic.discovery?.classify ?? []).filter((r) => r.class === 'frontier');
    assert.ok(rules.length > 0, 'the anthropic discovery rules must classify a frontier family');
    for (const r of rules) {
      assert.ok(
        r.maxTokens !== undefined && r.maxTokens >= AGENT_RUNTIME_BUDGET,
        `discovery rule '${r.match}' fills in ${String(r.maxTokens)}, below the default AGENT_RUNTIME_MAX_TOKENS of ${AGENT_RUNTIME_BUDGET}`,
      );
    }
  });

  it('.env.example ships the schema defaults, not stale smaller ones', () => {
    const env = readFileSync(join(MIDDLEWARE_ROOT, '.env.example'), 'utf8');
    assert.match(env, new RegExp(`^AGENT_RUNTIME_MAX_TOKENS=${AGENT_RUNTIME_BUDGET}$`, 'm'));
    assert.match(env, new RegExp(`^HELPER_MAX_TOKENS=${HELPER_BUDGET}$`, 'm'));
  });

  it('the manifest help text names the shipping default', () => {
    // Parsed, not grepped: the help text is administrator-facing prose that may be
    // reflowed into a folded scalar at any time, and a line-based match would
    // then pass or fail for reasons that have nothing to do with the number.
    const manifest = YAML.parse(
      readFileSync(
        join(MIDDLEWARE_ROOT, 'packages', 'harness-agent-runtime', 'manifest.yaml'),
        'utf8',
      ),
    ) as {
      setup?: { fields?: Array<{ key?: string; help?: string | Record<string, string> }> };
    };
    const field = (manifest.setup?.fields ?? []).find(
      (f) => f.key === 'max_tokens',
    );
    assert.ok(field, 'the manifest must declare the max_tokens setup field');
    // #1401 — help is an {en, de} map; every language must name the number.
    const helps = typeof field.help === 'string' ? { text: field.help } : (field.help ?? {});
    assert.ok(Object.keys(helps).length > 0, 'the field must have help text');
    for (const [locale, text] of Object.entries(helps)) {
      assert.ok(
        text.includes(String(AGENT_RUNTIME_BUDGET)),
        `the ${locale} help text must name ${AGENT_RUNTIME_BUDGET}, it said: ${text}`,
      );
    }
  });
});
