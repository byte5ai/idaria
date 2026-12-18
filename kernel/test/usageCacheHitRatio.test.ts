import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { promptTokens } from '../packages/harness-usage-telemetry/src/pricing.js';
import { cacheHitRatio, type UsageByKey } from '../packages/harness-usage-telemetry/src/queries.js';

/**
 * #3265 — the usage page's "Cache hit rate" is the share of ALL prompt tokens
 * served from the cache. Providers count input differently: OpenAI's input
 * tokens include the cache reads, Anthropic's include neither reads nor
 * writes. One formula over the summed ledger was wrong both ways: it dropped
 * Anthropic's cache writes (rate too high) and counted OpenAI's reads twice
 * (rate too low).
 */

const row = (key: string, tokens: Pick<UsageByKey, 'inputTokens' | 'cacheReadTokens' | 'cacheCreationTokens'>): UsageByKey => ({
  key,
  calls: 1,
  costUsd: 0,
  referenceCostUsd: 0,
  outputTokens: 0,
  ...tokens,
});

describe('promptTokens', () => {
  it('adds reads and writes to Anthropic input, which contains neither', () => {
    assert.equal(promptTokens('claude-sonnet-5-5', { inputTokens: 100, cacheReadTokens: 300, cacheCreationTokens: 600 }), 1000);
  });

  it('does not add the reads to OpenAI input, which already contains them', () => {
    assert.equal(promptTokens('gpt-5.4-2026-03-05', { inputTokens: 1000, cacheReadTokens: 800, cacheCreationTokens: 0 }), 1000);
  });

  it('counts a model without a price like Anthropic', () => {
    assert.equal(promptTokens('mystery-model-9', { inputTokens: 10, cacheReadTokens: 5, cacheCreationTokens: 1 }), 16);
  });
});

describe('cacheHitRatio', () => {
  it('reads 800 of 1000 OpenAI input tokens from the cache as 80 %', () => {
    assert.equal(cacheHitRatio([row('gpt-5.4', { inputTokens: 1000, cacheReadTokens: 800, cacheCreationTokens: 0 })]), 0.8);
  });

  it('counts Anthropic cache writes as input', () => {
    // The ledger of the report: written 93 810, read 55 582. Without the
    // writes in the denominator the rate read 65 % instead of 33 %.
    const sonnet = row('claude-sonnet-5-5', { inputTokens: 30_000, cacheReadTokens: 55_582, cacheCreationTokens: 93_810 });
    assert.equal(cacheHitRatio([sonnet]), 55_582 / (30_000 + 55_582 + 93_810));
  });

  it('sums each model with its own provider convention', () => {
    const ratio = cacheHitRatio([
      row('gpt-5.4', { inputTokens: 1000, cacheReadTokens: 800, cacheCreationTokens: 0 }),
      row('claude-sonnet-5-5', { inputTokens: 100, cacheReadTokens: 300, cacheCreationTokens: 600 }),
    ]);
    assert.equal(ratio, (800 + 300) / (1000 + 1000));
  });

  it('is 0 without prompt tokens', () => {
    assert.equal(cacheHitRatio([]), 0);
  });
});
