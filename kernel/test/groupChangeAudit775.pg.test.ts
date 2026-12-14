/**
 * #775 — the end-to-end proof at the layer where the bug actually lived.
 *
 * The defect was a DATABASE-level cast failure: an email in the uuid
 * `actor_id` column made every `conductor.group_members_change` insert throw,
 * so the unit-level mapper tests alone cannot prove the fix — this suite runs
 * `groupChangeAuditEntry` output through the real `AdminAuditLog.record`
 * against the real `admin_audit` DDL (the auth series, applied verbatim),
 * and pins the append-only guard of auth migration 0005 (#2851).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import { Pool } from 'pg';

import { probePgTest } from './_helpers/pgTestDb.js';

import { AdminAuditLog, groupChangeAuditEntry } from '../src/auth/adminAuditLog.js';
import { runAuthMigrations } from '../src/auth/migrator.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'groupChangeAudit775',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

describe('#775 group-members audit against real Postgres', { skip: !pgAvailable }, () => {
  let pool: Pool;
  const groupKey = `release-approver-${randomUUID()}`;
  const target = `conductor-group:${groupKey}`;
  const action = 'conductor.group_members_change';

  before(async () => {
    pool = new Pool({ connectionString: PG_URL });
    await runAuthMigrations(pool);
  });

  after(async () => {
    // No cleanup DELETE: `admin_audit` refuses it since auth migration 0005
    // (#2851). The target carries a fresh uuid, so a later run never sees
    // this run's row.
    await pool.end();
  });

  it('an email-sub session lands a row (the exact case that used to throw)', async () => {
    const log = new AdminAuditLog(pool);

    await log.record(
      groupChangeAuditEntry({
        actor: 'demo@byte5.de',
        groupKey,
        action: 'add',
        memberId: 'user:u-2',
        membersAfter: ['user:u-1', 'user:u-2'],
      }),
    );

    const rows = await pool.query(
      'SELECT actor_id, actor_email, action, target FROM admin_audit WHERE action = $1 AND target = $2',
      [action, target],
    );
    assert.equal(rows.rowCount, 1, 'the audit row must actually land');
    assert.equal(rows.rows[0].actor_id, null);
    assert.equal(rows.rows[0].actor_email, 'demo@byte5.de');
    assert.equal(rows.rows[0].target, target);
  });

  it('the OLD mapping is rejected by the real column — the regression stays impossible to miss', async () => {
    // This is the mutation-check as a permanent test: anyone who reverts the
    // closure to `actor: { id: entry.actor }` reproduces exactly this insert,
    // and this asserts the database still refuses it.
    const log = new AdminAuditLog(pool);
    await assert.rejects(
      () =>
        log.record({
          actor: { id: 'demo@byte5.de' },
          action,
          target,
        }),
      /invalid input syntax for type uuid/,
    );
  });

  it('refuses UPDATE, DELETE and TRUNCATE on admin_audit (#2851)', async () => {
    await new AdminAuditLog(pool).record({ actor: { email: 'demo@byte5.de' }, action, target });
    await assert.rejects(
      () => pool.query('UPDATE admin_audit SET actor_email = NULL WHERE target = $1', [target]),
      /admin_audit is append-only: UPDATE/,
    );
    await assert.rejects(
      () => pool.query('DELETE FROM admin_audit WHERE target = $1', [target]),
      /admin_audit is append-only: DELETE/,
    );
    // In a transaction that is rolled back, so a missing guard cannot empty
    // the shared table.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await assert.rejects(() => client.query('TRUNCATE admin_audit'), /admin_audit is append-only: TRUNCATE/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
