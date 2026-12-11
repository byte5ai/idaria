/**
 * #2574 (ADR 0425, D3) — the destructive statements of a plugin data purge,
 * built from an inventory. Every identifier comes from the catalog query and
 * is quoted; nothing in a request reaches them.
 */

import { blueprintDatabaseNames } from './blueprintDatabase.js';
import type { CountedRelation } from './pluginDataAttribution.js';
import { dropsBlueprint, includableOf, type PluginDataInventory } from './pluginDataInventory.js';
import { SHARED_SCHEMA } from './pluginDataMigrationScan.js';
import { quoteIdentifier as q } from './pluginMigrations.js';

const DROP_KEYWORD: Readonly<Record<CountedRelation['kind'], string>> = {
  view: 'VIEW',
  materialized_view: 'MATERIALIZED VIEW',
  table: 'TABLE',
  partitioned_table: 'TABLE',
  sequence: 'SEQUENCE',
};
/** Views before the tables they read, sequences last. */
const DROP_ORDER = ['VIEW', 'MATERIALIZED VIEW', 'TABLE', 'SEQUENCE'] as const;

const qualified = (name: string): string => `${q(SHARED_SCHEMA)}.${q(name)}`;

/** Relations of the inventory the purge drops: attributed plus included. */
export function purgeTargets(inv: PluginDataInventory): CountedRelation[] {
  const included = new Set(inv.include);
  return [...inv.relations, ...includableOf(inv).filter((r) => included.has(r.name))];
}

/** DROP statements for shared-schema relations, without CASCADE: a foreign
 *  object that depends on one fails the purge (`dependent_objects`). */
export function dropStatements(targets: readonly CountedRelation[]): string[] {
  const statements: string[] = [];
  for (const keyword of DROP_ORDER) {
    const names = targets.filter((t) => DROP_KEYWORD[t.kind] === keyword).map((t) => t.name).sort();
    if (names.length === 0) continue;
    statements.push(`DROP ${keyword} ${names.map(qualified).join(', ')}`);
  }
  return statements;
}

/**
 * S5 — the plugin's own kernel tables emptied in ONE statement, so foreign
 * keys between them (dev-platform's gate rows pointing at artifacts) do not
 * fail on order. No CASCADE: a table outside the set that references one of
 * them fails the purge instead of being emptied too.
 */
export function truncateStatement(inv: PluginDataInventory): string | null {
  const names = inv.kernel_tables.map((t) => t.name).sort();
  return names.length === 0 ? null : `TRUNCATE ${names.map(qualified).join(', ')}`;
}

/**
 * The blueprint schema and roles. The schema belongs to the migration role,
 * whose membership the kernel holds without INHERIT (`blueprintDatabase.ts`),
 * so it acts as that role to drop it; each role is dropped after its grants
 * (`DROP OWNED BY`, run as the role itself). Without the rights for any of
 * it, Postgres raises 42501 and the whole transaction is rolled back.
 */
export function blueprintDropStatements(inv: PluginDataInventory): string[] {
  if (!dropsBlueprint(inv)) return [];
  const { migrationRole } = blueprintDatabaseNames(inv.plugin_id);
  const actAs = (role: string): string => `GRANT ${q(role)} TO CURRENT_USER WITH SET TRUE, INHERIT FALSE`;
  const statements: string[] = [];
  const roles = inv.blueprint.roles;
  if (inv.blueprint.schema_exists) {
    if (roles.includes(migrationRole)) {
      statements.push(actAs(migrationRole), `SET LOCAL ROLE ${q(migrationRole)}`);
      statements.push(`DROP SCHEMA ${q(inv.blueprint.schema)} CASCADE`, 'RESET ROLE');
    } else {
      statements.push(`DROP SCHEMA ${q(inv.blueprint.schema)} CASCADE`);
    }
  }
  for (const role of roles) {
    statements.push(actAs(role), `SET LOCAL ROLE ${q(role)}`, `DROP OWNED BY ${q(role)}`, 'RESET ROLE');
    statements.push(`DROP ROLE ${q(role)}`);
  }
  return statements;
}
