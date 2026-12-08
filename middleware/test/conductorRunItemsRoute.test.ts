import { after, describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import express from 'express';
import { WORKFLOW_ACTION_RESULT_KIND } from '@idaria/plugin-api';

import { createConductorRouter } from '../src/conductor/routes.js';
import type { ConductorRouterDeps } from '../src/conductor/routes.js';
import type { RunStepTypedResult } from '../src/conductor/runStore.js';

// ADR 0417 — the run trace and the positions of a run are read only under the
// run's own workflow, and the items route refuses what it cannot page: an unknown
// status, a forged or foreign cursor, a limit outside 1..500.

const RUN_ID = '3f1c2a4e-8b7d-4c6a-9e2f-1a2b3c4d5e6f';
const servers: Server[] = [];
after(() => {
  for (const s of servers) s.close();
});

function result(seq: number, items: number): RunStepTypedResult {
  return {
    id: `row-${String(seq)}`,
    stepId: `s${String(seq)}`,
    seq,
    kind: WORKFLOW_ACTION_RESULT_KIND,
    data: {
      summary: [{ key: 'open', label: 'offen', value: items }],
      items: Array.from({ length: items }, (_, i) => ({ id: `e${String(i)}`, subject: 'x', status: i % 2 ? 'resolved' : 'open' })),
    },
    personalDataUntil: null,
    personalDataRemovedAt: null,
  };
}

async function serve(): Promise<string> {
  const workflows = [
    { id: 'wf-a', slug: 'pleo' },
    { id: 'wf-b', slug: 'other' },
  ];
  const deps = {
    workflowStore: {
      getBySlug: async (slug: string) => workflows.find((w) => w.slug === slug) ?? null,
      getVersion: async (id: string) => (id === 'ver-a' ? { id, workflowId: 'wf-a', version: 1, graph: {} } : null),
    },
    runStore: {
      get: async (id: string) => (id === RUN_ID ? { id, workflowVersionId: 'ver-a', status: 'completed', context: {} } : null),
      stepsForRun: async (_id: string, opts?: { withResult?: boolean }) => [
        { id: 'st1', stepId: 's1', seq: 0, ...(opts?.withResult ? { result: null } : {}) },
      ],
      typedResultsForRun: async (runId: string, workflowId: string, opts: { fromSeq?: number; maxRows?: number } = {}) => {
        if (runId !== RUN_ID || workflowId !== 'wf-a') return null;
        return [result(0, 3), result(1, 2)].filter((r) => r.seq >= (opts.fromSeq ?? 0)).slice(0, opts.maxRows ?? 1000);
      },
    },
  } as unknown as ConductorRouterDeps;
  const app = express();
  app.use(express.json());
  app.use('/api/v1/operator/conductors', createConductorRouter(deps));
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  servers.push(server);
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/v1/operator/conductors`;
}

const base = await serve();

async function get(path: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${base}${path}`);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('GET /:slug/runs/:runId (ADR 0417)', () => {
  it('returns the trace with result overviews under the run’s own workflow', async () => {
    const r = await get(`/pleo/runs/${RUN_ID}`);
    assert.equal(r.status, 200);
    assert.deepEqual((r.body.steps as Array<Record<string, unknown>>)[0]?.result, null);
  });

  it('is 404 under another workflow’s slug', async () => {
    assert.equal((await get(`/other/runs/${RUN_ID}`)).status, 404);
    assert.equal((await get(`/nope/runs/${RUN_ID}`)).status, 404);
  });
});

describe('GET /:slug/runs/:runId/items (ADR 0417)', () => {
  it('pages through every position with nextCursor', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const r = await get(`/pleo/runs/${RUN_ID}/items?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      for (const step of r.body.steps as Array<{ seq: number; items: Array<{ id: string }> }>) {
        seen.push(...step.items.map((i) => `${String(step.seq)}:${i.id}`));
      }
      cursor = r.body.nextCursor as string | null;
    } while (cursor);
    assert.deepEqual(seen, ['0:e0', '0:e1', '0:e2', '1:e0', '1:e1']);
  });

  it('is 404 for a run of another workflow', async () => {
    assert.equal((await get(`/other/runs/${RUN_ID}/items`)).status, 404);
  });

  it('takes several statuses, comma-separated, in any order', async () => {
    const r = await get(`/pleo/runs/${RUN_ID}/items?status=resolved,open`);
    assert.equal(r.status, 200);
    const steps = r.body.steps as Array<{ itemTotal: number }>;
    assert.deepEqual(steps.map((s) => s.itemTotal), [3, 2]);
    const one = await get(`/pleo/runs/${RUN_ID}/items?status=open,resolved&limit=1`);
    assert.equal((await get(`/pleo/runs/${RUN_ID}/items?status=resolved,open&limit=1&cursor=${String(one.body.nextCursor)}`)).status, 200);
  });

  it('is 400 for an unknown status', async () => {
    assert.equal((await get(`/pleo/runs/${RUN_ID}/items?status=open,offen`)).status, 400);
    const r = await get(`/pleo/runs/${RUN_ID}/items?status=offen`);
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'conductor.invalid_status');
  });

  it('is 400 for a limit above 500 or below 1', async () => {
    assert.equal((await get(`/pleo/runs/${RUN_ID}/items?limit=501`)).status, 400);
    assert.equal((await get(`/pleo/runs/${RUN_ID}/items?limit=0`)).status, 400);
  });

  it('is 400 for a forged cursor, an out-of-range one and one made for other filters', async () => {
    assert.equal((await get(`/pleo/runs/${RUN_ID}/items?cursor=garbage`)).status, 400);
    const huge = Buffer.from(JSON.stringify({ s: 1e18, i: 0, f: '[null,null]' })).toString('base64url');
    assert.equal((await get(`/pleo/runs/${RUN_ID}/items?cursor=${huge}`)).status, 400);
    const first = await get(`/pleo/runs/${RUN_ID}/items?limit=1&status=open`);
    const cursor = first.body.nextCursor as string;
    assert.ok(cursor);
    assert.equal((await get(`/pleo/runs/${RUN_ID}/items?limit=1&status=resolved&cursor=${cursor}`)).status, 400);
    assert.equal((await get(`/pleo/runs/${RUN_ID}/items?limit=1&status=open&cursor=${cursor}`)).status, 200);
  });
});
