/**
 * #2574 (ADR 0425, R1) — which shared-schema relations belong to a plugin.
 * Pure: it sees the catalog evidence, the known ids and the relations the
 * database has, and decides. No query, no I/O, so every rule is a unit test.
 *
 *   ATTRIBUTED   the plugin's ledger (a) or a relation its migrations create
 *                (b). Deleted by a purge.
 *   CONTESTED    named by (a)/(b) of the plugin AND of another catalog
 *                plugin. Kept, listed.
 *   UNATTRIBUTED under the plugin's prefix `plg_<folded>_` with no evidence.
 *                Kept unless the operator includes it by name.
 *
 * Never attributed, never includable: a kernel relation
 * (`KERNEL_SQL_RELATIONS`); a relation another catalog plugin's evidence
 * names (it is that plugin's). An unattributed relation that also carries
 * another known id's prefix says so (`also_prefix_of`); including it is
 * refused while that plugin is installed.
 */

import { KERNEL_SQL_RELATIONS } from './kernelSqlRelations.js';
import { namesOf, type EvidenceIndex } from './pluginDataMigrationScan.js';
import { PLUGIN_LEDGER_NAMESPACE, sanitizedPluginPrefix } from './pluginSqlGrants.js';

export type RelationKind = 'table' | 'partitioned_table' | 'view' | 'materialized_view' | 'sequence';

const KIND_OF_RELKIND: Readonly<Record<string, RelationKind>> = {
  r: 'table',
  p: 'partitioned_table',
  v: 'view',
  m: 'materialized_view',
  S: 'sequence',
};

export function relationKindOf(relkind: string): RelationKind | undefined {
  return KIND_OF_RELKIND[relkind];
}

/** A relation as the catalog query returns it, with its row count. */
export interface CountedRelation {
  readonly name: string;
  readonly kind: RelationKind;
  /** Rows; `null` for views and sequences, or when unknown. */
  readonly rows: number | null;
  /** True when `rows` is the planner's estimate (`reltuples`), not a count. */
  readonly estimated: boolean;
}

export interface AttributedRelation extends CountedRelation {
  readonly evidence: 'ledger' | 'migration';
}

export interface UnattributedRelation extends CountedRelation {
  /** Other known ids whose `plg_<folded>_` prefix this name also starts with. */
  readonly also_prefix_of: readonly string[];
}

export interface ContestedRelation {
  readonly name: string;
  readonly kind: RelationKind;
  /** The other catalog plugins whose evidence names it. */
  readonly claimed_by: readonly string[];
}

export interface AttributionWarning {
  readonly code: 'kernel_relation_named' | 'archetype_name_shared';
  readonly name: string;
}

export interface Attribution {
  readonly relations: readonly AttributedRelation[];
  readonly unattributed: readonly UnattributedRelation[];
  readonly contested: readonly ContestedRelation[];
  readonly warnings: readonly AttributionWarning[];
}

/** `plg_<folded>_` — the reserved table prefix of one plugin id. */
export function pluginTablePrefix(pluginId: string): string {
  return `${PLUGIN_LEDGER_NAMESPACE}${sanitizedPluginPrefix(pluginId)}_`;
}

export interface AttributionInput {
  readonly pluginId: string;
  readonly evidence: EvidenceIndex;
  /** Every id the kernel knows (catalog, installed, grants, opt-outs, owned kernel tables). */
  readonly knownIds: readonly string[];
  /** Relations of the shared schema: named by evidence or under `plg_`. */
  readonly relations: readonly CountedRelation[];
}

function claimantsOf(name: string, pluginId: string, evidence: EvidenceIndex): string[] {
  const claimants: string[] = [];
  for (const [id, ev] of evidence) {
    if (id !== pluginId && namesOf(ev).has(name)) claimants.push(id);
  }
  return claimants.sort();
}

function otherPrefixesOf(name: string, pluginId: string, knownIds: readonly string[]): string[] {
  return [...new Set(knownIds)]
    .filter((id) => id !== pluginId && name.startsWith(pluginTablePrefix(id)))
    .sort();
}

export function attributeRelations(input: AttributionInput): Attribution {
  const { pluginId, evidence, knownIds } = input;
  const ownEvidence = evidence.get(pluginId);
  const own = namesOf(ownEvidence);
  const prefix = pluginTablePrefix(pluginId);
  const warnings: AttributionWarning[] = [];
  for (const name of [...own].sort()) {
    if (KERNEL_SQL_RELATIONS.has(name)) warnings.push({ code: 'kernel_relation_named', name });
  }

  const relations: AttributedRelation[] = [];
  const unattributed: UnattributedRelation[] = [];
  const contested: ContestedRelation[] = [];
  for (const rel of [...input.relations].sort((a, b) => a.name.localeCompare(b.name))) {
    if (KERNEL_SQL_RELATIONS.has(rel.name)) continue;
    const claimants = claimantsOf(rel.name, pluginId, evidence);
    if (own.has(rel.name)) {
      if (claimants.length > 0) {
        contested.push({ name: rel.name, kind: rel.kind, claimed_by: claimants });
      } else {
        relations.push({ ...rel, evidence: rel.name === ownEvidence?.ledger ? 'ledger' : 'migration' });
      }
      continue;
    }
    // Another plugin's evidence names it: theirs, not a leftover of this one.
    if (claimants.length > 0 || !rel.name.startsWith(prefix)) continue;
    unattributed.push({ ...rel, also_prefix_of: otherPrefixesOf(rel.name, pluginId, knownIds) });
  }
  return { relations, unattributed, contested, warnings };
}

/** Other known ids that fold to the same archetype names (`@a/b` and `a-b`).
 *  Their schema and roles are then not this plugin's alone. */
export function idsSharingArchetypeNames(pluginId: string, knownIds: readonly string[]): string[] {
  const folded = sanitizedPluginPrefix(pluginId);
  return [...new Set(knownIds)].filter((id) => id !== pluginId && sanitizedPluginPrefix(id) === folded).sort();
}

export type IncludeRefusal =
  | { readonly code: 'not_unattributed'; readonly name: string }
  | { readonly code: 'other_plugin_installed'; readonly name: string; readonly plugin: string };

/**
 * Whether every name the operator includes is one this inventory lists as
 * unattributed, and none sits under the prefix of an installed plugin.
 */
export function checkIncludes(
  include: readonly string[],
  unattributed: readonly UnattributedRelation[],
  isInstalled: (id: string) => boolean,
): IncludeRefusal | null {
  for (const name of include) {
    const rel = unattributed.find((r) => r.name === name);
    if (!rel) return { code: 'not_unattributed', name };
    const installed = rel.also_prefix_of.find((id) => isInstalled(id));
    if (installed) return { code: 'other_plugin_installed', name, plugin: installed };
  }
  return null;
}
