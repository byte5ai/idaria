/**
 * #2574 (ADR 0425, D1 + R1) — what a plugin id left in the database and in
 * memory: the inventory a data purge previews and deletes.
 *
 *   relations             attributed by evidence, under the prefix (dropped)
 *   named_outside_prefix  own evidence, no `plg_` prefix (kept unless included)
 *                         — a migration file or the plugin's stored
 *                         person-data declaration (ADR 0426 D2, evidence e)
 *   unattributed          `plg_<folded>_*` without evidence (kept unless included)
 *   contested             may be another plugin's (kept, never includable)
 *   blueprint             schema and roles of the plugin (dropped)
 *   kernel_tables         `PLUGIN_OWNED_KERNEL_RELATIONS[id]` (emptied, kept)
 *   memory                the plugin's memory trees (deleted after the commit)
 *   person_data_declarations  the plugin's rows of
 *                         `plugin_person_data_declarations` (ADR 0426 D2;
 *                         deleted in the purge's transaction)
 *
 * Evidence rule (b) counts only the migration files the plugin's own ledger
 * records as applied, read inside the caller's transaction (S1). The memory
 * part is read BEFORE the transaction and handed in (S16): it is another
 * store, and reading it under the locks would only lengthen them.
 */

import { createHash } from 'node:crypto';

import type { MemoryStore } from '@idaria/plugin-api';
import type { PoolClient } from 'pg';

import { blueprintDatabaseNames } from './blueprintDatabase.js';
import { PLUGIN_OWNED_KERNEL_RELATIONS } from './kernelSqlRelations.js';
import {
  attributeRelations,
  idsSharingBlueprintNames,
  pluginTablePrefix,
  type AttributedRelation,
  type AttributionWarning,
  type ContestedRelation,
  type CountedRelation,
  type DeclarationIndex,
  type IncludableRelation,
} from './pluginDataAttribution.js';
import { counted, readBlueprintObjects, readLedger, relationsOf } from './pluginDataCatalogReads.js';
import { messageOf } from './pluginDataErrors.js';
import { readPluginMemoryTrees, type PluginMemoryTree } from './pluginDataMemory.js';
import { createdBy, SHARED_SCHEMA, type EvidenceIndex, type MigrationScanWarning } from './pluginDataMigrationScan.js';

/**
 * Plugin-owned kernel tables whose rows point at a file in the attachment
 * object store (ADR-0115). The files go after the commit with the rows.
 */
export const OBJECT_KEY_COLUMNS: Readonly<Record<string, string>> = Object.freeze({
  teams_attachments: 'storage_key',
});

export interface KernelTableInventory {
  readonly name: string;
  readonly rows: number | null;
  readonly estimated: boolean;
  /** Its rows name files in the attachment object store. */
  readonly holds_object_files?: true;
}

export interface BlueprintInventory {
  readonly schema: string;
  readonly schema_exists: boolean;
  readonly relations: readonly CountedRelation[];
  /** The plugin's two roles that exist. */
  readonly roles: readonly string[];
  /** Other known ids that fold to the same names: schema and roles are then
   *  not dropped. */
  readonly shared_with: readonly string[];
  /** R5 — the plugin delivered a blueprint: agents of it stay disabled,
   *  and their process data goes with the schema. */
  readonly agents_stay_disabled: boolean;
}

export type InventoryWarning =
  | MigrationScanWarning
  | AttributionWarning
  | { readonly code: 'memory_unavailable' }
  | { readonly code: 'memory_tree_invalid'; readonly name: string }
  | { readonly code: 'known_ids_incomplete' }
  /** ADR 0426 D2 — the plugin's newest declaration is not stored yet; a
   *  purge now would let it be written back after the purge. */
  | { readonly code: 'declarations_pending' };

/** The memory part, read before the transaction. */
export interface MemoryReading {
  readonly trees: readonly PluginMemoryTree[];
  readonly invalid_claims: readonly string[];
  readonly unavailable: boolean;
}

export interface PluginDataInventory {
  readonly plugin_id: string;
  readonly table_prefix: string;
  readonly installed: boolean;
  /** The catalog has no package for this id: nothing can be attributed by
   *  evidence, every `plg_<folded>_` relation is unattributed. */
  readonly package_missing: boolean;
  /** The plugin's ledger table exists (shared schema or its own schema). */
  readonly ledger_present: boolean;
  /** A known-id source could not be read: collision flags may be missing,
   *  and a purge is refused (S9). */
  readonly known_ids_incomplete: boolean;
  readonly relations: readonly AttributedRelation[];
  readonly named_outside_prefix: readonly IncludableRelation[];
  readonly unattributed: readonly IncludableRelation[];
  readonly contested: readonly ContestedRelation[];
  readonly blueprint: BlueprintInventory;
  readonly kernel_tables: readonly KernelTableInventory[];
  readonly memory: readonly PluginMemoryTree[];
  /** The memory store could not be read: memory is neither listed nor deleted. */
  readonly memory_unavailable: boolean;
  /** Rows of `plugin_person_data_declarations` the plugin has (tables and
   *  memory paths, withdrawn ones included; ADR 0426 D2). A purge deletes
   *  them with the data. */
  readonly person_data_declarations: number;
  /** Includable relations the administrator selected for deletion. */
  readonly include: readonly string[];
  readonly warnings: readonly InventoryWarning[];
}

export interface InventoryContext {
  readonly evidence: EvidenceIndex;
  /** ADR 0426 D2, evidence (e): shared-schema tables per plugin's stored
   *  person-data declaration. Absent: no declaration store (no evidence e). */
  readonly declarations?: DeclarationIndex;
  /** The same, only rows with a SQL ledger: a plugin's OWN evidence (e).
   *  Absent: `declarations`. */
  readonly ownDeclarations?: DeclarationIndex;
  /** Plugins whose last declaration the lazy store still keeps unwritten
   *  (`StoredDeclarations.pending`): the purge of such a plugin is refused
   *  (`plugin_data.declarations_pending`), the preview warns. */
  readonly declarationsPending?: readonly string[];
  readonly knownIds: readonly string[];
  /** False when a known-id source could not be read. */
  readonly knownIdsComplete: boolean;
  readonly isInstalled: (id: string) => boolean;
  readonly catalogKind: (id: string) => string | undefined;
  /** `statement_timeout` the surrounding transaction runs with. */
  readonly statementTimeoutMs: number;
  /** False: prefer estimates, counting owned kernel tables with no estimate. */
  readonly exactCounts: boolean;
}

/** Read the memory part (never throws; the cause of a failure is logged). */
export async function readPluginMemory(
  store: MemoryStore | undefined,
  pluginId: string,
  log: (msg: string) => void,
): Promise<MemoryReading> {
  if (!store) {
    log(`[plugin-data] no memory store: the memory of ${pluginId} is neither listed nor deleted`);
    return { trees: [], invalid_claims: [], unavailable: true };
  }
  try {
    const scan = await readPluginMemoryTrees(store, pluginId);
    return { trees: scan.trees, invalid_claims: scan.invalid_claims, unavailable: false };
  } catch (err) {
    log(`[plugin-data] could not read the memory trees of ${pluginId}: ${messageOf(err)}`);
    return { trees: [], invalid_claims: [], unavailable: true };
  }
}

/** The plugin's owned kernel tables with their row counts (exact or
 *  estimated per `ctx.exactCounts`); also the kept-data check (ADR 0441). */
export async function readKernelTables(
  client: PoolClient,
  pluginId: string,
  ctx: Pick<InventoryContext, 'exactCounts' | 'statementTimeoutMs'>,
): Promise<KernelTableInventory[]> {
  const owned = [...(PLUGIN_OWNED_KERNEL_RELATIONS[pluginId] ?? [])].sort();
  if (owned.length === 0) return [];
  const rows = (await relationsOf(client, SHARED_SCHEMA, { names: owned, prefix: '' })).filter(
    (r) => r.relkind === 'r' || r.relkind === 'p',
  );
  const tables = await counted(client, SHARED_SCHEMA, rows, {
    exact: ctx.exactCounts,
    countIfUnknown: true,
    statementTimeoutMs: ctx.statementTimeoutMs,
  });
  return tables.map((t) => ({
    name: t.name,
    rows: t.rows,
    estimated: t.estimated,
    ...(OBJECT_KEY_COLUMNS[t.name] ? { holds_object_files: true as const } : {}),
  }));
}

async function readBlueprint(
  client: PoolClient,
  pluginId: string,
  ctx: InventoryContext,
): Promise<BlueprintInventory> {
  const names = blueprintDatabaseNames(pluginId);
  const objects = await readBlueprintObjects(client, names.schema, [names.migrationRole, names.runtimeRole]);
  const relations = objects.schemaExists
    ? await counted(client, names.schema, await relationsOf(client, names.schema, { all: true }), {
        exact: ctx.exactCounts,
        statementTimeoutMs: ctx.statementTimeoutMs,
      })
    : [];
  return {
    schema: names.schema,
    schema_exists: objects.schemaExists,
    relations,
    roles: objects.roles,
    shared_with: idsSharingBlueprintNames(pluginId, ctx.knownIds),
    agents_stay_disabled:
      ctx.catalogKind(pluginId) === 'blueprint' || objects.schemaExists || objects.roles.length > 0,
  };
}

/** ADR 0426 D2 — the declaration table, qualified like `plugin_sql_grants`
 *  in the purge: the kernel's tables live in the shared schema. */
export const DECLARATION_TABLE = 'public.plugin_person_data_declarations';

/**
 * The plugin's rows of {@link DECLARATION_TABLE}, counted inside the caller's
 * transaction with the predicate the purge deletes by (`plugin_id = $1`, every
 * row: withdrawn ones and rows the store's reader would skip as malformed).
 * Preview, digest, audit row and DELETE therefore agree.
 */
async function countDeclarationRows(client: PoolClient, pluginId: string): Promise<number> {
  const present = await client.query<{ ok: boolean }>(
    `SELECT to_regclass('${DECLARATION_TABLE}') IS NOT NULL AS ok`,
  );
  if (present.rows[0]?.ok !== true) return 0;
  const res = await client.query<{ n: string }>(
    `SELECT count(*)::bigint AS n FROM ${DECLARATION_TABLE} WHERE plugin_id = $1`,
    [pluginId],
  );
  return Number(res.rows[0]?.n ?? 0);
}

/** Read the inventory of `pluginId` on a client inside an open transaction. */
export async function readPluginDataInventory(
  client: PoolClient,
  pluginId: string,
  include: readonly string[],
  ctx: InventoryContext,
  memory: MemoryReading,
): Promise<PluginDataInventory> {
  const prefix = pluginTablePrefix(pluginId);
  const evidence = ctx.evidence.get(pluginId);
  const ledgerName = evidence?.ledger ?? null;
  const ledger = await readLedger(client, ledgerName, blueprintDatabaseNames(pluginId).schema);
  const ownNames = createdBy(evidence, ledger.applied);
  if (ledgerName && ledger.schema === SHARED_SCHEMA) ownNames.add(ledgerName);
  const declared = (ctx.ownDeclarations ?? ctx.declarations)?.get(pluginId) ?? new Set<string>();
  const publicRows = await relationsOf(client, SHARED_SCHEMA, { names: [...ownNames, ...declared], prefix });
  const attribution = attributeRelations({
    pluginId,
    ownNames,
    ledger: ledgerName,
    evidence: ctx.evidence,
    ...(ctx.declarations ? { declarations: ctx.declarations } : {}),
    ownDeclared: declared,
    knownIds: ctx.knownIds,
    isInstalled: ctx.isInstalled,
    relations: await counted(client, SHARED_SCHEMA, publicRows, {
      exact: ctx.exactCounts,
      statementTimeoutMs: ctx.statementTimeoutMs,
    }),
  });
  const warnings: InventoryWarning[] = [
    ...(evidence?.warnings ?? []),
    ...attribution.warnings,
    ...(ledger.unreadable && ledgerName ? [{ code: 'ledger_unreadable' as const, name: ledgerName }] : []),
    ...(memory.unavailable ? [{ code: 'memory_unavailable' as const }] : []),
    ...memory.invalid_claims.map((name) => ({ code: 'memory_tree_invalid' as const, name })),
    ...(ctx.knownIdsComplete ? [] : [{ code: 'known_ids_incomplete' as const }]),
    ...(ctx.declarationsPending?.includes(pluginId) ? [{ code: 'declarations_pending' as const }] : []),
  ];
  return {
    plugin_id: pluginId,
    table_prefix: prefix,
    installed: ctx.isInstalled(pluginId),
    package_missing: ctx.catalogKind(pluginId) === undefined,
    ledger_present: ledger.schema !== null,
    known_ids_incomplete: !ctx.knownIdsComplete,
    relations: attribution.relations,
    named_outside_prefix: attribution.named_outside_prefix,
    unattributed: attribution.unattributed,
    contested: attribution.contested,
    blueprint: await readBlueprint(client, pluginId, ctx),
    kernel_tables: await readKernelTables(client, pluginId, ctx),
    memory: memory.trees,
    memory_unavailable: memory.unavailable,
    person_data_declarations: await countDeclarationRows(client, pluginId),
    include: [...new Set(include)].sort(),
    warnings,
  };
}

/** Relations the administrator may include: unattributed and named outside the prefix. */
export function includableOf(inv: PluginDataInventory): IncludableRelation[] {
  return [...inv.unattributed, ...inv.named_outside_prefix];
}

/** Whether the blueprint schema and roles are this plugin's to drop. */
export function dropsBlueprint(inv: PluginDataInventory): boolean {
  return inv.blueprint.shared_with.length === 0 && (inv.blueprint.schema_exists || inv.blueprint.roles.length > 0);
}

const hasKernelRows = (inv: PluginDataInventory): boolean =>
  inv.kernel_tables.some((t) => t.rows === null || t.rows > 0);

/**
 * D4 — the SQL part a new grant would attach to. Leaves out what may be
 * another installed plugin's (S14).
 */
export function existingSqlData(
  inv: PluginDataInventory,
  isInstalled: (id: string) => boolean,
): { relations: CountedRelation[]; any: boolean } {
  const mine = (r: IncludableRelation): boolean => !r.also_prefix_of.some((id) => isInstalled(id));
  const relations: CountedRelation[] = [
    ...inv.relations,
    ...inv.unattributed.filter(mine),
    ...inv.named_outside_prefix.filter(mine),
  ];
  return {
    relations,
    any: relations.length > 0 || inv.blueprint.schema_exists || inv.blueprint.roles.length > 0 || hasKernelRows(inv),
  };
}

/** D4 convenience: any SQL leftover, nothing installed taken into account. */
export function hasSqlData(inv: PluginDataInventory, isInstalled: (id: string) => boolean = () => false): boolean {
  return existingSqlData(inv, isInstalled).any;
}

/**
 * S1 — what `GET /plugin-data` lists: own-prefix relations, a ledger, an
 * blueprint schema or roles, owned kernel rows, memory trees and — ADR 0426
 * D2 — stored person-data declarations (they outlive the uninstall and go
 * only with a purge). A package whose only link to data is rule (b) outside
 * its prefix is not listed.
 */
export function hasLeftoverData(inv: PluginDataInventory): boolean {
  return (
    inv.relations.length > 0 ||
    inv.unattributed.length > 0 ||
    inv.ledger_present ||
    inv.blueprint.schema_exists ||
    inv.blueprint.roles.length > 0 ||
    hasKernelRows(inv) ||
    inv.memory.length > 0 ||
    inv.person_data_declarations > 0
  );
}

/** The SQL part without row data: counts and names (409 `runtime.sql_existing_data`). */
export function sqlDataSummary(
  inv: PluginDataInventory,
  isInstalled: (id: string) => boolean,
): Record<string, unknown> {
  return {
    relations: existingSqlData(inv, isInstalled).relations.map((r) => ({
      name: r.name,
      kind: r.kind,
      rows: r.rows,
      estimated: r.estimated,
    })),
    blueprint_schema: inv.blueprint.schema_exists ? inv.blueprint.schema : null,
    blueprint_relations: inv.blueprint.relations.length,
    blueprint_roles: [...inv.blueprint.roles],
    kernel_tables: inv.kernel_tables.map((t) => ({ name: t.name, rows: t.rows, estimated: t.estimated })),
  };
}

const rowsKey = (r: { rows: number | null; estimated: boolean }): number | string | null =>
  r.estimated ? '~' : r.rows;

// `evidence` (ADR 0426 K5 review) is part of the key: an include the admin
// confirmed for a migration-created table must not carry over to one only a
// declaration names. Added within `v: 3`, which this change introduces.
const includableKey = (r: IncludableRelation): unknown[] => [r.name, r.kind, rowsKey(r), r.also_prefix_of, r.evidence];

/**
 * The canonical form a preview token binds. Names, kinds, exact row counts,
 * roles, trees and the selection; an estimated count binds only as "≈",
 * because the planner's estimate moves on its own.
 */
export function canonicalInventory(inv: PluginDataInventory): string {
  return JSON.stringify({
    v: 3,
    id: inv.plugin_id,
    include: inv.include,
    ledger_present: inv.ledger_present,
    relations: inv.relations.map((r) => [r.name, r.kind, rowsKey(r)]),
    named_outside_prefix: inv.named_outside_prefix.map(includableKey),
    unattributed: inv.unattributed.map(includableKey),
    contested: inv.contested.map((r) => [r.name, r.reason, r.claimed_by]),
    blueprint: [
      inv.blueprint.schema_exists,
      inv.blueprint.roles,
      inv.blueprint.shared_with,
      inv.blueprint.relations.map((r) => [r.name, r.kind, rowsKey(r)]),
    ],
    kernel_tables: inv.kernel_tables.map((t) => [t.name, rowsKey(t)]),
    memory: inv.memory.map((m) => [m.path, m.claim_record ?? null]),
    person_data_declarations: inv.person_data_declarations,
  });
}

export function inventoryDigest(inv: PluginDataInventory): string {
  return createHash('sha256').update(canonicalInventory(inv), 'utf8').digest('base64url');
}
