/**
 * Memory-store migration 0003: a stored web chat keeps how the fast lane
 * decided, under the key the code reads now.
 *
 * The session route validates a saved session with a schema that drops
 * unknown keys, so a document left under the former key would lose the
 * decision on its next save. The former key is spelled here once, to build
 * the old-shaped document.
 *
 * Own schema (search_path pinned) so parallel pg suites never collide.
 */
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { probePgTest } from './_helpers/pgTestDb.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'chatSessionFastLaneDecisionMigration',
  vars: ['MEMORY_PG_TEST_URL', 'GRAPH_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const HERE = dirname(fileURLToPath(import.meta.url));
const MEMORY_DIR = resolve(HERE, '..', 'packages/harness-memory-postgres/src/migrations');
const SCHEMA = `fast_lane_decision_${String(process.pid)}_${Date.now().toString(36)}`;
const FORMER_KEY = ['fast', 'Path', 'Decision'].join('');
const DECISION = { lane: 'direct', steps: [{ kind: 'plan', label: 'learned plan' }] };

describe('memory 0003 — the fast lane decision in stored chat sessions (pg)', { skip: !pgAvailable }, () => {
  let admin: Pool;
  let pool: Pool;
  const contentOf = async (virtualPath: string): Promise<{ content: string; size_bytes: number }> =>
    (await pool.query<{ content: string; size_bytes: number }>(`SELECT content, size_bytes FROM memory_files WHERE virtual_path = $1`, [virtualPath]))
      .rows[0]!;

  before(async () => {
    admin = new Pool({ connectionString: PG_URL, max: 1 });
    await admin.query(`CREATE SCHEMA "${SCHEMA}"`);
    pool = new Pool({ connectionString: PG_URL, max: 2, options: `-c search_path=${SCHEMA}` });
    await pool.query(await readFile(resolve(MEMORY_DIR, '0001_memory_files.sql'), 'utf8'));
    const put = (virtualPath: string, content: string): Promise<unknown> =>
      pool.query(`INSERT INTO memory_files (virtual_path, content, size_bytes) VALUES ($1, $2, $3)`, [
        virtualPath,
        content,
        Buffer.byteLength(content),
      ]);
    await put(
      '/memories/chat-sessions/old.json',
      JSON.stringify({
        id: 'old',
        title: 'Größe',
        messages: [
          { id: 'u1', role: 'user', content: `what is a ${FORMER_KEY}?` },
          { id: 'a1', role: 'assistant', content: 'rows', [FORMER_KEY]: DECISION },
        ],
      }),
    );
    await put(
      '/memories/chat-sessions/both.json',
      JSON.stringify({ id: 'both', messages: [{ id: 'a', role: 'assistant', content: 'x', [FORMER_KEY]: { lane: 'old' }, fastLaneDecision: DECISION }] }),
    );
    await put('/memories/chat-sessions/broken.json', `{"messages": [{"${FORMER_KEY}": `);
    await put('/memories/notes/other.json', JSON.stringify({ messages: [{ [FORMER_KEY]: 'not a chat session' }] }));
    const migration = await readFile(resolve(MEMORY_DIR, '0003_chat_session_fast_lane_decision.sql'), 'utf8');
    await pool.query(migration);
    await pool.query(migration);
  });

  after(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    await admin.end();
  });

  it('a stored session keeps the decision under the new key, and the user text is not touched', async () => {
    const row = await contentOf('/memories/chat-sessions/old.json');
    assert.deepEqual(JSON.parse(row.content), {
      id: 'old',
      title: 'Größe',
      messages: [
        { id: 'u1', role: 'user', content: `what is a ${FORMER_KEY}?` },
        { id: 'a1', role: 'assistant', content: 'rows', fastLaneDecision: DECISION },
      ],
    });
    assert.equal(row.size_bytes, Buffer.byteLength(row.content));
  });

  it('a key already present under the new name wins', async () => {
    assert.deepEqual(JSON.parse((await contentOf('/memories/chat-sessions/both.json')).content), {
      id: 'both',
      messages: [{ id: 'a', role: 'assistant', content: 'x', fastLaneDecision: DECISION }],
    });
  });

  it('a broken document and a file that is no chat session stay as they were', async () => {
    assert.equal((await contentOf('/memories/chat-sessions/broken.json')).content, `{"messages": [{"${FORMER_KEY}": `);
    assert.deepEqual(JSON.parse((await contentOf('/memories/notes/other.json')).content), {
      messages: [{ [FORMER_KEY]: 'not a chat session' }],
    });
  });
});
