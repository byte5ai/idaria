import { randomBytes } from 'node:crypto';

import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { Pool } from 'pg';
import type {
  ChatHistoryPurgeFilter,
  KnowledgeGraph,
  MemorableKnowledgePurgeFilter,
  MemoryStore,
  ProcessMemoryService,
  UserChannelIdentity,
} from '@idaria/plugin-api';

import {
  bundledSeedEntries,
  deletePurgeTargets,
  reseedMemory,
  resolvePurgeTargets,
  type MemoryPurgeAxis,
} from '../services/memoryPurge.js';
import { auditActorFromRequest } from '../auth/adminAuditLog.js';
import {
  createMemoryPurgeAuditStore,
  type MemoryPurgeActor,
  type MemoryPurgeAuditStore,
  type MemoryPurgeCounts,
} from '../services/memoryPurgeAudit.js';
import {
  countUserData,
  purgeUserData,
  resolveUserSelector,
  unsupportedUserLayers,
  type DirectSendsPurge,
  type TurnUploadsPurge,
  type WorkflowLabelReaderPurge,
  type ResolvedPurgeUser,
  type UserDataCounts,
} from '../services/memoryPurgeUser.js';
import type { GeneratedObjectFilter, GeneratedObjectsRegistry } from '../services/generatedObjects.js';
import type { WorkflowResultPurge } from '../conductor/typedResultPurge.js';
import {
  executedPluginCounts,
  planPluginLayer,
  plannedPluginCounts,
  pluginDeleteBody,
  pluginPreviewBody,
  pluginWarnings,
  type PluginDataRouterDeps,
  type PluginLayerPlan,
} from './memoryPurgePluginData.js';
import { PLUGIN_DATA_BUSY, PluginDataPurgeError } from '../services/pluginPersonDataPurge.js';
import { answerInternalError, CHANGE_FAILED_TEXT, READ_FAILED_TEXT, WRITE_FAILED_TEXT } from './internalErrorAnswer.js';
import { sessionOf } from '../auth/requestIdentity.js';

/**
 * Danger-Zone memory purge — administrator-facing admin endpoints.
 *
 * Mounted at `/api/v1/admin/memory/purge` behind `requireAuth` (cookie
 * session JWT), consistent with the other `/api/v1/admin/*` routers
 * (bulk-promote, inconsistencies, duplicates) that the admin UI calls.
 * This is intentionally NOT on the machine-to-machine `ADMIN_TOKEN`
 * surface in `admin.ts`: the Danger Zone page authenticates as a logged-in
 * admin user via the browser session, like every other admin page — there
 * is no client-side `ADMIN_TOKEN`.
 *
 * What a purge removes, per layer:
 *   - scratch (`MemoryStore`) — the targets `resolvePurgeTargets` returns,
 *     including the per-context trees under `/memories/contexts`
 *   - Knowledge-Graph `MemorableKnowledge` — `count/purgeMemorableKnowledge`
 *   - Knowledge-Graph chat history (#1334) — Turns, Sessions, Runs,
 *     agent invocations, tool calls, plans and the Facts derived from the
 *     turns — `count/purgeChatHistory`
 *   - ADR 0426, `user` axis only, FIRST — plugin data: the declared person
 *     tables of every plugin (installed or not) and the kernel's own
 *     declarations for the plugin-owned kernel tables, in one transaction;
 *     a failure there stops the purge before any other layer ran. Declared
 *     per-person memory paths join the scratch targets.
 *
 * ONE plan ({@link planPurge}) feeds both endpoints, so the preview counts
 * exactly what the delete removes (#1335). Warnings travel as codes plus
 * params; the UI translates them (#1333).
 *
 * Safeguards on DELETE (#1336): type-to-confirm, a preview token from
 * `POST /preview` for the same selection, the signed-in actor, and an audit
 * row written BEFORE anything is deleted — a purge that cannot be recorded
 * does not run. Without a Postgres pool there is no audit store; the purge
 * then runs and says so in its `warnings`.
 */

const PurgeAxisSchema = z.enum(['all', 'agent', 'user', 'team', 'channel']);

const PurgePreviewBodySchema = z.object({
  axis: PurgeAxisSchema,
  selector: z.string().optional(),
  reseed: z.boolean().optional(),
});

const PurgeBodySchema = z.object({
  axis: PurgeAxisSchema,
  selector: z.string().optional(),
  confirm: z.string(),
  reseed: z.boolean().optional(),
  previewToken: z.string().optional(),
});

const CONFIRM_ALL = 'DELETE ALL MEMORY';

/** How long a preview arms a delete. Long enough to read the counts and type
 *  the confirmation, short enough that the counts are still the ones seen. */
export const PREVIEW_TOKEN_TTL_MS = 10 * 60 * 1000;

export interface MemoryPurgeDeps extends PluginDataRouterDeps {
  store: MemoryStore;
  /** Optional — absent on a KG-less boot. The purge then runs the scratch leg
   *  only and reports zero Knowledge-Graph counts. */
  knowledgeGraph?: KnowledgeGraph;
  /** pg Pool for the `memory_purge_audit` row. Undefined ⇒ no audit store
   *  (in-memory boot / DB-less tests) — the response then carries an
   *  `audit_unavailable` warning. Ignored when `auditStore` is given. */
  graphPool?: Pool;
  /** Explicit audit store; defaults to one over `graphPool`. */
  auditStore?: MemoryPurgeAuditStore;
  /** Bundled seed directory (`MEMORY_SEED_DIR`). A re-seed purge resets the
   *  entries it contains and writes them back. Absent ⇒ re-seed is a no-op. */
  seedDir?: string;
  /** Tenant the KG purge runs against. Defaults to `'default'`. */
  tenantId?: string;
  /** Clock for the preview-token TTL; tests pin it. */
  now?: () => number;
  /** #1843 — the processes a person created go with a user purge. Resolved
   *  per call: the provider can change at runtime. */
  processMemory?: () => ProcessMemoryService | undefined;
  /** ADR-0420 — the person's rows of the administrator direct-send log go with a
   *  user purge (ADR-0186). */
  directSends?: DirectSendsPurge;
  /** ADR-0415 — the person's uploads and their `turnUploads@1` audit rows go
   *  with a user purge (ADR-0186). */
  turnUploads?: TurnUploadsPurge;
  /** ADR 0438 — the person leaves the reader lists of stored workflow run labels.
   *  Late-bound: the conductor is wired after this route. */
  workflowLabels?: () => WorkflowLabelReaderPurge | undefined;
  /** #1986 (ADR-0187) — generated Office/Diagram files: the user axis
   *  releases the person's, axis `all` every record. */
  generatedObjects?: GeneratedObjectsRegistry;
  /** #1831 (ADR-0185) — re-derive the rule entries from the `_rules/` files
   *  after a purge removed memorable knowledge (axis `all` deletes the rule
   *  entries with everything else; the files stay or are re-seeded). */
  syncDurableRules?: () => Promise<unknown>;
  /**
   * #2292 — end every open web session of these accounts (`users.id`), e.g.
   * by bumping `users.session_version` (ADR-0106). Returns how many accounts
   * it reached. Absent ⇒ the purge leaves sessions alone and warns
   * `sessions_not_revoked`.
   */
  revokeAccountSessions?: (accountIds: readonly string[]) => Promise<number>;
  /**
   * #2873 — whether {@link revokeAccountSessions} can reach any account right
   * now. The kernel wires the revoker on every boot and binds its user store
   * late; while that store is unset the revoker returns 0. `false` ⇒ the
   * preview warns `sessions_not_revoked` although the revoker is wired.
   * Absent ⇒ a wired revoker counts as able.
   */
  sessionsRevocable?: () => boolean;
  /**
   * ADR 0186 / ADR 0417 — positions of typed workflow results that name the
   * person by e-mail lose their person fields with a user purge. Resolved per
   * call (the Conductor is wired after this router). Absent ⇒ not reached.
   */
  workflowResults?: () => WorkflowResultPurge | undefined;
  /** The e-mail addresses of these accounts (`users.email`), for `workflowResults`. */
  accountEmails?: (accountIds: readonly string[]) => Promise<string[]>;
  /** ADR 0300 — directory mail and UPN of the people with these AAD object ids
   *  (the ids of the person's Teams identities), for `workflowResults`. */
  directoryAddresses?: (aadObjectIds: readonly string[]) => Promise<string[]>;
}

/** A warning the UI translates: `adminDangerZone.warnings.<code>`. */
export interface PurgeWarning {
  code:
    | 'kg_not_modelled'
    | 'kg_history_unsupported'
    | 'user_axis_kg_only'
    | 'user_axis_scratch_only'
    | 'audit_unavailable'
    | 'audit_update_failed'
    | 'reseed_failed'
    | 'user_selector_resolved'
    | 'user_unknown'
    | 'user_layers_unsupported'
    | 'generated_files_pending'
    | 'sessions_not_revoked'
    /** ADR 0417 — typed workflow results that kept changing during the purge. */
    | 'workflow_results_skipped'
    /** ADR 0426 — plugins whose tables nobody declared; tables the purge skipped;
     *  prose columns it does not search; attachment files that stayed. */
    | 'plugin_data_undeclared'
    | 'plugin_data_unreachable'
    | 'plugin_free_text_not_searched'
    | 'plugin_files_left'
    /** ADR 0426 — a count of the plan failed (timeout, privilege); the delete still runs. */
    | 'plugin_count_failed'
    /** ADR 0426 — a plugin's current declaration is not stored yet; the purge used the stored one. */
    | 'plugin_data_declarations_pending'
    /** ADR 0426 D6 — a plugin's ledger or the catalog's migration evidence
     *  could not be read; the purge runs without it. */
    | 'plugin_ledger_unreadable'
    | 'plugin_evidence_unavailable';
  params?: Record<string, string>;
}

interface PurgePlan {
  scratchTargets: string[];
  mkFilter: MemorableKnowledgePurgeFilter | null;
  chatFilter: ChatHistoryPurgeFilter | null;
  reseedEntries: string[];
  /** #1840/#1843 — the person a `user` selector names, when it names one. */
  user: ResolvedPurgeUser | null;
  /** #1986 — the generated-file records the purge releases. */
  generated: GeneratedObjectFilter | null;
  /** #2292 — the person's accounts (`users.id` of their `web` identities),
   *  read before the identity step deletes the links. */
  accountIds: readonly string[];
  /** ADR 0417 — the person's e-mail addresses (`email` identities, account
   *  e-mails), read before the identity step; they find workflow positions. */
  personEmails: readonly string[];
  /** ADR 0426 — the plugin layer (`user` axis), resolved with the rest. */
  plugin: PluginLayerPlan | null;
}

/**
 * The KG filters for an axis. `null` for team/channel: no KG column models
 * that scoping yet, and a fabricated filter would delete the wrong rows.
 *
 * For `user` the selector is the idaria user id, as an MK `aclOwner` and as
 * the chat nodes' `user_id`; the graph widens both to the person's
 * channel ids (AAD object id, `<kind>:<id>`, #2279). The scratch half
 * reads the same selector as a context key unless it is a user id, which is
 * why {@link userAxisWarning} reports a half that matched nothing.
 */
function kgFilters(
  axis: MemoryPurgeAxis,
  selector: string,
  tenantId: string,
  actorIdariaUserId?: string,
): Pick<PurgePlan, 'mkFilter' | 'chatFilter'> {
  switch (axis) {
    case 'all':
      return { mkFilter: { tenantId }, chatFilter: { tenantId } };
    case 'agent':
      return {
        mkFilter: { tenantId, originAgent: selector },
        chatFilter: { tenantId, agentSlug: selector },
      };
    case 'user':
      // #1842 — `aclOwner` erases the owner: shared entries are de-owned.
      return {
        mkFilter: {
          tenantId,
          aclOwner: selector,
          ...(actorIdariaUserId ? { actorIdariaUserId } : {}),
        },
        chatFilter: { tenantId, userId: selector },
      };
    case 'team':
    case 'channel':
      return { mkFilter: null, chatFilter: null };
  }
}

function userAxisWarning(
  scratch: number,
  kg: number,
): PurgeWarning | undefined {
  if ((scratch > 0) === (kg > 0)) return undefined;
  return { code: scratch === 0 ? 'user_axis_kg_only' : 'user_axis_scratch_only' };
}

/**
 * The service's typed error code, when it carried one. Surfacing it instead of
 * a blanket `memory_purge_failed` is what lets the Danger-Zone UI tell a
 * mistyped selector (`invalid_selector`) apart from a store failure.
 */
function errorCode(err: unknown): string | undefined {
  if (err === null || typeof err !== 'object' || !('code' in err)) return undefined;
  const code = (err as { code: unknown }).code;
  // Only the service's own snake_case codes; a driver's code (Postgres
  // `23503`, Node `ENOENT`) is not part of this API.
  return typeof code === 'string' && SERVICE_ERROR_CODE.test(code) ? code : undefined;
}

const SERVICE_ERROR_CODE = /^[a-z][a-z_]*$/;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Who is purging — from the session, never from the body; the one actor
 *  rule of `admin_audit` (C07). A session that yields neither id nor email
 *  cannot be attributed, so it cannot purge. */
function actorOf(req: Request): MemoryPurgeActor | null {
  const actor = auditActorFromRequest(req);
  return actor.id || actor.email ? actor : null;
}

/** Selection identity a preview token is bound to. */
function selectionKey(axis: MemoryPurgeAxis, selector: string, reseed: boolean): string {
  return JSON.stringify([axis, axis === 'all' ? '' : selector, axis === 'all' && reseed]);
}

/**
 * Preview tokens: proof that `POST /preview` ran for this exact selection a
 * short while ago. Process-local by design — the kernel runs as a single
 * process, and a restart between preview and delete just asks for a new
 * preview. Single use: a successful audit start consumes it.
 */
class PreviewTokens {
  private readonly tokens = new Map<string, { key: string; expiresAt: number }>();

  constructor(private readonly now: () => number) {}

  issue(key: string): { token: string; expiresAt: number } {
    const now = this.now();
    for (const [token, entry] of this.tokens) {
      if (entry.expiresAt <= now) this.tokens.delete(token);
    }
    const token = randomBytes(24).toString('base64url');
    const expiresAt = now + PREVIEW_TOKEN_TTL_MS;
    this.tokens.set(token, { key, expiresAt });
    return { token, expiresAt };
  }

  valid(token: string | undefined, key: string): boolean {
    if (!token) return false;
    const entry = this.tokens.get(token);
    return entry !== undefined && entry.key === key && entry.expiresAt > this.now();
  }

  consume(token: string): void {
    this.tokens.delete(token);
  }
}

const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * #2292 — the person's accounts (`users.id`): their `web` identities, plus
 * the selector itself when it was read as an account id (a KG without
 * `listUserChannelIdentities` still reaches that one). Only uuid-shaped ids:
 * `users.id` is a uuid, and anything else could not name an account.
 */
function accountIdsOf(
  user: ResolvedPurgeUser | null,
  selector: string,
  identities: readonly UserChannelIdentity[],
): string[] {
  const ids = new Set(identities.filter((i) => i.channelKind === 'web').map((i) => i.channelUserId));
  if (user?.via === 'account_id') ids.add(selector.trim());
  return [...ids].filter((id) => ACCOUNT_ID.test(id));
}

export function createMemoryPurgeRouter(deps: MemoryPurgeDeps): Router {
  const router = Router();
  const tenantId = deps.tenantId ?? 'default';
  const auditStore =
    deps.auditStore ??
    (deps.graphPool ? createMemoryPurgeAuditStore(deps.graphPool) : undefined);
  const tokens = new PreviewTokens(deps.now ?? Date.now);

  /** The ONE selection both endpoints act on. Throws the service's typed
   *  errors (`selector_required`, `invalid_selector`). */
  async function planPurge(
    axis: MemoryPurgeAxis,
    selector: string,
    reseed: boolean,
    actorIdariaUserId?: string,
  ): Promise<PurgePlan> {
    const reseedEntries =
      axis === 'all' && reseed && deps.seedDir ? await bundledSeedEntries(deps.seedDir) : [];
    const scratchTargets = await resolvePurgeTargets(deps.store, axis, selector, {
      reseedEntries,
    });
    const user = axis === 'user' ? await resolveUserSelector(deps.knowledgeGraph, selector) : null;
    // #1840 — an account id or channel identity reaches the person's member
    // notes too, the same trees their idaria user id selects.
    const extraSelectors = user && user.idariaUserId !== selector ? [user.idariaUserId] : [];
    // #2293 — and the per-channel context trees of every identity linked to
    // the person (`/memories/contexts/<agent>/user/<kind>~<id>`), in one run.
    const identities =
      user && user.via !== 'unresolved'
        ? ((await deps.knowledgeGraph?.listUserChannelIdentities?.(user.idariaUserId)) ?? [])
        : [];
    for (const identity of identities) {
      extraSelectors.push(`${identity.channelKind}~${identity.channelUserId}`);
    }
    for (const extra of extraSelectors) {
      for (const target of await resolvePurgeTargets(deps.store, 'user', extra)) {
        if (!scratchTargets.includes(target)) scratchTargets.push(target);
      }
    }
    const accountIds = accountIdsOf(user, selector, identities);
    const personEmails = user ? await personEmailsOf(identities, accountIds) : [];
    // ADR 0426 — what the person left in plugin tables and plugin memory trees.
    const plugin =
      axis === 'user'
        ? await planPluginLayer(deps, deps.store, {
            selector,
            ...(user ? { idariaUserId: user.idariaUserId } : {}),
            identities,
            accountIds,
            emails: personEmails,
          })
        : null;
    for (const target of plugin?.memoryTargets ?? []) {
      if (!scratchTargets.includes(target)) scratchTargets.push(target);
    }
    const base = {
      scratchTargets,
      reseedEntries,
      user,
      accountIds,
      personEmails,
      plugin,
      generated: null,
      ...kgFilters(axis, user?.idariaUserId ?? selector, tenantId, actorIdariaUserId),
    };
    return { ...base, generated: generatedFilter(axis, base) };
  }

  /** #1986 — which generated-file records a purge releases. */
  function generatedFilter(axis: MemoryPurgeAxis, plan: PurgePlan): GeneratedObjectFilter | null {
    if (axis === 'all') return { all: true };
    if (axis === 'user' && plan.user) return { ownerIdariaUserId: plan.user.idariaUserId };
    return null;
  }

  /**
   * ADR 0417 — the person's addresses, compared without case: their accounts'
   * e-mails, every linked channel identity whose id is an address (`email`
   * identities), and the directory mail and UPN behind each Teams identity
   * (`teams:<AAD object id>`, ADR 0300), also of a deprovisioned person.
   */
  async function personEmailsOf(
    identities: readonly UserChannelIdentity[],
    accountIds: readonly string[],
  ): Promise<string[]> {
    const emails = identities.map((i) => i.channelUserId).filter((id) => id.includes('@'));
    if (accountIds.length > 0 && deps.accountEmails) emails.push(...(await deps.accountEmails(accountIds)));
    const objectIds = identities.filter((i) => i.channelKind === 'teams').map((i) => i.channelUserId);
    if (objectIds.length > 0 && deps.directoryAddresses) emails.push(...(await deps.directoryAddresses(objectIds)));
    return [...new Set(emails.map((e) => e.trim().toLowerCase()).filter((e) => e.includes('@')))];
  }

  /** ADR 0417 — what the purge would strip from typed workflow results. */
  async function workflowResultCounts(
    plan: PurgePlan,
  ): Promise<Pick<MemoryPurgeCounts, 'workflowPositions' | 'workflowMessages'>> {
    const workflowResults = deps.workflowResults?.();
    if (!workflowResults || plan.personEmails.length === 0) return {};
    const counts = await workflowResults.count(plan.personEmails);
    return { workflowPositions: counts.positions, workflowMessages: counts.messages };
  }

  function userDataDeps(): Parameters<typeof countUserData>[0] {
    const processMemory = deps.processMemory?.();
    return {
      ...(deps.knowledgeGraph ? { kg: deps.knowledgeGraph } : {}),
      ...(processMemory ? { processMemory } : {}),
      ...(deps.directSends ? { directSends: deps.directSends } : {}),
      ...(deps.turnUploads ? { turnUploads: deps.turnUploads } : {}),
      ...((): { workflowLabels?: WorkflowLabelReaderPurge } => {
        const workflowLabels = deps.workflowLabels?.();
        return workflowLabels ? { workflowLabels } : {};
      })(),
    };
  }

  /** The person's datasets, processes and identity nodes go with them. Also
   *  for a uuid without a cluster: datasets and processes are keyed by the raw
   *  id, so a person whose identity an earlier purge removed (and who kept
   *  writing under the stale session id) is still reached. */
  function erasesUserData(plan: PurgePlan): plan is PurgePlan & { user: ResolvedPurgeUser } {
    return plan.user !== null;
  }

  /** The KG's chat-history primitives, when its provider has both. */
  function historyPrimitives(): Required<
    Pick<KnowledgeGraph, 'countChatHistory' | 'purgeChatHistory'>
  > | null {
    const kg = deps.knowledgeGraph;
    if (!kg?.countChatHistory || !kg.purgeChatHistory) return null;
    return {
      countChatHistory: kg.countChatHistory.bind(kg),
      purgeChatHistory: kg.purgeChatHistory.bind(kg),
    };
  }

  async function countPlan(plan: PurgePlan): Promise<MemoryPurgeCounts> {
    const kg = deps.knowledgeGraph;
    const history = historyPrimitives();
    const mk = kg && plan.mkFilter ? await kg.countMemorableKnowledge(plan.mkFilter) : undefined;
    return {
      scratch: plan.scratchTargets.length,
      kg: mk?.count ?? 0,
      kgDeowned: mk?.deowned ?? 0,
      kgExcerpts: mk?.excerpts ?? 0,
      chat:
        history && plan.chatFilter
          ? (await history.countChatHistory(plan.chatFilter)).count
          : 0,
      ...(erasesUserData(plan)
        ? await countUserData(userDataDeps(), plan.user.idariaUserId)
        : { datasets: 0, processes: 0, identity: 0 }),
      generatedFiles:
        deps.generatedObjects && plan.generated
          ? (await deps.generatedObjects.count(plan.generated)).objects
          : 0,
      ...(await workflowResultCounts(plan)),
      ...(plan.accountIds.length > 0 ? { sessionsRevoked: plan.accountIds.length } : {}),
      ...plannedPluginCounts(plan.plugin),
    };
  }

  /** Runs the three layers in order, filling `deleted` as each finishes, so
   *  a failure part-way still reports what is already gone. */
  async function executePlan(plan: PurgePlan, deleted: MemoryPurgeCounts): Promise<void> {
    const kg = deps.knowledgeGraph;
    const history = historyPrimitives();
    // ADR 0426 (owner decision 4) — the plugin layer runs FIRST, in one
    // transaction. A failure there rolls it back and throws before any other
    // layer deleted anything; the purge can be repeated.
    if (plan.plugin) {
      const outcome =
        plan.plugin.data && deps.pluginPersonData
          ? await deps.pluginPersonData.execute(plan.plugin.data, plan.plugin.values)
          : null;
      Object.assign(deleted, executedPluginCounts(plan.plugin, outcome));
    }
    deleted.scratch = await deletePurgeTargets(deps.store, plan.scratchTargets);
    // The plugins' memory paths are scratch targets: deleted only now.
    if (plan.plugin) deleted.pluginMemoryPaths = plan.plugin.memoryTargets.length;
    if (kg && plan.mkFilter) {
      const mk = await kg.purgeMemorableKnowledge(plan.mkFilter);
      deleted.kg = mk.deletedNodes;
      deleted.kgDeowned = mk.deownedNodes ?? 0;
      deleted.kgExcerpts = mk.deletedExcerpts ?? 0;
    }
    if (history && plan.chatFilter) {
      deleted.chat = (
        await history.purgeChatHistory(plan.chatFilter)
      ).deletedNodes;
    }
    // #1986 — before the identity step; the records are keyed by the raw id.
    if (deps.generatedObjects && plan.generated) {
      const released = await deps.generatedObjects.release(plan.generated);
      deleted.generatedFiles = released.deleted;
      deleted.generatedPending = released.pending;
    }
    // ADR 0417 — before the identity step, like the files: keyed by the e-mails
    // the plan read while the identities still existed.
    const workflowResults = deps.workflowResults?.();
    if (workflowResults && plan.personEmails.length > 0) {
      const removed = await workflowResults.purge(plan.personEmails);
      deleted.workflowPositions = removed.positions;
      deleted.workflowMessages = removed.messages;
      if (removed.skippedRows) deleted.workflowRowsSkipped = removed.skippedRows;
    }
    if (erasesUserData(plan)) {
      const userData: UserDataCounts = { datasets: 0, processes: 0, identity: 0 };
      try {
        await purgeUserData(userDataDeps(), plan.user.idariaUserId, userData);
      } finally {
        Object.assign(deleted, userData);
      }
    }
    // #2292 — last: an open web session would otherwise keep the deleted
    // idaria user id through every renewal until a real sign-in.
    if (plan.accountIds.length > 0) {
      deleted.sessionsRevoked = deps.revokeAccountSessions
        ? await deps.revokeAccountSessions(plan.accountIds)
        : 0;
    }
  }

  function planWarnings(
    axis: MemoryPurgeAxis,
    counts: MemoryPurgeCounts,
    plan?: PurgePlan,
  ): PurgeWarning[] {
    const warnings: PurgeWarning[] = [];
    const user = plan?.user;
    if (user && user.via !== 'idaria_user_id' && user.via !== 'unresolved') {
      warnings.push({
        code: 'user_selector_resolved',
        params: { via: user.via, idariaUserId: user.idariaUserId },
      });
    }
    if (user?.via === 'unresolved') warnings.push({ code: 'user_unknown' });
    if ((counts.generatedPending ?? 0) > 0) {
      warnings.push({ code: 'generated_files_pending', params: { count: String(counts.generatedPending) } });
    }
    if ((counts.workflowRowsSkipped ?? 0) > 0) {
      warnings.push({ code: 'workflow_results_skipped', params: { count: String(counts.workflowRowsSkipped) } });
    }
    if (plan && erasesUserData(plan)) {
      const missing = unsupportedUserLayers(userDataDeps());
      if (missing.length > 0) {
        warnings.push({ code: 'user_layers_unsupported', params: { layers: missing.join(', ') } });
      }
    }
    if (
      plan &&
      plan.accountIds.length > 0 &&
      (!deps.revokeAccountSessions || deps.sessionsRevocable?.() === false)
    ) {
      warnings.push({ code: 'sessions_not_revoked' });
    }
    if (axis === 'team' || axis === 'channel') {
      warnings.push({ code: 'kg_not_modelled', params: { axis } });
    } else if (deps.knowledgeGraph && !historyPrimitives()) {
      warnings.push({ code: 'kg_history_unsupported' });
    }
    if (axis === 'user') {
      const graphSide =
        counts.kg +
        counts.chat +
        (counts.kgDeowned ?? 0) +
        (counts.datasets ?? 0) +
        (counts.processes ?? 0) +
        (counts.identity ?? 0);
      const w = userAxisWarning(counts.scratch, graphSide);
      if (w) warnings.push(w);
    }
    warnings.push(...pluginWarnings(counts, plan?.plugin ?? null));
    if (!auditStore) warnings.push({ code: 'audit_unavailable' });
    return warnings;
  }

  // Dry-run preview — counts what a purge WOULD remove without mutating
  // anything, and arms a delete of the same selection.
  router.post('/preview', async (req: Request, res: Response) => {
    const parsed = PurgePreviewBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request', issues: parsed.error.issues });
      return;
    }
    const { axis, reseed = false } = parsed.data;
    const selector = (parsed.data.selector ?? '').trim();
    try {
      const plan = await planPurge(axis, selector, reseed);
      const counts = await countPlan(plan);
      const { token, expiresAt } = tokens.issue(selectionKey(axis, selector, reseed));
      res.json({
        scratchCount: counts.scratch,
        kgCount: counts.kg,
        kgDeownedCount: counts.kgDeowned ?? 0,
        kgExcerptCount: counts.kgExcerpts ?? 0,
        chatHistoryCount: counts.chat,
        datasetCount: counts.datasets ?? 0,
        processCount: counts.processes ?? 0,
        identityCount: counts.identity ?? 0,
        generatedFileCount: counts.generatedFiles ?? 0,
        sessionAccountCount: counts.sessionsRevoked ?? 0,
        workflowPositionCount: counts.workflowPositions ?? 0,
        workflowMessageCount: counts.workflowMessages ?? 0,
        // ADR-0420 — only when the send log was counted (user axis, a log the
        // backend can reach); absent otherwise, which is not zero.
        ...(counts.directSends !== undefined ? { directSendCount: counts.directSends } : {}),
        // ADR-0415 — likewise only when counted.
        ...(counts.turnUploads !== undefined ? { turnUploadCount: counts.turnUploads } : {}),
        // ADR 0438 — likewise only when counted.
        ...(counts.workflowLabels !== undefined ? { workflowLabelRowCount: counts.workflowLabels } : {}),
        ...(plan.user ? { resolvedUser: plan.user } : {}),
        ...pluginPreviewBody(counts, plan.plugin),
        reseedEntries: plan.reseedEntries,
        warnings: planWarnings(axis, counts, plan),
        previewToken: token,
        previewExpiresAt: new Date(expiresAt).toISOString(),
      });
    } catch (err) {
      const code = errorCode(err);
      if (!code) {
        answerInternalError(
          res,
          { code: 'memory_purge_preview_failed', text: READ_FAILED_TEXT, extra: { error: 'memory_purge_preview_failed' } },
          err,
          'memory-purge',
        );
        return;
      }
      res.status(400).json({ error: code, message: errorMessage(err) });
    }
  });

  // Destructive purge.
  router.delete('/', async (req: Request, res: Response) => {
    const parsed = PurgeBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request', issues: parsed.error.issues });
      return;
    }
    const { axis, confirm, previewToken, reseed = false } = parsed.data;
    const rawSelector = parsed.data.selector ?? '';
    const selector = rawSelector.trim();

    // Server-side type-to-confirm: 'all' demands the fixed phrase; every
    // other axis demands the selector be re-typed verbatim.
    //
    // "Verbatim" means the string the ADMINISTRATOR typed, never the `ctxKey` the
    // purge service derives from it. Confirming against the derived key would
    // make the gesture unperformable (the administrator cannot type a sha256 stem)
    // and would silently accept two different selectors that normalise to one
    // key — the confirmation must guard the input, not the normalisation.
    const expected = axis === 'all' ? CONFIRM_ALL : rawSelector;
    if (confirm !== expected || (axis !== 'all' && selector.length === 0)) {
      res.status(400).json({ error: 'confirmation_mismatch' });
      return;
    }

    const key = selectionKey(axis, selector, reseed);
    if (!previewToken || !tokens.valid(previewToken, key)) {
      res.status(409).json({
        error: 'preview_required',
        message: 'run a preview of this exact selection first (preview tokens expire after 10 minutes)',
      });
      return;
    }
    // Spent before the first await: two concurrent DELETEs with one token
    // must not both pass. Any later refusal asks for a fresh preview.
    tokens.consume(previewToken);

    const actor = actorOf(req);
    if (!actor) {
      res.status(401).json({ error: 'auth.required', message: 'login required' });
      return;
    }

    let plan: PurgePlan;
    let planned: MemoryPurgeCounts;
    try {
      plan = await planPurge(axis, selector, reseed, sessionOf(req)?.idaria_user_id);
      planned = await countPlan(plan);
    } catch (err) {
      const code = errorCode(err);
      if (!code) {
        // Planning only reads: nothing was deleted.
        answerInternalError(
          res,
          { code: 'memory_purge_failed', text: READ_FAILED_TEXT, extra: { error: 'memory_purge_failed' } },
          err,
          'memory-purge',
        );
        return;
      }
      res.status(400).json({ error: code, message: errorMessage(err) });
      return;
    }

    // Audit BEFORE deleting: a purge that cannot be recorded does not run.
    let auditId: string | undefined;
    if (auditStore) {
      try {
        auditId = await auditStore.recordStart({
          actor,
          axis,
          selector: axis === 'all' ? null : selector,
          reseed: axis === 'all' && reseed,
          planned: { ...planned, reseedEntries: plan.reseedEntries },
        });
      } catch (err) {
        // Refused: nothing was deleted.
        answerInternalError(
          res,
          { code: 'audit_write_failed', text: WRITE_FAILED_TEXT, extra: { error: 'audit_write_failed' } },
          err,
          'memory-purge',
        );
        return;
      }
    } else {
      console.warn(
        `[memory-purge] no audit store — purge axis=${axis} by ${actor.email ?? actor.id} is NOT recorded`,
      );
    }
    const deleted: MemoryPurgeCounts = {
      scratch: 0,
      kg: 0,
      kgDeowned: 0,
      kgExcerpts: 0,
      chat: 0,
      datasets: 0,
      processes: 0,
      identity: 0,
      generatedFiles: 0,
    };
    try {
      await executePlan(plan, deleted);
    } catch (err) {
      if (auditStore && auditId) {
        await auditStore
          .recordOutcome(auditId, { status: 'failed', deleted, error: errorMessage(err) })
          .catch((auditErr: unknown) => {
            console.error('[memory-purge] audit outcome write failed:', errorMessage(auditErr));
          });
      }
      if (!(err instanceof PluginDataPurgeError)) {
        answerInternalError(
          res,
          { code: 'memory_purge_failed', text: CHANGE_FAILED_TEXT, extra: { error: 'memory_purge_failed' } },
          err,
          'memory-purge',
        );
        return;
      }
      // ADR 0426 — a plugin's lock is held elsewhere: nothing was deleted, try again.
      res.status(err.code === PLUGIN_DATA_BUSY ? 409 : 500).json({ error: err.code, message: err.message });
      return;
    }

    const warnings = planWarnings(axis, deleted, plan);
    let reseededFiles: number | undefined;
    let reseedError: string | undefined;
    if (plan.reseedEntries.length > 0 && deps.seedDir) {
      try {
        reseededFiles = await reseedMemory(deps.store, deps.seedDir);
      } catch (err) {
        reseedError = `reseed_failed: ${errorMessage(err)}`;
        console.error('[memory-purge] re-seed failed:', errorMessage(err));
        warnings.push({ code: 'reseed_failed' });
      }
    }

    if (axis === 'all' && deps.syncDurableRules) {
      await deps.syncDurableRules().catch((err: unknown) => {
        console.error('[memory-purge] rule sync failed:', errorMessage(err));
      });
    }

    if (auditStore && auditId) {
      try {
        await auditStore.recordOutcome(auditId, {
          status: 'completed',
          deleted,
          ...(reseedError ? { error: reseedError } : {}),
        });
      } catch (err) {
        console.error('[memory-purge] audit outcome write failed:', errorMessage(err));
        warnings.push({ code: 'audit_update_failed', params: { auditId } });
      }
    }

    res.json({
      scratchDeleted: deleted.scratch,
      kgDeleted: deleted.kg,
      kgDeowned: deleted.kgDeowned ?? 0,
      kgExcerptsDeleted: deleted.kgExcerpts ?? 0,
      chatHistoryDeleted: deleted.chat,
      datasetsDeleted: deleted.datasets ?? 0,
      processesDeleted: deleted.processes ?? 0,
      identityDeleted: deleted.identity ?? 0,
      generatedFilesDeleted: deleted.generatedFiles ?? 0,
      sessionsRevoked: deleted.sessionsRevoked ?? 0,
      workflowPositionsCleared: deleted.workflowPositions ?? 0,
      workflowMessagesCleared: deleted.workflowMessages ?? 0,
      ...(deleted.directSends !== undefined ? { directSendsDeleted: deleted.directSends } : {}),
      ...(deleted.turnUploads !== undefined ? { turnUploadsDeleted: deleted.turnUploads } : {}),
      ...(deleted.workflowLabels !== undefined ? { workflowLabelRowsCleared: deleted.workflowLabels } : {}),
      ...pluginDeleteBody(deleted, plan.plugin),
      ...(reseededFiles !== undefined ? { reseededFiles } : {}),
      ...(auditId ? { auditId } : {}),
      warnings,
    });
  });

  return router;
}
