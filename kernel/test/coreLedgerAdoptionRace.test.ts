/**
 * Two replicas boot together on a database that still has the core ledger
 * under its former name. Both see the old table; the second one's rename then
 * hits a table the first already renamed (42P01) or a name that now exists
 * (42P07). The ledger is adopted either way, so the migrator must go on
 * instead of ending the boot of that replica.
 *
 * A fake driver forces the interleaving; `agentRuntimeRenameMigration.pg`
 * runs the adoption against Postgres.
 */
import { strict as assert } from 'node:assert';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import type { Pool } from 'pg';

import { applyCoreMigrations } from '../packages/harness-agent-runtime/src/registry/migrator.js';
import { ADOPT_RETIRED_CORE_LEDGER_SQL } from '../packages/harness-agent-runtime/src/registry/retiredCoreLedger.js';

function racingPool(firstAdoptionFails: { code: string } | null): { pool: Pool; adoptions: () => number; released: () => unknown[] } {
  let adoptions = 0;
  const released: unknown[] = [];
  const client = {
    query: async (sql: string) => {
      if (sql === ADOPT_RETIRED_CORE_LEDGER_SQL) {
        adoptions += 1;
        if (adoptions === 1 && firstAdoptionFails) throw Object.assign(new Error('raced'), firstAdoptionFails);
      }
      return { rows: [] };
    },
    release: (destroy?: unknown) => void released.push(destroy),
  };
  return { pool: { connect: async () => client } as unknown as Pool, adoptions: () => adoptions, released: () => released };
}

describe('core ledger adoption — two replicas boot together', () => {
  for (const code of ['42P01', '42P07']) {
    it(`a rename that lost the race (${code}) is run again and the boot goes on`, async () => {
      const dir = await mkdtemp(join(tmpdir(), 'core-ledger-race-'));
      try {
        const rig = racingPool({ code });
        await applyCoreMigrations(rig.pool, () => undefined, dir);
        assert.equal(rig.adoptions(), 2);
        assert.equal(rig.released().length, 1);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  }

  it('any other failure of the adoption still stops the boot (both ledgers exist)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'core-ledger-race-'));
    try {
      const rig = racingPool({ code: 'P0001' });
      await assert.rejects(applyCoreMigrations(rig.pool, () => undefined, dir), /raced/);
      assert.equal(rig.adoptions(), 1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('the usual boot adopts once', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'core-ledger-race-'));
    try {
      const rig = racingPool(null);
      await applyCoreMigrations(rig.pool, () => undefined, dir);
      assert.equal(rig.adoptions(), 1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
