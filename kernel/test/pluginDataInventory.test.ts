import type { PoolClient } from 'pg';
import { strict as assert } from 'node:assert';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  attributeRelations,
  checkIncludes,
  pluginTablePrefix,
  type AttributionInput,
  type CountedRelation,
} from '../src/platform/pluginDataAttribution.js';
import {
  canonicalInventory,
  existingSqlData,
  hasLeftoverData,
  hasSqlData,
  readKernelTables,
  inventoryDigest,
  type PluginDataInventory,
} from '../src/platform/pluginDataInventory.js';
import {
  createdBy,
  evidenceOf,
  maskSql,
  scanMigrationSql,
  type EvidenceIndex,
  type PluginEvidence,
} from '../src/platform/pluginDataMigrationScan.js';
import { createPluginDataPreviewTokens, PLUGIN_DATA_PREVIEW_TTL_MS } from '../src/platform/pluginDataPreviewToken.js';
import { declarationEvidence, summaryOf, unknownNamespaces } from '../src/platform/pluginDataService.js';
import {
  blueprintDropStatements,
  dropStatements,
  purgeTargets,
  truncateStatement,
} from '../src/platform/pluginDataStatements.js';
import type { PluginCatalogEntry } from '../src/plugins/manifestLoader.js';
import { inventory } from './_helpers/pluginDataFixtures.js';

/**
 * #2574 (ADR 0425, R1 + review S1–S4) — what belongs to a plugin id, decided
 * by evidence: the ledger its manifest names and what its APPLIED migration
 * files create. These cases need no database: the rules are pure functions.
 */

const table = (name: string, rows: number | null = 1, estimated = false): CountedRelation => ({
  name,
  kind: 'table',
  rows,
  estimated,
});

const sorted = (set: ReadonlySet<string> | undefined): string[] => [...(set ?? [])].sort();

function evidence(ledger: string | null, created: string[] = [], opts: Partial<PluginEvidence> = {}): PluginEvidence {
  return {
    ledger,
    files: new Map([['0001.sql', { unqualified: new Set(created), publicQualified: new Set<string>() }]]),
    ownsDatabase: false,
    warnings: [],
    ...opts,
  };
}

describe('owned kernel tables in the leftover listing', () => {
  it('counts only tables without a planner estimate and preserves unknown on timeout', async () => {
    for (const rows of [0, 4, null]) {
      const counts: string[] = [];
      const client = {
        async query(sql: string) {
          if (sql.includes('FROM pg_class')) return { rows: [
            { name: 'teams_attachments', relkind: 'r', reltuples: -1 },
            { name: 'teams_chat_refs', relkind: 'r', reltuples: 42 },
          ] };
          if (sql.includes('count(*)')) {
            counts.push(sql);
            if (rows === null) throw Object.assign(new Error('timeout'), { code: '57014' });
            return { rows: [{ n: String(rows) }] };
          }
          return { rows: [] };
        },
      } as unknown as PoolClient;
      const tables = await readKernelTables(client, '@idaria/channel-teams', { exactCounts: false, statementTimeoutMs: 5000 });
      assert.equal(counts.length, 1);
      assert.match(counts[0]!, /teams_attachments/);
      assert.deepEqual(tables.map(t => [t.rows, t.estimated]), [[rows, rows === null], [42, true]]);
    }
  });
});

describe('#2574 scanner: what a migration file creates', () => {
  it('reads tables, views and sequences, IF NOT EXISTS and a public qualifier', () => {
    const scan = scanMigrationSql(`
      CREATE TABLE IF NOT EXISTS plg_x_items (id int);
      create unlogged table "plg_x_Quoted" (id int);
      CREATE OR REPLACE VIEW public.plg_x_view AS SELECT 1;
      CREATE MATERIALIZED VIEW IF NOT EXISTS notion_pages AS SELECT 1;
      CREATE SEQUENCE plg_x_seq;
      CREATE INDEX plg_x_items_idx ON plg_x_items (id);
    `);
    assert.deepEqual(sorted(scan?.unqualified), ['notion_pages', 'plg_x_Quoted', 'plg_x_items', 'plg_x_seq'].sort());
    assert.deepEqual(sorted(scan?.publicQualified), ['plg_x_view']);
  });

  it('masks comments, string literals, E-strings and $$ bodies', () => {
    const scan = scanMigrationSql(`
      -- CREATE TABLE plg_x_commented (id int);
      /* CREATE TABLE plg_x_block (id int); */
      SELECT 'CREATE TABLE plg_x_in_literal (id int)';
      SELECT E'it\\'s CREATE TABLE plg_x_in_e (id int)';
      CREATE FUNCTION plg_x_fn() RETURNS void LANGUAGE plpgsql AS $body$
        BEGIN CREATE TABLE plg_x_in_body (id int); END $body$;
      DO $$ BEGIN EXECUTE format('CREATE TABLE %I (id int)', 'x'); END $$;
      CREATE TABLE plg_x_own.plg_x_inner (id int);
      CREATE TABLE plg_x_real (id int);
    `);
    assert.deepEqual(sorted(scan?.unqualified), ['plg_x_real']);
    assert.equal(maskSql("SELECT 'never closed"), null);
  });

  it('ignores TEMP and TEMPORARY relations', () => {
    const scan = scanMigrationSql('CREATE TEMP TABLE plg_x_t (id int); CREATE GLOBAL TEMPORARY TABLE plg_x_u (id int);');
    assert.deepEqual(sorted(scan?.unqualified), []);
  });

  it('a name followed by something that is not a boundary makes the file unparsed', () => {
    assert.equal(scanMigrationSql('CREATE TABLE plg_x_äpfel (id int);'), null);
    assert.equal(scanMigrationSql('CREATE TABLE plg_x_a"b" (id int);'), null);
  });

  it('a file that mentions search_path is unparsed', () => {
    assert.equal(scanMigrationSql('SET search_path = plg_x; CREATE TABLE t (id int);'), null);
    assert.equal(scanMigrationSql("SELECT set_config('search_path', 'x', true); CREATE TABLE t (id int);"), null);
  });

  it('unterminated comments and quoted identifiers make the file unparsed', () => {
    assert.equal(scanMigrationSql('/* never closed CREATE TABLE plg_x_a (id int);'), null);
    assert.equal(scanMigrationSql('CREATE TABLE "plg_x_open (id int);'), null);
  });

  it('reads a package: ledger, .sql files, and a warning for a JS or unparsed migration', async () => {
    const root = await mkdtemp(join(tmpdir(), 'plugin-data-ev-'));
    try {
      await mkdir(join(root, 'migrations'));
      await writeFile(join(root, 'migrations', '0001_a.sql'), 'CREATE TABLE plg_x_a (id int);');
      await writeFile(join(root, 'migrations', '0002_b.mjs'), 'export default async () => {};');
      await writeFile(join(root, 'migrations', '0003_c.sql'), 'SET search_path = x; CREATE TABLE y (id int);');
      const entry = {
        plugin: { id: 'x', kind: 'tool', permissions_summary: { sql: { ledger: 'plg_x_migrations', migrations: 'migrations' } } },
        source_path: join(root, 'manifest.yaml'),
      } as unknown as PluginCatalogEntry;
      const ev = await evidenceOf(entry);
      assert.equal(ev.ledger, 'plg_x_migrations');
      assert.deepEqual([...ev.files.keys()], ['0001_a.sql']);
      assert.deepEqual(ev.warnings, [
        { code: 'migration_not_sql', file: '0002_b.mjs' },
        { code: 'migration_unparsed', file: '0003_c.sql' },
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('does not leave the package root for its migrations directory', async () => {
    const entry = {
      plugin: { id: 'x', kind: 'tool', permissions_summary: { sql: { ledger: 'plg_x_migrations', migrations: '../../etc' } } },
      source_path: '/tmp/pkg/manifest.yaml',
    } as unknown as PluginCatalogEntry;
    const ev = await evidenceOf(entry);
    assert.deepEqual(ev.warnings, [{ code: 'migrations_unreadable' }]);
    assert.equal(ev.files.size, 0);
  });

  it('S1: only files the ledger records as applied count', () => {
    const ev: PluginEvidence = {
      ledger: 'plg_x_migrations',
      files: new Map([
        ['0001.sql', { unqualified: new Set(['plg_x_a']), publicQualified: new Set<string>() }],
        ['0002.sql', { unqualified: new Set(['plg_x_b']), publicQualified: new Set<string>() }],
      ]),
      ownsDatabase: false,
      warnings: [],
    };
    assert.deepEqual(sorted(createdBy(ev, new Set(['0001.sql']))), ['plg_x_a']);
    assert.deepEqual(sorted(createdBy(ev, new Set())), [], 'no ledger rows, no rule-(b) evidence');
  });

  it('S2: a plugin that owns its database counts only public-qualified names', () => {
    const ev: PluginEvidence = {
      ledger: null,
      files: new Map([['0001.sql', { unqualified: new Set(['process']), publicQualified: new Set(['plg_x_shared']) }]]),
      ownsDatabase: true,
      warnings: [],
    };
    assert.deepEqual(sorted(createdBy(ev)), ['plg_x_shared']);
  });
});

describe('#2574 attribution', () => {
  const index: EvidenceIndex = new Map([
    ['@acme/foo', evidence('plg_acme_foo_migrations', ['plg_acme_foo_items', 'notion_pages', 'shared_t', 'agents'])],
    ['@acme/foo-bar', evidence('plg_acme_foo_bar_migrations', ['plg_acme_foo_bar_x'])],
    ['@acme/other', evidence(null, ['shared_t'])],
  ]);
  const known = ['@acme/foo', '@acme/foo-bar', '@acme/other', '@acme/foo-old'];
  const own = new Set(['plg_acme_foo_migrations', 'plg_acme_foo_items', 'notion_pages', 'shared_t', 'agents']);

  const attribute = (relations: CountedRelation[], overrides: Partial<AttributionInput> = {}) =>
    attributeRelations({
      pluginId: '@acme/foo',
      ownNames: own,
      ledger: 'plg_acme_foo_migrations',
      evidence: index,
      knownIds: known,
      isInstalled: () => false,
      relations,
      ...overrides,
    });

  it('attributes the ledger and migration-created relations under the prefix', () => {
    const a = attribute([table('plg_acme_foo_migrations'), table('plg_acme_foo_items')]);
    assert.deepEqual(
      a.relations.map((r) => [r.name, r.evidence]),
      [['plg_acme_foo_items', 'migration'], ['plg_acme_foo_migrations', 'ledger']],
    );
  });

  it('S1: a created name outside the prefix is named_outside_prefix, not attributed', () => {
    const a = attribute([table('notion_pages')]);
    assert.deepEqual(a.relations, []);
    assert.deepEqual(a.named_outside_prefix.map((r) => r.name), ['notion_pages']);
  });

  it('keeps a name another catalog plugin also creates as contested', () => {
    const a = attribute([table('shared_t')]);
    assert.deepEqual(a.contested, [{ name: 'shared_t', kind: 'table', reason: 'claimed', claimed_by: ['@acme/other'] }]);
  });

  it('never attributes a kernel relation and says so', () => {
    const a = attribute([table('agents')]);
    assert.deepEqual([a.relations, a.unattributed, a.named_outside_prefix, a.contested], [[], [], [], []]);
    assert.deepEqual(a.warnings, [{ code: 'kernel_relation_named', name: 'agents' }]);
  });

  it('S4: a plg_ name outside the own prefix is contested', () => {
    const a = attribute([table('plg_someone_t')], { ownNames: new Set(['plg_someone_t']) });
    assert.deepEqual(a.contested.map((r) => [r.name, r.reason]), [['plg_someone_t', 'foreign_prefix']]);
  });

  it('S4: a name under the prefix of an installed plugin is contested, evidence or not', () => {
    const a = attribute([table('plg_acme_foo_bar_stray'), table('plg_acme_foo_bar_mine')], {
      ownNames: new Set([...own, 'plg_acme_foo_bar_mine']),
      isInstalled: (id) => id === '@acme/foo-bar',
    });
    assert.deepEqual(
      a.contested.map((r) => [r.name, r.reason, r.claimed_by]),
      [
        ['plg_acme_foo_bar_mine', 'installed_prefix', ['@acme/foo-bar']],
        ['plg_acme_foo_bar_stray', 'installed_prefix', ['@acme/foo-bar']],
      ],
    );
  });

  it('S4: foo vs foo-bar — an installed plugin with a JS migration makes every outside name contested', () => {
    const withJs: EvidenceIndex = new Map([
      ...index,
      ['@acme/foo-bar', evidence('plg_acme_foo_bar_migrations', [], { warnings: [{ code: 'migration_not_sql', file: '0002.js' }] })],
    ]);
    const a = attribute([table('notion_pages'), table('plg_acme_foo_items')], {
      evidence: withJs,
      isInstalled: (id) => id === '@acme/foo-bar',
    });
    assert.deepEqual(a.contested.map((r) => [r.name, r.reason]), [['notion_pages', 'unreadable_migrations']]);
    assert.deepEqual(a.relations.map((r) => r.name), ['plg_acme_foo_items'], 'own-prefix names stay attributed');
  });

  it('prefix collision: plg_acme_foo_ also matches plg_acme_foo_bar_x, which another plugin creates', () => {
    const a = attribute([table('plg_acme_foo_bar_x'), table('plg_acme_foo_bar_stray'), table('plg_acme_foo_lost')]);
    assert.deepEqual(a.relations, []);
    assert.deepEqual(
      a.unattributed.map((r) => [r.name, r.also_prefix_of]),
      [['plg_acme_foo_bar_stray', ['@acme/foo-bar']], ['plg_acme_foo_lost', []]],
      "the other plugin's created table is not listed at all; a stray one carries the other prefix",
    );
  });

  it("own evidence under the longer prefix of another known, uninstalled id is not attributed: include only", () => {
    const a = attribute([table('plg_acme_foo_bar_mine')], { ownNames: new Set([...own, 'plg_acme_foo_bar_mine']) });
    assert.deepEqual(a.relations, []);
    assert.deepEqual(a.unattributed.map((r) => [r.name, r.also_prefix_of]), [['plg_acme_foo_bar_mine', ['@acme/foo-bar']]]);
  });

  it('#2682: own migration evidence under a SHORTER prefix of another known id stays attributed', () => {
    // @acme/foo-bar's plg_acme_foo_bar_mine also starts with @acme/foo's shorter prefix: ADR 0426 D1.
    const a = attribute([table('plg_acme_foo_bar_mine')], {
      pluginId: '@acme/foo-bar',
      ledger: 'plg_acme_foo_bar_migrations',
      ownNames: new Set(['plg_acme_foo_bar_migrations', 'plg_acme_foo_bar_mine']),
    });
    assert.deepEqual(a.relations.map((r) => [r.name, r.evidence]), [['plg_acme_foo_bar_mine', 'migration']]);
    assert.deepEqual([a.unattributed, a.contested], [[], []]);
    // An installed shorter-prefix plugin still contests it (ADR 0425 D1, installed_prefix).
    const b = attribute([table('plg_acme_foo_bar_mine')], {
      pluginId: '@acme/foo-bar',
      ledger: 'plg_acme_foo_bar_migrations',
      ownNames: new Set(['plg_acme_foo_bar_migrations', 'plg_acme_foo_bar_mine']),
      isInstalled: (id) => id === '@acme/foo',
    });
    assert.deepEqual(b.contested.map((r) => [r.name, r.reason, r.claimed_by]), [['plg_acme_foo_bar_mine', 'installed_prefix', ['@acme/foo']]]);
  });

  it('#2682: own migration evidence under the same folded prefix of another known id is include only', () => {
    const a = attribute([table('plg_acme_foo_items')], { knownIds: [...known, 'acme-foo'] });
    assert.deepEqual(a.relations, []);
    assert.deepEqual(a.unattributed.map((r) => [r.name, r.also_prefix_of]), [['plg_acme_foo_items', ['acme-foo']]]);
  });

  it('a plugin without a package: everything under its prefix is unattributed', () => {
    const a = attributeRelations({
      pluginId: '@acme/foo-old',
      ownNames: new Set(),
      ledger: null,
      evidence: index,
      knownIds: known,
      isInstalled: () => false,
      relations: [table('plg_acme_foo_old_t')],
    });
    assert.deepEqual(a.unattributed.map((r) => r.name), ['plg_acme_foo_old_t']);
    assert.equal(pluginTablePrefix('@acme/foo-old'), 'plg_acme_foo_old_');
  });

  it("accepts only includable names, and none under an installed plugin's prefix", () => {
    const a = attribute([table('plg_acme_foo_bar_stray'), table('plg_acme_foo_lost'), table('notion_pages')]);
    const includable = [...a.unattributed, ...a.named_outside_prefix];
    assert.equal(checkIncludes(['plg_acme_foo_lost', 'notion_pages'], includable, () => false), null);
    assert.deepEqual(checkIncludes(['agents'], includable, () => false), { code: 'not_includable', name: 'agents' });
    assert.deepEqual(checkIncludes(['plg_acme_foo_bar_stray'], includable, (id) => id === '@acme/foo-bar'), {
      code: 'other_plugin_installed',
      name: 'plg_acme_foo_bar_stray',
      plugin: '@acme/foo-bar',
    });
  });
});

describe('ADR 0426 K5: a stored person-data declaration is evidence (e)', () => {
  const index: EvidenceIndex = new Map([
    ['@acme/notes', evidence(null)],
    ['@acme/notes-x', evidence('plg_acme_notes_x_migrations', ['plg_acme_notes_x_made'])],
    ['@acme/other', evidence(null, ['made_by_other'])],
  ]);
  const known = ['@acme/notes', '@acme/notes-x', '@acme/other', '@acme/rival'];
  const declarations = new Map<string, ReadonlySet<string>>([
    // A runtime-created table under the prefix, one outside every prefix,
    // one another plugin's migration creates, one another plugin declares
    // too, one under the longer prefix of @acme/notes-x, and a kernel table.
    ['@acme/notes', new Set(['plg_acme_notes_pages', 'notion_pages', 'made_by_other', 'both_declare', 'plg_acme_notes_x_rows', 'agents'])],
    ['@acme/rival', new Set(['both_declare', 'plg_acme_notes_theirs'])],
  ]);
  const attribute = (relations: CountedRelation[], overrides: Partial<AttributionInput> = {}) =>
    attributeRelations({
      pluginId: '@acme/notes',
      ownNames: new Set(),
      ledger: null,
      evidence: index,
      declarations,
      knownIds: known,
      isInstalled: () => false,
      relations,
      ...overrides,
    });

  it('a declared table under the own prefix is attributed, with evidence "declaration"', () => {
    const a = attribute([table('plg_acme_notes_pages')]);
    assert.deepEqual(a.relations.map((r) => [r.name, r.evidence]), [['plg_acme_notes_pages', 'declaration']]);
  });

  it('a migration-created table that is also declared keeps "migration" as its evidence', () => {
    const a = attribute([table('plg_acme_notes_pages')], { ownNames: new Set(['plg_acme_notes_pages']) });
    assert.deepEqual(a.relations.map((r) => [r.name, r.evidence]), [['plg_acme_notes_pages', 'migration']]);
  });

  it('a declared table outside every prefix is named_outside_prefix, never attributed', () => {
    const a = attribute([table('notion_pages')]);
    assert.deepEqual(a.relations, []);
    assert.deepEqual(a.named_outside_prefix.map((r) => r.name), ['notion_pages']);
  });

  it("a declared table another plugin's migration creates or another plugin declares is contested", () => {
    const a = attribute([table('made_by_other'), table('both_declare')]);
    assert.deepEqual(
      a.contested.map((r) => [r.name, r.reason, r.claimed_by]),
      [
        ['both_declare', 'claimed', ['@acme/rival']],
        ['made_by_other', 'claimed', ['@acme/other']],
      ],
    );
  });

  it('a declaration alone under the longer prefix of another known id is contested (foreign_prefix)', () => {
    const a = attribute([table('plg_acme_notes_x_rows')]);
    assert.deepEqual(
      a.contested.map((r) => [r.name, r.reason, r.claimed_by]),
      [['plg_acme_notes_x_rows', 'foreign_prefix', ['@acme/notes-x']]],
    );
  });

  it("a declared table under an installed plugin's prefix is contested", () => {
    const a = attribute([table('plg_acme_notes_x_rows')], { isInstalled: (id) => id === '@acme/notes-x' });
    assert.deepEqual(a.contested.map((r) => [r.name, r.reason]), [['plg_acme_notes_x_rows', 'installed_prefix']]);
  });

  it("another plugin's declaration of a name under this prefix keeps it out of this inventory", () => {
    const a = attribute([table('plg_acme_notes_theirs')]);
    assert.deepEqual([a.relations, a.unattributed, a.named_outside_prefix, a.contested], [[], [], [], []]);
  });

  it('a declared kernel relation is never attributed and is named in a warning', () => {
    const a = attribute([table('agents')]);
    assert.deepEqual([a.relations, a.named_outside_prefix, a.contested], [[], [], []]);
    assert.deepEqual(a.warnings, [{ code: 'kernel_relation_named', name: 'agents' }]);
  });

  it('reads evidence (e) from stored rows: shared-schema tables only, person: none and withdrawn included', () => {
    const ix = declarationEvidence({
      tables: [
        { pluginId: '@acme/notes', table: 'notion_pages', schemaName: null, person: 'none', pluginVersion: '1', position: 0, ledger: null, withdrawn: true },
        { pluginId: '@acme/arch', table: 'process', schemaName: 'plg_acme_arch', person: 'none', pluginVersion: '1', position: 0, ledger: null, withdrawn: false },
      ],
      paths: [{ pluginId: '@acme/notes', template: 'notes/{email}', form: 'email', withdrawn: false }],
    });
    assert.deepEqual([...(ix.get('@acme/notes') ?? [])], ['notion_pages'], 'a withdrawn row still counts while the table exists');
    assert.equal(ix.has('@acme/arch'), false, "a table in the plugin's own schema goes with the schema");
  });

  it('own evidence (e) counts only rows with a SQL ledger; every row still claims against others', () => {
    const row = (pluginId: string, table: string, ledger: string | null) =>
      ({ pluginId, table, schemaName: null, person: 'none' as const, pluginVersion: '1', position: 0, ledger, withdrawn: false });
    const stored = {
      tables: [row('@acme/notes', 'notion_pages', null), row('@acme/notes', 'plg_acme_notes_pages', 'plg_acme_notes_migrations')],
      paths: [],
    };
    assert.deepEqual([...(declarationEvidence(stored).get('@acme/notes') ?? [])].sort(), ['notion_pages', 'plg_acme_notes_pages']);
    assert.deepEqual([...(declarationEvidence(stored, { ownOnly: true }).get('@acme/notes') ?? [])], ['plg_acme_notes_pages']);
    // A row without a ledger gives the plugin nothing outside its prefix ...
    const own = attribute([table('notion_pages')], { ownDeclared: new Set(['plg_acme_notes_pages']) });
    assert.deepEqual([own.relations, own.named_outside_prefix, own.contested], [[], [], []]);
    // ... but still claims the table when another plugin is purged.
    const rival = attribute([table('notion_pages')], {
      pluginId: '@acme/rival',
      ownNames: new Set(['notion_pages']),
      ownDeclared: new Set(),
    });
    assert.deepEqual(rival.contested.map((r) => [r.name, r.reason, r.claimed_by]), [['notion_pages', 'claimed', ['@acme/notes']]]);
  });

  it('M1: a SHORTER prefix of another known id never contests a declared name (longest prefix owns it)', () => {
    // @acme/notes-x declares plg_acme_notes_x_votes; @acme/notes is known, its prefix is shorter.
    const a = attribute([table('plg_acme_notes_x_votes')], {
      pluginId: '@acme/notes-x',
      ledger: 'plg_acme_notes_x_migrations',
      declarations: new Map([['@acme/notes-x', new Set(['plg_acme_notes_x_votes'])]]),
    });
    assert.deepEqual(a.contested, []);
    assert.deepEqual(a.relations.map((r) => [r.name, r.evidence]), [['plg_acme_notes_x_votes', 'declaration']]);
    // The other direction stays contested: @acme/notes declaring under the longer prefix of @acme/notes-x.
    const b = attribute([table('plg_acme_notes_x_votes')], {
      declarations: new Map([['@acme/notes', new Set(['plg_acme_notes_x_votes'])]]),
    });
    assert.deepEqual(b.contested.map((r) => [r.name, r.reason, r.claimed_by]), [['plg_acme_notes_x_votes', 'foreign_prefix', ['@acme/notes-x']]]);
  });

  it('M1: the same folded prefix of another known id leaves a declared name to neither', () => {
    const a = attribute([table('plg_acme_notes_rows')], {
      declarations: new Map([['@acme/notes', new Set(['plg_acme_notes_rows'])]]),
      knownIds: ['@acme/notes', 'acme-notes'],
    });
    assert.deepEqual(a.contested.map((r) => [r.name, r.reason, r.claimed_by]), [['plg_acme_notes_rows', 'foreign_prefix', ['acme-notes']]]);
  });

  it('L1: includable entries say what names them: a migration file or only the declaration', () => {
    const a = attribute([table('notion_pages'), table('teams_question_cards'), table('plg_acme_notes_stray')], {
      ownNames: new Set(['teams_question_cards']),
    });
    assert.deepEqual(
      a.named_outside_prefix.map((r) => [r.name, r.evidence]),
      [
        ['notion_pages', 'declaration'],
        ['teams_question_cards', 'migration'],
      ],
    );
    assert.deepEqual(a.unattributed.map((r) => [r.name, r.evidence]), [['plg_acme_notes_stray', null]]);
    // The digest binds it: an include confirmed for a migration table does not carry over.
    const byMigration = inventory({ named_outside_prefix: [{ ...table('notion_pages'), also_prefix_of: [], evidence: 'migration' }] });
    const byDeclaration = inventory({ named_outside_prefix: [{ ...table('notion_pages'), also_prefix_of: [], evidence: 'declaration' }] });
    assert.notEqual(inventoryDigest(byMigration), inventoryDigest(byDeclaration));
  });

  it('L2: stored declarations alone are a leftover, and the listing counts them', () => {
    const declarationsOnly = inventory({ relations: [], unattributed: [], person_data_declarations: 2 });
    assert.equal(hasLeftoverData(declarationsOnly), true);
    assert.equal(hasLeftoverData({ ...declarationsOnly, person_data_declarations: 0 }), false);
    assert.equal(summaryOf(declarationsOnly).person_data_declarations, 2);
  });

  it('a plg_ name a known plugin declares is no unknown namespace', () => {
    const rows = [
      { kind: 'relation' as const, name: 'plg_gone_declared' },
      { kind: 'relation' as const, name: 'plg_gone_stray' },
    ];
    const left = unknownNamespaces(rows, {
      knownIds: [],
      evidence: new Map(),
      declarations: new Map([['@gone/x', new Set(['plg_gone_declared'])]]),
    });
    assert.deepEqual(left.map((r) => r.name), ['plg_gone_stray']);
  });

  it('the person-data declaration count is part of the canonical inventory', () => {
    assert.notEqual(inventoryDigest(inventory()), inventoryDigest(inventory({ person_data_declarations: 2 })));
  });
});


describe('#2574 statements: every identifier quoted, kernel tables never dropped', () => {
  it('drops views before tables and quotes each name', () => {
    const inv = inventory({
      relations: [
        { ...table('plg_x_a'), evidence: 'migration' },
        { name: 'plg_x_v', kind: 'view', rows: null, estimated: false, evidence: 'migration' },
        { name: 'plg_x_we"ird', kind: 'table', rows: 0, estimated: false, evidence: 'migration' },
      ],
      named_outside_prefix: [{ ...table('teams_question_cards'), also_prefix_of: [], evidence: 'migration' }],
      include: ['plg_x_stray', 'teams_question_cards'],
    });
    assert.deepEqual(dropStatements(purgeTargets(inv)), [
      'DROP VIEW "public"."plg_x_v"',
      'DROP TABLE "public"."plg_x_a", "public"."plg_x_stray", "public"."plg_x_we""ird", "public"."teams_question_cards"',
    ]);
  });

  it('an unattributed or outside relation that is not included is not dropped', () => {
    const inv = inventory({ named_outside_prefix: [{ ...table('teams_question_cards'), also_prefix_of: [], evidence: 'migration' }] });
    assert.deepEqual(purgeTargets(inv).map((r) => r.name), ['plg_x_a']);
  });

  it('S5: owned kernel tables are emptied with ONE TRUNCATE, without CASCADE', () => {
    const inv = inventory({
      kernel_tables: [
        { name: 'dev_job_gates', rows: 1, estimated: false },
        { name: 'dev_job_artifacts', rows: 1, estimated: false },
      ],
    });
    assert.equal(truncateStatement(inv), 'TRUNCATE "public"."dev_job_artifacts", "public"."dev_job_gates"');
    assert.equal(truncateStatement(inventory()), null);
  });

  it('drops the blueprint schema as its owner, then each role after DROP OWNED BY', () => {
    const inv = inventory({
      blueprint: {
        schema: 'plg_x',
        schema_exists: true,
        relations: [],
        roles: ['idaria_plg_x_mig', 'idaria_plg_x_rt'],
        shared_with: [],
        agents_stay_disabled: true,
      },
    });
    assert.deepEqual(blueprintDropStatements(inv), [
      'GRANT "idaria_plg_x_mig" TO CURRENT_USER WITH SET TRUE, INHERIT FALSE',
      'SET LOCAL ROLE "idaria_plg_x_mig"',
      'DROP SCHEMA "plg_x" CASCADE',
      'RESET ROLE',
      'GRANT "idaria_plg_x_mig" TO CURRENT_USER WITH SET TRUE, INHERIT FALSE',
      'SET LOCAL ROLE "idaria_plg_x_mig"',
      'DROP OWNED BY "idaria_plg_x_mig"',
      'RESET ROLE',
      'DROP ROLE "idaria_plg_x_mig"',
      'GRANT "idaria_plg_x_rt" TO CURRENT_USER WITH SET TRUE, INHERIT FALSE',
      'SET LOCAL ROLE "idaria_plg_x_rt"',
      'DROP OWNED BY "idaria_plg_x_rt"',
      'RESET ROLE',
      'DROP ROLE "idaria_plg_x_rt"',
    ]);
  });

  it('keeps a blueprint schema another known id folds to as well', () => {
    const inv = inventory({
      blueprint: { schema: 'plg_x', schema_exists: true, relations: [], roles: [], shared_with: ['x-'], agents_stay_disabled: true },
    });
    assert.deepEqual(blueprintDropStatements(inv), []);
  });
});

describe('#2574 canonical inventory, preview token, leftover predicates', () => {
  it('binds names, exact counts and the selection; an estimate binds only as ≈', () => {
    const base = inventoryDigest(inventory());
    assert.equal(base.length, 43);
    assert.notEqual(inventoryDigest(inventory({ include: ['plg_x_stray'] })), base);
    assert.notEqual(inventoryDigest(inventory({ relations: [{ ...table('plg_x_a', 4), evidence: 'migration' }] })), base);
    const estimated = (rows: number): PluginDataInventory =>
      inventory({ relations: [{ ...table('plg_x_a', rows, true), evidence: 'migration' }] });
    assert.equal(inventoryDigest(estimated(10)), inventoryDigest(estimated(9_000)));
    assert.match(canonicalInventory(estimated(10)), /"~"/);
  });

  it('tells a valid, a forged, a foreign, a reselected and an expired token apart', () => {
    let now = 1_000_000;
    const tokens = createPluginDataPreviewTokens(Buffer.alloc(32, 7), () => now);
    const digest = inventoryDigest(inventory());
    const { token, expiresAt } = tokens.issue('x', digest, ['plg_x_stray']);
    assert.equal(expiresAt, now + PLUGIN_DATA_PREVIEW_TTL_MS);
    assert.deepEqual(tokens.verify(token, 'x', ['plg_x_stray']), { ok: true, digest });
    assert.deepEqual(tokens.verify(token, 'x', []), { ok: false, reason: 'bad_signature' }, 'another selection');
    assert.deepEqual(tokens.verify(token, 'y', ['plg_x_stray']), { ok: false, reason: 'bad_signature' });
    const [format, exp, , mac] = token.split('.');
    const otherDigest = inventoryDigest(inventory({ include: ['plg_x_stray'] }));
    assert.deepEqual(tokens.verify(`${format}.${exp}.${otherDigest}.${mac}`, 'x', ['plg_x_stray']), {
      ok: false,
      reason: 'bad_signature',
    });
    assert.deepEqual(tokens.verify('nonsense', 'x', []), { ok: false, reason: 'malformed' });
    assert.deepEqual(tokens.verify(42, 'x', []), { ok: false, reason: 'malformed' });
    const otherKey = createPluginDataPreviewTokens(Buffer.alloc(32, 8), () => now);
    assert.deepEqual(otherKey.verify(token, 'x', ['plg_x_stray']), { ok: false, reason: 'bad_signature' });
    now += PLUGIN_DATA_PREVIEW_TTL_MS;
    assert.deepEqual(tokens.verify(token, 'x', ['plg_x_stray']), { ok: false, reason: 'expired' });
  });

  it('the SQL part counts leftover tables, schema, roles and kernel rows, not memory', () => {
    const empty = inventory({ relations: [], unattributed: [] });
    assert.equal(hasSqlData(empty), false);
    assert.equal(hasSqlData({ ...empty, memory: [{ path: '/memories/agents/x', kind: 'plugin_wide' }] }), false);
    assert.equal(hasSqlData(inventory({ relations: [] })), true, 'an unattributed leftover is reason to ask');
    assert.equal(hasSqlData({ ...empty, kernel_tables: [{ name: 'teams_attachments', rows: 0, estimated: false }] }), false);
    assert.equal(hasSqlData({ ...empty, kernel_tables: [{ name: 'teams_attachments', rows: 2, estimated: false }] }), true);
  });

  it("S14: a leftover under an installed plugin's prefix does not count for D4", () => {
    const inv = inventory({ relations: [], unattributed: [{ ...table('plg_x_y_t'), also_prefix_of: ['x-y'], evidence: null }] });
    assert.equal(existingSqlData(inv, (id) => id === 'x-y').any, false);
    assert.equal(existingSqlData(inv, () => false).any, true);
  });

  it('S1: the listing ignores a package whose only link to data is outside its prefix', () => {
    const outsideOnly = inventory({
      relations: [],
      unattributed: [],
      named_outside_prefix: [{ ...table('notion_pages'), also_prefix_of: [], evidence: 'declaration' }],
    });
    assert.equal(hasLeftoverData(outsideOnly), false);
    assert.equal(hasLeftoverData({ ...outsideOnly, ledger_present: true }), true);
    assert.equal(hasLeftoverData({ ...outsideOnly, memory: [{ path: '/memories/agents/x', kind: 'plugin_wide' }] }), true);
  });
});
