import type { CountedRelation } from '../../src/platform/pluginDataAttribution.js';
import type { PluginDataInventory } from '../../src/platform/pluginDataInventory.js';

/** #2574 — a plugin data inventory for tests that need no database. */

export const table = (name: string, rows: number | null = 1, estimated = false): CountedRelation => ({
  name,
  kind: 'table',
  rows,
  estimated,
});

export function inventory(overrides: Partial<PluginDataInventory> = {}): PluginDataInventory {
  return {
    plugin_id: 'x',
    table_prefix: 'plg_x_',
    installed: false,
    package_missing: false,
    ledger_present: false,
    known_ids_incomplete: false,
    relations: [{ ...table('plg_x_a', 3), evidence: 'migration' }],
    named_outside_prefix: [],
    unattributed: [{ ...table('plg_x_stray', 5), also_prefix_of: [], evidence: null }],
    contested: [],
    blueprint: {
      schema: 'plg_x',
      schema_exists: false,
      relations: [],
      roles: [],
      shared_with: [],
      agents_stay_disabled: false,
    },
    kernel_tables: [],
    memory: [],
    memory_unavailable: false,
    person_data_declarations: 0,
    include: [],
    warnings: [],
    ...overrides,
  };
}
