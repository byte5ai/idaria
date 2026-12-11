/**
 * Migration 0159 against a real Postgres, with rows that exist before it
 * runs: the objects named after registries become source objects and the one
 * stored value that names the concept follows.
 *
 *   - table `mcp_registries`, column `mcp_servers.registry_id`, their
 *     constraints and indexes are renamed, rows and the foreign key kept;
 *   - the administrator's list of plugin sources moves to the settings key
 *     `plugin_source.list`;
 *   - the third-party rows and URLs and the admin audit rows stay as they are;
 *   - `AgentGraphStore` works on the result;
 *   - applied twice, like schema CI does, and the earlier files that name the
 *     old table or column are the ones the re-apply pass skips.
 *
 * Own schema (search_path pinned) so parallel pg suites never collide.
 */

import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { AgentGraphStore } from '@idaria/orchestrator';

import { PlatformSettingsStore } from '../src/auth/platformSettings.js';
import { SETTING_PLUGIN_SOURCE_LIST } from '../src/plugins/pluginSourceConfigStore.js';
import { probePgTest } from './_helpers/pgTestDb.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'sourceRenameMigration',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = resolve(HERE, '..', 'migrations');
const AUTH_MIGRATIONS = resolve(HERE, '..', 'src', 'auth', 'migrations');
const MIGRATION = '0159_plugin_and_mcp_sources.sql';
const SCHEMA = `source_rename_${String(process.pid)}`;

const PRIVATE_LIST = [{ name: 'corp', url: 'https://plugins.corp.example', has_token: true }];

describe('migration 0159 — plugin and MCP sources', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let sourceId: string;
  let serverId: string;

  async function names(sql: string): Promise<string[]> {
    const res = await pool.query<{ name: string }>(sql, [SCHEMA]);
    return res.rows.map((r) => r.name).sort();
  }

  before(async () => {
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    pool = new Pool({ connectionString: PG_URL, max: 2, options: `-c search_path=${SCHEMA},public` });

    // The world before 0159: every earlier core migration, the auth table the
    // settings live in, then rows.
    const earlier = (await readdir(MIGRATIONS)).filter((f) => f.endsWith('.sql') && f < MIGRATION).sort();
    for (const f of earlier) await pool.query(await readFile(resolve(MIGRATIONS, f), 'utf8'));
    await pool.query(await readFile(resolve(AUTH_MIGRATIONS, '0002_admin_audit.sql'), 'utf8'));

    sourceId = (
      await pool.query<{ id: string }>(
        `INSERT INTO mcp_registries (name, url, auth_kind, kind) VALUES ('corp-mcp', 'https://mcp.corp.example', 'bearer', 'generic') RETURNING id`,
      )
    ).rows[0]!.id;
    serverId = (
      await pool.query<{ id: string }>(
        `INSERT INTO mcp_servers (name, transport, endpoint, source, registry_id)
         VALUES ('source-rename-srv', 'http', 'https://mcp.corp.example/srv', 'marketplace', $1) RETURNING id`,
        [sourceId],
      )
    ).rows[0]!.id;
    await pool.query(`INSERT INTO platform_settings (key, value) VALUES ('registry.list', $1::jsonb)`, [JSON.stringify(PRIVATE_LIST)]);
    await pool.query(
      `INSERT INTO admin_audit (action, target) VALUES ('registry.create', 'registry:corp'), ('mcp_server.registry_create', $1)`,
      [`mcp-registry:${sourceId}`],
    );

    const migration = await readFile(resolve(MIGRATIONS, MIGRATION), 'utf8');
    await pool.query(migration);
    await pool.query(migration);
  });

  after(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  it('renames table and column and keeps the rows and the link between them', async () => {
    const tables = await names(`SELECT tablename AS name FROM pg_tables WHERE schemaname = $1 AND tablename LIKE 'mcp_%'`);
    assert.ok(tables.includes('mcp_sources'));
    assert.ok(!tables.includes('mcp_registries'));
    const columns = await names(
      `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'mcp_servers'`,
    );
    assert.ok(columns.includes('mcp_source_id'));
    assert.ok(!columns.includes('registry_id'));
    // `source` and `source_url` are the origin of the server row and stay.
    assert.ok(columns.includes('source') && columns.includes('source_url'));

    const linked = await pool.query(
      `SELECT s.name FROM mcp_servers m JOIN mcp_sources s ON s.id = m.mcp_source_id WHERE m.id = $1`,
      [serverId],
    );
    assert.equal(linked.rows[0]?.name, 'corp-mcp');
  });

  it('keeps the third-party rows and their URLs', async () => {
    const rows = await pool.query<{ name: string; url: string; kind: string }>(
      `SELECT name, url, kind FROM mcp_sources WHERE name IN ('official', 'smithery') ORDER BY name`,
    );
    assert.deepEqual(rows.rows, [
      { name: 'official', url: 'https://registry.modelcontextprotocol.io', kind: 'official' },
      { name: 'smithery', url: 'https://registry.smithery.ai', kind: 'smithery' },
    ]);
  });

  it('leaves no constraint or index of the two tables under the old name', async () => {
    const constraints = await names(
      `SELECT c.conname AS name FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname IN ('mcp_sources', 'mcp_servers')`,
    );
    const indexes = await names(
      `SELECT indexname AS name FROM pg_indexes WHERE schemaname = $1 AND tablename IN ('mcp_sources', 'mcp_servers')`,
    );
    for (const name of [...constraints, ...indexes]) assert.doesNotMatch(name, /mcp_registries|registry_id/);
    for (const expected of [
      'mcp_sources_pkey',
      'mcp_sources_name_key',
      'mcp_sources_auth_kind_check',
      'mcp_sources_kind_check',
      'mcp_servers_mcp_source_id_fkey',
    ]) {
      assert.ok(constraints.includes(expected), `${expected} missing: ${constraints.join(', ')}`);
    }
  });

  it('the constraints still hold: a duplicate name is refused, a deleted source unlinks its servers', async () => {
    await assert.rejects(
      pool.query(`INSERT INTO mcp_sources (name, url) VALUES ('corp-mcp', 'https://other.example')`),
      /mcp_sources_name_key/,
    );
    await assert.rejects(pool.query(`INSERT INTO mcp_sources (name, url, kind) VALUES ('bad-kind', 'https://x.example', 'registry')`), /mcp_sources_kind_check/);
    const scratch = (
      await pool.query<{ id: string }>(`INSERT INTO mcp_sources (name, url) VALUES ('scratch', 'https://scratch.example') RETURNING id`)
    ).rows[0]!.id;
    await pool.query(`INSERT INTO mcp_servers (name, transport, endpoint, mcp_source_id) VALUES ('scratch-srv', 'http', 'https://scratch.example/s', $1)`, [scratch]);
    await pool.query(`DELETE FROM mcp_sources WHERE id = $1`, [scratch]);
    const orphan = await pool.query(`SELECT mcp_source_id FROM mcp_servers WHERE name = 'scratch-srv'`);
    assert.equal(orphan.rows[0]?.mcp_source_id, null);
  });

  it('moves the stored list of plugin sources to its settings key, where the kernel reads it', async () => {
    const keys = await pool.query<{ key: string }>(`SELECT key FROM platform_settings ORDER BY key`);
    assert.deepEqual(keys.rows.map((r) => r.key), ['plugin_source.list']);
    assert.deepEqual(await new PlatformSettingsStore(pool).get(SETTING_PLUGIN_SOURCE_LIST), PRIVATE_LIST);
  });

  it('does not rewrite the audit trail', async () => {
    const rows = await pool.query<{ action: string; target: string }>(`SELECT action, target FROM admin_audit ORDER BY action`);
    assert.deepEqual(rows.rows, [
      { action: 'mcp_server.registry_create', target: `mcp-registry:${sourceId}` },
      { action: 'registry.create', target: 'registry:corp' },
    ]);
  });

  it('AgentGraphStore reads and writes the renamed objects', async () => {
    const store = new AgentGraphStore(pool);
    const sources = await store.listMcpSources();
    assert.deepEqual(sources.map((s) => s.name).sort(), ['corp-mcp', 'official', 'smithery']);
    const created = await store.createMcpSource({ name: 'store-made', url: 'https://made.example' });
    const server = (await store.listMcpServers()).find((s) => s.id === serverId);
    assert.equal(server?.mcpSourceId, sourceId);
    await store.deleteMcpSource(created.id);
    assert.ok(!(await store.listMcpSources()).some((s) => s.id === created.id));
  });

  it('a list already stored under the new key wins over a leftover old row', async () => {
    const migration = await readFile(resolve(MIGRATIONS, MIGRATION), 'utf8');
    await pool.query(`INSERT INTO platform_settings (key, value) VALUES ('registry.list', '[]'::jsonb)`);
    await pool.query(migration);
    const rows = await pool.query<{ key: string; value: unknown }>(`SELECT key, value FROM platform_settings`);
    assert.deepEqual(rows.rows, [{ key: 'plugin_source.list', value: PRIVATE_LIST }]);
  });

  it('the re-apply pass skips exactly the earlier files that name the old table or column', () => {
    // The script CI runs, as CI runs it: one file name per line.
    const skipped = execFileSync(process.execPath, [resolve(HERE, '..', 'scripts', 'migration-reapply-skips.mjs'), MIGRATIONS], {
      encoding: 'utf8',
    })
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => basename(line));
    for (const file of ['0010_mcp_registries.sql', '0013_mcp_registry_kinds.sql', '0020_mcp_registry_token_vault.sql']) {
      assert.ok(skipped.includes(file), `${file} would fail on re-apply`);
    }
  });
});
