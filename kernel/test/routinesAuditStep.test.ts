import { strict as assert } from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';

import { createRoutinesRouter } from '../src/routes/routines.js';
import type { AuditEntryInput } from '../src/auth/adminAuditLog.js';
import { CommitOutcomeUnknownError, type RunInTransaction, type Transaction } from '../src/platform/transaction.js';
import type { RoutineRunner } from '../src/plugins/routines/routineRunner.js';
import { RoutineNotFoundError } from '../src/plugins/routines/routineRunner.js';
import type { RoutineRunsStore } from '../src/plugins/routines/routineRunsStore.js';
import type { Routine, RoutineStore } from '../src/plugins/routines/routineStore.js';
import { inMemoryTransaction } from './_helpers/inMemoryTransaction.js';
import { signIn } from './_helpers/requestIdentity.js';

/**
 * ADR 0482 — a routine change (status, template, delete) commits with its
 * `routine.*` audit row, and the scheduler follows only after the commit.
 * The runner here is a stub that registers its scheduler effect with the
 * step, as the real one does (`routineRunner.test.ts` covers that side).
 */

const ID = '00000000-0000-4000-8000-0000000000a1';

function routine(overrides: Partial<Routine> = {}): Routine {
  const now = new Date(0);
  return {
    id: ID,
    tenant: 'tenant-A',
    userId: 'user-1',
    name: 'demo',
    cron: '*/30 * * * *',
    prompt: 'Hi.',
    channel: 'teams',
    chatRef: {},
    status: 'active',
    timeoutMs: 600_000,
    createdAt: now,
    updatedAt: now,
    lastRunAt: null,
    lastRunStatus: null,
    lastRunError: null,
    outputTemplate: null,
    ...overrides,
  } as Routine;
}

interface Harness {
  base: string;
  rows: Map<string, Routine>;
  schedulerEffects: string[];
  audits: AuditEntryInput[];
  /** Lets the history purge of a deleted routine finish. */
  finishPurge(): void;
  close(): Promise<void>;
}

async function harness(
  failAudit: boolean,
  slowPurge = false,
  /** Wraps the step, to lose the answer of a commit that did or did not happen. */
  wrapStep: (run: RunInTransaction) => RunInTransaction = (run) => run,
): Promise<Harness> {
  let rows = new Map<string, Routine>([[ID, routine()]]);
  const schedulerEffects: string[] = [];
  const audits: AuditEntryInput[] = [];
  let finishPurge: () => void = () => undefined;
  let purge: Promise<void> | undefined;
  const store = {
    get: async (id: string) => rows.get(id) ?? null,
    setOutputTemplate: async (id: string, template: Routine['outputTemplate']) => {
      const row = rows.get(id);
      if (!row) return null;
      const next = { ...row, outputTemplate: template };
      rows.set(id, next);
      return next;
    },
  } as unknown as RoutineStore;
  const runner = {
    isRunning: () => false,
    agentProblemOf: () => undefined,
    changingStatus: <T,>(_id: string, work: () => Promise<T>) => work(),
    pauseRoutine: async (id: string, _scope: unknown, tx?: Transaction) => {
      const row = rows.get(id);
      if (!row) throw new RoutineNotFoundError(id);
      const next = { ...row, status: 'paused' as const };
      rows.set(id, next);
      tx?.afterCommit(() => schedulerEffects.push(`unregister ${id}`));
      return next;
    },
    deleteRoutine: async (id: string, _scope: unknown, tx?: Transaction) => {
      if (!rows.delete(id)) return false;
      tx?.afterCommit(() => {
        schedulerEffects.push(`unregister ${id}`);
        if (slowPurge) {
          purge = new Promise<void>((resolve) => {
            finishPurge = () => {
              schedulerEffects.push(`purged ${id}`);
              resolve();
            };
          });
        }
      });
      return true;
    },
    historyRemoved: async () => {
      await purge;
    },
    settleDeletedRoutine: async (id: string) => {
      if (rows.has(id)) return false;
      schedulerEffects.push(`unregister ${id}`, `purged ${id}`);
      return true;
    },
  } as unknown as RoutineRunner;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    signIn(req, { uid: '00000000-0000-4000-8000-000000000100', email: 'admin@example.com' });
    next();
  });
  app.use(
    '/routines',
    createRoutinesRouter({
      store,
      runsStore: {} as RoutineRunsStore,
      runner,
      audit: {
        record: async (entry) => {
          if (failAudit) throw new Error('admin_audit is unwritable');
          audits.push(entry);
        },
      },
      transaction: wrapStep(inMemoryTransaction(() => {
        const was = new Map(rows);
        return () => {
          rows = was;
        };
      })),
      log: () => {},
    }),
  );
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return {
    base: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/routines`,
    get rows() {
      return rows;
    },
    schedulerEffects,
    audits,
    finishPurge: () => finishPurge(),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('ADR 0482 — a routine change commits with its audit row', () => {
  let h: Harness;
  let consoleError: typeof console.error;
  beforeEach(() => {
    consoleError = console.error;
    console.error = () => {};
  });
  afterEach(async () => {
    console.error = consoleError;
    await h.close();
  });

  it('pause: a failing audit row answers 500, the routine stays active and armed', async () => {
    h = await harness(true);
    const res = await fetch(`${h.base}/${ID}/status`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'paused' }),
    });
    assert.equal(res.status, 500);
    assert.equal(h.rows.get(ID)?.status, 'active');
    assert.deepEqual(h.schedulerEffects, []);
  });

  it('template: a failing audit row answers 500 and keeps the old template', async () => {
    h = await harness(true);
    const res = await fetch(`${h.base}/${ID}/template`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        template: { format: 'markdown', sections: [{ kind: 'narrative-slot', id: 'intro', hint: 'Hi.' }] },
      }),
    });
    assert.equal(res.status, 500);
    assert.equal(h.rows.get(ID)?.outputTemplate, null);
  });

  it('delete: a failing audit row answers 500, the routine stays and stays armed', async () => {
    h = await harness(true);
    const res = await fetch(`${h.base}/${ID}`, { method: 'DELETE' });
    assert.equal(res.status, 500);
    assert.equal(h.rows.has(ID), true);
    assert.deepEqual(h.schedulerEffects, []);
  });

  it('delete: the row, its audit row, then the scheduler', async () => {
    h = await harness(false);
    const res = await fetch(`${h.base}/${ID}`, { method: 'DELETE' });
    assert.equal(res.status, 204);
    assert.equal(h.rows.has(ID), false);
    assert.deepEqual(h.audits.map((a) => a.action), ['routine.delete']);
    assert.deepEqual(h.schedulerEffects, [`unregister ${ID}`]);
  });

  it('delete: answers 204 only once the history purge has settled', async () => {
    h = await harness(false, true);
    let answered = false;
    const pending = fetch(`${h.base}/${ID}`, { method: 'DELETE' }).then((res) => {
      answered = true;
      return res;
    });
    while (h.schedulerEffects.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(answered, false, 'no answer while the purge is still running');
    assert.equal(h.rows.has(ID), false, 'the delete itself is committed');
    h.finishPurge();
    assert.equal((await pending).status, 204);
    assert.deepEqual(h.schedulerEffects, [`unregister ${ID}`, `purged ${ID}`]);
  });

  it('delete: a commit whose outcome is unknown answers 204 and purges when the row is gone', async () => {
    h = await harness(false, false, () => async (work) => {
      // The row is deleted and the step's effects never run.
      await work({ db: undefined as never, afterCommit: () => undefined });
      throw new CommitOutcomeUnknownError(new Error('x'));
    });
    const res = await fetch(`${h.base}/${ID}`, { method: 'DELETE' });
    assert.equal(res.status, 204);
    assert.deepEqual(h.schedulerEffects, [`unregister ${ID}`, `purged ${ID}`]);
  });

  it('delete: a commit whose outcome is unknown answers 500 and purges nothing while the row exists', async () => {
    h = await harness(false, false, (run) => async (work) => {
      await assert.rejects(run(async (tx) => {
        await work(tx);
        throw new Error('rolled back');
      }));
      throw new CommitOutcomeUnknownError(new Error('x'));
    });
    const res = await fetch(`${h.base}/${ID}`, { method: 'DELETE' });
    assert.equal(res.status, 500);
    assert.equal(h.rows.has(ID), true);
    assert.deepEqual(h.schedulerEffects, []);
  });

  it('delete: a repeated delete of a routine without a row purges its history and answers 404', async () => {
    h = await harness(false);
    h.rows.delete(ID);
    const res = await fetch(`${h.base}/${ID}`, { method: 'DELETE' });
    assert.equal(res.status, 404);
    assert.deepEqual(h.audits, []);
    assert.deepEqual(h.schedulerEffects, [`unregister ${ID}`, `purged ${ID}`]);
  });
});
