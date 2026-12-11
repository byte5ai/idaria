/**
 * ADR-0420 — migration 0140 and the two Postgres stores behind
 * `adminDirectSend@1`: the grant with its policy (narrowed to declared
 * channels, unreadable rows grant nothing) and the send log (reservation
 * under the plugin lock, the partial unique key, counts, list, purge,
 * retention).
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { PostgresDirectMessageGrantStore } from '../src/channels/adminDirectSend/grantStore.js';
import { createAdminDirectSendService } from '../src/channels/adminDirectSend/service.js';
import { TargetedSendRegistry } from '../src/channels/targetedSendRegistry.js';
import type { DirectMessagePolicy } from '../src/channels/adminDirectSend/policy.js';
import { PostgresSendLogStore, type NewSendRow } from '../src/channels/adminDirectSend/sendLog.js';
import { applyAdminRenameMigration } from './_helpers/adminRenameMigration.js';
import { applyChatRename } from './_helpers/chatRenamedSql.js';
import { probePgTest } from './_helpers/pgTestDb.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'adminDirectSendStores',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MIGRATION = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations', '0140_operator_direct_sends.sql');
const SCHEMA = `admin_direct_sends_${String(process.pid)}`;

const POLICY: DirectMessagePolicy = {
  channelTypes: ['teams', 'slack'],
  agentSlugs: ['belegbert'],
  recipients: { mode: 'list', personIds: [] },
  dailyLimitPerRecipient: 1,
  ratePerMinute: 20,
  window: { timezone: 'Europe/Berlin', weekdays: [1, 2, 3, 4, 5], from: '09:00', until: '17:00' },
};

function row(overrides: Partial<NewSendRow> = {}): NewSendRow {
  return {
    pluginId: '@t/pleo',
    agentSlug: 'belegbert',
    channelType: 'teams',
    personId: randomUUID(),
    outcome: 'deferred',
    code: 'outside_window',
    idempotencyKeyHash: randomUUID(),
    requestHash: 'r',
    dryRun: false,
    keyHeld: false,
    ...overrides,
  };
}

describe('admin direct send stores (pg, migration 0140)', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let grants: PostgresDirectMessageGrantStore;
  let log: PostgresSendLogStore;

  before(async () => {
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    pool = new Pool({ connectionString: PG_URL, max: 4, options: `-c search_path=${SCHEMA},public` });
    const sql = await readFile(MIGRATION, 'utf8');
    await pool.query(sql);
    await pool.query(sql);
    // The files above write the names of their time; core 0160 gives them today's.
    await applyAdminRenameMigration(pool, SCHEMA);
    // The send log reads today's column name (core 0161).
    await applyChatRename(pool);
    grants = new PostgresDirectMessageGrantStore(pool);
    log = new PostgresSendLogStore(pool);
  });

  after(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  it('stores a grant, replaces it, and narrows its channel types', async () => {
    await grants.put('@t/a', POLICY, 'first@example.test');
    await grants.put('@t/a', { ...POLICY, dailyLimitPerRecipient: 2 }, 'second@example.test');
    const read = await grants.get('@t/a');
    assert.equal(read?.grantedBy, 'second@example.test');
    assert.equal(read?.policy?.dailyLimitPerRecipient, 2);
    assert.deepEqual(read?.policy?.channelTypes, ['teams', 'slack']);
    assert.deepEqual(await grants.narrowChannels('@t/a', ['teams']), ['slack']);
    assert.deepEqual((await grants.get('@t/a'))?.policy?.channelTypes, ['teams']);
    assert.deepEqual(await grants.narrowChannels('@t/missing', ['teams']), []);
    assert.equal(await grants.revoke('@t/a'), true);
    assert.equal(await grants.get('@t/a'), undefined);
  });

  it('reads a row whose policy is not valid as granting nothing', async () => {
    await pool.query(
      `INSERT INTO plugin_direct_message_grants (plugin_id, channel_types, policy, granted_by)
       VALUES ('@t/broken', '{teams}', '{"agentSlugs":"everyone"}', 'x')`,
    );
    const read = await grants.get('@t/broken');
    assert.ok(read);
    assert.equal(read.policy, undefined);
  });

  it('lets exactly one reservation hold a key, also when two race', async () => {
    const key = randomUUID();
    const reserveOnce = (): Promise<string | 'held'> =>
      log.withPluginLock('@t/race', async (tx) => {
        if (await tx.findHeld('@t/race', key)) return 'held';
        return tx.insert(row({ pluginId: '@t/race', idempotencyKeyHash: key, outcome: 'sending', keyHeld: true }));
      });
    const results = await Promise.all([reserveOnce(), reserveOnce(), reserveOnce()]);
    assert.equal(results.filter((r) => r !== 'held').length, 1);
    // The partial unique index is the second line.
    await assert.rejects(
      log.record(row({ pluginId: '@t/race', idempotencyKeyHash: key, outcome: 'delivered', keyHeld: true })),
    );
    // A row that holds no key does not collide.
    await log.record(row({ pluginId: '@t/race', idempotencyKeyHash: key, keyHeld: false }));
  });

  it('settles a reservation and frees the key only when asked to', async () => {
    const key = randomUUID();
    const id = await log.withPluginLock('@t/settle', (tx) =>
      tx.insert(row({ pluginId: '@t/settle', idempotencyKeyHash: key, outcome: 'sending', keyHeld: true })),
    );
    await log.settle(id, { outcome: 'unreachable', code: 'app_not_installed', keyHeld: false });
    assert.equal(await log.findHeld('@t/settle', key), undefined);
    const again = await log.withPluginLock('@t/settle', (tx) =>
      tx.insert(row({ pluginId: '@t/settle', idempotencyKeyHash: key, outcome: 'sending', keyHeld: true })),
    );
    await log.settle(again, { outcome: 'delivered', messageId: 'm-1', chatId: 'c-1', keyHeld: true });
    const held = await log.findHeld('@t/settle', key);
    assert.equal(held?.outcome, 'delivered');
    assert.equal(held?.messageId, 'm-1');
    assert.equal(held?.chatId, 'c-1');
  });

  it('marks a stale reservation outcome_unknown and keeps its key', async () => {
    const key = randomUUID();
    const id = await log.withPluginLock('@t/stale', (tx) =>
      tx.insert(row({ pluginId: '@t/stale', idempotencyKeyHash: key, outcome: 'sending', keyHeld: true })),
    );
    await log.withPluginLock('@t/stale', (tx) => tx.markOutcomeUnknown(id, 'outcome_unknown'));
    const held = await log.findHeld('@t/stale', key);
    assert.equal(held?.outcome, 'unreachable');
    assert.equal(held?.code, 'outcome_unknown');
  });

  it('counts key-holding rows per recipient and day, and every channel call per minute', async () => {
    const person = randomUUID();
    const other = randomUUID();
    await log.record(row({ pluginId: '@t/count', personId: person, outcome: 'delivered', keyHeld: true }));
    await log.record(row({ pluginId: '@t/count', personId: other, outcome: 'delivered', keyHeld: true }));
    await log.record(row({ pluginId: '@t/count', personId: person, outcome: 'deferred', keyHeld: false }));
    await log.record(row({ pluginId: '@t/count', personId: person, agentSlug: 'other', outcome: 'delivered', keyHeld: true }));
    // #2590 — a send the channel answered costs the rate, not the daily limits;
    // a dry run and a refusal before the channel cost nothing.
    await log.record(row({ pluginId: '@t/count', personId: person, outcome: 'unreachable', code: 'blocked', keyHeld: false }));
    await log.record(row({ pluginId: '@t/count', personId: person, outcome: 'would_deliver', code: undefined, dryRun: true }));
    await log.record(row({ pluginId: '@t/count', personId: person, outcome: 'refused', code: 'in_flight', keyHeld: false }));
    const counts = await log.counts({
      pluginId: '@t/count',
      agentSlug: 'belegbert',
      personId: person,
      dayStart: new Date(Date.now() - 3_600_000),
      minuteStart: new Date(Date.now() - 60_000),
    });
    assert.deepEqual(counts, { recipientToday: 1, totalToday: 3, lastMinute: 4 });
    const later = await log.counts({
      pluginId: '@t/count',
      agentSlug: 'belegbert',
      personId: person,
      dayStart: new Date(Date.now() + 60_000),
      minuteStart: new Date(Date.now() + 60_000),
    });
    assert.deepEqual(later, { recipientToday: 0, totalToday: 0, lastMinute: 0 });
  });

  it('lists newest first without text, pages, deletes a person and prunes by age', async () => {
    const person = randomUUID();
    await log.record(row({ pluginId: '@t/list', personId: person, correlation: { runId: 'r1', purpose: 'reminder' } }));
    await log.record(row({ pluginId: '@t/list', outcome: 'would_deliver', code: undefined, dryRun: true }));
    const listed = await log.list('@t/list', { limit: 10 });
    assert.equal(listed.length, 2);
    assert.equal(listed[0]?.outcome, 'would_deliver');
    assert.equal(listed[0]?.dryRun, true);
    assert.deepEqual(listed[1]?.correlation, { runId: 'r1', purpose: 'reminder' });
    assert.equal('text' in (listed[1] ?? {}), false);
    const paged = await log.list('@t/list', { limit: 10, before: new Date(listed[0]!.at) });
    assert.ok(paged.every((r) => r.at < listed[0]!.at));
    assert.equal(await log.countForPeople([person]), 1);
    assert.equal(await log.deleteForPeople([person]), 1);
    assert.equal(await log.deleteForPeople([]), 0);
    assert.ok((await log.pruneDecidedBefore(new Date(Date.now() + 60_000))) >= 1);
    assert.equal((await log.list('@t/list', { limit: 10 })).length, 0);
  });

  it('#2590: a deleted agent leaves every grant; a grant left without agents goes', async () => {
    await grants.put('@t/agents-a', { ...POLICY, agentSlugs: ['belegbert', 'mahnbert'] }, 'op@example.test');
    await grants.put('@t/agents-b', { ...POLICY, agentSlugs: ['belegbert'] }, 'op@example.test');
    await grants.put('@t/agents-c', { ...POLICY, agentSlugs: ['mahnbert'] }, 'op@example.test');
    assert.deepEqual(await grants.removeAgent('belegbert'), ['@t/agents-a', '@t/agents-b']);
    assert.deepEqual((await grants.get('@t/agents-a'))?.policy?.agentSlugs, ['mahnbert']);
    assert.equal(await grants.get('@t/agents-b'), undefined);
    assert.deepEqual((await grants.get('@t/agents-c'))?.policy?.agentSlugs, ['mahnbert']);
    assert.deepEqual(await grants.removeAgent('belegbert'), []);
  });

  it('#2590: two sends with different keys race for the last message of the day; one goes', async () => {
    const plugin = '@t/daily-race';
    const anna = randomUUID();
    const ben = randomUUID();
    await grants.put(
      plugin,
      { ...POLICY, channelTypes: ['teams'], recipients: { mode: 'list', personIds: [anna, ben] }, dailyLimitTotal: 1 },
      'op@example.test',
    );
    let calls = 0;
    const providers = new TargetedSendRegistry();
    providers.register('@t/teams', {
      channelType: 'teams',
      supports: { asChannelKey: true },
      sendToUser: async () => {
        calls++;
        await new Promise((resolve) => setTimeout(resolve, 50));
        return { outcome: 'delivered', messageId: `m-${String(calls)}` };
      },
    });
    const service = createAdminDirectSendService(
      {
        grants,
        sendLog: log,
        declarationOf: (id: string) => (id === plugin ? { channels: ['teams'], reason: 'r' } : null),
        findPerson: (id: string) => Promise.resolve({ id, externalId: `aad-${id}`, status: 'active', accountEnabled: true }),
        providers,
        identityFor: () => ({ channelKey: 'bot' }),
        inModelTurn: () => false,
        conductorAction: () => undefined,
        now: () => new Date('2026-12-08T09:00:00Z'),
        log: () => undefined,
      } as never,
      plugin,
    );
    const ask = (personId: string) =>
      service.send({
        agentSlug: 'belegbert',
        channelType: 'teams',
        personId,
        message: { text: 'Beleg fehlt' },
        idempotencyKey: `k-${personId}`,
      });
    const outcomes = await Promise.all([ask(anna), ask(ben)]);
    const codes = outcomes.map((o) => ('code' in o ? o.code : o.outcome)).sort();
    assert.deepEqual(codes, ['daily_limit_total', 'delivered']);
    assert.equal(calls, 1);
  });
});
