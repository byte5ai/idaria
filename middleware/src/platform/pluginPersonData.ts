/**
 * ADR 0426 — a plugin's person-data declaration: read from the manifest,
 * checked against what the plugin may name, and stored at activation.
 *
 * The SHAPE is read by `@idaria/plugin-api` (`parseSqlTablesDeclaration`,
 * `parsePersonPathsDeclaration`), the one reader plugin contract tests use as
 * well. This module adds what only the kernel can decide, because it knows
 * the other plugins and its own tables:
 *
 *  - a table name is the plugin's own (`plg_<folded id>_…`) or outside every
 *    `plg_` prefix, never a kernel relation (`KERNEL_SQL_RELATIONS`, which
 *    includes the plugin-owned kernel tables the kernel declares itself,
 *    `kernelPersonData.ts`). A name under its own prefix that also sits under
 *    a LONGER prefix of another known plugin (`plg_acme_tool_x_…` for
 *    `@acme/tool` when `@acme/tool-x` is known) is that plugin's. A plugin
 *    that owns its database (ADR 0166) names tables of its own schema, where
 *    none of these rules applies;
 *  - only a plugin that declares database access (`permissions.sql`, ADR 0050)
 *    or owns its database (ADR 0166) declares tables (`sql_not_declared`): the
 *    kernel runs the statements under its own role, so the declaration must
 *    not reach further than the plugin's own database access;
 *  - the ledger holds no person keys;
 *  - a memory path starts with one of the plugin's own trees (ADR 0256).
 *
 * Owner decision 5: any problem fails the activation, before `activate()`,
 * with the reasons for the author. Whether a table or column exists is only
 * known when a purge plans (a table created at runtime does not exist before
 * the plugin's first run), so it is not checked here.
 */

import {
  parsePersonPathsDeclaration,
  parseSqlTablesDeclaration,
  type PersonDataDeclarationIssue,
} from '@idaria/plugin-api';

import type { PluginPersonDataSummary } from '../api/admin-v1.js';
import { archetypeDatabaseNames, ownsItsDatabase } from './archetypeDatabase.js';
import { KERNEL_PERSON_DATA_DECLARATIONS } from './kernelPersonData.js';
import { KERNEL_SQL_RELATIONS } from './kernelSqlRelations.js';
import { memoryTreesFor } from './memoryTrees.js';
import type { PersonDataDeclarationStore } from './personDataDeclarationStore.js';
import { PLUGIN_LEDGER_NAMESPACE, sanitizedPluginPrefix } from './pluginSqlGrants.js';

/** `code` of the activation failure a malformed declaration causes; also
 *  the `ActivationErrorCode` the registry records (`activationFailure.ts`),
 *  so readiness and the admin UI show it. Snake case like every activation
 *  code: the admin UI keys its copy by it. */
export const PERSON_DATA_INVALID_CODE = 'person_data_invalid';

/** Problems only the kernel can see, next to the shape problems. */
export type PersonDataKernelProblem =
  /** The name is a table the kernel created (or declares itself). */
  | 'kernel_relation'
  /** The name sits under another plugin's `plg_` prefix (also a longer one
   *  that starts with the plugin's own). */
  | 'foreign_prefix'
  /** The plugin's migration ledger is declared with person keys. */
  | 'ledger_with_keys'
  /** The memory path does not start with one of the plugin's own trees. */
  | 'foreign_tree'
  /** Tables are declared, but the plugin declares no database access
   *  (`permissions.sql`, ADR 0050) and does not own its database (ADR 0166).
   *  The kernel would otherwise write, under its own role, to tables the
   *  plugin was never given. */
  | 'sql_not_declared';

export interface PersonDataIssue {
  readonly at: string;
  readonly problem: PersonDataDeclarationIssue['problem'] | PersonDataKernelProblem;
}

export class PluginPersonDataError extends Error {
  public readonly code = PERSON_DATA_INVALID_CODE;
  public readonly pluginId: string;
  public readonly issues: readonly PersonDataIssue[];

  constructor(pluginId: string, issues: readonly PersonDataIssue[]) {
    const list = issues.map((i) => `${i.at}: ${i.problem}`).join('; ');
    super(
      `plugin '${pluginId}': the person-data declaration (permissions.sql.tables / permissions.memory.person_paths) is invalid — ${list}. ` +
        'Fix the manifest; the plugin does not activate with a declaration the user purge cannot trust (ADR 0426).',
    );
    this.name = 'PluginPersonDataError';
    this.pluginId = pluginId;
    this.issues = issues;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * The `person_data` part of a permissions summary. Empty object when the
 * manifest declares neither key, so the summary keeps its old shape.
 */
export function readPersonDataSummary(
  permissions: Record<string, unknown> | undefined,
): { person_data?: PluginPersonDataSummary } {
  const rawTables = asRecord(permissions?.['sql'])?.['tables'];
  const rawPaths = asRecord(permissions?.['memory'])?.['person_paths'];
  if (rawTables === undefined && rawPaths === undefined) return {};
  const tables = parseSqlTablesDeclaration(rawTables);
  const paths = parsePersonPathsDeclaration(rawPaths);
  return {
    person_data: {
      tables: tables.tables,
      person_paths: paths.paths,
      issues: [
        ...tables.issues.map((i) => ({ at: `sql.${i.at}`, problem: i.problem })),
        ...paths.issues.map((i) => ({ at: `memory.${i.at}`, problem: i.problem })),
      ],
    },
  };
}

/** The catalog fields the kernel checks a declaration against. */
export interface DeclaringPlugin {
  readonly kind: string;
  readonly version?: string;
  readonly requires?: readonly string[];
  readonly optional_requires?: readonly string[];
  readonly permissions_summary: {
    readonly sql?: { readonly ledger: string };
    readonly memory_trees?: readonly string[];
    readonly person_data?: PluginPersonDataSummary;
  };
}

const tablePrefixOf = (pluginId: string): string => `${PLUGIN_LEDGER_NAMESPACE}${sanitizedPluginPrefix(pluginId)}_`;

/** Whether a name under `pluginId`'s prefix sits under a longer prefix of another plugin. */
function underLongerPrefix(name: string, pluginId: string, otherPluginIds: readonly string[]): boolean {
  const own = tablePrefixOf(pluginId);
  return otherPluginIds.some((id) => {
    if (id === pluginId) return false;
    const theirs = tablePrefixOf(id);
    return theirs.length > own.length && name.startsWith(theirs);
  });
}

function tableIssues(pluginId: string, plugin: DeclaringPlugin, otherPluginIds: readonly string[]): PersonDataIssue[] {
  const data = plugin.permissions_summary.person_data;
  if (!data || data.tables.length === 0) return [];
  const ownSchema = ownsItsDatabase(plugin);
  if (!ownSchema && !plugin.permissions_summary.sql) return [{ at: 'sql.tables', problem: 'sql_not_declared' }];
  const ownPrefix = tablePrefixOf(pluginId);
  const ledger = plugin.permissions_summary.sql?.ledger;
  const issues: PersonDataIssue[] = [];
  data.tables.forEach((table, index) => {
    const at = `sql.tables[${String(index)}].name`;
    if (table.name === ledger && table.person !== 'none') issues.push({ at, problem: 'ledger_with_keys' });
    if (ownSchema) return;
    if (KERNEL_SQL_RELATIONS.has(table.name)) issues.push({ at, problem: 'kernel_relation' });
    else if (!table.name.startsWith(PLUGIN_LEDGER_NAMESPACE)) return;
    else if (!table.name.startsWith(ownPrefix) || underLongerPrefix(table.name, pluginId, otherPluginIds)) {
      issues.push({ at, problem: 'foreign_prefix' });
    }
  });
  return issues;
}

function pathIssues(pluginId: string, plugin: DeclaringPlugin): PersonDataIssue[] {
  const data = plugin.permissions_summary.person_data;
  if (!data) return [];
  const trees = memoryTreesFor(pluginId, plugin.permissions_summary.memory_trees ?? []);
  const issues: PersonDataIssue[] = [];
  data.person_paths.forEach((template, index) => {
    const tree = template.split('/')[0] ?? '';
    if (!trees.has(tree)) issues.push({ at: `memory.person_paths[${String(index)}]`, problem: 'foreign_tree' });
  });
  return issues;
}

/**
 * Every problem of a plugin's declaration: shape and ownership.
 * `otherPluginIds` are the plugins the kernel knows (catalog, SQL grants,
 * stored declarations); a name under a longer prefix of one of them is
 * refused.
 */
export function personDataIssues(
  pluginId: string,
  plugin: DeclaringPlugin,
  otherPluginIds: readonly string[] = [],
): PersonDataIssue[] {
  return [
    ...(plugin.permissions_summary.person_data?.issues ?? []),
    ...tableIssues(pluginId, plugin, otherPluginIds),
    ...pathIssues(pluginId, plugin),
  ];
}

/** Throws {@link PluginPersonDataError} when the declaration has a problem. */
export function assertPersonDataDeclaration(
  pluginId: string,
  plugin: DeclaringPlugin,
  otherPluginIds: readonly string[] = [],
): void {
  const issues = personDataIssues(pluginId, plugin, otherPluginIds);
  if (issues.length > 0) throw new PluginPersonDataError(pluginId, issues);
}

/** Where the plugin ids the kernel knows come from at activation. */
export interface KnownPluginSources {
  readonly catalog: { list(): readonly { readonly plugin: { readonly id: string } }[] };
  readonly sqlGrants?: { listAll(): Promise<readonly { readonly pluginId: string }[]> };
  readonly declarations?: PersonDataDeclarationStore;
}

/** The plugin ids of the catalog, the SQL grants, the stored declarations and
 *  the kernel's own declarations. A read that fails fails the activation like
 *  the write would; the plan-time check (`contested`) is the second line. */
export async function knownPluginIds(sources: KnownPluginSources): Promise<string[]> {
  const ids = new Set<string>(Object.keys(KERNEL_PERSON_DATA_DECLARATIONS));
  for (const entry of sources.catalog.list()) ids.add(entry.plugin.id);
  for (const grant of (await sources.sqlGrants?.listAll()) ?? []) ids.add(grant.pluginId);
  const stored = await sources.declarations?.list();
  for (const row of stored?.tables ?? []) ids.add(row.pluginId);
  return [...ids];
}

export interface RecordPersonDataOptions {
  readonly agentId: string;
  readonly plugin: DeclaringPlugin;
  /** Absent without Postgres: there are no plugin tables then (ADR 0426 D2). */
  readonly store: PersonDataDeclarationStore | undefined;
  readonly log: (msg: string) => void;
  readonly tag: string;
  /** Plugin ids the kernel knows, for the prefix-of-a-prefix rule. Read only
   *  when the plugin declares a table; absent = none (tests). */
  readonly knownPluginIds?: () => Promise<readonly string[]>;
}

/**
 * The activation step (after the plugin's migrations, before `activate()`):
 * refuse a malformed declaration, then store this version's declaration. The
 * version activated last wins per target; what it no longer declares keeps
 * its last declaration, marked withdrawn (ADR 0426 D2).
 *
 * A failed write of a declaration fails the activation: the purge would
 * otherwise act on an older declaration than the code that writes the rows.
 * Withdrawing the rows of a plugin that declares nothing is best effort.
 */
export async function recordPersonDataDeclarations(opts: RecordPersonDataOptions): Promise<void> {
  const { agentId, plugin, store, log, tag } = opts;
  const data = plugin.permissions_summary.person_data;
  const tables = data?.tables ?? [];
  const personPaths = data?.person_paths ?? [];
  const others = tables.length > 0 && opts.knownPluginIds ? await opts.knownPluginIds() : [];
  assertPersonDataDeclaration(agentId, plugin, others);
  if (!store) return;
  if (tables.length === 0 && personPaths.length === 0) {
    try {
      const withdrawn = await store.withdrawAll(agentId);
      if (withdrawn > 0) log(`[${tag}] ${agentId}: ${String(withdrawn)} person-data declaration(s) marked withdrawn`);
    } catch (err) {
      log(`[${tag}] WARN ${agentId}: could not mark person-data declarations withdrawn: ${err instanceof Error ? err.message : String(err)}`);
    }
    return;
  }
  const result = await store.record({
    pluginId: agentId,
    pluginVersion: plugin.version ?? 'unknown',
    schemaName: ownsItsDatabase(plugin) ? archetypeDatabaseNames(agentId).schema : null,
    ledger: plugin.permissions_summary.sql?.ledger ?? null,
    tables,
    personPaths,
  });
  if (result.deferred) {
    // The database is not bound yet (`graphPool` is published by a plugin
    // that activates later). The store keeps the write and runs it on its
    // first call with a pool, before any purge reads (`personDataDeclarationStore.ts`).
    log(
      `[${tag}] WARN ${agentId}: person-data declaration NOT stored yet — no database bound; ` +
        'it is written as soon as one is, before the user purge reads the declarations',
    );
    return;
  }
  log(
    `[${tag}] ${agentId}: person-data declaration stored (${String(tables.length)} table(s), ` +
      `${String(personPaths.length)} memory path(s)${result.withdrawn > 0 ? `, ${String(result.withdrawn)} withdrawn` : ''})`,
  );
}
