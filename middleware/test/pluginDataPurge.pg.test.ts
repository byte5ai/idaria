/**
 * #2574 (ADR 0425) — the plugin data purge against a real Postgres.
 *
 * The kernel side connects as a role that is NOT a superuser: it owns its
 * database and may create roles, which is what a hosted Postgres gives an
 * instance. The archetype schema and roles are created by the real
 * `createArchetypeDatabase`, so the purge has to drop what the kernel
 * actually creates, with the rights the kernel actually has.
 *
 * Asserted: exactly what is dropped (evidence-attributed relations, the one
 * included unattributed table, the archetype schema and roles) and what is
 * kept (another plugin's table under the colliding prefix, an unattributed
 * table nobody included, a kernel table); nothing dropped when the audit
 * insert fails or the inventory changed; the migration runner waits on the
 * same namespace lock.
 */

import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';

import type { MemoryEntry, MemoryStore } from '@idaria/plugin-api';
import { Pool } from 'pg';

import { probePgTest } from './_helpers/pgTestDb.js';

import { archetypeDatabaseNames, createArchetypeDatabase } from '../src/platform/archetypeDatabase.js';
import { checkIncludes } from '../src/platform/pluginDataAttribution.js';
import { inventoryDigest } from '../src/platform/pluginDataInventory.js';
import { PluginDataPurgeError } from '../src/platform/pluginDataPurge.js';
import { createPluginDataService } from '../src/platform/pluginDataService.js';
import { PLUGIN_NAMESPACE_LOCK_NS, pluginNamespaceLockKey, runPluginMigrations } from '../src/platform/pluginMigrations.js';
import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import type { PluginCatalog, PluginCatalogEntry } from '../src/plugins/manifestLoader.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'pluginDataPurge',
  vars: ['PLUGIN_SQL_PG_TEST_URL', 'GRAPH_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MIDDLEWARE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RUN = randomBytes(4).toString('hex');
const PLUGIN = `@k5t${RUN}/x`;
const SIBLING = `@k5t${RUN}/x-y`;
const NAMES = archetypeDatabaseNames(PLUGIN);
const P = NAMES.tablePrefix; // plg_k5t<run>_x_
const LEDGER = `${P}migrations`;
const FREE_TABLE = `notion_like_${RUN}`;
const ACTOR = { email: 'op@example.com' };

function withUser(url: string, user: string, password: string, database: string): string {
  const u = new URL(url);
  u.username = user;
  u.password = password;
  u.pathname = `/${database}`;
  return u.toString();
}

function memoryStore(dirs: Set<string>): MemoryStore {
  return {
    directoryExists: (p: string) => Promise.resolve(dirs.has(p)),
    fileExists: () => Promise.resolve(false),
    list: (): Promise<MemoryEntry[]> => Promise.resolve([]),
    delete: (p: string) => {
      dirs.delete(p);
      return Promise.resolve();
    },
  } as unknown as MemoryStore;
}

async function packageWith(root: string, files: Record<string, string>): Promise<void> {
  await mkdir(join(root, 'migrations'), { recursive: true });
  for (const [name, sql] of Object.entries(files)) await writeFile(join(root, 'migrations', name), sql);
}

describe('#2574 plugin data purge (Postgres)', { skip: !pgAvailable }, () => {
  const adminRole = `k5t_admin_${RUN}`;
  const database = `k5t_db_${RUN}`;
  const password = randomBytes(18).toString('base64url');
  let superuser: Pool;
  let admin: Pool;
  let adminUrl: string;
  let root: string;
  const memoryDirs = new Set<string>();
  const deletedObjects: string[] = [];
  const installed = new InMemoryInstalledRegistry();
  let catalog: PluginCatalog;

  const relationsIn = async (schema: string): Promise<string[]> =>
    (
      await admin.query<{ relname: string }>(
        `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND c.relkind IN ('r', 'v', 'S') ORDER BY 1`,
        [schema],
      )
    ).rows.map((r) => r.relname);

  const service = () =>
    createPluginDataService({
      pool: () => admin,
      catalog,
      installedRegistry: installed,
      memoryStore: () => memoryStore(memoryDirs),
      objectStore: () => ({
        delete: (key: string) => {
          deletedObjects.push(key);
          return Promise.resolve();
        },
      }),
      log: () => undefined,
    });

  before(async () => {
    superuser = new Pool({ connectionString: PG_URL, max: 2 });
    await superuser.query(`CREATE ROLE ${adminRole} LOGIN PASSWORD '${password}' CREATEROLE`);
    await superuser.query(`CREATE DATABASE ${database} OWNER ${adminRole}`);
    adminUrl = withUser(PG_URL as string, adminRole, password, database);
    admin = new Pool({ connectionString: adminUrl, max: 4 });
    await admin.query(await readFile(join(MIDDLEWARE, 'migrations', '0047_plugin_sql_grants.sql'), 'utf8'));
    await admin.query(await readFile(join(MIDDLEWARE, 'src', 'auth', 'migrations', '0002_admin_audit.sql'), 'utf8'));

    // The archetype database first, while `public` holds nothing to move.
    const archetype = createArchetypeDatabase({ adminPool: () => admin, connectionString: adminUrl, secret: randomBytes(32) });
    const handle = await archetype.ensure(PLUGIN);
    await handle.withMigrationPool((pool) => pool.query(`CREATE TABLE ${P}process (id int); INSERT INTO ${P}process VALUES (1), (2)`));
    await archetype.closeAll();

    root = await mkdtemp(join(tmpdir(), 'k5-plugin-data-'));
    await packageWith(join(root, 'x'), {
      '0001_init.sql': `CREATE TABLE IF NOT EXISTS ${P}items (id serial PRIMARY KEY);
        CREATE VIEW ${P}items_v AS SELECT id FROM ${P}items;
        CREATE SEQUENCE ${P}ticket;
        CREATE TABLE ${FREE_TABLE} (id int);`,
    });
    await packageWith(join(root, 'y'), { '0001.sql': `CREATE TABLE ${P}y_data (id int);` });
    const entry = (id: string, dir: string, ledger: string): PluginCatalogEntry =>
      ({
        plugin: { id, kind: 'archetype', name: id, permissions_summary: { sql: { ledger, migrations: 'migrations' } } },
        source_path: join(root, dir, 'manifest.yaml'),
      }) as unknown as PluginCatalogEntry;
    const entries = new Map([
      [PLUGIN, entry(PLUGIN, 'x', LEDGER)],
      [SIBLING, entry(SIBLING, 'y', `${P}y_migrations`)],
    ]);
    catalog = { get: (id: string) => entries.get(id), list: () => [...entries.values()] } as unknown as PluginCatalog;
    await installed.register({ id: SIBLING, installed_version: '1.0.0', installed_at: new Date().toISOString(), status: 'active', config: {} });

    await admin.query(`
      CREATE TABLE ${LEDGER} (filename text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());
      INSERT INTO ${LEDGER} (filename, checksum) VALUES ('0001_init.sql', 'x');
      CREATE TABLE ${P}items (id serial PRIMARY KEY);
      INSERT INTO ${P}items DEFAULT VALUES; INSERT INTO ${P}items DEFAULT VALUES;
      CREATE VIEW ${P}items_v AS SELECT id FROM ${P}items;
      CREATE SEQUENCE ${P}ticket;
      CREATE TABLE ${FREE_TABLE} (id int);
      CREATE TABLE ${P}stray (id int);
      CREATE TABLE ${P}forgotten (id int);
      CREATE TABLE ${P}y_data (id int);
      CREATE TABLE ${P}y_orphan (id int);
      CREATE TABLE teams_attachments (id bigserial PRIMARY KEY, storage_key text NOT NULL);
      INSERT INTO teams_attachments (storage_key) VALUES ('teams-attachments/a'), ('teams-attachments/b');
    `);
    memoryDirs.add(`/memories/agents/${PLUGIN}`);
  });

  after(async () => {
    if (admin) await admin.end();
    if (root) await rm(root, { recursive: true, force: true });
    await superuser.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    for (const role of [NAMES.runtimeRole, NAMES.migrationRole, adminRole]) {
      await superuser.query(`DROP ROLE IF EXISTS ${role}`).catch(() => undefined);
    }
    await superuser.end();
  });

  it('inventories by evidence: attributed, unattributed with collision flags, archetype, and keeps the sibling\'s table out', async () => {
    const inv = await service().inventory(PLUGIN, []);
    assert.deepEqual(
      inv.relations.map((r) => [r.name, r.evidence]),
      [
        [`${P}items`, 'migration'],
        [`${P}items_v`, 'migration'],
        [LEDGER, 'ledger'],
        [`${P}ticket`, 'migration'],
        [FREE_TABLE, 'migration'],
      ].sort((a, b) => (a[0] ?? '').localeCompare(b[0] ?? '')),
    );
    assert.deepEqual(inv.relations.find((r) => r.name === `${P}items`)?.rows, 2);
    assert.deepEqual(
      inv.unattributed.map((r) => [r.name, r.also_prefix_of]),
      [[`${P}forgotten`, []], [`${P}stray`, []], [`${P}y_orphan`, [SIBLING]]],
    );
    assert.ok(!JSON.stringify(inv).includes(`${P}y_data`), "the sibling's migration-created table is not this plugin's");
    assert.equal(inv.archetype.schema_exists, true);
    assert.deepEqual([...inv.archetype.roles].sort(), [NAMES.migrationRole, NAMES.runtimeRole].sort());
    assert.equal(inv.archetype.agents_stay_disabled, true);
    const proc = inv.archetype.relations.find((r) => r.name === `${P}process`);
    assert.ok(proc, 'the archetype schema relations are listed');
    assert.equal(proc.estimated, true, "the kernel may not read the migration role's table: estimate");
    assert.deepEqual(inv.memory, [{ path: `/memories/agents/${PLUGIN}`, kind: 'plugin_wide' }]);
    assert.deepEqual(
      checkIncludes([`${P}y_orphan`], inv.unattributed, (id) => installed.has(id)),
      { code: 'other_plugin_installed', name: `${P}y_orphan`, plugin: SIBLING },
    );
  });

  it('drops nothing when the inventory changed after the preview', async () => {
    const svc = service();
    const digest = inventoryDigest(await svc.inventory(PLUGIN, []));
    await admin.query(`INSERT INTO ${P}items DEFAULT VALUES`);
    await assert.rejects(
      svc.purge({ pluginId: PLUGIN, include: [], digest, actor: ACTOR }),
      (err: unknown) => err instanceof PluginDataPurgeError && err.code === 'plugin_data.inventory_changed',
    );
    assert.ok((await relationsIn('public')).includes(`${P}items`));
  });

  it('drops nothing when the audit row cannot be written', async () => {
    const svc = service();
    const digest = inventoryDigest(await svc.inventory(PLUGIN, []));
    await admin.query(`ALTER TABLE admin_audit ADD CONSTRAINT k5_no_purge CHECK (action <> 'plugin.data_purge')`);
    try {
      await assert.rejects(
        svc.purge({ pluginId: PLUGIN, include: [], digest, actor: ACTOR }),
        (err: unknown) => err instanceof PluginDataPurgeError && err.code === 'plugin_data.audit_failed',
      );
    } finally {
      await admin.query('ALTER TABLE admin_audit DROP CONSTRAINT k5_no_purge');
    }
    assert.ok((await relationsIn('public')).includes(LEDGER));
    assert.deepEqual(await relationsIn(NAMES.schema), [`${P}process`]);
    assert.ok(memoryDirs.has(`/memories/agents/${PLUGIN}`));
  });

  it('the migration runner waits on the namespace lock the purge holds', async () => {
    const holder = await admin.connect();
    const dir = join(root, 'lock-migrations');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, '0001.sql'), 'SELECT 1;');
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2)::int)', [
        PLUGIN_NAMESPACE_LOCK_NS,
        pluginNamespaceLockKey(PLUGIN),
      ]);
      await assert.rejects(
        runPluginMigrations({ pool: admin, pluginId: PLUGIN, ledger: `${P}lockprobe`, dir }),
        /timed out after \d+ms waiting for the migration lock/,
      );
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
    assert.ok(!(await relationsIn('public')).includes(`${P}lockprobe`), 'the runner created nothing while locked out');
  });

  it('drops exactly the attributed relations, the included one, the archetype schema and roles; keeps the rest', async () => {
    const svc = service();
    const digest = inventoryDigest(await svc.inventory(PLUGIN, [`${P}stray`]));
    const result = await svc.purge({ pluginId: PLUGIN, include: [`${P}stray`], digest, actor: ACTOR });

    const left = await relationsIn('public');
    for (const dropped of [LEDGER, `${P}items`, `${P}items_id_seq`, `${P}items_v`, `${P}ticket`, FREE_TABLE, `${P}stray`]) {
      assert.ok(!left.includes(dropped), `${dropped} is dropped`);
    }
    for (const kept of [`${P}forgotten`, `${P}y_data`, `${P}y_orphan`, 'teams_attachments', 'admin_audit']) {
      assert.ok(left.includes(kept), `${kept} is kept`);
    }
    assert.deepEqual([...result.dropped], [LEDGER, `${P}items`, `${P}items_v`, `${P}stray`, `${P}ticket`, FREE_TABLE].sort());
    const schema = await admin.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [NAMES.schema]);
    assert.equal(schema.rowCount, 0, 'archetype schema dropped');
    const roles = await admin.query('SELECT rolname FROM pg_roles WHERE rolname = ANY($1::text[])', [
      [NAMES.migrationRole, NAMES.runtimeRole],
    ]);
    assert.equal(roles.rowCount, 0, 'archetype roles dropped');
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM teams_attachments')).rows[0]?.n, 2, 'another plugin\'s kernel table untouched');
    assert.equal(result.archetype_dropped, true);
    assert.deepEqual(result.memory, { deleted: [`/memories/agents/${PLUGIN}`], failed: [] });

    const audit = await admin.query<{ action: string; target: string; actor_email: string; after: { phase: string } }>(
      "SELECT action, target, actor_email, after FROM admin_audit WHERE action = 'plugin.data_purge' ORDER BY created_at",
    );
    assert.deepEqual(
      audit.rows.map((r) => [r.target, r.actor_email, r.after.phase]),
      [
        [`plugin:${PLUGIN}`, 'op@example.com', 'sql'],
        [`plugin:${PLUGIN}`, 'op@example.com', 'after_commit'],
      ],
    );
  });

  it('a plugin-owned kernel table loses its rows, not the table; its object files go after the commit', async () => {
    const svc = service();
    const id = '@idaria/channel-teams';
    const inv = await svc.inventory(id, []);
    assert.deepEqual(inv.kernel_tables, [{ name: 'teams_attachments', rows: 2, estimated: false, holds_object_files: true }]);
    const result = await svc.purge({ pluginId: id, include: [], digest: inventoryDigest(inv), actor: ACTOR });
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM teams_attachments')).rows[0]?.n, 0);
    assert.ok((await relationsIn('public')).includes('teams_attachments'));
    assert.deepEqual(deletedObjects.sort(), ['teams-attachments/a', 'teams-attachments/b']);
    assert.deepEqual(result.objects, { deleted: 2, failed: 0, not_deleted: 0 });
  });
});
