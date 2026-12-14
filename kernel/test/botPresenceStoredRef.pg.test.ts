/**
 * The chat topic in the bot-presence lookups comes out of a stored Bot
 * Framework conversation reference.
 *
 * `teams_chat_refs.ref` is Microsoft's wire format, stored as received. Its
 * key for the chat is `conversation` and stays that: the rename of our own
 * word to "chat" once changed the JSON path the store reads to `{chat,name}`,
 * and every topic silently became NULL (the fake-pool unit test cannot see
 * that). This suite stores a reference as Teams sends it and reads it back
 * through the real SQL.
 *
 * Own schema (search_path pinned) so parallel pg suites never collide.
 */
import { strict as assert } from 'node:assert';
import { after, before, describe, it } from 'node:test';

import { Pool } from 'pg';

import { createBotPresenceStore } from '../src/conductor/botPresenceStore.js';
import { probePgTest } from './_helpers/pgTestDb.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'botPresenceStoredRef',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const SCHEMA = `bot_presence_ref_${String(process.pid)}_${Date.now().toString(36)}`;
const BOT = '3d78d742-eefb-4fb2-bae5-3687f24c46fc';

/** A conversation reference as the Bot Framework hands it out for a group chat. */
function reference(id: string, name: string | undefined): Record<string, unknown> {
  return {
    activityId: '1700000000000',
    user: { id: '29:user', name: 'Alex', aadObjectId: 'a1' },
    bot: { id: `28:${BOT}`, name: 'Mira' },
    conversation: { isGroup: true, conversationType: 'groupChat', tenantId: 't1', id, ...(name === undefined ? {} : { name }) },
    channelId: 'msteams',
    serviceUrl: 'https://smba.trafficmanager.net/emea/',
  };
}

describe('bot presence reads the topic from the stored Bot Framework reference (pg)', { skip: !pgAvailable }, () => {
  let admin: Pool;
  let pool: Pool;

  before(async () => {
    admin = new Pool({ connectionString: PG_URL, max: 1 });
    await admin.query(`CREATE SCHEMA "${SCHEMA}"`);
    pool = new Pool({ connectionString: PG_URL, max: 2, options: `-c search_path=${SCHEMA}` });
    await pool.query(
      `CREATE TABLE teams_chat_refs (
         chat_id TEXT NOT NULL,
         bot_app_id TEXT NOT NULL DEFAULT '',
         ref JSONB NOT NULL,
         teams_type TEXT NULL,
         updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
         PRIMARY KEY (chat_id, bot_app_id)
       )`,
    );
    await pool.query(
      `INSERT INTO teams_chat_refs (chat_id, bot_app_id, ref, teams_type) VALUES
         ('19:sales@thread.v2', $1, $2, 'groupChat'),
         ('19:untitled@thread.v2', $1, $3, 'groupChat')`,
      [BOT, JSON.stringify(reference('19:sales@thread.v2', 'Sales sync')), JSON.stringify(reference('19:untitled@thread.v2', undefined))],
    );
  });

  after(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    await admin.end();
  });

  it('chatsOf returns the topic Teams stored under conversation.name', async () => {
    const logs: string[] = [];
    const chats = await createBotPresenceStore(pool, (m) => logs.push(m)).chatsOf(BOT);
    assert.deepEqual(logs, []);
    const byId = new Map(chats.map((c) => [c.chatId, c.name]));
    assert.equal(byId.get('19:sales@thread.v2'), 'Sales sync');
    assert.equal(byId.get('19:untitled@thread.v2'), null);
  });

  it('recentChats returns the same topic', async () => {
    const logs: string[] = [];
    const chats = await createBotPresenceStore(pool, (m) => logs.push(m)).recentChats(10);
    assert.deepEqual(logs, []);
    const byId = new Map(chats.map((c) => [c.chatId, c.name]));
    assert.equal(byId.get('19:sales@thread.v2'), 'Sales sync');
    assert.equal(byId.get('19:untitled@thread.v2'), null);
  });
});
