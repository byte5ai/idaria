import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { MemoryEntry, MemoryStore } from '@idaria/plugin-api';

import { readPluginMemory } from '../src/platform/pluginDataInventory.js';
import { deletePluginMemoryTrees, readPluginMemoryTrees } from '../src/platform/pluginDataMemory.js';
import type { EvidenceIndex } from '../src/platform/pluginDataMigrationScan.js';
import { summaryOf, unknownNamespaces } from '../src/platform/pluginDataService.js';
import { inventory, table } from './_helpers/pluginDataFixtures.js';

/**
 * #2574 (ADR 0425, D1 memory + R2 + S7) — which memory trees belong to a
 * plugin, and the `plg_` names no known id accounts for.
 */

/** A store over a flat set of paths; `list` returns up to two levels deep. */
function store(files: Record<string, string>, dirs: string[]): { store: MemoryStore; deleted: string[] } {
  const deleted: string[] = [];
  const gone = (p: string): boolean => deleted.some((d) => p === d || p.startsWith(`${d}/`));
  const all = (): string[] => [...dirs, ...Object.keys(files)].filter((p) => !gone(p));
  const s = {
    directoryExists: (p: string) => Promise.resolve(dirs.includes(p) && !gone(p)),
    fileExists: (p: string) => Promise.resolve(p in files && !gone(p)),
    readFile: (p: string) => Promise.resolve(files[p] ?? ''),
    list: (p: string): Promise<MemoryEntry[]> =>
      Promise.resolve(
        all()
          .filter((x) => x.startsWith(`${p}/`) && x.slice(p.length + 1).split('/').length <= 2)
          .map((x) => ({ virtualPath: x, isDirectory: dirs.includes(x), sizeBytes: 0 })),
      ),
    delete: (p: string) => {
      deleted.push(p);
      return Promise.resolve();
    },
  } as unknown as MemoryStore;
  return { store: s, deleted };
}

const ID = '@acme/notes';

describe('#2574 memory trees of a plugin', () => {
  const fixture = () =>
    store(
      {
        '/memories/_plugin-trees/notes.json': JSON.stringify({ pluginId: ID }),
        '/memories/_plugin-trees/agents.json': JSON.stringify({ pluginId: ID }),
        '/memories/_plugin-trees/other.json': JSON.stringify({ pluginId: '@acme/other' }),
        '/memories/_plugin-trees/broken.json': '{not json',
      },
      [
        '/memories/agents/@acme/notes',
        '/memories/orchestrators',
        '/memories/orchestrators/mira',
        '/memories/orchestrators/mira/plugins',
        '/memories/orchestrators/mira/plugins/@acme/notes',
        '/memories/orchestrators/otto',
        '/memories/orchestrators/otto/plugins',
        '/memories/_plugin-trees',
        '/memories/notes',
        '/memories/pairings',
      ],
    );

  it('finds the plugin-wide tree, every agent scope and its claimed trees; skips an undeclarable claim', async () => {
    const { store: s } = fixture();
    const scan = await readPluginMemoryTrees(s, ID);
    assert.deepEqual(scan.trees, [
      { path: '/memories/agents/@acme/notes', kind: 'plugin_wide' },
      { path: '/memories/orchestrators/mira/plugins/@acme/notes', kind: 'agent_scope' },
      { path: '/memories/notes', kind: 'claimed_tree', claim_record: '/memories/_plugin-trees/notes.json' },
    ]);
    assert.deepEqual(scan.invalid_claims, ['/memories/_plugin-trees/agents.json'], 'a private tree name is never a claim');
  });

  it('the legacy owner map gives a tree without a record', async () => {
    const { store: s } = fixture();
    const scan = await readPluginMemoryTrees(s, '@idaria/channel-telegram');
    assert.deepEqual(scan.trees, [{ path: '/memories/pairings', kind: 'claimed_tree' }]);
  });

  it('deletes each tree and its claim record; a failing delete is reported, not thrown', async () => {
    const { store: s, deleted } = fixture();
    const scan = await readPluginMemoryTrees(s, ID);
    const outcome = await deletePluginMemoryTrees(s, scan.trees, () => undefined);
    assert.deepEqual(outcome.failed, []);
    assert.ok(deleted.includes('/memories/_plugin-trees/notes.json'));

    const fresh = fixture().store;
    const failing = { ...fresh, delete: () => Promise.reject(new Error('down')) } as MemoryStore;
    const logs: string[] = [];
    const tree = { path: '/memories/agents/@acme/notes', kind: 'plugin_wide' as const };
    const out = await deletePluginMemoryTrees(failing, [tree], (m) => void logs.push(m));
    assert.deepEqual(out, { deleted: [], failed: ['/memories/agents/@acme/notes'] });
    assert.equal(logs.length, 1);
  });

  it('S13: a store that cannot be read yields memory_unavailable and logs the cause', async () => {
    const logs: string[] = [];
    const broken = { directoryExists: () => Promise.reject(new Error('timeout')) } as unknown as MemoryStore;
    assert.deepEqual(await readPluginMemory(broken, ID, (m) => void logs.push(m)), {
      trees: [],
      invalid_claims: [],
      unavailable: true,
    });
    assert.match(logs[0] ?? '', /timeout/);
    assert.equal((await readPluginMemory(undefined, ID, (m) => void logs.push(m))).unavailable, true);
  });
});

describe('#2574 unknown plg_ namespaces', () => {
  it('lists only names no known id accounts for by prefix, evidence or archetype names', () => {
    const evidence: EvidenceIndex = new Map([
      ['@acme/a', { ledger: 'plg_acme_a_migrations', files: new Map(), ownsDatabase: false, warnings: [] }],
    ]);
    const rows = [
      { kind: 'relation' as const, name: 'plg_acme_a_t' },
      { kind: 'relation' as const, name: 'plg_gone_t' },
      { kind: 'schema' as const, name: 'plg_acme_a' },
      { kind: 'schema' as const, name: 'plg_gone' },
      { kind: 'role' as const, name: 'idaria_plg_acme_a_rt' },
      { kind: 'role' as const, name: 'idaria_plg_gone_mig' },
    ];
    assert.deepEqual(unknownNamespaces(rows, { knownIds: ['@acme/a'], evidence }), [
      { kind: 'relation', name: 'plg_gone_t' },
      { kind: 'schema', name: 'plg_gone' },
      { kind: 'role', name: 'idaria_plg_gone_mig' },
    ]);
  });
});

describe('#2574 listing summary (S16)', () => {
  it('counts relations, estimated rows, archetype, owned rows and memory trees', () => {
    const summary = summaryOf(
      inventory({
        ledger_present: true,
        archetype: {
          schema: 'plg_x',
          schema_exists: true,
          relations: [table('plg_x_process', 10, true)],
          roles: ['idaria_plg_x_rt'],
          shared_with: [],
          agents_stay_disabled: true,
        },
        kernel_tables: [{ name: 'teams_attachments', rows: 4, estimated: true }],
        memory: [{ path: '/memories/agents/x', kind: 'plugin_wide' }],
      }),
    );
    assert.deepEqual(summary, {
      plugin_id: 'x',
      package_missing: false,
      ledger: true,
      relations: 1,
      unattributed: 1,
      estimated_rows: 3 + 5 + 10,
      rows_estimated: true,
      has_archetype: true,
      archetype_schema: true,
      archetype_roles: 1,
      owned_rows: 4,
      kernel_tables_with_rows: 1,
      memory_trees: 1,
      person_data_declarations: 0,
    });
  });
});
