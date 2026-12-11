/**
 * #2582 / ADR-0428 — the per-agent automatic memory switch.
 *
 * The gate is read live before every automatic memory write and fails closed:
 * only an explicit `true` from the kernel's reader lets fact extraction run.
 * The writer asks it when the extraction would start — after the identity
 * guard kept the answer, before the extraction model sees the turn — so a
 * switch flipped after the turn began still holds. All values are synthetic.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { FactExtractor } from '@idaria/orchestrator-extras';

import {
  AUTO_MEMORY_CLOSED,
  asRemembered,
  autoMemoryGate,
  settledGate,
  type AutoMemoryReader,
} from '../packages/harness-agent-runtime/src/autoMemoryGate.js';
import type { SessionLogger } from '../packages/harness-agent-runtime/src/sessionLogger.js';
import { TurnRecordWriter } from '../packages/harness-agent-runtime/src/turnRecordWriter.js';

const quiet = (): void => {};

/** Lets the fire-and-forget extraction chain settle. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function recordingExtractor(): { extractor: FactExtractor; calls: string[] } {
  const calls: string[] = [];
  const extractor = {
    extractAndIngest(input: { turnId: string }) {
      calls.push(input.turnId);
      return Promise.resolve(1);
    },
  } as unknown as FactExtractor;
  return { extractor, calls };
}

const sessionLogger = {
  log: () => Promise.resolve({ turnExternalId: 'turn-1' }),
} as unknown as SessionLogger;

const FACTS = { userMessage: 'Wie lautet die Kundennummer?', assistantAnswer: 'K-1001 (aus dem CRM).' };

describe('autoMemoryGate (ADR-0428): fail closed', () => {
  const cases: Array<[string, AutoMemoryReader | undefined, boolean]> = [
    ['switch on', () => Promise.resolve(true), true],
    ['switch off', () => Promise.resolve(false), false],
    ['no agent row / no boolean', () => Promise.resolve(undefined), false],
    ['the read fails', () => Promise.reject(new Error('connection terminated')), false],
    ['no reader at all', undefined, false],
  ];
  for (const [name, reader, expected] of cases) {
    it(`${name} → ${expected ? 'extracts' : 'skips'}`, async () => {
      const logs: string[] = [];
      const allowed = autoMemoryGate(reader, 'support', (m) => logs.push(m));
      assert.equal(await allowed(), expected);
      // A skip that is not the administrator's choice is logged, never silent.
      const unreadable = name !== 'switch on' && name !== 'switch off';
      assert.equal(logs.length > 0, unreadable, logs.join('\n'));
    });
  }

  it('asks the reader for this agent, on every call (no caching)', async () => {
    const asked: string[] = [];
    let value = true;
    const allowed = autoMemoryGate((slug) => {
      asked.push(slug);
      return Promise.resolve(value);
    }, 'support', quiet);
    assert.equal(await allowed(), true);
    value = false;
    assert.equal(await allowed(), false);
    assert.deepEqual(asked, ['support', 'support']);
  });

  it('the closed default lets nothing through', async () => {
    assert.equal(await AUTO_MEMORY_CLOSED(), false);
  });

  it('settledGate: absent, rejecting, throwing or non-true gates read as off', async () => {
    assert.equal(await settledGate(undefined)(), false);
    assert.equal(await settledGate(() => Promise.reject(new Error('x')))(), false);
    assert.equal(
      await settledGate(() => {
        throw new Error('sync');
      })(),
      false,
    );
    assert.equal(await settledGate(() => Promise.resolve(true))(), true);
  });
});

describe('TurnRecordWriter.startFactExtraction (ADR-0428)', () => {
  it('off: the extractor is never called — the turn row is still written, tail-only', async () => {
    const { extractor, calls } = recordingExtractor();
    const logged: Array<{ tailOnly?: boolean }> = [];
    const writer = new TurnRecordWriter({
      sessionLogger: {
        log: (entry: { tailOnly?: boolean }) => {
          logged.push(entry);
          return Promise.resolve({ turnExternalId: 'turn-1' });
        },
      } as unknown as SessionLogger,
      factExtractor: extractor,
      memoryExtractionAllowed: () => Promise.resolve(false),
    });
    const turnId = await writer.writeRow({ scope: 's', ...FACTS, entityRefs: [] }, 'answer');
    assert.equal(turnId, 'turn-1');
    assert.equal(logged[0]?.tailOnly, true);
    writer.startFactExtraction(turnId, FACTS, []);
    await settle();
    assert.deepEqual(calls, []);
  });

  it('on: unchanged — the extractor runs over the written turn', async () => {
    const { extractor, calls } = recordingExtractor();
    const writer = new TurnRecordWriter({
      sessionLogger,
      factExtractor: extractor,
      memoryExtractionAllowed: () => Promise.resolve(true),
    });
    writer.startFactExtraction('turn-1', FACTS, []);
    await settle();
    assert.deepEqual(calls, ['turn-1']);
  });

  it('no gate wired: fail closed', async () => {
    const { extractor, calls } = recordingExtractor();
    const writer = new TurnRecordWriter({ sessionLogger, factExtractor: extractor });
    writer.startFactExtraction('turn-1', FACTS, []);
    await settle();
    assert.deepEqual(calls, []);
  });

  it('a row written tail-only is not extracted, even if the switch is on by then', async () => {
    const { extractor, calls } = recordingExtractor();
    let switchOn = false;
    const writer = new TurnRecordWriter({
      sessionLogger,
      factExtractor: extractor,
      memoryExtractionAllowed: () => Promise.resolve(switchOn),
    });
    const turnId = await writer.writeRow({ scope: 's', ...FACTS, entityRefs: [] }, 'answer');
    switchOn = true; // the administrator turns it back on before the extraction starts
    writer.startFactExtraction(turnId, FACTS, []);
    await settle();
    assert.deepEqual(calls, []);
    // CONTROL: the next row, written while on, is extracted.
    const next = await writer.writeRow({ scope: 's', ...FACTS, entityRefs: [] }, 'answer');
    writer.startFactExtraction(next, FACTS, []);
    await settle();
    assert.deepEqual(calls, ['turn-1']);
  });

  it('asRemembered (fast lane rows): off or unwired → tail-only, on → unchanged', async () => {
    const row: { scope: string; userMessage: string; assistantAnswer: string; tailOnly?: boolean } = {
      scope: 's',
      userMessage: 'q',
      assistantAnswer: 'a',
    };
    assert.equal((await asRemembered(() => Promise.resolve(false), row)).tailOnly, true);
    assert.equal((await asRemembered(undefined, row)).tailOnly, true);
    assert.equal(await asRemembered(() => Promise.resolve(true), row), row);
  });

  it('an unreadable switch skips the extraction', async () => {
    const { extractor, calls } = recordingExtractor();
    const writer = new TurnRecordWriter({
      sessionLogger,
      factExtractor: extractor,
      memoryExtractionAllowed: autoMemoryGate(() => Promise.reject(new Error('timeout')), 'support', quiet),
    });
    writer.startFactExtraction('turn-1', FACTS, []);
    await settle();
    assert.deepEqual(calls, []);
  });
});


describe('the session logger hands the tail-only stamp to the graph (ADR-0428)', () => {
  it('a tail-only row carries the flag and no entity anchors', async () => {
    const { SessionLogger: Logger } = await import('../packages/harness-agent-runtime/src/sessionLogger.js');
    const { InMemoryMemoryStore } = await import('@idaria/memory');
    const ingests: Array<{ tailOnly?: boolean; entityRefs: unknown[] }> = [];
    const graph = new Proxy(
      {
        ingestTurn: (t: { tailOnly?: boolean; entityRefs: unknown[] }) => {
          ingests.push(t);
          return Promise.resolve({ turnId: 'turn:x', sessionId: 's' });
        },
      } as Record<string, unknown>,
      { get: (target, prop: string) => (prop in target ? target[prop] : () => Promise.resolve(undefined)) },
    );
    const logger = new Logger(new InMemoryMemoryStore(), graph as never);
    const ref = { system: 'crm', model: 'customer', id: 'K-4711', op: 'read' as const };
    await logger.log({ scope: 's', ...FACTS, entityRefs: [ref], tailOnly: true });
    await logger.log({ scope: 's', ...FACTS, entityRefs: [ref] });
    assert.equal(ingests[0]?.tailOnly, true);
    assert.deepEqual(ingests[0]?.entityRefs, []);
    assert.equal(ingests[1]?.tailOnly, undefined);
    assert.equal(ingests[1]?.entityRefs.length, 1);
  });
});
