/**
 * #132 — Confidence-Gated Re-Sampling.
 *
 * Covers:
 *   - `isBorderlineVerdict` for each FactCheckVerdict status.
 *   - `mergeBorderlineVerdicts` for every relevant first/second pair.
 *
 * The borderline/merge helpers carry the decision logic. End-to-end runs
 * of `FactCheckService` over a scripted agent runtime and pipeline live in
 * `factCheckServiceStates.test.ts`, `factCheckServiceEnforceChat.test.ts` and
 * `factCheckServiceEnforceStream.test.ts` (harness:
 * `_helpers/factCheckServiceHarness.ts`). That a resample re-generates the
 * answer over the first run's tool results — never running a tool twice —
 * is driven through a REAL agent runtime in `factCheckServiceWriteSafety.test.ts`.
 */

import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import {
  isBorderlineVerdict,
  type ClaimVerdict,
  type FactCheckPipeline,
  type FactCheckVerdict,
} from '@idaria/fact-check';

import type { ChatStreamEvent } from '../packages/harness-channel-sdk/src/chatAgent.js';
import type { AgentRuntime } from '../packages/harness-agent-runtime/src/agentRuntime.js';
import {
  mergeBorderlineVerdicts,
} from '../packages/harness-agent-runtime/src/factCheckService.js';
import { FactCheckService } from './_helpers/kernelBuiltHoldersSrc.js';

const VERIFIED_CLAIM: ClaimVerdict = {
  status: 'verified',
  claim: {
    id: 'c_1',
    text: '1.234,56 €',
    type: 'amount',
    expectedSource: 'odoo',
    relatedEntities: [],
  },
  source: 'odoo',
};

/** `approved` always rests on at least one verified claim — the pipeline
 *  cannot produce it otherwise, so the fixture does not either. */
function approved(): FactCheckVerdict {
  return { status: 'approved', claims: [VERIFIED_CLAIM], latencyMs: 0 };
}

function skipped(): FactCheckVerdict {
  return { status: 'skipped', reason: 'no_trigger', claims: [], latencyMs: 0 };
}

function unavailable(): FactCheckVerdict {
  return { status: 'unavailable', reason: 'pipeline_error', claims: [], latencyMs: 0 };
}

function unverifiedClaim(cause?: 'not_checked' | 'check_failed'): ClaimVerdict {
  return {
    status: 'unverified',
    claim: { ...VERIFIED_CLAIM.claim, id: 'c_2' },
    reason: 'no evidence',
    ...(cause ? { cause } : {}),
  };
}

function disclaimer(claims: ClaimVerdict[]): FactCheckVerdict {
  return {
    status: 'approved_with_disclaimer',
    claims,
    unverified: claims.filter((c) => c.status === 'unverified'),
    latencyMs: 0,
  };
}

/** One claim confirmed, one checked without confirmation. */
function borderline(): FactCheckVerdict {
  return disclaimer([VERIFIED_CLAIM, unverifiedClaim()]);
}

function blocked(): FactCheckVerdict {
  return {
    status: 'blocked',
    claims: [],
    contradictions: [],
    latencyMs: 0,
  };
}

describe('isBorderlineVerdict', () => {
  it('returns true only for a disclaimer that confirmed a claim and doubts another', () => {
    assert.equal(isBorderlineVerdict(approved()), false);
    assert.equal(isBorderlineVerdict(borderline()), true);
    assert.equal(isBorderlineVerdict(blocked()), false);
    // A resample is a second paid agent runtime turn. Nothing checkable
    // (`skipped`) or a fact check that could not run (`unavailable`) must never
    // buy one — otherwise every small-talk turn would run twice.
    assert.equal(isBorderlineVerdict(skipped()), false);
    assert.equal(isBorderlineVerdict(unavailable()), false);
  });

  it('a disclaimer that confirmed nothing, or doubts only unchecked claims, is not borderline', () => {
    // Nothing confirmed: badged `unverified`, not `partial` — no resample.
    assert.equal(isBorderlineVerdict(disclaimer([unverifiedClaim(), unverifiedClaim()])), false);
    assert.equal(isBorderlineVerdict(disclaimer([unverifiedClaim('check_failed')])), false);
    // A second sample cannot make a claim checkable that no checker accepts.
    assert.equal(
      isBorderlineVerdict(disclaimer([VERIFIED_CLAIM, unverifiedClaim('not_checked')])),
      false,
    );
    // A failed check next to a confirmed claim may clear on a second sample.
    assert.equal(
      isBorderlineVerdict(disclaimer([VERIFIED_CLAIM, unverifiedClaim('check_failed')])),
      true,
    );
  });
});

describe('mergeBorderlineVerdicts', () => {
  it('keeps first when second also lands on borderline (agreement)', () => {
    const merged = mergeBorderlineVerdicts(borderline(), borderline());
    assert.equal(merged.verdict.status, 'approved_with_disclaimer');
    assert.equal(merged.takeSecond, false);
  });

  it('keeps first when second relaxes to approved (no upgrade)', () => {
    const merged = mergeBorderlineVerdicts(borderline(), approved());
    assert.equal(merged.verdict.status, 'approved_with_disclaimer');
    assert.equal(merged.takeSecond, false);
  });

  it('takes second when it escalates to blocked (conservative)', () => {
    const merged = mergeBorderlineVerdicts(borderline(), blocked());
    assert.equal(merged.verdict.status, 'blocked');
    assert.equal(merged.takeSecond, true);
  });

  it('keeps first when the second sample is unavailable or skipped', () => {
    // A second sample that checked nothing adds no signal; the first
    // sample's disclaimer stands and its answer is kept.
    for (const second of [unavailable(), skipped()]) {
      const merged = mergeBorderlineVerdicts(borderline(), second);
      assert.equal(merged.verdict.status, 'approved_with_disclaimer', second.status);
      assert.equal(merged.takeSecond, false, second.status);
    }
  });
});

describe('FactCheckService.chatStream — #1094 degraded turn', () => {
  /** Streams one scripted `done` and records whether the pipeline ran. */
  async function streamOnce(done: ChatStreamEvent): Promise<{
    events: ChatStreamEvent[];
    verifyCalls: number;
  }> {
    let verifyCalls = 0;
    const agentRuntime = {
      agentId: 'default',
      async *chatStream(): AsyncGenerator<ChatStreamEvent> {
        await Promise.resolve();
        yield done;
      },
    } as unknown as AgentRuntime;
    const pipeline = {
      verify: async (): Promise<FactCheckVerdict> => {
        verifyCalls += 1;
        return approved();
      },
    } as unknown as FactCheckPipeline;
    const service = new FactCheckService({
      agentRuntime,
      pipeline,
      enabled: true,
      mode: 'shadow',
      log: () => undefined,
    });
    const events: ChatStreamEvent[] = [];
    for await (const ev of service.chatStream({ userMessage: 'create a widget' })) {
      events.push(ev);
    }
    return { events, verifyCalls };
  }

  it('skips verification for a degraded `done` — no verdict badge on a turn that threw', async () => {
    const degraded = await streamOnce({
      type: 'done',
      answer: 'Dieser Turn wurde nicht abgeschlossen.',
      toolCalls: 1,
      iterations: 2,
      degraded: true,
      committedTools: ['manage_widget'],
      correlationId: 'c-1094',
    });
    assert.equal(degraded.verifyCalls, 0, 'the fact check ran over a degraded turn');
    assert.equal(
      degraded.events.some((e) => e.type === 'fact-check'),
      false,
      'a degraded turn got a fact check badge',
    );

    // Control: an ordinary answer is still verified, so the skip above is the
    // degraded flag's doing and not a harness that never verifies.
    const ordinary = await streamOnce({
      type: 'done',
      answer: 'Das Widget ist angelegt.',
      toolCalls: 1,
      iterations: 2,
    });
    assert.equal(ordinary.verifyCalls, 1);
    assert.equal(
      ordinary.events.some((e) => e.type === 'fact-check'),
      true,
    );
  });
});
