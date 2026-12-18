/**
 * #2574 (ADR 0425) — the plugin data purge against a real Postgres.
 *
 * The kernel side connects as a role that is NOT a superuser: it owns its
 * database and may create roles, which is what a hosted Postgres gives an
 * instance. The blueprint schema and roles are created by the real
 * `createBlueprintDatabase`, so the purge has to drop what the kernel
 * actually creates, with the rights the kernel actually has.
 *
 * Asserted: exactly what is dropped (evidence from APPLIED migration files,
 * the included unattributed table, the blueprint schema and roles) and what
 * is kept (another plugin's table under the colliding prefix, an unattributed
 * table nobody included, a table named outside the prefix, a kernel table);
 * nothing dropped when the audit insert fails, the inventory changed, an
 * object outside the blueprint schema depends on it, or the kernel lacks
 * CREATEROLE; the migration runner waits on the same namespace lock; the
 * real dev-platform DDL is emptied by one TRUNCATE.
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

import { endAndDisconnect, probePgTest } from './_helpers/pgTestDb.js';

import { blueprintDatabaseNames, createBlueprintDatabase } from '../src/platform/blueprintDatabase.js';
import { readKeptObjectKeyPrefixes, recordKeptObjectKeyPrefix } from '../src/platform/keptObjectKeyPrefixes.js';
import { createPersonDataDeclarationStore } from '../src/platform/personDataDeclarationStore.js';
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

const KERNEL = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RUN = randomBytes(4).toString('hex');
const PLUGIN = `@k5t${RUN}/x`;
const SIBLING = `@k5t${RUN}/x-y`;
const NAMES = blueprintDatabaseNames(PLUGIN);
const P = NAMES.tablePrefix; // plg_k5t<run>_x_
const LEDGER = `${P}migrations`;
const FREE_TABLE = `notion_like_${RUN}`;
const GONE = `plg_gone${RUN}_t`;
const ACTOR = { email: 'op@example.com' };
const DEV_PLATFORM = '@idaria/dev-platform';
// ADR 0426 K5 — a removed plugin with no package and no ledger, known only by
// its stored person-data declaration (a runtime-created table, like notion's).
const NOTES = `@k5n${RUN}/notes`;
const NOTES_PAGES = `plg_k5n${RUN}_notes_pages`;
const NOTES_OUTSIDE = `notes_outside_${RUN}`;
// The declaring plugin had database access (a SQL ledger): only then are its
// rows its own evidence (e) (ADR 0426 D1/D2).
const NOTES_LEDGER = `plg_k5n${RUN}_notes_migrations`;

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
  let superuserInDb: Pool;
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

  const schemaExists = async (): Promise<boolean> =>
    ((await admin.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [NAMES.schema])).rowCount ?? 0) > 0;

  const service = () =>
    createPluginDataService({
      pool: () => admin,
      catalog,
      installedRegistry: installed,
      personDataDeclarations: createPersonDataDeclarationStore(admin),
      memoryStore: () => memoryStore(memoryDirs),
      objectStore: () => ({
        delete: (key: string) => {
          deletedObjects.push(key);
          return Promise.resolve();
        },
      }),
      objectKeyPrefix: 'teams-attachments',
      log: () => undefined,
    });

  const isRefused = (code: string) => (err: unknown) => err instanceof PluginDataPurgeError && err.code === code;

  before(async () => {
    superuser = new Pool({ connectionString: PG_URL, max: 2 });
    await superuser.query(`CREATE ROLE ${adminRole} LOGIN PASSWORD '${password}' CREATEROLE`);
    await superuser.query(`CREATE DATABASE ${database} OWNER ${adminRole}`);
    adminUrl = withUser(PG_URL as string, adminRole, password, database);
    admin = new Pool({ connectionString: adminUrl, max: 4 });
    const su = new URL(PG_URL as string);
    su.pathname = `/${database}`;
    superuserInDb = new Pool({ connectionString: su.toString(), max: 1 });
    await admin.query(await readFile(join(KERNEL, 'migrations', '0047_plugin_sql_grants.sql'), 'utf8'));
    await admin.query(await readFile(join(KERNEL, 'src', 'auth', 'migrations', '0002_admin_audit.sql'), 'utf8'));
    await admin.query(await readFile(join(KERNEL, 'migrations', '0149_plugin_person_data_declarations.sql'), 'utf8'));
    await admin.query(await readFile(join(KERNEL, 'migrations', '0150_plugin_kept_object_key_prefixes.sql'), 'utf8'));
    // S5 — the real dev-platform DDL, as the kernel's core series creates it.
    for (const file of ['0022_dev_platform.sql', '0023_dev_platform_pipeline.sql', '0024_dev_platform_w3.sql', '0027_dev_platform_triggers.sql']) {
      await admin.query(await readFile(join(KERNEL, 'migrations', file), 'utf8'));
    }

    // The blueprint database first, while `public` holds nothing to move.
    const blueprint = createBlueprintDatabase({ adminPool: () => admin, connectionString: adminUrl, secret: randomBytes(32) });
    const handle = await blueprint.ensure(PLUGIN);
    await handle.withMigrationPool((pool) =>
      // `text` and `jsonb` columns give the table a TOAST table and index in
      // pg_toast, owned by the migration role: the purge has to drop those too.
      pool.query(`CREATE TABLE ${P}process (id int PRIMARY KEY, note text, state jsonb);
                  INSERT INTO ${P}process (id) VALUES (1), (2);
                  CREATE VIEW ${P}process_v AS SELECT id FROM ${P}process;`),
    );
    await blueprint.closeAll();

    root = await mkdtemp(join(tmpdir(), 'k5-plugin-data-'));
    await packageWith(join(root, 'x'), {
      '0001_init.sql': `CREATE TABLE IF NOT EXISTS ${P}items (id serial PRIMARY KEY);
        CREATE VIEW ${P}items_v AS SELECT id FROM ${P}items;
        CREATE SEQUENCE ${P}ticket;
        CREATE TABLE ${FREE_TABLE} (id int);`,
      // Shipped, but the ledger does not record it as applied: no evidence (S1).
      '0002_later.sql': `CREATE TABLE ${P}later (id int);`,
    });
    await packageWith(join(root, 'y'), { '0001.sql': `CREATE TABLE ${P}y_data (id int);` });
    const entry = (id: string, dir: string, ledger: string): PluginCatalogEntry =>
      ({
        plugin: { id, kind: 'tool', name: id, permissions_summary: { sql: { ledger, migrations: 'migrations' } } },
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
      CREATE TABLE ${P}later (id int);
      CREATE TABLE ${P}stray (id int);
      CREATE TABLE ${P}y_data (id int);
      CREATE TABLE ${P}y_orphan (id int);
      CREATE TABLE ${GONE} (id int);
      CREATE TABLE teams_attachments (id bigserial PRIMARY KEY, storage_key text NOT NULL);
      INSERT INTO teams_attachments (storage_key) VALUES ('teams-attachments/a'), ('teams-attachments/b'), ('other/c');
    `);
    memoryDirs.add(`/memories/agents/${PLUGIN}`);
  });

  after(async () => {
    // Wait for the sessions to close: a forced drop of a session that is
    // still closing re-emits 57P01 on a pool without an error listener.
    if (admin) await endAndDisconnect(admin);
    if (superuserInDb) await endAndDisconnect(superuserInDb);
    if (root) await rm(root, { recursive: true, force: true });
    await superuser.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    for (const role of [NAMES.runtimeRole, NAMES.migrationRole, adminRole]) {
      await superuser.query(`DROP ROLE IF EXISTS ${role}`).catch(() => undefined);
    }
    await superuser.end();
  });

  it('inventories by evidence from applied files; groups outside-prefix, unattributed and contested names', async () => {
    const inv = await service().inventory(PLUGIN, []);
    assert.deepEqual(
      inv.relations.map((r) => [r.name, r.evidence]),
      [[`${P}items`, 'migration'], [`${P}items_v`, 'migration'], [LEDGER, 'ledger'], [`${P}ticket`, 'migration']],
    );
    assert.equal(inv.relations.find((r) => r.name === `${P}items`)?.rows, 2);
    assert.deepEqual(inv.named_outside_prefix.map((r) => r.name), [FREE_TABLE]);
    assert.deepEqual(inv.unattributed.map((r) => r.name), [`${P}later`, `${P}stray`], '0002 is not applied: no evidence');
    assert.deepEqual(
      inv.contested.map((r) => [r.name, r.reason]),
      [[`${P}y_orphan`, 'installed_prefix']],
      "a name under the installed sibling's prefix is contested; its created table is not listed",
    );
    assert.ok(!JSON.stringify(inv).includes(`${P}y_data`));
    assert.equal(inv.ledger_present, true);
    assert.equal(inv.blueprint.schema_exists, true);
    assert.deepEqual([...inv.blueprint.roles].sort(), [NAMES.migrationRole, NAMES.runtimeRole].sort());
    assert.equal(inv.blueprint.agents_stay_disabled, true);
    const proc = inv.blueprint.relations.find((r) => r.name === `${P}process`);
    assert.equal(proc?.estimated, true, "the kernel may not read the migration role's table: estimate");
  });

  it('an unpopulated materialized view does not break the inventory: its rows are estimated', async () => {
    await admin.query(`CREATE MATERIALIZED VIEW ${P}stats AS SELECT 1 AS n WITH NO DATA`);
    try {
      const inv = await service().inventory(PLUGIN, []);
      const stats = inv.unattributed.find((r) => r.name === `${P}stats`);
      assert.ok(stats, 'listed (no evidence: unattributed)');
      assert.equal(stats.estimated, true, 'count(*) fails on an unpopulated view: estimate instead of read_failed');
    } finally {
      await admin.query(`DROP MATERIALIZED VIEW IF EXISTS ${P}stats`);
    }
  });

  it('lists the plugin and the unknown plg_ name; never the installed sibling', async () => {
    const listing = await service().listLeftovers();
    const mine = listing.plugins.find((p) => p.plugin_id === PLUGIN);
    assert.ok(mine?.ledger && mine.has_blueprint && mine.rows_estimated);
    assert.equal(mine.relations, 4);
    assert.ok(!listing.plugins.some((p) => p.plugin_id === SIBLING));
    assert.ok(listing.unknown_namespaces.some((n) => n.kind === 'relation' && n.name === GONE));
  });

  it('drops nothing when the inventory changed after the preview', async () => {
    const svc = service();
    const digest = inventoryDigest(await svc.inventory(PLUGIN, []));
    await admin.query(`INSERT INTO ${P}items DEFAULT VALUES`);
    await assert.rejects(svc.purge({ pluginId: PLUGIN, include: [], digest, actor: ACTOR }), isRefused('plugin_data.inventory_changed'));
    assert.ok((await relationsIn('public')).includes(`${P}items`));
  });

  it('drops nothing when the audit row cannot be written', async () => {
    const svc = service();
    const digest = inventoryDigest(await svc.inventory(PLUGIN, []));
    await admin.query(`ALTER TABLE admin_audit ADD CONSTRAINT k5_no_purge CHECK (action <> 'plugin.data_purge')`);
    try {
      await assert.rejects(svc.purge({ pluginId: PLUGIN, include: [], digest, actor: ACTOR }), isRefused('plugin_data.audit_failed'));
    } finally {
      await admin.query('ALTER TABLE admin_audit DROP CONSTRAINT k5_no_purge');
    }
    assert.ok((await relationsIn('public')).includes(LEDGER));
    assert.ok(await schemaExists());
    assert.ok(memoryDirs.has(`/memories/agents/${PLUGIN}`));
  });

  it('S10: refuses when an object outside the blueprint schema depends on it', async () => {
    await superuserInDb.query(`CREATE VIEW public.k5_outside_v AS SELECT id FROM "${NAMES.schema}"."${P}process"`);
    try {
      const svc = service();
      const digest = inventoryDigest(await svc.inventory(PLUGIN, []));
      await assert.rejects(svc.purge({ pluginId: PLUGIN, include: [], digest, actor: ACTOR }), isRefused('plugin_data.dependent_objects'));
      assert.ok(await schemaExists());
    } finally {
      await superuserInDb.query('DROP VIEW public.k5_outside_v');
    }
  });

  it('refuses when a blueprint role owns an object outside its schema (no DROP OWNED BY beyond the preview)', async () => {
    const outside = `k5_owned_${RUN}`;
    await superuserInDb.query(`CREATE TABLE public.${outside} (id int); ALTER TABLE public.${outside} OWNER TO ${NAMES.runtimeRole}`);
    try {
      const svc = service();
      const digest = inventoryDigest(await svc.inventory(PLUGIN, []));
      await assert.rejects(svc.purge({ pluginId: PLUGIN, include: [], digest, actor: ACTOR }), isRefused('plugin_data.dependent_objects'));
      assert.ok(await schemaExists());
      const still = await admin.query('SELECT 1 FROM pg_class WHERE relname = $1', [outside]);
      assert.equal(still.rowCount, 1, 'the outside table is untouched');
    } finally {
      await superuserInDb.query(`DROP TABLE IF EXISTS public.${outside}`);
    }
  });

  it('without CREATEROLE the whole purge fails closed: database_rights_missing', async () => {
    await superuser.query(`ALTER ROLE ${adminRole} NOCREATEROLE`);
    try {
      const svc = service();
      const digest = inventoryDigest(await svc.inventory(PLUGIN, []));
      await assert.rejects(svc.purge({ pluginId: PLUGIN, include: [], digest, actor: ACTOR }), isRefused('plugin_data.database_rights_missing'));
      assert.ok(await schemaExists(), 'the schema drop before the failing DROP ROLE was rolled back');
      assert.ok((await relationsIn('public')).includes(LEDGER));
    } finally {
      await superuser.query(`ALTER ROLE ${adminRole} CREATEROLE`);
    }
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
      assert.equal(pluginNamespaceLockKey(PLUGIN), NAMES.schema, 'the blueprint setup lock (S8)');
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

  it('drops exactly the attributed relations, the included ones, the blueprint schema and roles; keeps the rest', async () => {
    const svc = service();
    const include = [`${P}stray`, FREE_TABLE];
    const digest = inventoryDigest(await svc.inventory(PLUGIN, include));
    const result = await svc.purge({ pluginId: PLUGIN, include, digest, actor: ACTOR });

    const left = await relationsIn('public');
    for (const dropped of [LEDGER, `${P}items`, `${P}items_id_seq`, `${P}items_v`, `${P}ticket`, FREE_TABLE, `${P}stray`]) {
      assert.ok(!left.includes(dropped), `${dropped} is dropped`);
    }
    for (const kept of [`${P}later`, `${P}y_data`, `${P}y_orphan`, GONE, 'teams_attachments', 'admin_audit']) {
      assert.ok(left.includes(kept), `${kept} is kept`);
    }
    assert.deepEqual([...result.dropped], [LEDGER, `${P}items`, `${P}items_v`, `${P}stray`, `${P}ticket`, FREE_TABLE].sort());
    assert.equal(await schemaExists(), false, 'blueprint schema dropped');
    const roles = await admin.query('SELECT rolname FROM pg_roles WHERE rolname = ANY($1::text[])', [
      [NAMES.migrationRole, NAMES.runtimeRole],
    ]);
    assert.equal(roles.rowCount, 0, 'blueprint roles dropped');
    assert.equal(result.blueprint_dropped, true);
    assert.deepEqual(result.memory, { deleted: [`/memories/agents/${PLUGIN}`], failed: [] });

    const audit = await admin.query<{ target: string; actor_email: string; after: { phase: string } }>(
      "SELECT target, actor_email, after FROM admin_audit WHERE action = 'plugin.data_purge' ORDER BY created_at",
    );
    assert.deepEqual(
      audit.rows.map((r) => [r.target, r.actor_email, r.after.phase]),
      [
        [`plugin:${PLUGIN}`, 'op@example.com', 'sql'],
        [`plugin:${PLUGIN}`, 'op@example.com', 'after_commit'],
      ],
    );
  });

  it('teams_attachments: rows go, the table stays; only prefixed, unreferenced files are deleted', async () => {
    await admin.query(`CREATE TABLE generated_objects (storage_key text NOT NULL, producer text NOT NULL)`);
    await admin.query(`INSERT INTO generated_objects VALUES ('teams-attachments/b', 'web-chat')`);
    const svc = service();
    const id = '@idaria/channel-teams';
    // #2650 (ADR 0441) — the install question sees the rows and their files.
    assert.deepEqual(await svc.keptData(id), {
      memory_trees: [],
      kernel_tables: [{ name: 'teams_attachments', rows: 3, estimated: false }],
      object_files: 3,
    });
    const inv = await svc.inventory(id, []);
    assert.deepEqual(inv.kernel_tables, [{ name: 'teams_attachments', rows: 3, estimated: false, holds_object_files: true }]);
    const result = await svc.purge({ pluginId: id, include: [], digest: inventoryDigest(inv), actor: ACTOR });
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM teams_attachments')).rows[0]?.n, 0);
    assert.ok((await relationsIn('public')).includes('teams_attachments'));
    assert.deepEqual(deletedObjects, ['teams-attachments/a']);
    assert.deepEqual(result.objects, { deleted: 1, failed: 0, not_deleted: 0, skipped: 2 });
    const followup = await admin.query<{ after: { objects: { keys_left: string[] } } }>(
      "SELECT after FROM admin_audit WHERE action = 'plugin.data_purge' AND target = $1 AND after->>'phase' = 'after_commit'",
      [`plugin:${id}`],
    );
    assert.deepEqual(followup.rows[0]?.after.objects.keys_left.sort(), ['other/c', 'teams-attachments/b']);
    // After the purge nothing is kept: a reinstall is not asked.
    const after = await svc.keptData(id);
    assert.deepEqual(after.kernel_tables, [{ name: 'teams_attachments', rows: 0, estimated: false }]);
    assert.equal(after.object_files, 0);
  });

  it('ADR 0446: files under the prefix recorded at the uninstall are deleted too; others stay', async () => {
    const id = '@idaria/channel-teams';
    deletedObjects.length = 0;
    await admin.query(`INSERT INTO teams_attachments (storage_key) VALUES
      ('teams-attachments/f'), ('own-files/2026/d'), ('own-files/../escape'), ('documents/e')`);
    // What the uninstall records from the setup field (`recordKeptData`).
    await recordKeptObjectKeyPrefix(admin, id, 'own-files/');
    // A prefix that names no key space held no file: nothing is recorded.
    await recordKeptObjectKeyPrefix(admin, id, 'documents');
    await recordKeptObjectKeyPrefix(admin, id, 'a\u0000b');
    assert.deepEqual(await readKeptObjectKeyPrefixes(admin, id), ['own-files/']);
    const svc = service();
    const inv = await svc.inventory(id, []);
    const result = await svc.purge({ pluginId: id, include: [], digest: inventoryDigest(inv), actor: ACTOR });
    assert.deepEqual([...deletedObjects].sort(), ['own-files/2026/d', 'teams-attachments/f']);
    assert.deepEqual(result.objects, { deleted: 2, failed: 0, not_deleted: 0, skipped: 2 });
    // The recorded prefixes leave with the data.
    assert.deepEqual(await readKeptObjectKeyPrefixes(admin, id), []);
  });

  it('S5: the real dev-platform tables are emptied by one TRUNCATE despite the gate → plan-artifact key', async () => {
    await admin.query(`
      INSERT INTO dev_repos (id, owner, name, clone_url, credential_kind, credential_ref, created_by)
        VALUES ('00000000-0000-4000-8000-000000000001', 'o', 'r', 'https://x/r.git', 'pat', 'repo/1', 'op');
      INSERT INTO dev_jobs (id, repo_id, kind, brief, source, backend, created_by)
        VALUES ('00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', 'analyze', 'b', 'admin', 'local', 'op');
      INSERT INTO dev_job_artifacts (id, job_id, kind, content)
        VALUES ('00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000002', 'plan', 'p');
      INSERT INTO dev_job_gates (job_id, plan_artifact_id, principal_kind, principal_ref)
        VALUES ('00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000003', 'user', 'op');
    `);
    const svc = service();
    const inv = await svc.inventory(DEV_PLATFORM, []);
    assert.ok(inv.kernel_tables.some((t) => t.name === 'dev_job_gates' && t.rows === 1));
    const result = await svc.purge({ pluginId: DEV_PLATFORM, include: [], digest: inventoryDigest(inv), actor: ACTOR });
    for (const tableName of ['dev_repos', 'dev_jobs', 'dev_job_artifacts', 'dev_job_gates']) {
      assert.equal((await admin.query(`SELECT count(*)::int AS n FROM ${tableName}`)).rows[0]?.n, 0, tableName);
    }
    assert.ok(result.emptied_kernel_tables.includes('dev_job_gates'));
  });
  describe('ADR 0426 K5: stored person-data declarations', () => {
    before(async () => {
      await admin.query(`CREATE TABLE ${NOTES_PAGES} (id int); INSERT INTO ${NOTES_PAGES} VALUES (1), (2);
                         CREATE TABLE ${NOTES_OUTSIDE} (id int);`);
      // Declared by a version that is uninstalled now; one table withdrawn by a later version.
      await createPersonDataDeclarationStore(admin).record({
        pluginId: NOTES,
        pluginVersion: '1.0.0',
        schemaName: null,
        ledger: NOTES_LEDGER,
        tables: [
          { name: NOTES_PAGES, person: 'none' },
          { name: NOTES_OUTSIDE, person: 'none' },
        ],
        personPaths: ['notes/{email}'],
      });
      await createPersonDataDeclarationStore(admin).record({
        pluginId: NOTES,
        pluginVersion: '2.0.0',
        schemaName: null,
        ledger: NOTES_LEDGER,
        tables: [{ name: NOTES_PAGES, person: 'none' }],
        personPaths: ['notes/{email}'],
      });
    });

    it('a declared table is evidence (e): under the prefix attributed, outside includable by name, withdrawn alike', async () => {
      const inv = await service().inventory(NOTES, []);
      assert.equal(inv.package_missing, true);
      assert.deepEqual(inv.relations.map((r) => [r.name, r.evidence, r.rows]), [[NOTES_PAGES, 'declaration', 2]]);
      assert.deepEqual(
        inv.named_outside_prefix.map((r) => [r.name, r.evidence]),
        [[NOTES_OUTSIDE, 'declaration']],
        'withdrawn, but the table exists; the administrator sees that only the declaration names it',
      );
      assert.equal(inv.person_data_declarations, 3);
      const listing = await service().listLeftovers();
      assert.ok(
        listing.plugins.some((p) => p.plugin_id === NOTES && p.relations === 1 && p.person_data_declarations === 3),
        'a declaring id is a known id',
      );
      assert.ok(!listing.unknown_namespaces.some((n) => n.name === NOTES_PAGES));
    });

    it('the purge drops the declared tables and deletes the declaration rows in its transaction', async () => {
      const svc = service();
      const include = [NOTES_OUTSIDE];
      const digest = inventoryDigest(await svc.inventory(NOTES, include));
      const result = await svc.purge({ pluginId: NOTES, include, digest, actor: ACTOR });
      assert.deepEqual([...result.dropped], [NOTES_OUTSIDE, NOTES_PAGES].sort());
      assert.equal(result.person_data_declarations_deleted, 3);
      const left = await admin.query('SELECT 1 FROM plugin_person_data_declarations WHERE plugin_id = $1', [NOTES]);
      assert.equal(left.rowCount, 0);
      const audit = await admin.query<{ before: { person_data_declarations?: number } | null; after: Record<string, unknown> }>(
        "SELECT before, after FROM admin_audit WHERE action = 'plugin.data_purge' AND target = $1 ORDER BY created_at",
        [`plugin:${NOTES}`],
      );
      assert.equal(audit.rows[0]?.before?.person_data_declarations, 3, 'the audit row names what goes');
      assert.equal(audit.rows[1]?.after['person_data_declarations_deleted'], 3);
    });

    it('declarations alone are listed; preview, digest and DELETE count every row, malformed ones included', async () => {
      const MEMO = `@k5m${RUN}/memo`;
      // Only a memory path (no table, no ledger) and one row the store's reader skips.
      await createPersonDataDeclarationStore(admin).record({
        pluginId: MEMO,
        pluginVersion: '1.0.0',
        schemaName: null,
        ledger: null,
        tables: [],
        personPaths: ['memo/{email}'],
      });
      await admin.query(
        `INSERT INTO plugin_person_data_declarations (plugin_id, target_kind, target, declaration, plugin_version)
         VALUES ($1, 'table', 'memo_rows', '{"not":"a declaration"}', '1.0.0')`,
        [MEMO],
      );
      const listing = await service().listLeftovers();
      const row = listing.plugins.find((p) => p.plugin_id === MEMO);
      assert.equal(row?.person_data_declarations, 2, 'declaration-only leftovers appear, every row counted');
      const svc = service();
      const inv = await svc.inventory(MEMO, []);
      assert.equal(inv.person_data_declarations, 2);
      const result = await svc.purge({ pluginId: MEMO, include: [], digest: inventoryDigest(inv), actor: ACTOR });
      assert.equal(result.person_data_declarations_deleted, 2, 'the count the preview showed is what went');
      assert.equal((await admin.query('SELECT 1 FROM plugin_person_data_declarations WHERE plugin_id = $1', [MEMO])).rowCount, 0);
      assert.ok(!(await service().listLeftovers()).plugins.some((p) => p.plugin_id === MEMO));
    });
  });
});
