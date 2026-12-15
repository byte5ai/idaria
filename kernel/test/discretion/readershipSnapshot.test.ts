/**
 * The readership snapshot is published in the order of the committed
 * changes, not in the order the reads happen to finish (AGT-184).
 */

import { strict as assert } from 'node:assert';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import type { Pool } from 'pg';

import { EVERYONE, type IntegrationDeclaration } from '@idaria/orchestrator';

import { DiscretionStore, type IntegrationReadershipRow } from '../../src/discretion/discretionStore.js';

const SNAPSHOT_TTL_MS = 10_000;

const accepting = (...classifications: string[]): IntegrationDeclaration => ({
  sensitivity: 'internal',
  readership: { readers: EVERYONE, acceptsSystems: [], acceptsClassifications: classifications },
});

/** A read that saw the table when it began and answers when the test lets it. */
interface PendingRead {
  release(): void;
  fail(): void;
}

/** The store over a table in memory; `hold` makes the next reads wait for the test. */
function storeOver(table: Map<string, IntegrationDeclaration>) {
  const store = new DiscretionStore({} as Pool);
  const pending: PendingRead[] = [];
  const control = { hold: false, fail: false, reads: 0 };
  store.listReaderships = async () => {
    control.reads += 1;
    if (control.fail) throw new Error('connection lost');
    const rows: IntegrationReadershipRow[] = [...table].map(([integration, declaration]) => ({
      integration,
      declaration,
      updatedBy: 'admin@example.com',
      updatedAt: new Date(0),
    }));
    if (!control.hold) return rows;
    return new Promise<IntegrationReadershipRow[]>((resolve, reject) => {
      pending.push({ release: () => resolve(rows), fail: () => reject(new Error('connection lost')) });
    });
  };
  return { store, pending, control };
}

/** Lets the continuations of a released read run. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('readership snapshot ordering', () => {
  beforeEach(() => {
    mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  });
  afterEach(() => {
    mock.timers.reset();
  });

  /** A loaded snapshot that is due, and the periodic read it started, still pending. */
  async function withPendingPeriodicRead(table: Map<string, IntegrationDeclaration>) {
    const fixture = storeOver(table);
    await fixture.store.declarationOf('crm');
    mock.timers.tick(SNAPSHOT_TTL_MS + 1);
    fixture.control.hold = true;
    await fixture.store.declarationOf('crm');
    assert.equal(fixture.pending.length, 1, 'the periodic read is pending');
    fixture.control.hold = false;
    return fixture;
  }

  it('a read begun before a committed change does not reopen the integration its failed re-read closed', async () => {
    const table = new Map([['crm', accepting('hr')]]);
    const { store, pending, control } = await withPendingPeriodicRead(table);

    // The administrator removes the acceptance; the read after the commit fails.
    table.set('crm', accepting());
    control.fail = true;
    assert.equal(await store.refreshReaderships('crm'), false);
    pending[0]?.release();
    await settle();

    const closed = await store.declarationOf('crm');
    assert.deepEqual(closed?.readership.acceptsClassifications, [], 'the removed classification stays out');
    assert.equal(closed?.sensitivity, 'restricted');
    assert.equal(closed?.readership.readers.kind, 'unknown');

    control.fail = false;
    assert.deepEqual(await store.declarationOf('crm'), accepting(), 'the next read is fresh');
  });

  it('a read begun before a committed change does not replace the snapshot that change published', async () => {
    const table = new Map([['crm', accepting('hr')]]);
    const { store, pending } = await withPendingPeriodicRead(table);

    table.set('crm', accepting());
    assert.equal(await store.refreshReaderships('crm'), true);
    pending[0]?.release();
    await settle();
    assert.deepEqual(await store.declarationOf('crm'), accepting());

    // A removed declaration stays removed as well.
    const removal = await withPendingPeriodicRead(table);
    table.delete('crm');
    assert.equal(await removal.store.refreshReaderships('crm'), true);
    removal.pending[0]?.release();
    await settle();
    assert.equal(await removal.store.declarationOf('crm'), undefined);
  });

  it('a change overtaken by a later change reads again and publishes both', async () => {
    const table = new Map([['crm', accepting('hr')]]);
    const { store, pending, control } = storeOver(table);
    await store.declarationOf('crm');

    table.set('crm', accepting());
    control.hold = true;
    const first = store.refreshReaderships('crm');
    await settle();
    control.hold = false;
    table.set('erp', accepting('finance'));
    assert.equal(await store.refreshReaderships('erp'), true);
    pending[0]?.release();
    assert.equal(await first, true);

    assert.deepEqual(await store.declarationOf('crm'), accepting());
    assert.deepEqual(await store.declarationOf('erp'), accepting('finance'));
  });

  it('a change whose own read fails is not closed when a later change already published it', async () => {
    const table = new Map([['crm', accepting('hr')]]);
    const { store, pending, control } = storeOver(table);
    await store.declarationOf('crm');

    table.set('crm', accepting());
    control.hold = true;
    const first = store.refreshReaderships('crm');
    await settle();
    control.hold = false;
    table.set('erp', accepting('finance'));
    assert.equal(await store.refreshReaderships('erp'), true);
    pending[0]?.fail();
    assert.equal(await first, true);
    assert.deepEqual(await store.declarationOf('crm'), accepting());
  });

  it('a failed periodic read without a preceding change keeps the last snapshot', async () => {
    const table = new Map([['crm', accepting('hr')]]);
    const { store, control } = storeOver(table);
    await store.declarationOf('crm');
    mock.timers.tick(SNAPSHOT_TTL_MS + 1);
    control.fail = true;
    await store.declarationOf('crm');
    await settle();
    assert.equal(control.reads, 2);
    assert.deepEqual(await store.declarationOf('crm'), accepting('hr'));
  });
});
