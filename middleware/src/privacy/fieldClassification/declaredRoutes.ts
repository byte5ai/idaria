/**
 * ADR 0430 — the admin routes for plugin-declared non-personal columns
 * (`declared.ts` holds the rules).
 *
 * GET  /declared
 *        every plugin whose registered tools declare columns:
 *        `{ plugins: [{ pluginId, tools: [{ toolName, fields }], open,
 *        needsOverride: [{ id, toolName, scope, fieldPath, status }],
 *        covered, withdrawn, notSeenYet }] }` — `open` are the fields one
 *        take-over would apply, `needsOverride` the declared fields the
 *        classifier rates personal (released one by one, with an override).
 *        Names, counts and field identities only, never a value.
 * POST /declared/:pluginId/accept
 *        take the plugin's declaration over: every declared field of its
 *        tools whose LIVE status is `suggested` or `needs_clarification`, as
 *        one bulk batch with decision basis `plugin_declared` (undoable via
 *        `POST /bulk/:batchId/undo` while it is the latest batch). At most
 *        `BULK_CONFIRM_LIMIT` per call, the rest is `remaining`.
 *        → `{ batchId, applied, skipped: [{ id, reason }], remaining }`
 *        where a skipped `personal` field needs the override.
 */

import type { Request, Response, Router } from 'express';

import {
  BULK_CONFIRM_LIMIT,
  applyConfirmBatch,
  type BatchItem,
  type BulkRouteContext,
} from './bulk.js';
import { ConfigEditConflict } from './configEditor.js';
import {
  declaringPlugins,
  withDeclaration,
  type DeclarationLookup,
  type DeclaringToolSource,
} from './declared.js';
import { configEntryOf, isValidFieldIdentity, type FieldStatus } from './engine.js';
import { cachedVerdicts, liveStatus } from './live.js';
import type { FieldCandidate } from './store.js';

/** Live statuses a take-over applies. */
const TAKE_OVER_STATUSES: ReadonlySet<FieldStatus> = new Set(['suggested', 'needs_clarification']);
const COVERED: ReadonlySet<FieldStatus> = new Set([
  'confirmed',
  'confirmed_conflict',
  'auto_approved',
]);
const MAX_PLUGIN_ID_LENGTH = 200;
/** Plugin ids as the catalog writes them (`@idaria/integration-odoo`, `de.byte5.x`). */
const PLUGIN_ID_GRAMMAR = /^[a-z0-9@][a-z0-9@._/-]*$/iu;

export type DeclaredSkipReason =
  'personal' | 'already_covered' | 'admin_decided' | 'auto_revoked' | 'invalid_field';

export interface DeclaredRouteContext extends BulkRouteContext {
  readonly declarations: DeclarationLookup;
  readonly declaringTools: DeclaringToolSource;
}

interface Classified {
  readonly candidate: FieldCandidate;
  readonly status: FieldStatus;
  readonly declaredByPlugin: boolean;
}

function skipReasonOf(status: FieldStatus): DeclaredSkipReason {
  if (status === 'personal') return 'personal';
  if (COVERED.has(status)) return 'already_covered';
  if (status === 'auto_revoked') return 'auto_revoked';
  return 'admin_decided';
}

/** The plugin's declared candidates with their live status (declaration and
 *  decision basis laid over). */
async function classifiedOf(ctx: DeclaredRouteContext, pluginId: string): Promise<Classified[]> {
  const all = (await ctx.listable()).filter(
    (c) => ctx.declarations(c.toolName)?.pluginId === pluginId,
  );
  const verdicts = await cachedVerdicts(ctx.store, all, ctx.now());
  const config = ctx.rawConfig();
  return all.map((candidate) => {
    const shown = withDeclaration(
      liveStatus(candidate, config, verdicts),
      candidate,
      ctx.declarations,
    );
    return {
      candidate,
      status: shown.status,
      declaredByPlugin:
        ctx.declarations(candidate.toolName)?.fields.has(candidate.fieldPath) === true,
    };
  });
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function registerDeclaredRoutes(router: Router, ctx: DeclaredRouteContext): void {
  router.get('/declared', async (_req: Request, res: Response) => {
    try {
      const plugins = [];
      for (const [pluginId, plugin] of declaringPlugins(ctx.declaringTools)) {
        const classified = await classifiedOf(ctx, pluginId);
        const declared = classified.filter((c) => c.declaredByPlugin);
        const seen = new Set(
          declared.map((c) => `${c.candidate.toolName}\u0000${c.candidate.fieldPath}`),
        );
        let notSeenYet = 0;
        for (const [toolName, fields] of plugin.tools) {
          for (const field of fields) if (!seen.has(`${toolName}\u0000${field}`)) notSeenYet += 1;
        }
        plugins.push({
          pluginId,
          tools: [...plugin.tools].map(([toolName, fields]) => ({
            toolName,
            fields: [...fields].sort(),
          })),
          open: declared.filter(
            (c) => TAKE_OVER_STATUSES.has(c.status) && isValidFieldIdentity(c.candidate),
          ).length,
          needsOverride: declared
            .filter((c) => c.status === 'personal')
            .map((c) => ({
              id: c.candidate.id,
              toolName: c.candidate.toolName,
              scope: c.candidate.scope,
              fieldPath: c.candidate.fieldPath,
              status: c.status,
            })),
          covered: declared.filter((c) => COVERED.has(c.status)).length,
          withdrawn: classified.filter(
            (c) =>
              c.status === 'confirmed_conflict' &&
              c.candidate.decision?.basis === 'plugin_declared' &&
              !c.declaredByPlugin,
          ).length,
          notSeenYet,
        });
      }
      plugins.sort((a, b) => a.pluginId.localeCompare(b.pluginId));
      res.json({ plugins });
    } catch (err) {
      console.error('[privacy-fields] declared list failed:', errorText(err));
      res.status(500).json({ error: 'field_classification_query_failed' });
    }
  });

  router.post('/declared/:pluginId/accept', async (req: Request, res: Response) => {
    const pluginId = String(req.params['pluginId'] ?? '');
    if (
      pluginId.length === 0 ||
      pluginId.length > MAX_PLUGIN_ID_LENGTH ||
      !PLUGIN_ID_GRAMMAR.test(pluginId)
    ) {
      res.status(400).json({ error: 'invalid_plugin' });
      return;
    }
    try {
      if (!declaringPlugins(ctx.declaringTools).has(pluginId)) {
        res.status(404).json({ error: 'no_declaration' });
        return;
      }
      const skipped: { id: string; reason: DeclaredSkipReason }[] = [];
      const eligible: BatchItem[] = [];
      for (const c of await classifiedOf(ctx, pluginId)) {
        if (!c.declaredByPlugin) continue;
        if (!isValidFieldIdentity(c.candidate)) {
          skipped.push({ id: c.candidate.id, reason: 'invalid_field' });
          continue;
        }
        if (!TAKE_OVER_STATUSES.has(c.status)) {
          skipped.push({ id: c.candidate.id, reason: skipReasonOf(c.status) });
          continue;
        }
        eligible.push({
          candidate: c.candidate,
          entry: configEntryOf(c.candidate),
          statusBefore: c.status,
        });
      }
      const selected = eligible.slice(0, BULK_CONFIRM_LIMIT);
      const result = await applyConfirmBatch(ctx, req, selected, 'plugin_declared');
      res.json({
        ...result,
        skipped: [...skipped, ...result.skipped],
        remaining: eligible.length - selected.length,
      });
    } catch (err) {
      if (err instanceof ConfigEditConflict) {
        res.status(409).json(err.body);
        return;
      }
      console.error('[privacy-fields] declared accept failed:', errorText(err));
      res.status(500).json({ error: 'field_classification_declared_accept_failed' });
    }
  });
}
