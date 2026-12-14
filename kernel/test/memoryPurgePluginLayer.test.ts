import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { InMemoryMemoryStore } from '@idaria/memory';

import type { MemoryPurgeAuditOutcome, MemoryPurgeAuditStart, MemoryPurgeAuditStore } from '../src/services/memoryPurgeAudit.js';
import { buildPersonValueSets } from '../src/services/personIdentityValues.js';
import {
  PluginDataPurgeError,
  type PluginDataOutcome,
  type PluginDataPlan,
  type PluginPersonDataLayer,
} from '../src/services/pluginPersonDataPurge.js';
import { personPathCandidates, resolvePersonPathTargets } from '../src/services/pluginPersonPaths.js';
import { ALICE, call, codes, makeHarness, preview, previewAndPurge, type Json } from './_helpers/memoryPurgeHarness.js';

/**
 * ADR 0426 — the plugin layer in the memory purge router: it runs first, a
 * failure stops the whole purge with nothing deleted, the preview and the
 * audit row carry its counts and warnings, and declared per-person memory
 * paths of plugins join the scratch targets. The SQL itself is covered in
 * `pluginPersonDataPurge.pg.test.ts`.
 */

const PLAN: PluginDataPlan = {
  targets: [],
  counts: [
    { pluginId: '@acme/tool', table: 'plg_acme_tool_votes', action: 'delete', rows: 3 },
    { pluginId: '@acme/tool', table: 'plg_acme_tool_members', action: 'anonymize', rows: 1 },
  ],
  unreachable: [{ pluginId: '@acme/tool', table: 'plg_acme_tool_old', reason: 'column_missing' }],
  undeclared: [{ pluginId: '@acme/legacy', tables: 2 }],
  freeText: [{ pluginId: '@acme/tool', table: 'plg_acme_tool_members', columns: ['note'] }],
  countFailures: [{ pluginId: '@acme/tool', table: 'plg_acme_tool_slow', sqlStateClass: '57' }],
  pendingDeclarations: ['@acme/late'],
  ledgerUnreadable: [{ pluginId: '@acme/locked', sqlStateClass: '55' }],
  evidenceUnavailable: true,
};

class FakeLayer implements PluginPersonDataLayer {
  planned = 0;
  executed = 0;
  failWith: Error | undefined;
  /** The harness' store, bound after mounting. */
  store: InMemoryMemoryStore | undefined;
  plan(): Promise<PluginDataPlan> {
    this.planned += 1;
    return Promise.resolve(PLAN);
  }
  async execute(): Promise<PluginDataOutcome> {
    // Runs before every other layer: the person's scratch is still there.
    assert.equal(await this.store?.directoryExists('/memories/private/a'), true);
    this.executed += 1;
    if (this.failWith) throw this.failWith;
    return {
      tables: [
        { pluginId: '@acme/tool', table: 'plg_acme_tool_votes', action: 'delete', rows: 3 },
        { pluginId: '@acme/tool', table: 'plg_acme_tool_members', action: 'anonymize', rows: 1 },
      ],
      rowsDeleted: 3,
      rowsAnonymized: 1,
      filesDeleted: 1,
      filesLeft: 2,
    };
  }
}

class RecordingAudit implements MemoryPurgeAuditStore {
  starts: MemoryPurgeAuditStart[] = [];
  outcomes: MemoryPurgeAuditOutcome[] = [];
  recordStart(entry: MemoryPurgeAuditStart): Promise<string> {
    this.starts.push(entry);
    return Promise.resolve('audit-1');
  }
  recordOutcome(_id: string, outcome: MemoryPurgeAuditOutcome): Promise<void> {
    this.outcomes.push(outcome);
    return Promise.resolve();
  }
}

const PERSON_PATH = { pluginId: '@acme/tool', template: 'acme/people/{idaria_user_id}.json', form: 'idaria_user_id' as const };

async function harness() {
  const audit = new RecordingAudit();
  const layer = new FakeLayer();
  const h = await makeHarness({
    auditStore: audit,
    pluginPersonData: layer,
    pluginPersonPaths: () => Promise.resolve([PERSON_PATH]),
  });
  layer.store = h.store;
  await h.store.createFile(`/memories/acme/people/${ALICE}.json`, '{"name":"Testperson Alpha"}');
  await h.store.createFile('/memories/acme/people/someone-else.json', '{}');
  return { h, audit, layer };
}

describe('memory purge · plugin layer (ADR 0426)', () => {
  it('the preview carries plugin counts, the memory path and the warnings', async () => {
    const { h, layer } = await harness();
    try {
      const p = await preview(h, { axis: 'user', selector: ALICE });
      assert.equal(p.status, 200, JSON.stringify(p.body));
      const data = p.body['pluginData'] as Json;
      assert.equal(data['rowCount'], 4);
      assert.equal(data['memoryPathCount'], 1);
      assert.deepEqual(data['undeclared'], PLAN.undeclared);
      assert.deepEqual(data['unreachable'], PLAN.unreachable);
      assert.deepEqual(data['countFailed'], PLAN.countFailures);
      assert.deepEqual(
        codes(p.body).filter((c) => c.startsWith('plugin_')),
        [
          'plugin_data_undeclared',
          'plugin_data_unreachable',
          'plugin_free_text_not_searched',
          'plugin_count_failed',
          'plugin_data_declarations_pending',
          'plugin_ledger_unreadable',
          'plugin_evidence_unavailable',
        ],
      );
      // D6 inputs that could not be read: named with the SQLSTATE class, the purge still runs.
      const ledger = (p.body['warnings'] as Json[]).find((w) => w['code'] === 'plugin_ledger_unreadable');
      assert.deepEqual(ledger?.['params'], { count: '1', plugins: '@acme/locked (SQLSTATE class 55)' });
      assert.deepEqual(data['ledgerUnreadable'], PLAN.ledgerUnreadable);
      assert.equal(data['evidenceUnavailable'], true);
      const countFailed = (p.body['warnings'] as Json[]).find((w) => w['code'] === 'plugin_count_failed');
      assert.deepEqual(countFailed?.['params'], { count: '1', tables: '@acme/tool/plg_acme_tool_slow (SQLSTATE class 57)' });
      // A declaration the store still keeps unwritten: named, the purge still runs.
      const pending = (p.body['warnings'] as Json[]).find((w) => w['code'] === 'plugin_data_declarations_pending');
      assert.deepEqual(pending?.['params'], { count: '1', plugins: '@acme/late' });
      assert.deepEqual(data['declarationsPending'], ['@acme/late']);
      // Another axis has no plugin layer.
      const agent = await preview(h, { axis: 'agent', selector: 'a' });
      assert.equal(agent.body['pluginData'], undefined);
      assert.equal(layer.planned, 1);
    } finally {
      await h.close();
    }
  });

  it('runs first, then the other layers; the audit row has the counts, never a value', async () => {
    const { h, audit, layer } = await harness();
    try {
      const r = await previewAndPurge(h, { axis: 'user', selector: ALICE });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const data = r.body['pluginData'] as Json;
      assert.equal(data['rowsDeleted'], 3);
      assert.equal(data['rowsAnonymized'], 1);
      assert.equal(data['memoryPathsDeleted'], 1);
      assert.equal(await h.store.fileExists(`/memories/acme/people/${ALICE}.json`), false);
      assert.equal(await h.store.fileExists('/memories/acme/people/someone-else.json'), true);
      assert.equal(layer.executed, 1);
      assert.equal(audit.starts[0]?.planned.pluginRows, 4);
      assert.deepEqual(audit.starts[0]?.planned.pluginCountFailed, PLAN.countFailures);
      assert.deepEqual(audit.starts[0]?.planned.pluginDeclarationsPending, ['@acme/late']);
      assert.deepEqual(audit.starts[0]?.planned.pluginLedgerUnreadable, PLAN.ledgerUnreadable);
      assert.equal(audit.starts[0]?.planned.pluginEvidenceUnavailable, true);
      assert.deepEqual(audit.outcomes[0]?.deleted.pluginLedgerUnreadable, PLAN.ledgerUnreadable);
      assert.equal(audit.outcomes[0]?.status, 'completed');
      assert.deepEqual(audit.outcomes[0]?.deleted.pluginDeclarationsPending, ['@acme/late']);
      assert.equal(audit.outcomes[0]?.deleted.pluginRowsAnonymized, 1);
      assert.equal(audit.outcomes[0]?.deleted.pluginMemoryPaths, 1);
      // Files that stayed are a count: their keys carry chat ids.
      assert.equal(audit.outcomes[0]?.deleted.pluginFilesLeft, 2);
      assert.equal(data['filesLeft'], 2);
      assert.ok(codes(r.body).includes('plugin_files_left'));
      assert.ok(!JSON.stringify(audit.outcomes).includes('purged:'));
    } finally {
      await h.close();
    }
  });

  it('a failure in the plugin layer stops the purge with nothing deleted', async () => {
    const { h, audit, layer } = await harness();
    try {
      layer.failWith = new PluginDataPurgeError('@acme/tool', 'plg_acme_tool_votes', '23503');
      const p = await preview(h, { axis: 'user', selector: ALICE });
      const d = await call(h.baseUrl, 'DELETE', { axis: 'user', selector: ALICE, confirm: ALICE, previewToken: p.body['previewToken'] });
      assert.equal(d.status, 500);
      assert.equal(d.body['error'], 'plugin_data_purge_failed');
      assert.match(String(d.body['message']), /plg_acme_tool_votes.*23503/);
      // Every other layer is untouched.
      assert.equal(await h.store.directoryExists('/memories/private/a'), true);
      assert.equal(await h.store.fileExists(`/memories/acme/people/${ALICE}.json`), true);
      assert.equal(audit.outcomes[0]?.status, 'failed');
      assert.equal(audit.outcomes[0]?.deleted.scratch, 0);
      // The memory paths were planned, not deleted: the audit row does not claim them.
      assert.equal(audit.outcomes[0]?.deleted.pluginMemoryPaths, undefined);
      assert.match(audit.outcomes[0]?.error ?? '', /plg_acme_tool_votes/);
    } finally {
      await h.close();
    }
  });

  it('a plugin lock held elsewhere answers 409 plugin_data_busy, naming the lock', async () => {
    const { h, audit, layer } = await harness();
    try {
      layer.failWith = new PluginDataPurgeError('@acme/tool', 'ledger lock', '55P03', 'lock');
      const p = await preview(h, { axis: 'user', selector: ALICE });
      const d = await call(h.baseUrl, 'DELETE', { axis: 'user', selector: ALICE, confirm: ALICE, previewToken: p.body['previewToken'] });
      assert.equal(d.status, 409);
      assert.equal(d.body['error'], 'plugin_data_busy');
      assert.match(String(d.body['message']), /@acme\/tool.*ledger lock.*55P03.*try again/);
      assert.equal(await h.store.directoryExists('/memories/private/a'), true);
      assert.equal(audit.outcomes[0]?.status, 'failed');
      assert.match(audit.outcomes[0]?.error ?? '', /ledger lock/);
    } finally {
      await h.close();
    }
  });

  it('a deadlock Postgres broke (40P01) also answers 409 plugin_data_busy (#2812)', async () => {
    const { h, layer } = await harness();
    try {
      layer.failWith = new PluginDataPurgeError('@acme/tool', 'plg_acme_tool_votes', '40P01');
      const p = await preview(h, { axis: 'user', selector: ALICE });
      const d = await call(h.baseUrl, 'DELETE', { axis: 'user', selector: ALICE, confirm: ALICE, previewToken: p.body['previewToken'] });
      assert.equal(d.status, 409);
      assert.equal(d.body['error'], 'plugin_data_busy');
      assert.match(String(d.body['message']), /@acme\/tool.*40P01.*try again/);
      assert.equal(await h.store.directoryExists('/memories/private/a'), true);
    } finally {
      await h.close();
    }
  });
});

describe('plugin person paths (ADR 0426 K4)', () => {
  const sets = buildPersonValueSets({
    accountIds: [],
    identities: [
      { channelKind: 'telegram', channelUserId: '777001' },
      { channelKind: 'custom', channelUserId: '../../core/secrets' },
      { channelKind: 'custom', channelUserId: '..' },
    ],
    emails: [],
  });

  it('fills the placeholder with safe values only', () => {
    assert.deepEqual(
      personPathCandidates({ pluginId: 'p', template: 'pairings/dm/{channel_user_id}.json', form: 'channel_user_id' }, sets),
      ['/memories/pairings/dm/777001.json'],
    );
  });

  it('never reaches a private tree, whatever the stored row says', () => {
    assert.deepEqual(
      personPathCandidates({ pluginId: 'p', template: 'sessions/{channel_user_id}', form: 'channel_user_id' }, sets),
      [],
    );
  });

  it('returns the existing files and folders, per plugin', async () => {
    const store = new InMemoryMemoryStore();
    await store.createFile('/memories/pairings/dm/777001.json', '{}');
    await store.createFile('/memories/pairings/polls/777001/p1.json', '{}');
    const result = await resolvePersonPathTargets(
      store,
      [
        { pluginId: 'tg', template: 'pairings/dm/{channel_user_id}.json', form: 'channel_user_id' },
        { pluginId: 'tg', template: 'pairings/polls/{channel_user_id}', form: 'channel_user_id' },
        { pluginId: 'tg', template: 'pairings/missing/{channel_user_id}', form: 'channel_user_id' },
      ],
      sets,
    );
    assert.deepEqual(result.targets, ['/memories/pairings/dm/777001.json', '/memories/pairings/polls/777001']);
    assert.deepEqual(result.perPlugin, { tg: 2 });
  });
});
