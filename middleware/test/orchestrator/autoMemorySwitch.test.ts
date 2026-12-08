/**
 * #2582 / ADR-0428 — the per-agent automatic memory switch, on every path a
 * turn reaches long-term memory through the automatic writers.
 *
 * Drives the REAL `Orchestrator` on each path that writes a turn: the buffered
 * chat turn (`runTurn`, what channels and routines call), the streamed turn
 * (`chatStream`, web chat), the verifier's commit-on-delivery (a deferred
 * row, buffered and streamed), and the CLI runtime's record
 * (`recordCliTurn`). Which automatic writer a path runs is today's
 * behaviour, unchanged here: the buffered turn extracts facts, the streamed
 * turn auto-promotes, the CLI record does both. For each: the switch off →
 * neither runs and the turn row is written tail-only (kept for the
 * conversation, not as knowledge); on → unchanged. The tool
 * result the answer carries is the content that must not be remembered when
 * the switch is off. Only the model, the session logger, the fact extractor
 * and the graph pool are recording stubs. All values are synthetic.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { FactExtractor } from '@idaria/orchestrator-extras';
import type { KnowledgeGraph } from '@idaria/plugin-api';
import type { Pool } from 'pg';

import { NativeToolRegistry } from '../../packages/harness-orchestrator/src/nativeToolRegistry.js';
import { Orchestrator } from '../../packages/harness-orchestrator/src/orchestrator.js';
import type { SessionLogger } from '../../packages/harness-orchestrator/src/sessionLogger.js';
import {
  REQUEST,
  drain,
  registerWriteTool,
  scriptedModel,
  text,
  toolCalls,
  verifiedTurn,
} from '../_helpers/replayTurnFixture.js';
import { approved } from '../_helpers/verifierVerdictFixtures.js';

/** A synthetic tool result: what the agent fetched and must not keep. */
const TOOL_RESULT = 'Kundennummer K-4711, Kreditlimit 25.000 EUR.';
const ANSWER = 'Der Kunde K-4711 hat ein Kreditlimit von 25.000 EUR.';
/** A person id in the shape auto-promotion accepts (owner of the memory). */
const USER_ID = '00000000-0000-4000-8000-000000000001';

type OrchestratorOptions = ConstructorParameters<typeof Orchestrator>[0];

/** Lets the fire-and-forget extraction chain settle. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

interface Recorders {
  readonly options: Partial<OrchestratorOptions>;
  /** Turn ids the fact extractor ran over. */
  readonly facts: string[];
  /** Queries auto-promotion sent to the graph pool. */
  readonly promotionQueries: string[];
  /** How often the switch was asked. */
  readonly asked: () => number;
  /** The `tailOnly` stamp of each row handed to the session logger. */
  readonly rowsTailOnly: Array<boolean | undefined>;
}

function recorders(enabled: boolean): Recorders {
  let rows = 0;
  const rowsTailOnly: Array<boolean | undefined> = [];
  const sessionLogger = {
    log: (entry: { tailOnly?: boolean }) => {
      rowsTailOnly.push(entry.tailOnly);
      rows += 1;
      return Promise.resolve({ turnExternalId: `turn:auto-memory:${String(rows)}` });
    },
    amendTurn: () => Promise.resolve(),
  } as unknown as SessionLogger;
  const facts: string[] = [];
  const factExtractor = {
    extractAndIngest(input: { turnId: string }) {
      facts.push(input.turnId);
      return Promise.resolve(0);
    },
  } as unknown as FactExtractor;
  const promotionQueries: string[] = [];
  const graphPool = {
    query(sql: string) {
      promotionQueries.push(sql);
      // No significance row: promotion skips after it asked — enough to see
      // that it got past the switch.
      return Promise.resolve({ rows: [], rowCount: 0 });
    },
  } as unknown as Pool;
  let asked = 0;
  return {
    facts,
    promotionQueries,
    rowsTailOnly,
    asked: () => asked,
    options: {
      sessionLogger,
      factExtractor,
      autoPromote: true,
      graphPool,
      graphTenantId: 'tenant-test',
      knowledgeGraph: {} as unknown as KnowledgeGraph,
      memoryExtractionAllowed: () => {
        asked += 1;
        return Promise.resolve(enabled);
      },
    },
  };
}

function orchestratorWith(rec: Recorders): Orchestrator {
  const registry = new NativeToolRegistry();
  registerWriteTool(registry, 'lookup_customer', () => Promise.resolve(TOOL_RESULT));
  const model = scriptedModel([toolCalls(['lookup_customer', { id: 'K-4711' }]), text(ANSWER)]);
  return new Orchestrator({
    provider: model.provider,
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 4,
    domainTools: [],
    nativeToolRegistry: registry,
    ...rec.options,
  } as OrchestratorOptions);
}

const INPUT = { ...REQUEST, userId: USER_ID };

/** The writers a path runs while the switch is on (today's behaviour). */
interface Writers {
  readonly facts: boolean;
  readonly promotion: boolean;
}

function verified(rec: Recorders): ReturnType<typeof verifiedTurn> {
  const registry = new NativeToolRegistry();
  registerWriteTool(registry, 'lookup_customer', () => Promise.resolve(TOOL_RESULT));
  return verifiedTurn({
    registry,
    responses: [toolCalls(['lookup_customer', { id: 'K-4711' }]), text(ANSWER)],
    verdicts: [approved()],
    orchestrator: rec.options,
  });
}

/** Each path, run once with the switch at `enabled`. */
const PATHS: Array<[string, Writers, (rec: Recorders) => Promise<void>]> = [
  [
    'buffered turn (channels, routines, triggers)',
    { facts: true, promotion: false },
    async (rec) => {
      await orchestratorWith(rec).runTurn(INPUT);
    },
  ],
  [
    'streamed turn (web chat)',
    { facts: false, promotion: true },
    async (rec) => {
      await drain(orchestratorWith(rec).chatStream(INPUT));
    },
  ],
  [
    'verifier commit-on-delivery, buffered (deferred row)',
    { facts: true, promotion: false },
    async (rec) => {
      await verified(rec).service.chat(INPUT);
    },
  ],
  [
    'verifier commit-on-delivery, streamed (deferred row)',
    { facts: false, promotion: true },
    async (rec) => {
      await drain(verified(rec).service.chatStream(INPUT));
    },
  ],
  [
    'CLI runtime record',
    { facts: true, promotion: true },
    async (rec) => {
      await orchestratorWith(rec).recordCliTurn(INPUT, {
        turnId: 'cli-turn-1',
        answer: ANSWER,
        toolCalls: 1,
        iterations: 2,
        runTrace: { scope: 'scope-c07', iterations: 2, model: 'test', calls: [] } as never,
      });
    },
  ],
];

describe('automatic memory switch (ADR-0428) — every path a turn is remembered through', () => {
  for (const [path, writers, run] of PATHS) {
    it(`${path}: off → no fact extraction, no auto-promotion`, async () => {
      const rec = recorders(false);
      await run(rec);
      await settle();
      assert.ok(rec.asked() > 0, 'the switch was asked');
      assert.deepEqual(rec.facts, [], 'no facts extracted');
      assert.deepEqual(rec.promotionQueries, [], 'auto-promotion stopped at the switch');
      assert.ok(rec.rowsTailOnly.length > 0, 'the turn is still recorded for the conversation');
      assert.ok(
        rec.rowsTailOnly.every((t) => t === true),
        'written tail-only: no cross-session recall, never promoted later',
      );
    });

    it(`${path}: on → unchanged`, async () => {
      const rec = recorders(true);
      await run(rec);
      await settle();
      assert.equal(rec.facts.length, writers.facts ? 1 : 0, 'one extraction over the written turn');
      assert.equal(rec.promotionQueries.length > 0, writers.promotion, 'auto-promotion went past the switch');
      assert.ok(rec.rowsTailOnly.length > 0 && rec.rowsTailOnly.every((t) => t === undefined), 'rows as today');
    });
  }

  it('without a switch wired the orchestrator remembers nothing (fail closed)', async () => {
    const rec = recorders(true);
    const { memoryExtractionAllowed: _wired, ...unwired } = rec.options;
    await orchestratorWith({ ...rec, options: unwired }).runTurn(INPUT);
    await settle();
    assert.deepEqual(rec.facts, []);
    assert.deepEqual(rec.promotionQueries, []);
    assert.ok(rec.rowsTailOnly.length > 0 && rec.rowsTailOnly.every((t) => t === true), 'rows tail-only');
  });
});
