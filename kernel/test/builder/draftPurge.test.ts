import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { purgeDeletedDrafts } from '../../src/plugins/builder/draftPurge.js';

/** #1790 — a purged draft takes its test credentials with it. */
describe('purgeDeletedDrafts', () => {
  it('drops the test credentials of every purged draft', async () => {
    const dropped: string[] = [];
    const deleted: string[] = [];
    const n = await purgeDeletedDrafts({
      draftStore: {
        listPurgeable: async () => [
          { id: 'd1', userEmail: 'a@x' },
          { id: 'd2', userEmail: 'b@x' },
        ],
        hardDeleteDeleted: async (u: string, d: string) => {
          deleted.push(`${u}/${d}`);
          return true;
        },
      },
      previewSecretBuffer: {
        drop: async (u: string, d: string) => {
          dropped.push(`${u}/${d}`);
          return true;
        },
      },
    });
    assert.equal(n, 2);
    assert.deepEqual(dropped, ['a@x/d1', 'b@x/d2']);
    assert.deepEqual(deleted, ['a@x/d1', 'b@x/d2']);
  });

  it('a failing vault drop keeps that draft for the next pass and does not stop the others (#3107)', async () => {
    const deleted: string[] = [];
    const lines: string[] = [];
    const n = await purgeDeletedDrafts({
      draftStore: {
        listPurgeable: async () => [
          { id: 'd1', userEmail: 'a@x' },
          { id: 'd2', userEmail: 'a@x' },
        ],
        hardDeleteDeleted: async (_u: string, d: string) => {
          deleted.push(d);
          return true;
        },
      },
      previewSecretBuffer: {
        drop: async (_u: string, d: string) => {
          if (d === 'd1') throw new Error('vault down');
          return true;
        },
      },
      log: (l) => lines.push(l),
    });
    assert.equal(n, 1);
    assert.deepEqual(deleted, ['d2'], 'the row of d1 stays, so the next pass retries it');
    assert.ok(lines.some((l) => l.includes('d1') && l.includes('vault down')));
  });
});
