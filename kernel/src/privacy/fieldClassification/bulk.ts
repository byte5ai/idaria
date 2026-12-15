/**
 * Field classification — bulk accept of the open suggestions (admin).
 *
 * GET  /bulk/preview?status=suggested&tool=&scope=&ids=
 *        what a confirm with the same parameters would write:
 *        `{ count, limit, byReason: { known_non_personal, haiku }, byTool,
 *        items: [{ id, toolName, scope, fieldPath, entry, reasonCode }] }`
 * POST /bulk/confirm   `{ ids }` or `{ filter: { status?, tool?, scope? } }`
 *        (at most one; neither = every open suggestion). Every candidate is
 *        re-validated against the LIVE classification: only status exactly
 *        `suggested` with a formable entry is applied. Under the plugin lock:
 *        a batch row, decision `confirm` with the batch id and one audit row
 *        per field in one step, then ONE config write. At most
 *        `BULK_CONFIRM_LIMIT` per call;
 *        the rest is reported as `remaining`.
 *        → `{ batchId, applied: [{ id, toolName, scope, fieldPath, entry }],
 *           skipped: [{ id, reason }], remaining }`
 * GET  /bulk/latest    `{ batch: { id, createdAt, actorEmail, count } | null }`
 * POST /bulk/:batchId/undo   only the latest batch not undone yet (409
 *        `not_latest_batch` / `already_undone`): removes exactly the entries
 *        it wrote that are still listed and still owned by its decision
 *        (others skipped `not_present` / `not_owned`; `stale` when its decision
 *        changed between the removal and the decision write), decision `revert`.
 *        Every decision write here is compare-and-set over the decision read.
 *        → `{ batchId, reverted: [{ id, entry }], skipped: [{ id, reason }] }`
 */

import type { Request, Response, Router } from 'express';
import { z } from 'zod';

import { auditActorFromRequest, type AdminAuditLog } from '../../auth/adminAuditLog.js';
import { assertSignedIn, signedInEmail } from '../../auth/signedInUser.js';
import { createKeyedMutex } from '../../platform/keyedMutex.js';
import type { Transaction } from '../../platform/transaction.js';
import { ConfigEditConflict, type NonPersonalFieldsEditor } from './configEditor.js';
import {
  appendConfigEntry,
  configCoverage,
  configEntryOf,
  fieldAuditTarget,
  isValidFieldIdentity,
  removeConfigEntry,
  type DecisionBasis,
  type FieldReason,
  type FieldStatus,
  type ModelVerdictSummary,
} from './engine.js';
import { cachedVerdicts, liveStatus } from './live.js';
import type { CandidateDecision, FieldCandidate, FieldClassificationStore } from './store.js';

export const BULK_CONFIRM_LIMIT = 500;
const MAX_IDS = 5000;
const AUDIT_ACTION = 'privacy.field_classification';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type BulkSkipReason =
  | 'not_suggested'
  | 'person_model'
  | 'detector_hit'
  | 'conflict'
  | 'no_scope'
  | 'invalid_field'
  | 'already_covered'
  | 'stale';

export type BulkReasonCode = 'known_non_personal' | 'haiku';

/** ADR 0482 — runs `work` as one step (one transaction when the kernel has
 *  Postgres; `tx` is undefined without one). */
export type StepRunner = <T>(work: (tx: Transaction | undefined) => Promise<T>) => Promise<T>;

export interface BulkRouteContext {
  readonly store: FieldClassificationStore;
  readonly editor: NonPersonalFieldsEditor;
  readonly rawConfig: () => string | undefined;
  readonly listable: (filter?: { toolName?: string }) => Promise<FieldCandidate[]>;
  readonly runStep: StepRunner;
  /** The audit row inside the step: a failed write rolls the step back. */
  readonly auditInStep: (
    entry: Parameters<AdminAuditLog['record']>[0],
    tx: Transaction | undefined,
  ) => Promise<void>;
  readonly now: () => Date;
}

const filterSchema = z
  .object({
    status: z.literal('suggested').optional(),
    tool: z.string().min(1).max(200).optional(),
    scope: z.string().min(1).max(200).optional(),
  })
  .strict();

const confirmSchema = z
  .object({
    ids: z.array(z.string().regex(UUID_RE)).min(1).max(MAX_IDS).optional(),
    filter: filterSchema.optional(),
  })
  .strict()
  .refine((b) => b.ids === undefined || b.filter === undefined, {
    message: 'at most one of ids and filter',
  });

const previewQuerySchema = z.object({
  status: z.literal('suggested').optional(),
  tool: z.string().min(1).max(200).optional(),
  scope: z.string().min(1).max(200).optional(),
  ids: z.string().max(MAX_IDS * 37).optional(),
});

interface Selection {
  readonly ids?: readonly string[];
  readonly tool?: string;
  readonly scope?: string;
}

interface Eligible {
  readonly candidate: FieldCandidate;
  readonly entry: string;
  readonly reasonCode: BulkReasonCode;
}

interface Validation {
  readonly eligible: Eligible[];
  readonly skipped: { id: string; reason: BulkSkipReason }[];
}

/** Why a live status other than `suggested` is skipped. */
function skipReasonOf(status: FieldStatus, reasons: readonly FieldReason[]): BulkSkipReason {
  if (status === 'confirmed' || status === 'confirmed_conflict' || status === 'auto_approved') {
    return 'already_covered';
  }
  const codes = new Set(reasons.map((r) => r.code));
  if (codes.has('person_model')) return 'person_model';
  if (codes.has('identity_hit') || codes.has('name_hit') || codes.has('name_near_miss')) {
    return 'detector_hit';
  }
  if (codes.has('conflicting_targets')) return 'conflict';
  if (codes.has('no_scope')) return 'no_scope';
  return 'not_suggested';
}

function reasonCodeOf(reasons: readonly FieldReason[]): BulkReasonCode {
  return reasons.some((r) => r.code === 'known_non_personal') ? 'known_non_personal' : 'haiku';
}

/** Re-validate the selected candidates against the live classification. */
async function validate(ctx: BulkRouteContext, selection: Selection): Promise<Validation> {
  const all = await ctx.listable(selection.tool !== undefined ? { toolName: selection.tool } : {});
  const verdicts: Map<string, ModelVerdictSummary> = await cachedVerdicts(ctx.store, all, ctx.now());
  const config = ctx.rawConfig();
  const skipped: { id: string; reason: BulkSkipReason }[] = [];
  let candidates: FieldCandidate[];
  if (selection.ids !== undefined) {
    const byId = new Map(all.map((c) => [c.id, c]));
    candidates = [];
    for (const id of new Set(selection.ids)) {
      const c = byId.get(id) ?? (await ctx.store.get(id));
      if (c === undefined) skipped.push({ id, reason: 'stale' });
      else candidates.push(c);
    }
  } else {
    candidates = all.filter((c) => selection.scope === undefined || c.scope === selection.scope);
  }
  const eligible: Eligible[] = [];
  for (const c of candidates) {
    if (!isValidFieldIdentity(c)) {
      skipped.push({ id: c.id, reason: 'invalid_field' });
      continue;
    }
    const shown = liveStatus(c, config, verdicts);
    if (shown.status !== 'suggested') {
      // A filter selects the open suggestions; only explicit ids report why
      // the others are skipped.
      if (selection.ids !== undefined) skipped.push({ id: c.id, reason: skipReasonOf(shown.status, shown.reasons) });
      continue;
    }
    eligible.push({ candidate: c, entry: configEntryOf(c), reasonCode: reasonCodeOf(shown.reasons) });
  }
  return { eligible, skipped };
}

function itemOf(e: Pick<Eligible, 'candidate' | 'entry'>): { id: string; toolName: string; scope: string; fieldPath: string; entry: string } {
  return {
    id: e.candidate.id,
    toolName: e.candidate.toolName,
    scope: e.candidate.scope,
    fieldPath: e.candidate.fieldPath,
    entry: e.entry,
  };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function sendFailure(res: Response, err: unknown, label: string, code: string): void {
  if (err instanceof ConfigEditConflict) {
    res.status(409).json(err.body);
    return;
  }
  console.error(`[privacy-fields] ${label} failed:`, errorText(err));
  res.status(500).json({ error: code });
}

export function registerBulkRoutes(router: Router, ctx: BulkRouteContext): void {
  router.get('/bulk/preview', async (req: Request, res: Response) => {
    const parsed = previewQuerySchema.safeParse(req.query);
    const ids = parsed.success ? parsed.data.ids?.split(',').map((s) => s.trim()).filter((s) => s.length > 0) : [];
    if (!parsed.success || (ids !== undefined && ids.some((id) => !UUID_RE.test(id)))) {
      res.status(400).json({ error: 'invalid_query' });
      return;
    }
    try {
      const { eligible } = await validate(ctx, {
        ...(ids !== undefined ? { ids } : {}),
        ...(parsed.data.tool !== undefined ? { tool: parsed.data.tool } : {}),
        ...(parsed.data.scope !== undefined ? { scope: parsed.data.scope } : {}),
      });
      const byReason: Record<BulkReasonCode, number> = { known_non_personal: 0, haiku: 0 };
      const byTool: Record<string, number> = {};
      for (const e of eligible) {
        byReason[e.reasonCode] += 1;
        byTool[e.candidate.toolName] = (byTool[e.candidate.toolName] ?? 0) + 1;
      }
      res.json({
        count: eligible.length,
        limit: BULK_CONFIRM_LIMIT,
        byReason,
        byTool,
        items: eligible.map((e) => ({ ...itemOf(e), reasonCode: e.reasonCode })),
      });
    } catch (err) {
      sendFailure(res, err, 'bulk preview', 'field_classification_query_failed');
    }
  });

  router.post('/bulk/confirm', async (req: Request, res: Response) => {
    assertSignedIn(req);
    const parsed = confirmSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_input', detail: parsed.error.issues });
      return;
    }
    const { ids, filter } = parsed.data;
    try {
      const validation = await validate(ctx, {
        ...(ids !== undefined ? { ids } : {}),
        ...(filter?.tool !== undefined ? { tool: filter.tool } : {}),
        ...(filter?.scope !== undefined ? { scope: filter.scope } : {}),
      });
      const selected = validation.eligible.slice(0, BULK_CONFIRM_LIMIT);
      const remaining = validation.eligible.length - selected.length;
      const result = await applyConfirmBatch(
        ctx,
        req,
        selected.map((e) => ({ candidate: e.candidate, entry: e.entry, statusBefore: 'suggested' })),
      );
      res.json({ ...result, skipped: [...validation.skipped, ...result.skipped], remaining });
    } catch (err) {
      sendFailure(res, err, 'bulk confirm', 'field_classification_bulk_failed');
    }
  });

  router.get('/bulk/latest', async (_req: Request, res: Response) => {
    try {
      const batch = await ctx.store.latestOpenBulkBatch();
      res.json({
        batch:
          batch !== undefined
            ? {
                id: batch.id,
                createdAt: batch.createdAt,
                actorEmail: batch.actorEmail,
                count: batch.entries.length,
              }
            : null,
      });
    } catch (err) {
      sendFailure(res, err, 'bulk latest', 'field_classification_query_failed');
    }
  });

  // One undo at a time, from the latest-batch check to its end: the batch is
  // marked undone only in the undo's last step, and a second undo admitted
  // before it would pass the same checks and repeat the removal.
  const withUndoLock = createKeyedMutex();

  router.post('/bulk/:batchId/undo', async (req: Request, res: Response) => {
    const admin = signedInEmail(req);
    const batchId = String(req.params['batchId'] ?? '');
    if (!UUID_RE.test(batchId)) {
      res.status(400).json({ error: 'invalid_id' });
      return;
    }
    try {
      await withUndoLock('undo', async () => {
        const batch = await ctx.store.getBulkBatch(batchId);
        if (batch === undefined) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        if (batch.undoneAt !== null) {
          res.status(409).json({ error: 'already_undone' });
          return;
        }
        const latest = await ctx.store.latestOpenBulkBatch();
        if (latest?.id !== batchId) {
          res.status(409).json({ error: 'not_latest_batch' });
          return;
        }
        await undoBatch(ctx, req, res, admin, batch.id, batch.entries);
      });
    } catch (err) {
      sendFailure(res, err, 'bulk undo', 'field_classification_bulk_undo_failed');
    }
  });
}

async function undoBatch(
  ctx: BulkRouteContext,
  req: Request,
  res: Response,
  admin: string,
  batchId: string,
  entries: readonly { candidateId: string; entry: string }[],
): Promise<void> {
  const actor = auditActorFromRequest(req);
  const skipped: { id: string; reason: 'not_present' | 'not_owned' | 'stale' }[] = [];
  const removed: { candidate: FieldCandidate; entry: string }[] = [];
  // ADR 0482 — the entries leave the setting (the installed-plugin registry
  // file, outside the step) first; the batch's undone mark, the revert
  // decisions and their audit rows are then one step under the setting's
  // lock. The batch is marked only in that step, so a kernel that stops
  // before it commits leaves the batch open for a retry. A step that fails
  // puts the entries back: an error means nothing changed.
  const { result } = await ctx.editor.editThen(
    // Ownership is read inside the plugin lock, right before the removal.
    async (before) => {
      let next = before;
      for (const e of entries) {
        const candidate = await ctx.store.get(e.candidateId);
        // Still this batch's: its confirm, not a later decision.
        if (
          candidate === undefined ||
          candidate.decision?.action !== 'confirm' ||
          candidate.decision.batchId !== batchId
        ) {
          skipped.push({ id: e.candidateId, reason: 'not_owned' });
          continue;
        }
        if (!configCoverage(next, candidate).exact) {
          skipped.push({ id: candidate.id, reason: 'not_present' });
          continue;
        }
        next = removeConfigEntry(next, candidate);
        removed.push({ candidate, entry: e.entry });
      }
      return next;
    },
    async (change) => {
      const at = ctx.now().toISOString();
      const verdicts = await cachedVerdicts(
        ctx.store,
        removed.map((r) => r.candidate),
        ctx.now(),
      );
      return ctx.runStep(async (tx) => {
        // Undone meanwhile by an undo this process did not serialize.
        if (!(await ctx.store.markBulkBatchUndone(batchId, admin, ctx.now(), tx))) {
          throw new ConfigEditConflict({ error: 'already_undone' });
        }
        const stale: string[] = [];
        const done: { id: string; entry: string }[] = [];
        for (const { candidate, entry } of removed) {
          const decision: CandidateDecision = {
            action: 'revert',
            fingerprint: candidate.fingerprint,
            byId: actor.id ?? null,
            byEmail: actor.email ?? null,
            at,
            batchId,
          };
          const shown = liveStatus(candidate, change.after, verdicts, decision);
          const saved = await ctx.store.saveDecision(
            candidate.id,
            decision,
            shown.status,
            { decision: candidate.decision, fingerprint: candidate.fingerprint },
            tx,
          );
          if (!saved) {
            // Decided anew meanwhile: that decision stands (the entry is out —
            // fail safe, masked).
            stale.push(candidate.id);
            continue;
          }
          done.push({ id: candidate.id, entry });
          await ctx.auditInStep(
            {
              actor,
              action: AUDIT_ACTION,
              target: fieldAuditTarget(candidate),
              before: { status: 'confirmed' },
              after: {
                decision: 'revert',
                status: shown.status,
                batchId,
                entry,
                plugin: change.shieldId,
              },
            },
            tx,
          );
        }
        return { done, stale };
      });
    },
  );
  for (const id of result.stale) skipped.push({ id, reason: 'stale' });
  res.json({ batchId, reverted: result.done, skipped });
}

/** One field a confirm batch writes, with the status it was shown in. */
export interface BatchItem {
  readonly candidate: FieldCandidate;
  readonly entry: string;
  readonly statusBefore: FieldStatus;
}

export interface BatchResult {
  readonly batchId: string | null;
  readonly applied: ReturnType<typeof itemOf>[];
  readonly skipped: { id: string; reason: BulkSkipReason }[];
}

/**
 * Write `items` as ONE bulk batch: a batch row (the latest batch can be
 * undone, `POST /bulk/:batchId/undo`), decision `confirm` with the batch id —
 * and the `basis` of `origin` (ADR 0430; the audit row also names the
 * declaring plugin) — per field, compare-and-set over the decision read, one
 * audit row per field, and one config write. A field covered meanwhile is
 * skipped (`already_covered`), one decided anew meanwhile (`stale`) gets no
 * entry. Shared by the bulk accept and the take-over of a plugin's
 * declaration (`declaredRoutes.ts`).
 *
 * ADR 0482 — the setting is the installed-plugin registry file and cannot
 * join the step, so the order decides what a kernel that stops in between
 * leaves behind. The step commits first and the entries follow from it: a
 * stop before the commit changes nothing, a stop after it leaves the fields
 * decided but masked (shown as open again), never an entry without the batch
 * that can undo it. The plugin lock is held from the coverage check to the
 * setting write, so an individual decision on one of the fields waits and
 * then sees this batch's decision.
 */
export async function applyConfirmBatch(
  ctx: BulkRouteContext,
  req: Request,
  items: readonly BatchItem[],
  origin: { readonly basis: DecisionBasis; readonly declaredBy?: string } | undefined = undefined,
): Promise<BatchResult> {
  const basis = origin?.basis;
  const actor = auditActorFromRequest(req);
  return ctx.editor.locked(async (setting) => {
    const skipped: { id: string; reason: BulkSkipReason }[] = [];
    const added: BatchItem[] = [];
    let planned = setting.value;
    for (const e of items) {
      // Covered meanwhile (another admin, a recompute): not this batch's.
      if (configCoverage(planned, e.candidate).covered) {
        skipped.push({ id: e.candidate.id, reason: 'already_covered' });
        continue;
      }
      planned = appendConfigEntry(planned, e.candidate);
      added.push(e);
    }
    if (added.length === 0) return { batchId: null, applied: [], skipped };

    const at = ctx.now().toISOString();
    const { batchId, confirmed, failed } = await ctx.runStep(async (tx) => {
      const id = await ctx.store.createBulkBatch(
        {
          actorId: actor.id ?? null,
          actorEmail: actor.email ?? null,
          entries: added.map((e) => ({ candidateId: e.candidate.id, entry: e.entry })),
        },
        tx,
      );
      const written: { item: BatchItem; decision: CandidateDecision }[] = [];
      const lost: BatchItem[] = [];
      for (const e of added) {
        const decision: CandidateDecision = {
          action: 'confirm',
          fingerprint: e.candidate.fingerprint,
          byId: actor.id ?? null,
          byEmail: actor.email ?? null,
          at,
          batchId: id,
          ...(basis !== undefined ? { basis } : {}),
        };
        // Compare-and-set over the decision the validation read: a
        // recompute or another admin deciding meanwhile wins.
        const saved = await ctx.store.saveDecision(
          e.candidate.id,
          decision,
          'confirmed',
          { decision: e.candidate.decision, fingerprint: e.candidate.fingerprint },
          tx,
        );
        if (!saved) {
          lost.push(e);
          continue;
        }
        written.push({ item: e, decision });
        await ctx.auditInStep(
          {
            actor,
            action: AUDIT_ACTION,
            target: fieldAuditTarget(e.candidate),
            before: { status: e.statusBefore },
            after: {
              decision: 'confirm',
              status: 'confirmed',
              batchId: id,
              entry: e.entry,
              plugin: setting.shieldId,
              ...(basis !== undefined ? { basis } : {}),
              ...(origin?.declaredBy !== undefined ? { declaredBy: origin.declaredBy } : {}),
            },
          },
          tx,
        );
      }
      return { batchId: id, confirmed: written, failed: lost };
    });
    for (const e of failed) skipped.push({ id: e.candidate.id, reason: 'stale' });

    if (confirmed.length > 0) {
      try {
        await setting.edit((current) =>
          confirmed.reduce(
            // The settings form writes without the lock: an entry it added
            // meanwhile is not doubled.
            (next, c) =>
              configCoverage(next, c.item.candidate).covered ? next : appendConfigEntry(next, c.item.candidate),
            current,
          ),
        );
      } catch (err) {
        await withdrawBatch(ctx, actor, signedInEmail(req), batchId, confirmed, setting.shieldId);
        throw err;
      }
    }
    return { batchId, applied: confirmed.map((c) => itemOf(c.item)), skipped };
  });
}

/**
 * The setting write after a committed batch failed: the fields stay masked,
 * so the rows that call them confirmed are taken back in a second step — the
 * batch closed, each decision put back to the one before (unless decided anew
 * meanwhile) with an audit row saying so. Best effort: when this step fails
 * too, the rows stand for masked fields and the page shows them open again.
 */
async function withdrawBatch(
  ctx: BulkRouteContext,
  actor: ReturnType<typeof auditActorFromRequest>,
  admin: string,
  batchId: string,
  confirmed: readonly { item: BatchItem; decision: CandidateDecision }[],
  shieldId: string,
): Promise<void> {
  try {
    await ctx.runStep(async (tx) => {
      await ctx.store.markBulkBatchUndone(batchId, admin, ctx.now(), tx);
      for (const { item, decision } of confirmed) {
        const { candidate } = item;
        const restored = await ctx.store.saveDecision(
          candidate.id,
          candidate.decision,
          candidate.status,
          { decision, fingerprint: candidate.fingerprint },
          tx,
        );
        if (!restored) continue;
        await ctx.auditInStep(
          {
            actor,
            action: AUDIT_ACTION,
            target: fieldAuditTarget(candidate),
            before: { status: 'confirmed' },
            after: {
              withdrawn: 'confirm',
              reason: 'setting_write_failed',
              status: candidate.status,
              batchId,
              entry: item.entry,
              plugin: shieldId,
            },
          },
          tx,
        );
      }
    });
  } catch (err) {
    console.error('[privacy-fields] withdrawing a bulk batch after a failed setting write failed:', errorText(err));
  }
}
