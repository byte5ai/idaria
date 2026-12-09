import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { Pool } from 'pg';

import {
  createScratchPromotionReaper,
  deriveAgentSlug,
} from '@idaria/orchestrator-extras/dist/scratchPromotionReaper.js';

import { makeFakeKg, makeFakeScorer } from './_helpers/scratchPromotionFakes.js';

// Database-free cases of the scratch-promotion reaper. The real-Postgres
// suites are in `scratchPromotionReaper.pg.test.ts` (`npm run test:pg`).

describe('WS5 · deriveAgentSlug', () => {
  it('extracts the orchestrator slug from a scratch path', () => {
    assert.equal(deriveAgentSlug('/memories/orchestrators/a/note.md'), 'a');
    assert.equal(
      deriveAgentSlug('/memories/orchestrators/odoo-hr/sub/deep.md'),
      'odoo-hr',
    );
    assert.equal(deriveAgentSlug('/memories/orchestrators/solo'), 'solo');
    assert.equal(deriveAgentSlug('/memories/other/x.md'), '');
  });
});

// --- Table-absent no-op (always runs; fake pool) --------------------------
describe('WS5 · ScratchPromotionReaper (table absent)', () => {
  it('no-ops without throwing when memory_files does not exist', async () => {
    const undefinedTableErr = Object.assign(new Error('relation "memory_files" does not exist'), {
      code: '42P01',
    });
    const fakePool = {
      async query(): Promise<never> {
        throw undefinedTableErr;
      },
    } as unknown as Pool;

    const scorer = makeFakeScorer();
    const { kg, createCalls } = makeFakeKg();
    const reaper = createScratchPromotionReaper({
      memoryAllowed: () => Promise.resolve(true),
      pool: fakePool,
      tenantId: 'default',
      kg,
      scorer,
      threshold: 0.6,
      ageMs: 24 * 3_600_000,
      intervalMs: 60_000,
      defaultVisibility: 'team',
      log: () => {},
    });

    const res = await reaper.runOnce();
    assert.deepEqual(res, {
      scanned: 0,
      promoted: 0,
      skipped: 0,
      dropped: 0,
      failed: 0,
    });
    assert.equal(createCalls.length, 0);
    assert.equal(scorer.calls.length, 0);
  });
});

// --- #2610 / ADR-0428 — the agent's automatic memory switch ----------------
describe('#2610 · ScratchPromotionReaper follows the automatic memory switch', () => {
  const NOTE = 'SIGNIFICANT customer detail the agent wrote down for later';
  const rowsOf = (slugs: string[]) =>
    slugs.map((slug) => ({
      virtual_path: `/memories/orchestrators/${slug}/note.md`,
      content: NOTE,
      updated_at: new Date('2026-12-01T00:00:00Z'),
    }));
  function fakePool(slugs: string[]): { pool: Pool; deletes: string[]; selects: number } {
    const state = { deletes: [] as string[], selects: 0 };
    const pool = {
      async query(sql: string, params: unknown[]) {
        if (/^\s*SELECT count/i.test(sql)) return { rows: [{ n: String(slugs.length) }] };
        if (/^\s*SELECT/i.test(sql)) {
          state.selects++;
          return { rows: rowsOf(slugs) };
        }
        if (/^\s*DELETE/i.test(sql)) state.deletes.push(String(params[0]));
        return { rows: [] };
      },
    } as unknown as Pool;
    return {
      pool,
      get deletes() {
        return state.deletes;
      },
      get selects() {
        return state.selects;
      },
    };
  }
  function reaperFor(
    slugs: string[],
    memoryAllowed: (slug: string) => Promise<boolean>,
    dropUnpromoted = false,
  ) {
    const db = fakePool(slugs);
    const scorer = makeFakeScorer();
    const { kg, createCalls } = makeFakeKg();
    const reaper = createScratchPromotionReaper({
      pool: db.pool,
      tenantId: 'default',
      kg,
      scorer,
      threshold: 0.6,
      ageMs: 0,
      intervalMs: 60_000,
      defaultVisibility: 'private',
      dropUnpromoted,
      memoryAllowed,
      log: () => {},
    });
    return { reaper, db, scorer, createCalls };
  }

  it('off: an agent batch promotes nothing, scores nothing and keeps the note', async () => {
    const { reaper, db, scorer, createCalls } = reaperFor(['hr'], () => Promise.resolve(false), true);
    const res = await reaper.runOnce({ agentSlug: 'hr', limit: 10 });
    assert.equal(res.promoted, 0);
    assert.equal(res.dropped, 0);
    assert.equal(createCalls.length, 0);
    assert.equal(scorer.calls.length, 0);
    assert.deepEqual(db.deletes, []);
    assert.equal(db.selects, 0, 'no scan while the switch is off');
    assert.equal(await reaper.due('hr'), 0, 'nothing due for an agent with the switch off');
  });

  it('unreadable (gate rejects): fail closed', async () => {
    const { reaper, createCalls } = reaperFor(['hr'], () => Promise.reject(new Error('db down')));
    const res = await reaper.runOnce({ agentSlug: 'hr', limit: 10 });
    assert.equal(res.promoted, 0);
    assert.equal(createCalls.length, 0);
    assert.equal(await reaper.due('hr'), 0);
  });

  it('on: unchanged — the note becomes the agent’s memorable knowledge', async () => {
    const { reaper, db, createCalls } = reaperFor(['hr'], () => Promise.resolve(true));
    assert.equal(await reaper.due('hr'), 1);
    const res = await reaper.runOnce({ agentSlug: 'hr', limit: 10 });
    assert.equal(res.promoted, 1);
    assert.equal(createCalls.length, 1);
    assert.equal(createCalls[0]?.originAgent, 'hr');
    assert.deepEqual(db.deletes, ['/memories/orchestrators/hr/note.md']);
  });

  it('a run over every agent asks each agent and promotes only where on', async () => {
    const asked: string[] = [];
    const { reaper, createCalls } = reaperFor(['hr', 'sales', 'hr'], (slug) => {
      asked.push(slug);
      return Promise.resolve(slug === 'sales');
    });
    const res = await reaper.runOnce();
    assert.equal(res.promoted, 1);
    assert.equal(res.skipped, 2);
    assert.deepEqual(createCalls.map((c) => c.originAgent), ['sales']);
    assert.deepEqual([...new Set(asked)].sort(), ['hr', 'sales']);
  });

  it('a flip to off between scoring and writing stops the promotion', async () => {
    let reads = 0;
    // 1st read: run start (scoped), 2nd: before scoring, 3rd: right before the write.
    const { reaper, createCalls, db } = reaperFor(['hr'], () => Promise.resolve(++reads < 3));
    const res = await reaper.runOnce({ agentSlug: 'hr', limit: 10 });
    assert.equal(res.promoted, 0);
    assert.equal(createCalls.length, 0);
    assert.deepEqual(db.deletes, []);
  });

  it('a note skipped while off is considered again once the switch is on', async () => {
    let on = false;
    const { reaper, createCalls } = reaperFor(['hr'], () => Promise.resolve(on));
    await reaper.runOnce();
    assert.equal(createCalls.length, 0);
    on = true;
    assert.equal(await reaper.due('hr'), 1);
    await reaper.runOnce();
    assert.equal(createCalls.length, 1);
  });
});
