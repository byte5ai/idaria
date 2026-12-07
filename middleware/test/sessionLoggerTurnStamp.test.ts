/**
 * `turnNodeId(scope, time)` is millisecond-keyed and the graph upserts by it.
 * Two turns of one conversation written in the same millisecond therefore
 * used to become ONE record: the later turn's text over whatever the earlier
 * one kept. The logger now times each turn past its last stamp, so every turn
 * stays its own record. The clock is held still here; nothing waits.
 */

import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';

import { InMemoryKnowledgeGraph } from '@idaria/knowledge-graph-inmemory';
import { InMemoryMemoryStore } from '@idaria/memory';
import { SessionLogger } from '@idaria/orchestrator';

const BASE = Date.parse('2026-12-07T10:00:00.000Z');
const SCOPE = 'same-ms';

function setup() {
  const store = new InMemoryMemoryStore();
  const graph = new InMemoryKnowledgeGraph();
  const logger = new SessionLogger(store, graph);
  const write = (answer: string, time?: string) =>
    logger.log({ scope: SCOPE, userMessage: `q:${answer}`, assistantAnswer: answer, entityRefs: [], ...(time ? { time } : {}) });
  const turns = async () => (await graph.getSession(SCOPE))?.turns.map((t) => t.turn.props) ?? [];
  const turnRecords = async () => (await graph.stats()).byNodeType.Turn;
  return { store, write, turns, turnRecords };
}

describe('SessionLogger: turns written in the same millisecond stay separate records', () => {
  afterEach(() => mock.timers.reset());

  it('keeps every turn, in the order written, when the clock does not move', async () => {
    mock.timers.enable({ apis: ['Date'], now: BASE });
    const { store, write, turns } = setup();

    const ids = [(await write('')).turnExternalId, (await write('second')).turnExternalId, (await write('third')).turnExternalId];
    assert.equal(new Set(ids).size, 3, 'each turn has its own id');

    const kept = await turns();
    assert.deepEqual(kept.map((t) => t['assistantAnswer']), ['', 'second', 'third']);
    assert.deepEqual(kept.map((t) => t['userMessage']), ['q:', 'q:second', 'q:third']);
    assert.deepEqual(
      kept.map((t) => t['time']),
      ['2026-12-07T10:00:00.000Z', '2026-12-07T10:00:00.001Z', '2026-12-07T10:00:00.002Z'],
    );
    // The transcript carries the same stamps: a backfill derives the same ids.
    const transcript = await store.readFile(`/memories/sessions/${SCOPE}/2026-12-07.md`);
    for (const time of ['10:00:00.000', '10:00:00.001', '10:00:00.002']) assert.ok(transcript.includes(time), time);
  });

  it('keeps turns written concurrently', async () => {
    mock.timers.enable({ apis: ['Date'], now: BASE });
    const { write, turns } = setup();
    await Promise.all([write('a'), write('b'), write('c')]);
    assert.deepEqual((await turns()).map((t) => t['assistantAnswer']), ['a', 'b', 'c']);
  });

  it('follows the clock again once it has passed the last stamp', async () => {
    mock.timers.enable({ apis: ['Date'], now: BASE });
    const { write, turns } = setup();
    await write('a');
    await write('b'); // BASE + 1
    mock.timers.setTime(BASE + 1); // the clock catches up with the moved stamp
    await write('c'); // BASE + 2
    mock.timers.setTime(BASE + 50);
    await write('d');
    assert.deepEqual(
      (await turns()).map((t) => String(t['time']).slice(17)),
      ['00.000Z', '00.001Z', '00.002Z', '00.050Z'],
    );
  });

  it('takes a clock that was set back as it is instead of holding the old time', async () => {
    mock.timers.enable({ apis: ['Date'], now: BASE });
    const { write, turns } = setup();
    await write('late');
    mock.timers.setTime(BASE - 60_000);
    await write('after the clock was set back');
    await write('next');
    assert.deepEqual(
      (await turns()).map((t) => t['time']),
      ['2026-12-07T09:59:00.000Z', '2026-12-07T09:59:00.001Z', '2026-12-07T10:00:00.000Z'],
    );
  });

  it('leaves a caller\'s own time untouched: the same time is the same turn', async () => {
    mock.timers.enable({ apis: ['Date'], now: BASE });
    const { write, turnRecords } = setup();
    const time = '2026-12-01T08:00:00.000Z';
    const first = await write('utterance', time);
    const again = await write('utterance', time);
    assert.equal(first.turnExternalId, again.turnExternalId);
    assert.equal(await turnRecords(), 1, 'a re-ingest lands on the turn it wrote');
  });
});
