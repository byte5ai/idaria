import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { parseSqlTablesDeclaration } from '@idaria/plugin-api';

import type { Pool } from 'pg';

import { classifyActivationError } from '../src/plugins/activationFailure.js';
import { extractPermissions } from '../src/plugins/manifestLoader.js';
import { KERNEL_PERSON_DATA_DECLARATIONS } from '../src/platform/kernelPersonData.js';
import { PLUGIN_OWNED_KERNEL_RELATIONS } from '../src/platform/kernelSqlRelations.js';
import {
  createLazyPersonDataDeclarationStore,
  type PersonDataDeclarationStore,
  type RecordDeclarationInput,
  type RecordDeclarationResult,
} from '../src/platform/personDataDeclarationStore.js';
import {
  PERSON_DATA_INVALID_CODE,
  PluginPersonDataError,
  knownPluginIds,
  personDataIssues,
  recordPersonDataDeclarations,
  type DeclaringPlugin,
} from '../src/platform/pluginPersonData.js';

/**
 * ADR 0426 K1/K3 — the manifest declaration is read with its issues, checked
 * against what the plugin may name, refused at activation when malformed,
 * and stored; the kernel declares the plugin-owned kernel tables itself.
 */

const PLUGIN = '@acme/tool';
const LEDGER = 'plg_acme_tool_migrations';

function pluginWith(permissions: Record<string, unknown>, extra: Partial<DeclaringPlugin> = {}): DeclaringPlugin {
  const summary = extractPermissions(permissions, PLUGIN);
  return {
    kind: 'tool',
    version: '2.1.0',
    requires: ['graphPool@^1'],
    permissions_summary: summary,
    ...extra,
  };
}

const validTables = [
  { name: 'plg_acme_tool_votes', person: { keys: [{ column: 'voter', form: 'principal' }], action: 'delete' } },
  { name: 'acme_runtime_cache', person: 'none' },
];

class FakeStore implements PersonDataDeclarationStore {
  recorded: RecordDeclarationInput[] = [];
  withdrawn: string[] = [];
  fail = false;
  deferred = false;
  record(input: RecordDeclarationInput): Promise<RecordDeclarationResult> {
    if (this.fail) return Promise.reject(new Error('db down'));
    if (this.deferred) return Promise.resolve({ written: 0, withdrawn: 0, deferred: true });
    this.recorded.push(input);
    return Promise.resolve({ written: input.tables.length + input.personPaths.length, withdrawn: 0 });
  }
  withdrawAll(pluginId: string) {
    if (this.fail) return Promise.reject(new Error('db down'));
    this.withdrawn.push(pluginId);
    return Promise.resolve(1);
  }
  list() {
    return Promise.resolve({ tables: [], paths: [] });
  }
}

describe('person-data declaration in the manifest (ADR 0426 K1)', () => {
  it('reads tables and person paths next to the other permissions', () => {
    const plugin = pluginWith({
      sql: { ledger: LEDGER, tables: validTables },
      memory: { trees: ['acme'], person_paths: ['acme/people/{channel_user_id}.json'] },
    });
    const data = plugin.permissions_summary.person_data;
    assert.ok(data);
    assert.equal(data.tables.length, 2);
    assert.deepEqual(data.person_paths, ['acme/people/{channel_user_id}.json']);
    assert.deepEqual(data.issues, []);
    // The ledger stays parsed as before.
    assert.equal(plugin.permissions_summary.sql?.ledger, LEDGER);
    assert.deepEqual(personDataIssues(PLUGIN, plugin), []);
  });

  it('a manifest without the keys keeps its old summary', () => {
    assert.equal('person_data' in extractPermissions({ sql: { ledger: LEDGER } }, PLUGIN), false);
  });

  it('keeps shape issues instead of dropping the block', () => {
    const plugin = pluginWith({ sql: { ledger: LEDGER, tables: [{ name: 'Bad Name', person: 'none' }] } });
    assert.deepEqual(plugin.permissions_summary.person_data?.issues, [{ at: 'sql.tables[0].name', problem: 'invalid_name' }]);
  });

  it('refuses kernel tables, other prefixes, a keyed ledger and a foreign tree', () => {
    const plugin = pluginWith({
      sql: {
        ledger: LEDGER,
        tables: [
          { name: 'users', person: 'none' },
          { name: 'teams_attachments', person: 'none' },
          { name: 'plg_other_plugin_rows', person: 'none' },
          { name: LEDGER, person: { keys: [{ column: 'filename', form: 'email' }], action: 'delete' } },
          { name: 'plg_acme_tool_ok', person: 'none' },
        ],
      },
      memory: { trees: ['acme'], person_paths: ['pairings/{channel_user_id}.json', 'acme/{email}'] },
    });
    assert.deepEqual(
      personDataIssues(PLUGIN, plugin).map((i) => `${i.at}:${i.problem}`),
      [
        'sql.tables[0].name:kernel_relation',
        'sql.tables[1].name:kernel_relation',
        'sql.tables[2].name:foreign_prefix',
        'sql.tables[3].name:ledger_with_keys',
        'memory.person_paths[0]:foreign_tree',
      ],
    );
  });

  it('refuses a name under a longer prefix of another known plugin (prefix of a prefix)', () => {
    const plugin = pluginWith({
      sql: {
        ledger: LEDGER,
        tables: [
          { name: 'plg_acme_tool_x_votes', person: 'none' },
          { name: 'plg_acme_tool_votes', person: 'none' },
        ],
      },
    });
    // `@acme/tool-x` folds to `plg_acme_tool_x_`, which starts with `plg_acme_tool_`.
    assert.deepEqual(
      personDataIssues(PLUGIN, plugin, ['@acme/tool-x', PLUGIN, '@other/thing']).map((i) => `${i.at}:${i.problem}`),
      ['sql.tables[0].name:foreign_prefix'],
    );
    // Unknown plugin: the name is the plugin's own.
    assert.deepEqual(personDataIssues(PLUGIN, plugin, []), []);
  });

  it('knows plugins from the catalog, the SQL grants, stored declarations and the kernel', async () => {
    const ids = await knownPluginIds({
      catalog: { list: () => [{ plugin: { id: '@acme/a' } }] },
      sqlGrants: { listAll: () => Promise.resolve([{ pluginId: '@acme/b' }]) },
      declarations: {
        record: () => Promise.resolve({ written: 0, withdrawn: 0 }),
        withdrawAll: () => Promise.resolve(0),
        list: () =>
          Promise.resolve({
            tables: [{ pluginId: '@acme/c', table: 't', schemaName: null, person: 'none', pluginVersion: '1', position: 0, ledger: null, withdrawn: true }],
            paths: [],
          }),
      },
    });
    for (const id of ['@acme/a', '@acme/b', '@acme/c', '@idaria/channel-teams', '@idaria/dev-platform']) assert.ok(ids.includes(id), id);
  });

  it('refuses tables from a plugin that declares no database access (sql_not_declared)', () => {
    // `permissions.sql` without a ledger is dropped by the loader: no database access.
    const plugin = pluginWith({ sql: { tables: validTables }, memory: { trees: ['acme'], person_paths: ['acme/p/{email}'] } });
    assert.equal(plugin.permissions_summary.sql, undefined);
    assert.equal(plugin.permissions_summary.person_data?.tables.length, 2);
    assert.deepEqual(personDataIssues(PLUGIN, plugin), [{ at: 'sql.tables', problem: 'sql_not_declared' }]);
    // Memory paths alone need no database access.
    assert.deepEqual(personDataIssues(PLUGIN, pluginWith({ memory: { trees: ['acme'], person_paths: ['acme/p/{email}'] } })), []);
    // A plugin that owns its database (ADR 0166) has its own access.
    assert.deepEqual(personDataIssues(PLUGIN, pluginWith({ sql: { tables: validTables } }, { kind: 'archetype', requires: [] })), []);
  });

  it('a plugin that owns its database names tables of its own schema', () => {
    const plugin = pluginWith(
      { sql: { ledger: LEDGER, tables: [{ name: 'users', person: 'none' }] } },
      { kind: 'archetype', requires: [] },
    );
    assert.deepEqual(personDataIssues(PLUGIN, plugin), []);
  });
});

describe('activation step (ADR 0426 owner decision 5)', () => {
  const log = (): void => undefined;

  it('an invalid declaration is an activation failure the registry classifies (readiness, admin UI)', () => {
    assert.equal(PERSON_DATA_INVALID_CODE, 'person_data_invalid');
    const err = new PluginPersonDataError(PLUGIN, [{ at: 'sql.tables[0].name', problem: 'kernel_relation' }]);
    assert.equal(classifyActivationError(err), 'person_data_invalid');
  });

  it('refuses a name under a longer prefix of a plugin the kernel knows', async () => {
    const store = new FakeStore();
    const plugin = pluginWith({ sql: { ledger: LEDGER, tables: [{ name: 'plg_acme_tool_x_votes', person: 'none' }] } });
    await assert.rejects(
      recordPersonDataDeclarations({
        agentId: PLUGIN,
        plugin,
        store,
        log,
        tag: 't',
        knownPluginIds: () => Promise.resolve(['@acme/tool-x']),
      }),
      /sql\.tables\[0\]\.name: foreign_prefix/,
    );
    assert.equal(store.recorded.length, 0);
  });

  it('fails the activation of a plugin that declares tables without database access', async () => {
    const store = new FakeStore();
    const plugin = pluginWith({ sql: { tables: [{ name: 'acme_notes', person: { keys: [{ column: 'author', form: 'email' }], action: 'delete' } }] } });
    await assert.rejects(
      recordPersonDataDeclarations({ agentId: PLUGIN, plugin, store, log, tag: 't' }),
      (err: unknown) =>
        err instanceof PluginPersonDataError &&
        classifyActivationError(err) === PERSON_DATA_INVALID_CODE &&
        /sql\.tables: sql_not_declared/.test(err.message),
    );
    assert.equal(store.recorded.length, 0);
  });

  it('never logs "stored" for a write the lazy store deferred', async () => {
    const store = new FakeStore();
    store.deferred = true;
    const lines: string[] = [];
    const plugin = pluginWith({ sql: { ledger: LEDGER, tables: validTables } });
    await recordPersonDataDeclarations({ agentId: PLUGIN, plugin, store, log: (m) => lines.push(m), tag: 't' });
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? '', /WARN .*NOT stored yet/);
    assert.ok(!lines.some((l) => / declaration stored/.test(l)));
  });

  it('fails the activation with the reasons when the declaration is malformed', async () => {
    const store = new FakeStore();
    const plugin = pluginWith({ sql: { ledger: LEDGER, tables: [{ name: 'users', person: 'none' }] } });
    await assert.rejects(
      recordPersonDataDeclarations({ agentId: PLUGIN, plugin, store, log, tag: 't' }),
      (err: unknown) =>
        err instanceof PluginPersonDataError &&
        err.code === PERSON_DATA_INVALID_CODE &&
        /sql\.tables\[0\]\.name: kernel_relation/.test(err.message),
    );
    assert.equal(store.recorded.length, 0);
    // Also without a database: the shape is the author's to fix either way.
    await assert.rejects(recordPersonDataDeclarations({ agentId: PLUGIN, plugin, store: undefined, log, tag: 't' }));
  });

  it('stores the version, schema and ledger with the declaration', async () => {
    const store = new FakeStore();
    const plugin = pluginWith({ sql: { ledger: LEDGER, tables: validTables } });
    await recordPersonDataDeclarations({ agentId: PLUGIN, plugin, store, log, tag: 't' });
    assert.equal(store.recorded.length, 1);
    const input = store.recorded[0]!;
    assert.equal(input.pluginVersion, '2.1.0');
    assert.equal(input.schemaName, null);
    assert.equal(input.ledger, LEDGER);
    assert.deepEqual(input.tables.map((t) => t.name), ['plg_acme_tool_votes', 'acme_runtime_cache']);
  });

  it('a version that declares nothing withdraws, best effort', async () => {
    const store = new FakeStore();
    await recordPersonDataDeclarations({ agentId: PLUGIN, plugin: pluginWith({}), store, log, tag: 't' });
    assert.deepEqual(store.withdrawn, [PLUGIN]);
    store.fail = true;
    await recordPersonDataDeclarations({ agentId: PLUGIN, plugin: pluginWith({}), store, log, tag: 't' });
  });

  it('a failed write of a declaration fails the activation', async () => {
    const store = new FakeStore();
    store.fail = true;
    const plugin = pluginWith({ sql: { ledger: LEDGER, tables: validTables } });
    await assert.rejects(recordPersonDataDeclarations({ agentId: PLUGIN, plugin, store, log, tag: 't' }), /db down/);
  });
});

/** A pool that answers every query with no rows and records the SQL;
 *  statements matching `failing` are refused. */
function fakePool(sql: string[], failing?: RegExp): Pool {
  const query = (text: string): Promise<{ rows: never[]; rowCount: number }> => {
    const head = text.trim().split(/\s+/).slice(0, 3).join(' ');
    sql.push(head);
    if (failing?.test(head)) return Promise.reject(new Error('refused'));
    return Promise.resolve({ rows: [], rowCount: 0 });
  };
  return { query, connect: () => Promise.resolve({ query, release: () => undefined }) } as unknown as Pool;
}

describe('lazy declaration store (ADR 0426 D2)', () => {
  const input: RecordDeclarationInput = {
    pluginId: PLUGIN,
    pluginVersion: '1.0.0',
    schemaName: null,
    ledger: LEDGER,
    tables: [{ name: 'plg_acme_tool_votes', person: 'none' }],
    personPaths: [],
  };

  it('keeps a write made before the pool is bound and writes it before the first read', async () => {
    const bound: { pool?: Pool } = {};
    const sql: string[] = [];
    const lines: string[] = [];
    const store = createLazyPersonDataDeclarationStore(() => bound.pool, (m) => lines.push(m));
    assert.deepEqual(await store.record(input), { written: 0, withdrawn: 0, deferred: true });
    assert.deepEqual(await store.list(), { tables: [], paths: [], pending: [PLUGIN] }, 'no database: nothing to read, one write kept');
    bound.pool = fakePool(sql);
    await store.list();
    assert.ok(sql.some((s) => s.startsWith('INSERT INTO plugin_person_data_declarations')), 'the deferred write ran');
    assert.ok(sql.findIndex((s) => s.startsWith('INSERT')) < sql.findIndex((s) => s.startsWith('SELECT plugin_id,')), 'before the read');
    assert.match(lines.join('\n'), /deferred person-data declaration written/);
    // Written once.
    const inserts = sql.filter((s) => s.startsWith('INSERT')).length;
    assert.equal((await store.list()).pending, undefined, 'nothing kept any more');
    assert.equal(sql.filter((s) => s.startsWith('INSERT')).length, inserts);
  });

  it('a kept write that fails is named in list() until it is written', async () => {
    const bound: { pool?: Pool } = {};
    const sql: string[] = [];
    const lines: string[] = [];
    const store = createLazyPersonDataDeclarationStore(() => bound.pool, (m) => lines.push(m));
    await store.record(input);
    bound.pool = fakePool(sql, /^INSERT/);
    assert.deepEqual(await store.list(), { tables: [], paths: [], pending: [PLUGIN] });
    assert.match(lines.join('\n'), /WARN .*still not written/);
    // The next call tries again; once written, nothing is pending.
    bound.pool = fakePool(sql);
    assert.equal((await store.list()).pending, undefined);
  });

  it('the latest write per plugin wins while unbound', async () => {
    const bound: { pool?: Pool } = {};
    const sql: string[] = [];
    const store = createLazyPersonDataDeclarationStore(() => bound.pool, () => undefined);
    await store.record(input);
    assert.equal(await store.withdrawAll(PLUGIN), 0);
    bound.pool = fakePool(sql);
    await store.list();
    assert.ok(!sql.some((s) => s.startsWith('INSERT')), 'the record was superseded');
    assert.ok(sql.some((s) => s.startsWith('UPDATE plugin_person_data_declarations SET')), 'the withdrawal ran');
  });
});

describe('kernel declarations (ADR 0426 K3)', () => {
  it('cover exactly the plugin-owned kernel tables, under the same plugin', () => {
    assert.deepEqual(Object.keys(KERNEL_PERSON_DATA_DECLARATIONS).sort(), Object.keys(PLUGIN_OWNED_KERNEL_RELATIONS).sort());
    for (const [pluginId, owned] of Object.entries(PLUGIN_OWNED_KERNEL_RELATIONS)) {
      const declared = (KERNEL_PERSON_DATA_DECLARATIONS[pluginId] ?? []).map((t) => t.name).sort();
      assert.deepEqual(declared, [...owned].sort(), pluginId);
    }
  });

  it('name the prose of dev_job_events and dev_job_artifacts (never searched)', () => {
    const dev = KERNEL_PERSON_DATA_DECLARATIONS['@idaria/dev-platform'] ?? [];
    assert.deepEqual(dev.find((t) => t.name === 'dev_job_events')?.proseColumns, ['payload']);
    assert.deepEqual(dev.find((t) => t.name === 'dev_job_artifacts')?.proseColumns, ['content']);
  });

  it('pass the same shape reader as a manifest', () => {
    for (const tables of Object.values(KERNEL_PERSON_DATA_DECLARATIONS)) {
      const parsed = parseSqlTablesDeclaration(tables.map(({ name, person }) => ({ name, person })));
      assert.deepEqual(parsed.issues, []);
    }
  });

  it('dev_* is anonymised, teams_* deleted (owner decision 3)', () => {
    for (const t of KERNEL_PERSON_DATA_DECLARATIONS['@idaria/dev-platform'] ?? []) {
      if (t.person !== 'none') assert.equal(t.person.action, 'anonymize', t.name);
    }
    for (const t of KERNEL_PERSON_DATA_DECLARATIONS['@idaria/channel-teams'] ?? []) {
      assert.ok(t.person !== 'none' && t.person.action === 'delete', t.name);
    }
    const attachments = KERNEL_PERSON_DATA_DECLARATIONS['@idaria/channel-teams']?.find((t) => t.name === 'teams_attachments');
    assert.equal(attachments?.objectKeyColumn, 'storage_key');
  });
});
