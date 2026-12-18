/**
 * Open plans in cross-session recall on the Neon backend — the Postgres leg of
 * `openPlansRecallContract.ts`. Needs a pgvector Postgres in
 * `GRAPH_PG_TEST_URL` (or `KG_PG_TEST_URL` / `MEMORY_PG_TEST_URL`); skips
 * without one. Runs in `npm run test:pg`.
 */
import { after } from 'node:test';

import { Pool } from 'pg';

import { NeonKnowledgeGraph } from '@idaria/knowledge-graph-neon/dist/neonKnowledgeGraph.js';
import { runGraphMigrations } from '@idaria/knowledge-graph-neon/dist/migrator.js';

import { probePgTest } from './_helpers/pgTestDb.js';
import { runContract } from './openPlansRecallContract.js';

const { url: PG_URL, reachable: pgUp } = await probePgTest({
  label: 'openPlansRecall',
  vars: ['GRAPH_PG_TEST_URL', 'KG_PG_TEST_URL', 'MEMORY_PG_TEST_URL'],
  requireVector: true,
});
const pool = pgUp ? new Pool({ connectionString: PG_URL }) : undefined;
let migrated: Promise<void> | undefined;
let run = 0;
const tenants: string[] = [];

runContract('NeonKnowledgeGraph (real PG)', async () => {
  if (!pool) return undefined;
  migrated ??= runGraphMigrations(pool).then(() => undefined);
  await migrated;
  // A tenant per case: each case seeds its own plans.
  const tenantId = `open-plans-recall-${String(process.pid)}-${String(run++)}`;
  tenants.push(tenantId);
  return new NeonKnowledgeGraph({ pool, tenantId });
});

after(async () => {
  if (!pool) return;
  for (const tenantId of tenants) {
    await pool.query('DELETE FROM graph_edges WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM graph_nodes WHERE tenant_id = $1', [tenantId]);
  }
  await pool.end();
});
