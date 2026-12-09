/**
 * ADR 0426 — the plugin layer in the memory purge router: from the person the
 * plan resolved to the value sets per identity form, the plugin tables and
 * memory paths they reach, the counts the preview and the audit row carry,
 * and the warnings for what the purge cannot reach.
 *
 * Kept out of `memoryPurge.ts` so the router reads as the order of layers.
 */

import type { MemoryStore } from '@idaria/plugin-api';

import type { MemoryPurgeCounts } from '../services/memoryPurgeAudit.js';
import {
  buildPersonValueSets,
  hasPersonValues,
  selectorIdentity,
  type PersonChannelIdentity,
  type PersonValueSets,
} from '../services/personIdentityValues.js';
import type { PluginDataOutcome, PluginDataPlan, PluginPersonDataLayer } from '../services/pluginPersonDataPurge.js';
import { resolvePersonPathTargets, type PersonPathDeclaration } from '../services/pluginPersonPaths.js';

export interface PluginDataRouterDeps {
  /** ADR 0426 — the plugin tables of a user purge. Absent without Postgres. */
  pluginPersonData?: PluginPersonDataLayer;
  /** ADR 0426 — declared per-person memory paths of plugins (stored, or read
   *  from the installed manifests without Postgres). */
  pluginPersonPaths?: () => Promise<readonly PersonPathDeclaration[]>;
  /** The Entra object ids (sign-in `sub`) of these accounts, for the
   *  `aad_object_id` form. */
  accountAadObjectIds?: (accountIds: readonly string[]) => Promise<string[]>;
}

export interface PluginLayerPlan {
  readonly values: PersonValueSets;
  readonly data: PluginDataPlan | null;
  readonly memoryTargets: readonly string[];
  readonly memoryPerPlugin: Readonly<Record<string, number>>;
}

export interface PluginLayerInput {
  readonly selector: string;
  readonly idariaUserId?: string;
  readonly identities: readonly PersonChannelIdentity[];
  readonly accountIds: readonly string[];
  readonly emails: readonly string[];
}

/** The plugin part of a `user`-axis plan; `null` when nothing names a person. */
export async function planPluginLayer(
  deps: PluginDataRouterDeps,
  store: MemoryStore,
  input: PluginLayerInput,
): Promise<PluginLayerPlan | null> {
  if (!deps.pluginPersonData && !deps.pluginPersonPaths) return null;
  const fromSelector = selectorIdentity(input.selector);
  const identities = [...input.identities, ...fromSelector];
  const values = buildPersonValueSets({
    ...(input.idariaUserId ? { idariaUserId: input.idariaUserId } : {}),
    accountIds: input.accountIds,
    identities,
    emails: [...input.emails, ...fromSelector.map((i) => i.channelUserId).filter((id) => id.includes('@'))],
    accountAadObjectIds:
      input.accountIds.length > 0 && deps.accountAadObjectIds ? await deps.accountAadObjectIds(input.accountIds) : [],
  });
  if (!hasPersonValues(values)) return null;
  const data = deps.pluginPersonData ? await deps.pluginPersonData.plan(values) : null;
  const paths = deps.pluginPersonPaths ? await deps.pluginPersonPaths() : [];
  const memory = await resolvePersonPathTargets(store, paths, values);
  return { values, data, memoryTargets: memory.targets, memoryPerPlugin: memory.perPlugin };
}

/** What the plan could not read or store: pending declarations, unreadable
 *  ledgers, missing migration evidence (all warnings, never a stop). */
function evidenceGaps(data: PluginDataPlan): Partial<MemoryPurgeCounts> {
  return {
    ...(data.pendingDeclarations.length > 0 ? { pluginDeclarationsPending: [...data.pendingDeclarations] } : {}),
    ...(data.ledgerUnreadable.length > 0 ? { pluginLedgerUnreadable: [...data.ledgerUnreadable] } : {}),
    ...(data.evidenceUnavailable ? { pluginEvidenceUnavailable: true as const } : {}),
  };
}

/** The planned counts of the plugin layer, for the preview and the audit row. */
export function plannedPluginCounts(plan: PluginLayerPlan | null): Partial<MemoryPurgeCounts> {
  if (!plan) return {};
  const data = plan.data;
  const memoryPaths = plan.memoryTargets.length;
  if (!data) return memoryPaths > 0 ? { pluginMemoryPaths: memoryPaths } : {};
  return {
    pluginRows: data.counts.reduce((sum, c) => sum + (c.rows ?? 0), 0),
    pluginTables: [...data.counts],
    pluginUnreachable: [...data.unreachable],
    pluginUndeclared: [...data.undeclared],
    ...(data.countFailures.length > 0 ? { pluginCountFailed: [...data.countFailures] } : {}),
    ...evidenceGaps(data),
    pluginFiles: data.counts
      .filter((c) => data.targets.some((t) => t.objectKeyColumn && t.table === c.table && t.pluginId === c.pluginId))
      .reduce((sum, c) => sum + (c.rows ?? 0), 0),
    pluginMemoryPaths: memoryPaths,
  };
}

/**
 * What the executed plugin layer did, for the result and the audit row. The
 * memory paths are not part of it: they are deleted with the scratch targets
 * and counted when that step succeeded (`memoryPurge.ts`).
 */
export function executedPluginCounts(
  plan: PluginLayerPlan,
  outcome: PluginDataOutcome | null,
): Partial<MemoryPurgeCounts> {
  if (!outcome || !plan.data) return {};
  return {
    pluginRows: outcome.rowsDeleted + outcome.rowsAnonymized,
    pluginRowsAnonymized: outcome.rowsAnonymized,
    pluginTables: [...outcome.tables],
    pluginUnreachable: [...plan.data.unreachable],
    pluginUndeclared: [...plan.data.undeclared],
    ...(plan.data.countFailures.length > 0 ? { pluginCountFailed: [...plan.data.countFailures] } : {}),
    ...evidenceGaps(plan.data),
    pluginFiles: outcome.filesDeleted,
    ...(outcome.filesLeft > 0 ? { pluginFilesLeft: outcome.filesLeft } : {}),
  };
}

export interface PluginWarning {
  code:
    | 'plugin_data_undeclared'
    | 'plugin_data_unreachable'
    | 'plugin_free_text_not_searched'
    | 'plugin_files_left'
    | 'plugin_count_failed'
    | 'plugin_data_declarations_pending'
    | 'plugin_ledger_unreadable'
    | 'plugin_evidence_unavailable';
  params: Record<string, string>;
}

/** What the purge cannot reach, said out loud (ADR 0426 D3, D4, D6). */
export function pluginWarnings(counts: MemoryPurgeCounts, plan: PluginLayerPlan | null): PluginWarning[] {
  const warnings: PluginWarning[] = [];
  const undeclared = counts.pluginUndeclared ?? [];
  if (undeclared.length > 0) {
    warnings.push({
      code: 'plugin_data_undeclared',
      params: {
        count: String(undeclared.length),
        plugins: undeclared.map((p) => `${p.pluginId} (${String(p.tables)})`).join(', '),
      },
    });
  }
  const unreachable = counts.pluginUnreachable ?? [];
  if (unreachable.length > 0) {
    warnings.push({
      code: 'plugin_data_unreachable',
      params: {
        count: String(unreachable.length),
        tables: unreachable.map((u) => `${u.pluginId}/${u.table} (${u.reason})`).join(', '),
      },
    });
  }
  const freeText = plan?.data?.freeText ?? [];
  if (freeText.length > 0) {
    warnings.push({
      code: 'plugin_free_text_not_searched',
      params: { tables: freeText.map((f) => `${f.pluginId}/${f.table}: ${f.columns.join(', ')}`).join('; ') },
    });
  }
  const countFailed = counts.pluginCountFailed ?? [];
  if (countFailed.length > 0) {
    warnings.push({
      code: 'plugin_count_failed',
      params: {
        count: String(countFailed.length),
        tables: countFailed.map((f) => `${f.pluginId}/${f.table} (SQLSTATE class ${f.sqlStateClass})`).join(', '),
      },
    });
  }
  // A warning, not a stop: what is stored for these plugins is still checked
  // against the live tables, so what runs is safe; only the reach may lag
  // their code. Stopping would block every erasure on a write the operator
  // cannot fix from here (D4: one broken plugin must not block an erasure).
  const pending = counts.pluginDeclarationsPending ?? [];
  if (pending.length > 0) {
    warnings.push({
      code: 'plugin_data_declarations_pending',
      params: { count: String(pending.length), plugins: pending.join(', ') },
    });
  }
  // D6 is incomplete for these plugins: one unreadable ledger (a lock, a
  // timeout, a dropped table) must not fail the erasure (D4).
  const ledgers = counts.pluginLedgerUnreadable ?? [];
  if (ledgers.length > 0) {
    warnings.push({
      code: 'plugin_ledger_unreadable',
      params: {
        count: String(ledgers.length),
        plugins: ledgers.map((l) => `${l.pluginId} (SQLSTATE class ${l.sqlStateClass})`).join(', '),
      },
    });
  }
  if (counts.pluginEvidenceUnavailable === true) warnings.push({ code: 'plugin_evidence_unavailable', params: {} });
  if ((counts.pluginFilesLeft ?? 0) > 0) {
    warnings.push({ code: 'plugin_files_left', params: { count: String(counts.pluginFilesLeft ?? 0) } });
  }
  return warnings;
}

/** The `pluginData` block of the preview response. */
export function pluginPreviewBody(counts: MemoryPurgeCounts, plan: PluginLayerPlan | null): Record<string, unknown> {
  if (!plan) return {};
  return {
    pluginData: {
      rowCount: counts.pluginRows ?? 0,
      tables: counts.pluginTables ?? [],
      unreachable: counts.pluginUnreachable ?? [],
      undeclared: counts.pluginUndeclared ?? [],
      countFailed: counts.pluginCountFailed ?? [],
      declarationsPending: counts.pluginDeclarationsPending ?? [],
      ledgerUnreadable: counts.pluginLedgerUnreadable ?? [],
      evidenceUnavailable: counts.pluginEvidenceUnavailable === true,
      freeText: plan.data?.freeText ?? [],
      fileCount: counts.pluginFiles ?? 0,
      memoryPathCount: plan.memoryTargets.length,
      memoryPaths: plan.memoryPerPlugin,
    },
  };
}

/** The `pluginData` block of the delete response. */
export function pluginDeleteBody(deleted: MemoryPurgeCounts, plan: PluginLayerPlan | null): Record<string, unknown> {
  if (!plan) return {};
  return {
    pluginData: {
      rowsDeleted: (deleted.pluginRows ?? 0) - (deleted.pluginRowsAnonymized ?? 0),
      rowsAnonymized: deleted.pluginRowsAnonymized ?? 0,
      tables: deleted.pluginTables ?? [],
      unreachable: deleted.pluginUnreachable ?? [],
      undeclared: deleted.pluginUndeclared ?? [],
      filesDeleted: deleted.pluginFiles ?? 0,
      filesLeft: deleted.pluginFilesLeft ?? 0,
      memoryPathsDeleted: deleted.pluginMemoryPaths ?? 0,
    },
  };
}
