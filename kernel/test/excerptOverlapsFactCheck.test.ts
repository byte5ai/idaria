/**
 * The save-as-memory excerpt (a Haiku call) no longer holds the fact check
 * back. A streamed answer's `done` is what the fact check starts at; before,
 * the agent runtime awaited the excerpt before yielding it, which measured
 * live ~2–5 s of a plain chat turn. Under a fact check that may re-enter the
 * request, the excerpt now runs alongside the fact check and reaches the
 * `done` that goes out through the request's commit.
 *
 * Drives the REAL `AgentRuntime` under the REAL `FactCheckService` (stream,
 * `enforce`); the model, the pipeline and the session logger are stubs. The
 * excerpt extractor only answers once the fact check pipeline has been called,
 * so the old order (excerpt before `done`) would never see it running.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { PalaiaExcerpt, PalaiaExcerptExtractor } from '@idaria/plugin-api';

import type {
  SessionLogEntry,
  SessionLogger,
} from '../packages/harness-agent-runtime/src/sessionLogger.js';
import {
  REQUEST,
  doneOf,
  drain,
  text,
  verifiedTurn,
  type VerifiedTurn,
} from './_helpers/replayTurnFixture.js';
import { approved, blocked } from './_helpers/factCheckVerdictFixtures.js';

const FIRST = 'Die Rechnung INV/2026/0042 über 1.250 EUR ist angelegt.';
const CORRECTED = 'Die Rechnung INV/2026/0042 über 1.200 EUR ist angelegt.';
/** How long the extractor waits for the fact check before giving up. */
const FACT_CHECK_WAIT_MS = 2000;

const excerptOf = (answer: string): PalaiaExcerpt => ({
  suggestedKind: 'insight',
  suggestedSummary: `summary of: ${answer}`,
  excerpts: [answer],
  source: 'llm',
});

function sessionLogger(): SessionLogger {
  const logged: SessionLogEntry[] = [];
  return {
    log(entry: SessionLogEntry) {
      logged.push(entry);
      return Promise.resolve({ turnExternalId: `turn:scope-ex:${String(logged.length)}` });
    },
  } as unknown as SessionLogger;
}

/**
 * An extractor that answers only once the fact check pipeline ran (or after
 * {@link FACT_CHECK_WAIT_MS}), and records whether it saw it running.
 */
function gatedExtractor(turn: () => VerifiedTurn | undefined) {
  const seen: Array<{ answer: string; factCheckWasRunning: boolean }> = [];
  const extractor: PalaiaExcerptExtractor = {
    async extract(input) {
      const startedAt = Date.now();
      while ((turn()?.verifyInputs.length ?? 0) === 0 && Date.now() - startedAt < FACT_CHECK_WAIT_MS) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      seen.push({
        answer: input.cleanedAssistantAnswer,
        factCheckWasRunning: (turn()?.verifyInputs.length ?? 0) > 0,
      });
      return excerptOf(input.cleanedAssistantAnswer);
    },
  };
  return { extractor, seen };
}

describe('the save-as-memory excerpt overlaps the fact check (stream, enforce)', () => {
  it('the fact check runs before the excerpt resolves, and the done that goes out carries it', async () => {
    // The extractor reads the turn lazily: it is built before the turn is.
    const ref: { t?: VerifiedTurn } = {};
    const { extractor, seen } = gatedExtractor(() => ref.t);
    const t = (ref.t = verifiedTurn({
      responses: [text(FIRST)],
      verdicts: [approved()],
      agentRuntime: { sessionLogger: sessionLogger(), excerptExtractor: extractor },
    }));

    const done = doneOf(await drain(t.service.chatStream(REQUEST)));

    assert.equal(seen.length, 1, 'one excerpt for the one pass');
    assert.equal(seen[0]?.factCheckWasRunning, true, 'the fact check did not wait for the excerpt');
    assert.deepEqual(
      (done as { palaiaExcerpt?: PalaiaExcerpt }).palaiaExcerpt,
      excerptOf(FIRST),
      'the excerpt still reaches the client’s done (save-as-memory prefill)',
    );
  });

  it('a delivered correction retry carries the excerpt of the answer it delivers', async () => {
    // The extractor reads the turn lazily: it is built before the turn is.
    const ref: { t?: VerifiedTurn } = {};
    const { extractor, seen } = gatedExtractor(() => ref.t);
    const t = (ref.t = verifiedTurn({
      responses: [text(FIRST), text(CORRECTED)],
      verdicts: [blocked(), approved()],
      agentRuntime: { sessionLogger: sessionLogger(), excerptExtractor: extractor },
    }));

    const done = doneOf(await drain(t.service.chatStream(REQUEST)));

    // The discarded first pass's excerpt is awaited by nobody (its row is
    // never committed), so it may still be running here — only the
    // delivered pass's is asserted.
    assert.ok(
      seen.some((s) => s.answer === CORRECTED),
      'the delivered pass made its own excerpt',
    );
    assert.deepEqual(
      (done as { palaiaExcerpt?: PalaiaExcerpt }).palaiaExcerpt,
      excerptOf(CORRECTED),
      'the done carries the delivered pass’s excerpt — not the contradicted first answer’s',
    );
  });
});
