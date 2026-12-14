/**
 * ADR-0415 — the reach query of `turnUploads@1` against a real Postgres
 * (`GRAPH_PG_TEST_URL` / `DATABASE_URL`; skipped without one), on the core
 * migrations it reads (0001/0002 agents/agent_plugins, 0036 bindings, 0140 send
 * log, 0148 upload facts) in a schema of its own:
 *  - only the sender's live uploads of the same room;
 *  - handed over in this turn, in answer to a message this plugin sent
 *    through the turn's agent (same channel chat), or in the window;
 *  - nothing bound before the plugin's assignment, nothing released, nothing
 *    past a retention;
 *  - the binding written with its facts on first sighting only;
 *  - release, sweep candidates, audit and the user purge.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import type { AttachmentUploadFacts } from '@idaria/orchestrator';

import { PostgresAttachmentBindingStore } from '../src/audience/postgresAttachmentBindingStore.js';
import { PostgresTurnUploadStore, type ReachQuery } from '../src/turnUploads/store.js';
import { applyChatRename } from './_helpers/chatRenamedSql.js';
import { applyAdminRenameMigration } from './_helpers/adminRenameMigration.js';
import { probePgTest } from './_helpers/pgTestDb.js';

const { url: PG_URL, reachable: pgUp } = await probePgTest({
  label: 'turnUploadStore',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const MIGRATIONS = [
  '0001_multi_orchestrator.sql',
  '0002_fix_notify_trigger.sql',
  '0036_attachment_scope_bindings.sql',
  '0140_operator_direct_sends.sql',
  '0143_agent_upload_ingest.sql',
  '0148_turn_uploads.sql',
];
const SCHEMA = `turn_uploads_${String(process.pid)}`;
const PLUGIN = '@acme/integration-expenses';
const AGENT = 'belegbert';
const ROOM = { scopeKind: 'personal', scopeRef: 'personal:teams-user-1' };
const SENDER = 'user:teams-user-1';
const CONV = 'a:conv-1';
const DAY_MS = 24 * 60 * 60_000;

let pool: Pool | undefined;

before(async () => {
  if (!pgUp) return;
  const admin = new Pool({ connectionString: PG_URL });
  await admin.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);
  await admin.end();
  pool = new Pool({ connectionString: PG_URL, options: `-c search_path=${SCHEMA},public` });
  for (const file of MIGRATIONS) {
    const sql = await readFile(resolve(MIGRATIONS_DIR, file), 'utf8');
    await pool.query(sql);
    // Applied twice, like the schema CI gate does.
    if (file.startsWith('0148')) await pool.query(sql);
  }
  // The files above write the names of their time; core 0160 gives them today's.
  await applyAdminRenameMigration(pool, SCHEMA);
  // The store reads today's column names (core 0161).
  await applyChatRename(pool);
});

after(async () => {
  if (!pool) return;
  await pool.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
  await pool.end();
});

let agentId = '';

beforeEach(async () => {
  if (!pool) return;
  await pool.query('TRUNCATE attachment_scope_bindings, turn_upload_audit, admin_direct_sends, agent_plugins, agents CASCADE');
  const agent = await pool.query<{ id: string }>(
    `INSERT INTO agents (slug, name) VALUES ($1, 'Belegbert') RETURNING id`,
    [AGENT],
  );
  agentId = agent.rows[0]?.id ?? '';
  // Assigned an hour ago.
  await pool.query(
    `INSERT INTO agent_plugins (agent_id, plugin_id, created_at) VALUES ($1, $2, now() - interval '1 hour')`,
    [agentId, PLUGIN],
  );
});

function facts(overrides: Partial<AttachmentUploadFacts> = {}): AttachmentUploadFacts {
  return {
    uploadId: randomUUID(),
    senderPrincipal: SENDER,
    turnKey: 'turn-now',
    messageId: 'msg-now',
    channelChatId: CONV,
    fileName: 'beleg.pdf',
    mediaType: 'application/pdf',
    sizeBytes: 10,
    ...overrides,
  };
}

function query(overrides: Partial<ReachQuery> = {}): ReachQuery {
  const now = Date.now();
  return {
    pluginId: PLUGIN,
    agentSlug: AGENT,
    agentId,
    ...ROOM,
    senderPrincipal: SENDER,
    turnKey: 'turn-now',
    messageId: 'msg-now',
    channelChatId: CONV,
    windowStart: null,
    readRetentionCutoff: new Date(now - 14 * DAY_MS),
    boundRetentionCutoff: null,
    ...overrides,
  };
}

async function bind(key: string, upload: AttachmentUploadFacts, room = ROOM): Promise<void> {
  assert.ok(pool);
  await new PostgresAttachmentBindingStore(pool).bindIfAbsent(key, room, upload);
}

const ids = (rows: readonly { uploadId: string }[]): string[] => rows.map((r) => r.uploadId).sort();

describe('ADR-0415 · reach query (real PG)', () => {
  it('reads the uploads of this turn, and only the sender’s in this room', async (t) => {
    if (!pool) return t.skip('no test database');
    const store = new PostgresTurnUploadStore(pool);
    const mine = facts();
    await bind('k-mine', mine);
    await bind('k-other-sender', facts({ senderPrincipal: 'user:someone-else' }));
    await bind('k-other-room', facts(), { scopeKind: 'personal', scopeRef: 'personal:other' });
    await bind('k-earlier-turn', facts({ turnKey: 'turn-before', messageId: 'msg-before' }));
    // A binding without facts (web chat, or written before migration 0148).
    await new PostgresAttachmentBindingStore(pool).bindIfAbsent('k-no-facts', ROOM);
    const rows = await store.listReadable(query(), 50);
    assert.deepEqual(ids(rows), [mine.uploadId]);
    assert.equal(rows[0]?.inCurrentTurn, true);
    assert.equal(rows[0]?.storageKey, 'k-mine');
  });

  it('a fact check re-entry of the same message still reads it (message id)', async (t) => {
    if (!pool) return t.skip('no test database');
    const upload = facts({ turnKey: 'first-pass' });
    await bind('k', upload);
    const rows = await new PostgresTurnUploadStore(pool).listReadable(query({ turnKey: 'second-pass' }), 50);
    assert.deepEqual(ids(rows), [upload.uploadId]);
  });

  it('reads an earlier upload that answered a message this plugin delivered through this agent', async (t) => {
    if (!pool) return t.skip('no test database');
    const store = new PostgresTurnUploadStore(pool);
    const send = async (pluginId: string, agentSlug: string, messageId: string, chatId: string, outcome = 'delivered', dryRun = false) =>
      pool!.query(
        `INSERT INTO admin_direct_sends (plugin_id, agent_slug, channel_type, person_id, outcome, message_id,
                                            chat_id, idempotency_key_hash, request_hash, dry_run, key_held)
         VALUES ($1, $2, 'teams', $3, $4, $5, $6, $7, 'r', $8, true)`,
        [pluginId, agentSlug, randomUUID(), outcome, messageId, chatId, randomUUID(), dryRun],
      );
    await send(PLUGIN, AGENT, 'reminder-1', CONV);
    await send('@acme/other', AGENT, 'reminder-other-plugin', CONV);
    await send(PLUGIN, 'another-agent', 'reminder-other-agent', CONV);
    await send(PLUGIN, AGENT, 'reminder-dry', CONV, 'would_deliver', true);
    await send(PLUGIN, AGENT, 'reminder-elsewhere', 'a:conv-2');
    const earlier = { turnKey: 'turn-before', messageId: 'msg-before' };
    const answer = facts({ ...earlier, replyToMessageId: 'reminder-1' });
    await bind('k-answer', answer);
    await bind('k-other-plugin', facts({ ...earlier, replyToMessageId: 'reminder-other-plugin' }));
    await bind('k-other-agent', facts({ ...earlier, replyToMessageId: 'reminder-other-agent' }));
    await bind('k-dry', facts({ ...earlier, replyToMessageId: 'reminder-dry' }));
    // Message ids repeat across chats: the same id in another chat binds nothing.
    await bind('k-same-id-other-conv', facts({ ...earlier, replyToMessageId: 'reminder-elsewhere' }));
    await bind('k-no-reply', facts(earlier));
    const rows = await store.listReadable(query(), 50);
    assert.deepEqual(ids(rows), [answer.uploadId]);
    assert.equal(rows[0]?.inCurrentTurn, false);
    assert.equal(rows[0]?.replyToMessageId, 'reminder-1');
  });

  it('the administrator window opens the sender’s recent uploads, nothing older', async (t) => {
    if (!pool) return t.skip('no test database');
    const store = new PostgresTurnUploadStore(pool);
    const recent = facts({ turnKey: 'turn-before', messageId: 'msg-before' });
    await bind('k-recent', recent);
    assert.deepEqual(ids(await store.listReadable(query(), 50)), []);
    const windowed = await store.listReadable(query({ windowStart: new Date(Date.now() - 30 * 60_000) }), 50);
    assert.deepEqual(ids(windowed), [recent.uploadId]);
    await pool.query(`UPDATE attachment_scope_bindings SET bound_at = now() - interval '2 hours'`);
    assert.deepEqual(ids(await store.listReadable(query({ windowStart: new Date(Date.now() - 30 * 60_000) }), 50)), []);
  });

  it('nothing from before the assignment, nothing without an enabled assignment', async (t) => {
    if (!pool) return t.skip('no test database');
    const store = new PostgresTurnUploadStore(pool);
    const upload = facts();
    await bind('k', upload);
    await pool.query(`UPDATE attachment_scope_bindings SET bound_at = now() - interval '2 hours'`);
    assert.deepEqual(ids(await store.listReadable(query(), 50)), [], 'bound before the plugin was assigned');
    await pool.query(`UPDATE attachment_scope_bindings SET bound_at = now()`);
    await pool.query(`UPDATE agent_plugins SET enabled = false`);
    assert.deepEqual(ids(await store.listReadable(query(), 50)), [], 'assignment disabled');
    await pool.query(`UPDATE agent_plugins SET enabled = true`);
    const other = await pool.query<{ id: string }>(`INSERT INTO agents (slug, name) VALUES ('another-agent', 'Other') RETURNING id`);
    assert.deepEqual(
      ids(await store.listReadable(query({ agentSlug: 'another-agent', agentId: other.rows[0]?.id ?? '' }), 50)),
      [],
      'another agent (it does not hold the plugin)',
    );
    assert.deepEqual(ids(await store.listReadable(query(), 50)), [upload.uploadId]);
  });

  it('ADR-0433: an upload withheld from models is still the plugin’s to read', async (t) => {
    if (!pool) return t.skip('no test database');
    const store = new PostgresTurnUploadStore(pool);
    const upload = facts();
    await new PostgresAttachmentBindingStore(pool).bindIfAbsent('k-withheld', { ...ROOM, withheldFromModels: true }, upload);
    assert.deepEqual(ids(await store.listReadable(query(), 50)), [upload.uploadId]);
    assert.equal((await store.findReadable(query(), upload.uploadId))?.uploadId, upload.uploadId);
    assert.equal((await new PostgresAttachmentBindingStore(pool).get('k-withheld'))?.withheldFromModels, true);
  });

  it('first sighting wins: a second bind neither re-binds nor re-attributes', async (t) => {
    if (!pool) return t.skip('no test database');
    const first = facts();
    await bind('k', first);
    await bind('k', facts({ senderPrincipal: 'user:someone-else' }), { scopeKind: 'personal', scopeRef: 'personal:other' });
    const row = await pool.query<{ upload_id: string; sender_principal: string; scope_ref: string }>(
      `SELECT upload_id::text, sender_principal, scope_ref FROM attachment_scope_bindings WHERE storage_key = 'k'`,
    );
    assert.deepEqual(row.rows[0], { upload_id: first.uploadId, sender_principal: SENDER, scope_ref: ROOM.scopeRef });
  });

  it('finds by handle, refuses a malformed one, and marks the first read once', async (t) => {
    if (!pool) return t.skip('no test database');
    const store = new PostgresTurnUploadStore(pool);
    const upload = facts();
    await bind('k', upload);
    assert.equal((await store.findReadable(query(), upload.uploadId))?.storageKey, 'k');
    assert.equal(await store.findReadable(query(), 'not-a-uuid'), undefined);
    assert.equal(await store.findReadable(query({ senderPrincipal: 'user:x' }), upload.uploadId), undefined);
    await store.markFirstRead(upload.uploadId);
    const first = (await store.findReadable(query(), upload.uploadId))?.firstPluginReadAt;
    assert.ok(first);
    await store.markFirstRead(upload.uploadId);
    assert.equal((await store.findReadable(query(), upload.uploadId))?.firstPluginReadAt?.getTime(), first.getTime());
  });

  it('release ends the upload for every reader, once', async (t) => {
    if (!pool) return t.skip('no test database');
    const store = new PostgresTurnUploadStore(pool);
    const upload = facts();
    await bind('k', upload);
    assert.equal(await store.release(upload.uploadId, 'delivered'), 'k');
    assert.equal(await store.release(upload.uploadId, 'delivered'), undefined);
    assert.deepEqual(ids(await store.listReadable(query(), 50)), []);
    const binding = await new PostgresAttachmentBindingStore(pool).get('k');
    assert.equal(binding?.released, true, 'read_attachment sees the release too');
  });

  it('a released upload whose object was not deleted stays listed for the sweep until marked (S1)', async (t) => {
    if (!pool) return t.skip('no test database');
    const store = new PostgresTurnUploadStore(pool);
    const upload = facts();
    await bind('k-del', upload);
    assert.deepEqual(await store.releasedWithObject(50), [], 'a live upload is not listed');
    await store.release(upload.uploadId, 'delivered');
    assert.deepEqual(await store.releasedWithObject(50), ['k-del']);
    await store.markObjectDeleted('k-del');
    assert.deepEqual(await store.releasedWithObject(50), []);
  });

  it('retention: 14 days after the first plugin read, and every upload past chat_upload_retention_days', async (t) => {
    if (!pool) return t.skip('no test database');
    const store = new PostgresTurnUploadStore(pool);
    const read = facts();
    const old = facts();
    await bind('k-read', read);
    await bind('k-old', old);
    await new PostgresAttachmentBindingStore(pool).bindIfAbsent('k-web', ROOM);
    await pool.query(`UPDATE attachment_scope_bindings SET first_plugin_read_at = now() - interval '15 days' WHERE storage_key = 'k-read'`);
    await pool.query(`UPDATE attachment_scope_bindings SET bound_at = now() - interval '40 days' WHERE storage_key IN ('k-old', 'k-web')`);
    const readCutoff = new Date(Date.now() - 14 * DAY_MS);
    assert.deepEqual(ids(await store.listReadable(query(), 50)), [], 'past the read retention, or bound before the assignment');
    const onlyRead = await store.expired(readCutoff, null, 50);
    assert.deepEqual(onlyRead.map((r) => r.storageKey), ['k-read']);
    assert.equal(onlyRead[0]?.pluginRead, true);
    const withSetting = await store.expired(readCutoff, new Date(Date.now() - 30 * DAY_MS), 50);
    assert.deepEqual(withSetting.map((r) => r.storageKey).sort(), ['k-old', 'k-read', 'k-web']);
    assert.equal(await store.releaseByKey('k-web', 'retention'), true);
    assert.equal(await store.releaseByKey('k-web', 'retention'), false);
  });

  it('read_attachment sees a retention at once, before the sweep', async (t) => {
    if (!pool) return t.skip('no test database');
    await bind('k-read', facts());
    await bind('k-old', facts());
    await pool.query(`UPDATE attachment_scope_bindings SET first_plugin_read_at = now() - interval '15 days' WHERE storage_key = 'k-read'`);
    await pool.query(`UPDATE attachment_scope_bindings SET bound_at = now() - interval '40 days' WHERE storage_key = 'k-old'`);
    const unset = new PostgresAttachmentBindingStore(pool);
    assert.equal((await unset.get('k-read'))?.released, true, '14 days after the first plugin read');
    assert.equal((await unset.get('k-old'))?.released, undefined, 'no general retention by default');
    const thirtyDays = new PostgresAttachmentBindingStore(pool, () => Promise.resolve(30));
    assert.equal((await thirtyDays.get('k-old'))?.released, true);
  });

  it('audit rows and the user purge of a sender', async (t) => {
    if (!pool) return t.skip('no test database');
    const store = new PostgresTurnUploadStore(pool);
    const upload = facts();
    await bind('k-1', upload);
    await bind('k-2', facts({ senderPrincipal: 'user:someone-else' }));
    await store.audit({
      action: 'read',
      pluginId: PLUGIN,
      agentSlug: AGENT,
      ...ROOM,
      senderPrincipal: SENDER,
      uploadId: upload.uploadId,
      sha256: 'ab'.repeat(32),
      sizeBytes: 10,
      mediaType: 'application/pdf',
      fileExtension: 'pdf',
    });
    assert.equal(await store.countForSenders([SENDER]), 2);
    assert.deepEqual(await store.storageKeysOfSenders([SENDER]), ['k-1']);
    assert.equal(await store.deleteForSenders([SENDER]), 2);
    assert.equal(await store.countForSenders([SENDER]), 0);
    assert.equal(await store.countForSenders(['user:someone-else']), 1, 'another person keeps theirs');
    assert.equal(await store.deleteForSenders([]), 0);
  });
});
