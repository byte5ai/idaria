/**
 * #575 — `bindIfAbsent` against a real Postgres.
 *
 * There is exactly one clause in this store that carries a security property:
 * `ON CONFLICT (storage_key) DO NOTHING`. An `UPSERT` there would let a room
 * that was just refused re-bind the handle to itself and read it on the next
 * attempt — the leak the binding exists to prevent, reintroduced by one word.
 *
 * That clause cannot be exercised by a hand-rolled fake: a fake with
 * first-sighting-wins semantics proves only that the *fake* has them. So this
 * suite runs the real class against a real database, including two writers
 * racing on the same key — where DO NOTHING is also what makes a concurrent
 * first sighting safe rather than a primary-key violation.
 *
 * Skips cleanly (issue #572: no hardcoded default port) when no test database
 * is configured.
 */

import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';

import { Pool } from 'pg';

import { applyChatRename } from './_helpers/chatRenamedSql.js';
import { probePgTest } from './_helpers/pgTestDb.js';

import { PostgresAttachmentBindingStore } from '../src/audience/postgresAttachmentBindingStore.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'attachmentBindingStore',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

/** Migration 0036, applied directly so this suite does not depend on the
 *  multi-agent migrator having run against the test database. */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS attachment_scope_bindings (
  storage_key TEXT        PRIMARY KEY,
  scope_kind  TEXT        NOT NULL,
  scope_ref   TEXT        NOT NULL,
  bound_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- ADR-0433 (migration 0143).
ALTER TABLE attachment_scope_bindings ADD COLUMN IF NOT EXISTS withheld_from_models BOOLEAN NOT NULL DEFAULT FALSE;`;

describe('#575 PostgresAttachmentBindingStore', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let store: PostgresAttachmentBindingStore;
  const mark = randomUUID().slice(0, 8);
  const key = `att/${mark}/report.pdf`;

  before(async () => {
    pool = new Pool({ connectionString: PG_URL, max: 4 });
    await pool.query(SCHEMA);
    // ADR-0415 — the store writes the upload facts of migration 0148.
    await pool.query(readFileSync(new URL('../migrations/0148_turn_uploads.sql', import.meta.url), 'utf8'));
    // The store reads today's column name (core 0161).
    await applyChatRename(pool);
    store = new PostgresAttachmentBindingStore(pool);
  });

  after(async () => {
    await pool.query(`DELETE FROM attachment_scope_bindings WHERE storage_key LIKE $1`, [
      `%${mark}%`,
    ]);
    await pool.end();
  });

  it('returns undefined for a key it has never seen', async () => {
    assert.equal(await store.get(`${key}-unknown`), undefined);
  });

  it('records the minting room and reads it back', async () => {
    await store.bindIfAbsent(key, { scopeKind: 'chat', scopeRef: 'teams::conv-A' });
    assert.deepEqual(await store.get(key), {
      scopeKind: 'chat',
      scopeRef: 'teams::conv-A',
    });
  });

  it('does NOT overwrite an existing binding', async () => {
    // The security clause. An UPSERT here would hand the handle to conv-B.
    await store.bindIfAbsent(key, { scopeKind: 'chat', scopeRef: 'teams::conv-B' });
    assert.deepEqual(await store.get(key), {
      scopeKind: 'chat',
      scopeRef: 'teams::conv-A',
    });
  });

  it('survives two rooms racing on the same key', async () => {
    // Concurrent first sightings: DO NOTHING makes the loser a no-op instead of
    // a 23505, and exactly one room ends up owning the handle.
    const raced = `att/${mark}/raced.pdf`;
    await Promise.all([
      store.bindIfAbsent(raced, { scopeKind: 'chat', scopeRef: 'room-1' }),
      store.bindIfAbsent(raced, { scopeKind: 'chat', scopeRef: 'room-2' }),
      store.bindIfAbsent(raced, { scopeKind: 'chat', scopeRef: 'room-3' }),
    ]);
    const winner = await store.get(raced);
    assert.ok(winner);
    assert.ok(['room-1', 'room-2', 'room-3'].includes(winner.scopeRef));

    const count = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM attachment_scope_bindings WHERE storage_key = $1`,
      [raced],
    );
    assert.equal(count.rows[0]?.n, '1');
  });

  it('remove deletes the row of one key and nothing else', async () => {
    const other = `${key}-other`;
    const gone = `${key}-gone`;
    await store.bindIfAbsent(other, { scopeKind: 'chat', scopeRef: 'teams::conv-A' });
    await store.bindIfAbsent(gone, { scopeKind: 'chat', scopeRef: 'teams::conv-A' });
    await store.remove(gone);
    await store.remove(gone);
    assert.equal(await store.get(gone), undefined);
    assert.notEqual(await store.get(other), undefined);
  });
});

describe('PostgresAttachmentBindingStore.hasReadableBinding', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let retentionDays: number | null = null;
  let store: PostgresAttachmentBindingStore;
  const mark = randomUUID().slice(0, 8);
  const room = (name: string) => ({ scopeKind: 'chat', scopeRef: `teams::${mark}-${name}` });

  before(async () => {
    pool = new Pool({ connectionString: PG_URL, max: 2 });
    await pool.query(SCHEMA);
    await pool.query(readFileSync(new URL('../migrations/0148_turn_uploads.sql', import.meta.url), 'utf8'));
    await applyChatRename(pool);
    await pool.query(
      readFileSync(new URL('../migrations/0165_attachment_bindings_room_index.sql', import.meta.url), 'utf8'),
    );
    store = new PostgresAttachmentBindingStore(pool, () => Promise.resolve(retentionDays));
  });

  after(async () => {
    await pool.query(`DELETE FROM attachment_scope_bindings WHERE storage_key LIKE $1`, [`%${mark}%`]);
    await pool.end();
  });

  it('is true only for the room that holds a live binding', async () => {
    assert.equal(await store.hasReadableBinding(room('live')), false);
    await store.bindIfAbsent(`att/${mark}/live.pdf`, room('live'));
    assert.equal(await store.hasReadableBinding(room('live')), true);
    assert.equal(await store.hasReadableBinding(room('other')), false);
    assert.equal(await store.hasReadableBinding({ ...room('live'), scopeKind: 'personal' }), false);
  });

  it('does not count a released, withheld or expired binding', async () => {
    await store.bindIfAbsent(`att/${mark}/released.pdf`, room('released'));
    await pool.query(`UPDATE attachment_scope_bindings SET released_at = now() WHERE storage_key = $1`, [
      `att/${mark}/released.pdf`,
    ]);
    assert.equal(await store.hasReadableBinding(room('released')), false);

    await store.bindIfAbsent(`att/${mark}/withheld.pdf`, { ...room('withheld'), withheldFromModels: true });
    assert.equal(await store.hasReadableBinding(room('withheld')), false);

    await store.bindIfAbsent(`att/${mark}/old.pdf`, room('old'));
    await pool.query(
      `UPDATE attachment_scope_bindings SET bound_at = now() - interval '10 days' WHERE storage_key = $1`,
      [`att/${mark}/old.pdf`],
    );
    assert.equal(await store.hasReadableBinding(room('old')), true);
    retentionDays = 7;
    assert.equal(await store.hasReadableBinding(room('old')), false);
    retentionDays = null;
  });
});

describe('#1960 migration 0114 drops bindings of generated outputs', { skip: !pgAvailable }, () => {
  let pool: Pool;
  const mark = randomUUID().replace(/-/g, '').slice(0, 8);
  const sha = mark.padEnd(64, 'a');
  const officeKey = `documents/t${mark}/${sha}/report.docx`;
  const diagramKey = `t${mark}/${sha}.png`;
  const uploadKey = `teams-attachments/t${mark}/c/1-notes.pdf`;

  before(async () => {
    pool = new Pool({ connectionString: PG_URL, max: 2 });
    await pool.query(SCHEMA);
  });

  after(async () => {
    await pool.query(`DELETE FROM attachment_scope_bindings WHERE storage_key LIKE $1`, [
      `%${mark}%`,
    ]);
    await pool.end();
  });

  it('removes Office and Diagrams rows and keeps uploads', async () => {
    for (const key of [officeKey, diagramKey, uploadKey]) {
      await pool.query(
        `INSERT INTO attachment_scope_bindings (storage_key, scope_kind, scope_ref) VALUES ($1, 'chat', 'x')`,
        [key],
      );
    }
    const sql = readFileSync(
      new URL('../migrations/0114_attachment_bindings_drop_generated_outputs.sql', import.meta.url),
      'utf8',
    );
    await pool.query(sql);
    const { rows } = await pool.query<{ storage_key: string }>(
      `SELECT storage_key FROM attachment_scope_bindings WHERE storage_key LIKE $1 ORDER BY storage_key`,
      [`%${mark}%`],
    );
    assert.deepEqual(
      rows.map((r) => r.storage_key),
      [uploadKey],
    );
  });
});
