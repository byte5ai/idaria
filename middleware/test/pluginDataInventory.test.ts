import { strict as assert } from 'node:assert';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  attributeRelations,
  checkIncludes,
  pluginTablePrefix,
  type CountedRelation,
} from '../src/platform/pluginDataAttribution.js';
import {
  canonicalInventory,
  hasSqlData,
  inventoryDigest,
  type PluginDataInventory,
} from '../src/platform/pluginDataInventory.js';
import {
  createdRelationsOf,
  evidenceOf,
  type EvidenceIndex,
  type PluginEvidence,
} from '../src/platform/pluginDataMigrationScan.js';
import { createPluginDataPreviewTokens, PLUGIN_DATA_PREVIEW_TTL_MS } from '../src/platform/pluginDataPreviewToken.js';
import { archetypeDropStatements, dropStatements, purgeTargets } from '../src/platform/pluginDataPurge.js';
import type { PluginCatalogEntry } from '../src/plugins/manifestLoader.js';

/**
 * #2574 (ADR 0425, R1) — what belongs to a plugin id, decided by evidence:
 * the ledger its manifest names and what its migrations create. These cases
 * need no database: the rules are pure functions of evidence and names.
 */

const table = (name: string, rows: number | null = 1, estimated = false): CountedRelation => ({
  name,
  kind: 'table',
  rows,
  estimated,
});

function evidence(ledger: string | null, created: string[] = []): PluginEvidence {
  return { ledger, created: new Set(created), warnings: [] };
}

describe('#2574 migration evidence: createdRelationsOf', () => {
  it('reads tables, views and sequences, IF NOT EXISTS and a public qualifier', () => {
    const names = createdRelationsOf(`
      CREATE TABLE IF NOT EXISTS plg_x_items (id int);
      create unlogged table "plg_x_Quoted" (id int);
      CREATE OR REPLACE VIEW public.plg_x_view AS SELECT 1;
      CREATE MATERIALIZED VIEW IF NOT EXISTS notion_pages AS SELECT 1;
      CREATE SEQUENCE plg_x_seq;
      CREATE INDEX plg_x_items_idx ON plg_x_items (id);
    `);
    assert.deepEqual([...(names ?? [])].sort(), ['notion_pages', 'plg_x_Quoted', 'plg_x_items', 'plg_x_seq', 'plg_x_view'].sort());
  });

  it('ignores comments and a relation qualified with another schema', () => {
    const names = createdRelationsOf(`
      -- CREATE TABLE plg_x_commented (id int);
      /* CREATE TABLE plg_x_block (id int); */
      CREATE TABLE plg_x_own.plg_x_inner (id int);
      CREATE TABLE plg_x_real (id int);
    `);
    assert.deepEqual([...(names ?? [])], ['plg_x_real']);
  });

  it('attributes nothing from a file it cannot read with confidence', () => {
    assert.equal(createdRelationsOf("DO $$ BEGIN EXECUTE format('CREATE TABLE %I (id int)', 'x'); END $$;"), null);
    assert.equal(createdRelationsOf('/* never closed CREATE TABLE plg_x_a (id int);'), null);
    assert.equal(createdRelationsOf('CREATE TABLE "plg_x_open (id int);'), null);
  });

  it('reads a package: ledger, .sql files, and a warning for a JS migration', async () => {
    const root = await mkdtemp(join(tmpdir(), 'plugin-data-ev-'));
    try {
      await mkdir(join(root, 'migrations'));
      await writeFile(join(root, 'migrations', '0001_a.sql'), 'CREATE TABLE plg_x_a (id int);');
      await writeFile(join(root, 'migrations', '0002_b.mjs'), 'export default async () => {};');
      await writeFile(join(root, 'migrations', '0003_c.sql'), "EXECUTE 'CREATE TABLE ' || name;");
      const entry = {
        plugin: { id: 'x', permissions_summary: { sql: { ledger: 'plg_x_migrations', migrations: 'migrations' } } },
        source_path: join(root, 'manifest.yaml'),
      } as unknown as PluginCatalogEntry;
      const ev = await evidenceOf(entry);
      assert.equal(ev.ledger, 'plg_x_migrations');
      assert.deepEqual([...ev.created], ['plg_x_a']);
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
      plugin: { id: 'x', permissions_summary: { sql: { ledger: 'plg_x_migrations', migrations: '../../etc' } } },
      source_path: '/tmp/pkg/manifest.yaml',
    } as unknown as PluginCatalogEntry;
    const ev = await evidenceOf(entry);
    assert.deepEqual(ev.warnings, [{ code: 'migrations_unreadable' }]);
    assert.equal(ev.created.size, 0);
  });
});

describe('#2574 attribution', () => {
  const index: EvidenceIndex = new Map([
    ['@acme/foo', evidence('plg_acme_foo_migrations', ['plg_acme_foo_items', 'notion_pages', 'shared_t', 'agents'])],
    ['@acme/foo-bar', evidence('plg_acme_foo_bar_migrations', ['plg_acme_foo_bar_x'])],
    ['@acme/other', evidence(null, ['shared_t'])],
  ]);
  const known = ['@acme/foo', '@acme/foo-bar', '@acme/other', '@acme/foo-old'];

  it('attributes the ledger and migration-created relations, without a prefix', () => {
    const a = attributeRelations({
      pluginId: '@acme/foo',
      evidence: index,
      knownIds: known,
      relations: [table('plg_acme_foo_migrations'), table('plg_acme_foo_items'), table('notion_pages')],
    });
    assert.deepEqual(
      a.relations.map((r) => [r.name, r.evidence]),
      [['notion_pages', 'migration'], ['plg_acme_foo_items', 'migration'], ['plg_acme_foo_migrations', 'ledger']],
    );
  });

  it('keeps a name another catalog plugin also creates as contested', () => {
    const a = attributeRelations({ pluginId: '@acme/foo', evidence: index, knownIds: known, relations: [table('shared_t')] });
    assert.deepEqual(a.relations, []);
    assert.deepEqual(a.contested, [{ name: 'shared_t', kind: 'table', claimed_by: ['@acme/other'] }]);
  });

  it('never attributes a kernel relation and says so', () => {
    const a = attributeRelations({ pluginId: '@acme/foo', evidence: index, knownIds: known, relations: [table('agents')] });
    assert.deepEqual(a.relations, []);
    assert.deepEqual(a.unattributed, []);
    assert.deepEqual(a.warnings, [{ code: 'kernel_relation_named', name: 'agents' }]);
  });

  it('prefix collision: plg_acme_foo_ also matches plg_acme_foo_bar_x, which another plugin creates', () => {
    const a = attributeRelations({
      pluginId: '@acme/foo',
      evidence: index,
      knownIds: known,
      relations: [table('plg_acme_foo_bar_x'), table('plg_acme_foo_bar_stray'), table('plg_acme_foo_lost')],
    });
    assert.deepEqual(a.relations, [], 'nothing without evidence is attributed');
    assert.deepEqual(
      a.unattributed.map((r) => [r.name, r.also_prefix_of]),
      [['plg_acme_foo_bar_stray', ['@acme/foo-bar']], ['plg_acme_foo_lost', []]],
      "the other plugin's created table is not listed at all; a stray one carries the other prefix",
    );
  });

  it('a plugin without a package: everything under its prefix is unattributed', () => {
    const a = attributeRelations({
      pluginId: '@acme/foo-old',
      evidence: index,
      knownIds: known,
      relations: [table('plg_acme_foo_old_t')],
    });
    assert.deepEqual(a.unattributed.map((r) => r.name), ['plg_acme_foo_old_t']);
    assert.equal(pluginTablePrefix('@acme/foo-old'), 'plg_acme_foo_old_');
  });

  it('accepts only unattributed names, and none under an installed plugin\'s prefix', () => {
    const unattributed = attributeRelations({
      pluginId: '@acme/foo',
      evidence: index,
      knownIds: known,
      relations: [table('plg_acme_foo_bar_stray'), table('plg_acme_foo_lost')],
    }).unattributed;
    assert.equal(checkIncludes(['plg_acme_foo_lost'], unattributed, () => false), null);
    assert.deepEqual(checkIncludes(['agents'], unattributed, () => false), { code: 'not_unattributed', name: 'agents' });
    assert.deepEqual(checkIncludes(['plg_acme_foo_bar_stray'], unattributed, (id) => id === '@acme/foo-bar'), {
      code: 'other_plugin_installed',
      name: 'plg_acme_foo_bar_stray',
      plugin: '@acme/foo-bar',
    });
  });
});

function inventory(overrides: Partial<PluginDataInventory> = {}): PluginDataInventory {
  return {
    plugin_id: 'x',
    table_prefix: 'plg_x_',
    installed: false,
    package_missing: false,
    relations: [{ ...table('plg_x_a', 3), evidence: 'migration' }],
    unattributed: [{ ...table('plg_x_stray', 5), also_prefix_of: [] }],
    contested: [],
    archetype: {
      schema: 'plg_x',
      schema_exists: false,
      relations: [],
      roles: [],
      shared_with: [],
      agents_stay_disabled: false,
    },
    kernel_tables: [],
    memory: [],
    include: [],
    warnings: [],
    ...overrides,
  };
}

describe('#2574 statements: every identifier quoted, kernel tables never dropped', () => {
  it('drops views before tables and quotes each name', () => {
    const inv = inventory({
      relations: [
        { ...table('plg_x_a'), evidence: 'migration' },
        { name: 'plg_x_v', kind: 'view', rows: null, estimated: false, evidence: 'migration' },
        { name: 'plg_x_we"ird', kind: 'table', rows: 0, estimated: false, evidence: 'migration' },
      ],
      include: ['plg_x_stray'],
    });
    assert.deepEqual(dropStatements(purgeTargets(inv)), [
      'DROP VIEW "public"."plg_x_v"',
      'DROP TABLE "public"."plg_x_a", "public"."plg_x_stray", "public"."plg_x_we""ird"',
    ]);
  });

  it('an unattributed relation that is not included is not dropped', () => {
    assert.deepEqual(purgeTargets(inventory()).map((r) => r.name), ['plg_x_a']);
  });

  it('drops the archetype schema as its owner, then each role after DROP OWNED BY', () => {
    const inv = inventory({
      archetype: {
        schema: 'plg_x',
        schema_exists: true,
        relations: [],
        roles: ['idaria_plg_x_mig', 'idaria_plg_x_rt'],
        shared_with: [],
        agents_stay_disabled: true,
      },
    });
    assert.deepEqual(archetypeDropStatements(inv), [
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

  it('keeps an archetype schema another known id folds to as well', () => {
    const inv = inventory({
      archetype: {
        schema: 'plg_x',
        schema_exists: true,
        relations: [],
        roles: [],
        shared_with: ['x-'],
        agents_stay_disabled: true,
      },
    });
    assert.deepEqual(archetypeDropStatements(inv), []);
  });
});

describe('#2574 canonical inventory and preview token', () => {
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

  it('tells a valid, a forged, a foreign and an expired token apart', () => {
    let now = 1_000_000;
    const tokens = createPluginDataPreviewTokens(Buffer.alloc(32, 7), () => now);
    const digest = inventoryDigest(inventory());
    const { token, expiresAt } = tokens.issue('x', digest);
    assert.equal(expiresAt, now + PLUGIN_DATA_PREVIEW_TTL_MS);
    assert.deepEqual(tokens.verify(token, 'x'), { ok: true, digest });
    assert.deepEqual(tokens.verify(token, 'y'), { ok: false, reason: 'bad_signature' });
    const [format, exp, , mac] = token.split('.');
    const otherDigest = inventoryDigest(inventory({ include: ['plg_x_stray'] }));
    assert.deepEqual(tokens.verify(`${format}.${exp}.${otherDigest}.${mac}`, 'x'), { ok: false, reason: 'bad_signature' });
    assert.deepEqual(tokens.verify('nonsense', 'x'), { ok: false, reason: 'malformed' });
    assert.deepEqual(tokens.verify(42, 'x'), { ok: false, reason: 'malformed' });
    const otherKey = createPluginDataPreviewTokens(Buffer.alloc(32, 8), () => now);
    assert.deepEqual(otherKey.verify(token, 'x'), { ok: false, reason: 'bad_signature' });
    now += PLUGIN_DATA_PREVIEW_TTL_MS;
    assert.deepEqual(tokens.verify(token, 'x'), { ok: false, reason: 'expired' });
  });

  it('the SQL part counts leftover tables, schema, roles and kernel rows, not memory', () => {
    const empty = inventory({ relations: [], unattributed: [] });
    assert.equal(hasSqlData(empty), false);
    assert.equal(hasSqlData({ ...empty, memory: [{ path: '/memories/agents/x', kind: 'plugin_wide' }] }), false);
    assert.equal(hasSqlData(inventory({ relations: [] })), true, 'an unattributed leftover is reason to ask');
    assert.equal(hasSqlData({ ...empty, kernel_tables: [{ name: 'teams_attachments', rows: 0, estimated: false }] }), false);
    assert.equal(hasSqlData({ ...empty, kernel_tables: [{ name: 'teams_attachments', rows: 2, estimated: false }] }), true);
  });
});
