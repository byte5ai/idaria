import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { teamsKeptPrefixRecorder } from '../src/platform/keptObjectKeyPrefixes.js';
import { splitObjectKeys } from '../src/platform/pluginDataObjects.js';
import { recordedKeySpace } from '../src/platform/tigrisStoreFacade.js';
import { FileInstalledRegistry } from '../src/plugins/fileInstalledRegistry.js';

const TEAMS = '@idaria/channel-teams';

/** A pool double that records the inserted prefixes. */
function recordingPool(fail = false): { pool: { query: (sql: string, values?: unknown[]) => Promise<unknown> }; rows: string[] } {
  const rows: string[] = [];
  return {
    rows,
    pool: {
      query: (sql: string, values?: unknown[]) => {
        if (fail) return Promise.reject(new Error('database unavailable'));
        if (sql.startsWith('INSERT')) rows.push(`${String(values?.[0])} ${String(values?.[1])}`);
        return Promise.resolve({ rows: [], rowCount: 1 });
      },
    },
  };
}

describe('ADR 0446 · the Teams prefix is recorded when it stops being current', () => {
  const recorder = (pool: unknown, databaseConfigured = true) =>
    teamsKeptPrefixRecorder({ pool: () => pool as never, databaseConfigured });

  it('the uninstall records the setup field; an unset field or another plugin records nothing', async () => {
    const { pool, rows } = recordingPool();
    const r = recorder(pool);
    await r.onUninstall(TEAMS, { teams_attachment_key_prefix: ' own-files ' });
    await r.onUninstall(TEAMS, {});
    await r.onUninstall('@fixture/other', { teams_attachment_key_prefix: 'x' });
    assert.deepEqual(rows, [`${TEAMS} own-files`]);
  });

  it('a config change records the previous prefix when it is replaced or cleared', async () => {
    const { pool, rows } = recordingPool();
    const r = recorder(pool);
    await r.onConfigChange(TEAMS, { teams_attachment_key_prefix: 'a' }, { teams_attachment_key_prefix: 'b' });
    await r.onConfigChange(TEAMS, { teams_attachment_key_prefix: 'b' }, {});
    await r.onConfigChange(TEAMS, { teams_attachment_key_prefix: 'c' }, { teams_attachment_key_prefix: ' c ', other: 1 });
    await r.onConfigChange(TEAMS, {}, { teams_attachment_key_prefix: 'd' });
    assert.deepEqual(rows, [`${TEAMS} a`, `${TEAMS} b`]);
  });

  it('a prefix that names no key space held no file and is not recorded', async () => {
    const { pool, rows } = recordingPool();
    const r = recorder(pool);
    for (const prefix of ['documents', './web-chat', 'a\u0000b', 'x'.repeat(1025)]) {
      await r.onUninstall(TEAMS, { teams_attachment_key_prefix: prefix });
    }
    assert.deepEqual(rows, []);
  });

  it('fails closed without the database it is configured for; without one there is nothing to purge', async () => {
    await assert.rejects(recorder(undefined, true).onUninstall(TEAMS, { teams_attachment_key_prefix: 'a' }), /database is not available/);
    await assert.rejects(recorder(recordingPool(true).pool).onUninstall(TEAMS, { teams_attachment_key_prefix: 'a' }), /database unavailable/);
    await recorder(undefined, false).onUninstall(TEAMS, { teams_attachment_key_prefix: 'a' });
  });

  it('a failing guard keeps the registry config unchanged', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kept-prefix-'));
    try {
      const registry = new FileInstalledRegistry(join(dir, 'installed.json'));
      await registry.load();
      await registry.register({ id: TEAMS, installed_version: '0.58.0', installed_at: '2026-12-09T00:00:00Z', status: 'active', config: { teams_attachment_key_prefix: 'a' } });
      registry.setConfigChangeGuard(recorder(recordingPool(true).pool).onConfigChange);
      await assert.rejects(registry.updateConfig(TEAMS, { teams_attachment_key_prefix: 'b' }));
      await assert.rejects(registry.updateVersion(TEAMS, '0.58.1', { teams_attachment_key_prefix: 'b' }));
      assert.deepEqual(registry.get(TEAMS)?.config, { teams_attachment_key_prefix: 'a' });
      assert.equal(registry.get(TEAMS)?.installed_version, '0.58.0');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('ADR 0446 · a prefix and a key rest a backend could normalise name nothing', () => {
  it('a prefix with an empty, `.` or `..` segment, a backslash or a control character is no key space', () => {
    for (const prefix of ['.', './plugins', 'a/./b', 'teams-attachments/../web-chat', 'a\\..\\plugins', '/a', 'a//b', 'a\u0000b']) {
      assert.equal(recordedKeySpace(prefix), undefined, JSON.stringify(prefix));
    }
    assert.equal(recordedKeySpace(' own-files/ '), 'own-files/');
  });

  it('a key whose rest is not plain is kept, never deleted', () => {
    const keys = ['x/a', 'x/./web-chat/f', 'x//a', 'x/a\\b', 'x/../web-chat/f', 'x/'];
    assert.deepEqual(splitObjectKeys(keys, 'x', new Set()).toDelete, ['x/a']);
  });
});
