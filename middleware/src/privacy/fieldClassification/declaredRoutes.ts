/**
 * ADR 0430 — the admin routes for plugin-declared non-personal columns
 * (`declared.ts` holds the rules).
 *
 * GET  /declared
 *        every plugin whose registered tools declare columns, or that still
 *        has fields taken over from a declaration it withdrew:
 *        `{ plugins: [{ pluginId, tools: [{ toolName, fields }], open,
 *        openFields, needsOverride, needsReview, covered, withdrawn,
 *        notSeenYet }] }` — `openFields` (`open` their count) are the fields
 *        a take-over would apply, `needsOverride` the declared fields the
 *        classifier rates personal (released one by one, with an override),
 *        `needsReview` declared fields whose sampled values looked name-like
 *        (`name_near_miss`; the admin confirms them one by one). Field refs
 *        are `{ id, toolName, scope, fieldPath, status }`. Names, counts and
 *        field identities only, never a value.
 * POST /declared/:pluginId/accept   `{ ids }`
 *        take the plugin's declaration over for exactly the fields the admin
 *        saw (`ids` from `openFields`): each one whose LIVE status is still
 *        `suggested` or `needs_clarification` — no name near-miss, no drift
 *        since an admin's or the recompute's decision, not reverted by an
 *        admin — and that the plugin still declares, as one bulk batch with
 *        decision basis `plugin_declared` (undoable via
 *        `POST /bulk/:batchId/undo` while it is the latest batch). At most
 *        `BULK_CONFIRM_LIMIT` per call, the rest is `remaining`.
 *        → `{ batchId, applied, skipped: [{ id, reason }], remaining }`
 *        where a skipped `personal` field needs the override and a
 *        `detector_hit` field the admin's own confirm.
 */

import type { Request, Response, Router } from 'express';
import { z } from 'zod';

import { assertSignedIn } from '../../auth/signedInUser.js';
import {
  BULK_CONFIRM_LIMIT,
  applyConfirmBatch,
  sendFailure,
  type BatchItem,
  type BulkRouteContext,
} from './bulk.js';
import {
  declaringPlugins,
  withDeclaration,
  type DeclarationLookup,
  type DeclaringToolSource,
} from './declared.js';
import {
  configEntryOf,
  isValidFieldIdentity,
  type FieldReason,
  type FieldStatus,
  type ModelVerdictSummary,
} from './engine.js';
import { cachedVerdicts, isRatedPersonal, liveStatus } from './live.js';
import type { FieldCandidate } from './store.js';

/** Live statuses a take-over applies. */
const TAKE_OVER_STATUSES: ReadonlySet<FieldStatus> = new Set(['suggested', 'needs_clarification']);
/** Statuses whose field the setting already covers (as in `routes.ts`). */
const COVERED: ReadonlySet<FieldStatus> = new Set([
  'confirmed',
  'confirmed_conflict',
  'auto_approved',
]);
const MAX_PLUGIN_ID_LENGTH = 200;
const MAX_IDS = 5000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Plugin ids as the catalog writes them (`@idaria/integration-odoo`, `de.byte5.x`). */
const PLUGIN_ID_GRAMMAR = /^[a-z0-9@][a-z0-9@._/-]*$/iu;

const acceptSchema = z
  .object({ ids: z.array(z.string().regex(UUID_RE)).min(1).max(MAX_IDS) })
  .strict();

export type DeclaredSkipReason =
  | 'personal'
  | 'detector_hit'
  | 'already_covered'
  | 'admin_decided'
  | 'auto_revoked'
  | 'not_declared'
  | 'invalid_field';

export interface DeclaredRouteContext extends BulkRouteContext {
  readonly declarations: DeclarationLookup;
  readonly declaringTools: DeclaringToolSource;
}

interface Classified {
  readonly candidate: FieldCandidate;
  readonly pluginId: string;
  readonly status: FieldStatus;
  readonly reasons: readonly FieldReason[];
  readonly declared: boolean;
  /** Rated personal: `personal`, or revoked while its base is personal. */
  readonly ratedPersonal: boolean;
}

/** Why a declared field is not taken over; undefined = it is. */
function skipReasonOf(c: Classified): DeclaredSkipReason | undefined {
  if (!isValidFieldIdentity(c.candidate)) return 'invalid_field';
  if (c.ratedPersonal) return 'personal';
  if (COVERED.has(c.status)) return 'already_covered';
  if (c.status === 'auto_revoked') return 'auto_revoked';
  if (!TAKE_OVER_STATUSES.has(c.status)) return 'admin_decided';
  // A decision the field drifted away from, or an admin's revert: the
  // admin has looked at this field before; a take-over does not overrule.
  if (
    c.reasons.some((r) => r.code === 'changed_since_decision') ||
    c.candidate.decision?.action === 'revert'
  ) {
    return 'admin_decided';
  }
  // The sampled values looked name-like: the admin decides one by one. Read
  // from the sample itself — the engine names a near-miss only on a field
  // it would otherwise suggest.
  if (
    c.candidate.sampleVerdict?.c1 === 'near-miss' ||
    c.reasons.some((r) => r.code === 'name_near_miss')
  ) {
    return 'detector_hit';
  }
  return undefined;
}

/** Every listable candidate of a registered plugin tool, with its live
 *  status (declaration and decision basis laid over). One list read, one
 *  verdict read. */
async function classifyAll(ctx: DeclaredRouteContext, onlyPlugin?: string): Promise<Classified[]> {
  const all = (await ctx.listable()).filter((c) => {
    const owner = ctx.declarations(c.toolName)?.pluginId;
    return owner !== undefined && (onlyPlugin === undefined || owner === onlyPlugin);
  });
  const verdicts: Map<string, ModelVerdictSummary> = await cachedVerdicts(
    ctx.store,
    all,
    ctx.now(),
  );
  const config = ctx.rawConfig();
  return all.map((candidate) => {
    const declaration = ctx.declarations(candidate.toolName)!;
    const shown = withDeclaration(
      liveStatus(candidate, config, verdicts),
      candidate,
      ctx.declarations,
    );
    return {
      candidate,
      pluginId: declaration.pluginId,
      status: shown.status,
      reasons: shown.reasons,
      declared: declaration.fields.has(candidate.fieldPath),
      ratedPersonal: isRatedPersonal(shown.status, candidate, verdicts),
    };
  });
}

function isWithdrawn(c: Classified): boolean {
  return c.reasons.some((r) => r.code === 'declaration_withdrawn');
}

function fieldRef(c: Classified): Record<string, string> {
  return {
    id: c.candidate.id,
    toolName: c.candidate.toolName,
    scope: c.candidate.scope,
    fieldPath: c.candidate.fieldPath,
    status: c.status,
  };
}

function summaryOf(
  pluginId: string,
  tools: ReadonlyMap<string, ReadonlySet<string>>,
  classified: readonly Classified[],
): Record<string, unknown> {
  const declared = classified.filter((c) => c.declared);
  const seen = new Set(
    declared.map((c) => `${c.candidate.toolName}\u0000${c.candidate.fieldPath}`),
  );
  let notSeenYet = 0;
  for (const [toolName, fields] of tools) {
    for (const field of fields) if (!seen.has(`${toolName}\u0000${field}`)) notSeenYet += 1;
  }
  const withReason = declared.map((c) => ({ c, reason: skipReasonOf(c) }));
  const openFields = withReason.filter((r) => r.reason === undefined).map((r) => fieldRef(r.c));
  return {
    pluginId,
    tools: [...tools].map(([toolName, fields]) => ({ toolName, fields: [...fields].sort() })),
    open: openFields.length,
    openFields,
    needsOverride: withReason.filter((r) => r.reason === 'personal').map((r) => fieldRef(r.c)),
    needsReview: withReason.filter((r) => r.reason === 'detector_hit').map((r) => fieldRef(r.c)),
    covered: declared.filter((c) => COVERED.has(c.status)).length,
    withdrawn: classified.filter(isWithdrawn).length,
    notSeenYet,
  };
}

export function registerDeclaredRoutes(router: Router, ctx: DeclaredRouteContext): void {
  router.get('/declared', async (_req: Request, res: Response) => {
    try {
      const declaring = declaringPlugins(ctx.declaringTools);
      const byPlugin = new Map<string, Classified[]>();
      for (const c of await classifyAll(ctx)) {
        byPlugin.set(c.pluginId, [...(byPlugin.get(c.pluginId) ?? []), c]);
      }
      // A plugin that now declares nothing still shows what it withdrew.
      const ids = new Set([
        ...declaring.keys(),
        ...[...byPlugin].filter(([, list]) => list.some(isWithdrawn)).map(([id]) => id),
      ]);
      const plugins = [...ids]
        .sort((a, b) => a.localeCompare(b))
        .map((id) => summaryOf(id, declaring.get(id)?.tools ?? new Map(), byPlugin.get(id) ?? []));
      res.json({ plugins });
    } catch (err) {
      sendFailure(res, err, 'declared list', 'field_classification_query_failed');
    }
  });

  router.post('/declared/:pluginId/accept', async (req: Request, res: Response) => {
    assertSignedIn(req);
    const pluginId = String(req.params['pluginId'] ?? '');
    if (
      pluginId.length === 0 ||
      pluginId.length > MAX_PLUGIN_ID_LENGTH ||
      !PLUGIN_ID_GRAMMAR.test(pluginId)
    ) {
      res.status(400).json({ error: 'invalid_plugin' });
      return;
    }
    const parsed = acceptSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_input', detail: parsed.error.issues });
      return;
    }
    try {
      if (!declaringPlugins(ctx.declaringTools).has(pluginId)) {
        res.status(404).json({ error: 'no_declaration' });
        return;
      }
      const wanted = new Set(parsed.data.ids);
      const skipped: { id: string; reason: DeclaredSkipReason }[] = [];
      const eligible: BatchItem[] = [];
      const found = new Set<string>();
      for (const c of await classifyAll(ctx, pluginId)) {
        if (!wanted.has(c.candidate.id)) continue;
        found.add(c.candidate.id);
        // The admin saw it declared; the plugin may have withdrawn it since.
        const reason = c.declared ? skipReasonOf(c) : 'not_declared';
        if (reason !== undefined) {
          skipped.push({ id: c.candidate.id, reason });
          continue;
        }
        eligible.push({
          candidate: c.candidate,
          entry: configEntryOf(c.candidate),
          statusBefore: c.status,
        });
      }
      for (const id of wanted) if (!found.has(id)) skipped.push({ id, reason: 'not_declared' });
      const selected = eligible.slice(0, BULK_CONFIRM_LIMIT);
      const result = await applyConfirmBatch(ctx, req, selected, {
        basis: 'plugin_declared',
        declaredBy: pluginId,
      });
      res.json({
        ...result,
        skipped: [...skipped, ...result.skipped],
        remaining: eligible.length - selected.length,
      });
    } catch (err) {
      sendFailure(res, err, 'declared accept', 'field_classification_declared_accept_failed');
    }
  });
}
