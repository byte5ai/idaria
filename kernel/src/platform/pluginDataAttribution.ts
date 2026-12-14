/**
 * #2574 (ADR 0425, R1) — which shared-schema relations belong to a plugin.
 * Pure: it sees the plugin's own evidence (its ledger, the names its APPLIED
 * migration files create and — ADR 0426 D2, evidence (e) — the tables its
 * stored person-data declaration names), the catalog's evidence, the other
 * plugins' declarations, the known ids and the relations the database has,
 * and decides. No query, no I/O.
 *
 *   ATTRIBUTED           own evidence, under the plugin's prefix
 *                        `plg_<folded>_`. Dropped by a purge.
 *   NAMED_OUTSIDE_PREFIX own evidence, not under any `plg_` prefix (a
 *                        plugin's `teams_question_cards`). Kept unless
 *                        included by name.
 *   UNATTRIBUTED         under the prefix, no evidence — or own migration
 *                        evidence under a LONGER (or the same folded) prefix
 *                        of another known id; a shorter one never counts
 *                        (ADR 0426 D1, #2682). Kept unless included.
 *   CONTESTED            kept, never includable (fail closed):
 *                        - another catalog plugin's evidence or another
 *                          plugin's declaration names it too;
 *                        - only this plugin's declaration names it and it
 *                          lies under a LONGER (or the same folded) prefix
 *                          of another known id (ADR 0426 D1: the longest
 *                          prefix owns a name; a shorter one never does);
 *                        - a `plg_` name outside this plugin's prefix;
 *                        - under the prefix of an INSTALLED other plugin;
 *                        - outside the prefix while an installed plugin has
 *                          migrations the scanner cannot read.
 *
 * A kernel relation (`KERNEL_SQL_RELATIONS`) is none of these: never touched.
 */

import { KERNEL_SQL_RELATIONS } from './kernelSqlRelations.js';
import { hasUnreadableMigrations, namesOf, type EvidenceIndex } from './pluginDataMigrationScan.js';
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

/** Which of the plugin's own evidence names a relation. `declaration`: only
 *  its stored person-data declaration (ADR 0426 D2, evidence (e)). */
export type OwnEvidence = 'ledger' | 'migration' | 'declaration';

export interface AttributedRelation extends CountedRelation {
  readonly evidence: OwnEvidence;
}

/** An includable relation: unattributed or named outside the prefix. */
export interface IncludableRelation extends CountedRelation {
  /** Other (not installed) known ids whose `plg_<folded>_` prefix this name
   *  also starts with. */
  readonly also_prefix_of: readonly string[];
  /** What names it as the plugin's, so the administrator sees the source before
   *  including it: a migration file (or the ledger), or only the stored
   *  declaration — the author's word, no migration behind it. `null`: no
   *  evidence (a name under the prefix). Bound by the preview digest. */
  readonly evidence: OwnEvidence | null;
}

export type ContestReason = 'claimed' | 'foreign_prefix' | 'installed_prefix' | 'unreadable_migrations';

export interface ContestedRelation {
  readonly name: string;
  readonly kind: RelationKind;
  readonly reason: ContestReason;
  /** The other plugins this name may belong to. */
  readonly claimed_by: readonly string[];
}

export interface AttributionWarning {
  readonly code: 'kernel_relation_named' | 'blueprint_name_shared' | 'ledger_unreadable';
  readonly name: string;
}

export interface Attribution {
  readonly relations: readonly AttributedRelation[];
  readonly named_outside_prefix: readonly IncludableRelation[];
  readonly unattributed: readonly IncludableRelation[];
  readonly contested: readonly ContestedRelation[];
  readonly warnings: readonly AttributionWarning[];
}

/** `plg_<folded>_` — the reserved table prefix of one plugin id. */
export function pluginTablePrefix(pluginId: string): string {
  return `${PLUGIN_LEDGER_NAMESPACE}${sanitizedPluginPrefix(pluginId)}_`;
}

/**
 * ADR 0426 D2 — evidence (e): per plugin id, the shared-schema tables its
 * stored person-data declaration names (`plugin_person_data_declarations`,
 * withdrawn rows included: the relation still exists, the purge still uses
 * them). Tables in a plugin's own schema (ADR 0166) are not in it: that
 * schema goes whole.
 */
export type DeclarationIndex = ReadonlyMap<string, ReadonlySet<string>>;

export interface AttributionInput {
  readonly pluginId: string;
  /** The plugin's own evidence for this purge: the ledger (when it exists)
   *  and what the migration files its ledger records as applied create. */
  readonly ownNames: ReadonlySet<string>;
  readonly ledger: string | null;
  /** Evidence of every catalog plugin (all files): who else names what. */
  readonly evidence: EvidenceIndex;
  /** Evidence (e) of every plugin with a stored declaration, this one
   *  included: what the others claim. */
  readonly declarations?: DeclarationIndex;
  /** This plugin's own evidence (e): only its stored rows with a SQL ledger
   *  (ADR 0426 D1 — a plugin without database access declares no table, so
   *  such a row names nothing of its own). Absent: its entry in
   *  `declarations`. */
  readonly ownDeclared?: ReadonlySet<string>;
  /** Every id the kernel knows (catalog, installed, grants, opt-outs, owned kernel tables). */
  readonly knownIds: readonly string[];
  readonly isInstalled: (id: string) => boolean;
  /** Relations of the shared schema: named by own evidence or under the prefix. */
  readonly relations: readonly CountedRelation[];
}

const NO_DECLARATIONS: DeclarationIndex = new Map();

function ownDeclaredOf(input: AttributionInput): ReadonlySet<string> {
  return input.ownDeclared ?? input.declarations?.get(input.pluginId) ?? NO_NAMES;
}
const NO_NAMES: ReadonlySet<string> = new Set();

function claimantsOf(name: string, pluginId: string, evidence: EvidenceIndex, declarations: DeclarationIndex): string[] {
  const claimants = new Set<string>();
  for (const [id, ev] of evidence) {
    if (id !== pluginId && namesOf(ev).has(name)) claimants.add(id);
  }
  for (const [id, tables] of declarations) {
    if (id !== pluginId && tables.has(name)) claimants.add(id);
  }
  return [...claimants].sort();
}

function otherPrefixesOf(name: string, pluginId: string, knownIds: readonly string[]): string[] {
  return [...new Set(knownIds)].filter((id) => id !== pluginId && name.startsWith(pluginTablePrefix(id))).sort();
}

/**
 * ADR 0426 D1 (the longest prefix owns a name) — the other known ids `name`
 * may belong to by prefix. Outside `pluginId`'s own prefix: every other id
 * whose prefix it starts with. Under it: only ids whose prefix is at least
 * as long as `pluginId`'s — a longer one, or the same folded prefix (`@a/b`
 * and `a-b`), which leaves the name to neither. A SHORTER prefix never takes
 * a name: `plg_acme_tool_x_votes` is `@acme/tool-x`'s, not `@acme/tool`'s.
 */
export function prefixClaimantsOf(name: string, pluginId: string, knownIds: readonly string[]): string[] {
  const own = pluginTablePrefix(pluginId);
  const others = otherPrefixesOf(name, pluginId, knownIds);
  if (!name.startsWith(own)) return others;
  return others.filter((id) => pluginTablePrefix(id).length >= own.length);
}

interface Placement {
  readonly group: 'attributed' | 'outside' | 'unattributed' | 'contested' | 'none';
  readonly reason?: ContestReason;
  readonly claimedBy?: readonly string[];
  readonly alsoPrefixOf?: readonly string[];
}

function place(rel: CountedRelation, input: AttributionInput, unreadableInstalled: readonly string[]): Placement {
  const { pluginId } = input;
  const declarations = input.declarations ?? NO_DECLARATIONS;
  const byPackage = input.ownNames.has(rel.name);
  const own = byPackage || ownDeclaredOf(input).has(rel.name);
  const inPrefix = rel.name.startsWith(pluginTablePrefix(pluginId));
  const claimants = claimantsOf(rel.name, pluginId, input.evidence, declarations);
  const others = otherPrefixesOf(rel.name, pluginId, input.knownIds);
  const installedOthers = others.filter((id) => input.isInstalled(id));
  if (!own) {
    // Another plugin's evidence names it: theirs, not a leftover of this one.
    if (claimants.length > 0 || !inPrefix) return { group: 'none' };
    if (installedOthers.length > 0) return { group: 'contested', reason: 'installed_prefix', claimedBy: installedOthers };
    return { group: 'unattributed', alsoPrefixOf: others };
  }
  if (claimants.length > 0) return { group: 'contested', reason: 'claimed', claimedBy: claimants };
  if (installedOthers.length > 0) return { group: 'contested', reason: 'installed_prefix', claimedBy: installedOthers };
  // ADR 0426 D1: only a LONGER (or the same folded) prefix of another known
  // id can take a name under this plugin's prefix. A shorter one
  // (`@acme/tool` for `@acme/tool-x`'s `plg_acme_tool_x_votes`) never does
  // (#2682), so it leaves own evidence attributed as ADR 0425 D1 says.
  const longer = inPrefix ? prefixClaimantsOf(rel.name, pluginId, input.knownIds) : [];
  // Under such a prefix (`plg_acme_foo_bar_*` for foo vs foo-bar) the name may
  // be that plugin's even with this plugin's migration evidence: never
  // dropped by default, only by an explicit include.
  if (byPackage && longer.length > 0) return { group: 'unattributed', alsoPrefixOf: others };
  // A declaration alone does not even make it includable there: its
  // activation refuses such a declaration.
  if (!byPackage && longer.length > 0) return { group: 'contested', reason: 'foreign_prefix', claimedBy: longer };
  if (inPrefix) return { group: 'attributed' };
  if (rel.name.startsWith(PLUGIN_LEDGER_NAMESPACE)) return { group: 'contested', reason: 'foreign_prefix', claimedBy: others };
  if (unreadableInstalled.length > 0) {
    return { group: 'contested', reason: 'unreadable_migrations', claimedBy: unreadableInstalled };
  }
  return { group: 'outside', alsoPrefixOf: [] };
}

function evidenceOf(name: string, input: AttributionInput): OwnEvidence | null {
  if (name === input.ledger) return 'ledger';
  if (input.ownNames.has(name)) return 'migration';
  return ownDeclaredOf(input).has(name) ? 'declaration' : null;
}

export function attributeRelations(input: AttributionInput): Attribution {
  const { pluginId } = input;
  const warnings: AttributionWarning[] = [];
  const declared = ownDeclaredOf(input);
  for (const name of [...new Set([...input.ownNames, ...declared])].sort()) {
    if (KERNEL_SQL_RELATIONS.has(name)) warnings.push({ code: 'kernel_relation_named', name });
  }
  // Installed plugins whose migrations the scanner cannot read: any name
  // outside a prefix may be theirs.
  const unreadableInstalled = [...new Set(input.knownIds)]
    .filter((id) => id !== pluginId && input.isInstalled(id) && hasUnreadableMigrations(input.evidence.get(id)))
    .sort();

  const relations: AttributedRelation[] = [];
  const outside: IncludableRelation[] = [];
  const unattributed: IncludableRelation[] = [];
  const contested: ContestedRelation[] = [];
  for (const rel of [...input.relations].sort((a, b) => a.name.localeCompare(b.name))) {
    if (KERNEL_SQL_RELATIONS.has(rel.name)) continue;
    const p = place(rel, input, unreadableInstalled);
    const evidence = evidenceOf(rel.name, input);
    if (p.group === 'attributed') {
      // Attributed means own evidence; `migration` stays the fallback name.
      relations.push({ ...rel, evidence: evidence ?? 'migration' });
    } else if (p.group === 'outside') {
      outside.push({ ...rel, also_prefix_of: [], evidence });
    } else if (p.group === 'unattributed') {
      unattributed.push({ ...rel, also_prefix_of: p.alsoPrefixOf ?? [], evidence });
    } else if (p.group === 'contested') {
      contested.push({ name: rel.name, kind: rel.kind, reason: p.reason ?? 'claimed', claimed_by: p.claimedBy ?? [] });
    }
  }
  return { relations, named_outside_prefix: outside, unattributed, contested, warnings };
}

/** Other known ids that fold to the same blueprint names (`@a/b` and `a-b`).
 *  Their schema and roles are then not this plugin's alone. */
export function idsSharingBlueprintNames(pluginId: string, knownIds: readonly string[]): string[] {
  const folded = sanitizedPluginPrefix(pluginId);
  return [...new Set(knownIds)].filter((id) => id !== pluginId && sanitizedPluginPrefix(id) === folded).sort();
}

export type IncludeRefusal =
  | { readonly code: 'not_includable'; readonly name: string }
  | { readonly code: 'other_plugin_installed'; readonly name: string; readonly plugin: string };

/**
 * Whether every name the administrator includes is one this inventory lists as
 * includable (unattributed or named outside the prefix), and none sits under
 * the prefix of a plugin that is installed now.
 */
export function checkIncludes(
  include: readonly string[],
  includable: readonly IncludableRelation[],
  isInstalled: (id: string) => boolean,
): IncludeRefusal | null {
  for (const name of include) {
    const rel = includable.find((r) => r.name === name);
    if (!rel) return { code: 'not_includable', name };
    const installed = rel.also_prefix_of.find((id) => isInstalled(id));
    if (installed) return { code: 'other_plugin_installed', name, plugin: installed };
  }
  return null;
}
