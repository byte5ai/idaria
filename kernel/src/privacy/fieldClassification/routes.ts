/**
 * Field classification (#1556 follow-up, contract v2) — the admin API.
 * Mounted behind `requireAuth` at `/api/v1/admin/privacy/field-classification`
 * by `index.ts`. Every authenticated session is an admin session (there is
 * no non-admin login), so `requireAuth` IS the admin gate — including for
 * the real-value preview below. Should a non-admin role ever exist, this
 * router (the preview first) needs an explicit admin check.
 *
 * GET  /?status=&tool=   candidates (one per tool + scope + field) with their
 *                        status shown NOW (the current `non_personal_fields`
 *                        value and the admin decisions laid over the last
 *                        recompute), counts per status, how many changed
 *                        since this admin's last visit
 * POST /:id/decision     confirm | reject | keep_masked | revert
 * GET  /:id/preview      the REAL buffered values (admin only, read from the
 *                        kernel-only `privacyFieldSamples` service, audited
 *                        as `privacy.field_preview`, never logged) plus the
 *                        stored shape-masked strings as a fallback; for an
 *                        uploaded dataset (`query_dataset`) masked only —
 *                        its rows belong to the uploading user
 * GET  /legacy           legacy entries (`tool:field`, `*:field`, `field` —
 *                        they apply to every model) and the fields each covers
 * POST /legacy/convert   replace one legacy entry by scoped entries for the
 *                        fields it covers — except fields whose base status
 *                        is personal (`skippedPersonal`): they are masked
 *                        afterwards and the admin decides about them
 * POST /recompute        run a recompute pass now; `?dryRun=1` runs nothing
 *                        and writes nothing — it reports what the
 *                        auto-approval WOULD approve on the stored
 *                        candidates (counts per basis / tool / source and a
 *                        sample of field names, never a value)
 * GET  /bulk/preview, POST /bulk/confirm, GET /bulk/latest,
 * POST /bulk/:batchId/undo   bulk accept of the open suggestions (`bulk.ts`)
 * GET  /declared, POST /declared/:pluginId/accept
 *                        columns plugins declare not personal and taking a
 *                        plugin's declaration over (ADR 0430,
 *                        `declaredRoutes.ts`)
 *
 * Override (ADR 0430): a field the classifier rates `personal` takes
 * `confirm` only with `override: true` in the body — the admin's explicit
 * "release anyway". It writes the scoped entry like any confirm, records the
 * decision with basis `admin_override` and an audit row
 * `privacy.field_override` carrying the reason codes it overrode. Without
 * the flag the confirm stays 409 `action_not_allowed` (`overridable: true`).
 * The identity booster (C0) and a tool's `piiFields` still mask whatever the
 * setting says.
 *
 * Only `confirm`, `revert`, `legacy/convert` and the bulk routes write
 * config (the recompute's auto-approval writes too, `autoApprovePass.ts`),
 * all through the one shared editor (`configEditor.ts`): confirm
 * appends exactly one scoped entry (`<tool>:<scope>/<field>`,
 * `dataset:<id>/<column>`), revert removes it, through the installed-registry
 * update the `PATCH /admin/runtime/installed/:id/config` route uses,
 * serialized per plugin. A `confirm` on a field the setting already covers
 * (`confirmed_conflict`) only acknowledges: it records the decision on the
 * current fingerprint and leaves the setting untouched. A field that cannot
 * be written as exactly one scoped entry is refused (409 `invalid_field`).
 * An `auto_approved` field takes `confirm` (the admin owns it from then on;
 * no write) or `revert` (removes the entry; the field is never auto-approved
 * again); an `auto_revoked` one `confirm` (unless the field is personal now),
 * `reject` or `keep_masked`.
 * Every decision and conversion writes an audit row
 * (`privacy.field_classification`). Only the preview response carries field
 * values, and nothing here logs them. Every response is `Cache-Control:
 * no-store` — the preview's real values must not land in a browser or proxy
 * cache, and the lists change with every decision.
 */

import { Router, type Request, type Response } from 'express';
import { z } from 'zod';

import {
  PRIVACY_FIELD_SAMPLES_SERVICE_NAME,
  PRIVACY_REDACT_SERVICE_NAME,
  type PrivacyFieldSampleService,
  type PrivacyShieldService,
} from '@idaria/plugin-api';
import { DATASET_TOOL } from '@idaria/plugin-privacy-shield/dist/nonPersonalFields.js';

import { auditActorFromRequest, type AdminAuditLog } from '../../auth/adminAuditLog.js';
import { assertSignedIn } from '../../auth/signedInUser.js';
import type { InstalledRegistry } from '../../plugins/installedRegistry.js';
import type { PluginCatalog } from '../../plugins/manifestLoader.js';
import type { RunInTransaction, Transaction } from '../../platform/transaction.js';
import { autoApproveDryRun } from './autoApprovePass.js';
import { registerBulkRoutes, type StepRunner } from './bulk.js';
import {
  declarationLookupFrom,
  declaringPluginOf,
  withDeclaration,
  type DeclarationLookup,
  type DeclaringToolSource,
} from './declared.js';
import { registerDeclaredRoutes } from './declaredRoutes.js';
import {
  ConfigEditConflict,
  createNonPersonalFieldsEditor,
  type ConfigChange,
  type NonPersonalFieldsEditor,
} from './configEditor.js';
import {
  DECISION_ACTIONS,
  FIELD_STATUSES,
  InvalidFieldEntryError,
  appendConfigEntry,
  configCoverage,
  configEntryOf,
  fieldAuditTarget,
  isValidFieldIdentity,
  legacyEntries,
  legacyEntryCovers,
  removeConfigEntry,
  replaceLegacyEntry,
  type AdminDecisionAction,
  type CandidateKey,
  type DecisionAction,
  type FieldReason,
  type FieldStatus,
  type ModelVerdictSummary,
} from './engine.js';
import { NON_PERSONAL_FIELDS_KEY, readNonPersonalFieldsConfig } from './shieldConfig.js';
import { baseOf, cachedVerdicts, fieldVisitorKey, isRatedPersonal, liveStatus, subjectOf } from './live.js';
import { PREVIEW_LIMIT, fieldKeyOf, type RecomputeResult } from './recompute.js';
import { sameDecision, type CandidateDecision, type FieldCandidate, type FieldClassificationStore } from './store.js';

export { fieldAuditTarget, liveStatus };

export const FIELD_CLASSIFICATION_AUDIT_ACTION = 'privacy.field_classification';
export const FIELD_PREVIEW_AUDIT_ACTION = 'privacy.field_preview';
/** ADR 0430 — an admin released a field the classifier rates personal. */
export const FIELD_OVERRIDE_AUDIT_ACTION = 'privacy.field_override';
/** Real values shown per preview open. */
export const ADMIN_SAMPLE_LIMIT = 10;
/** How long `POST /recompute` waits for the pass before answering. */
const RECOMPUTE_WAIT_MS = 20_000;

export interface FieldClassificationRouteDeps {
  readonly store: FieldClassificationStore;
  readonly installedRegistry: Pick<InstalledRegistry, 'list' | 'get' | 'updateConfig'>;
  readonly catalog?: Pick<PluginCatalog, 'get'>;
  readonly serviceRegistry: { get<T>(name: string): T | undefined };
  /** Without an audit log the preview shows no real value (it must be
   *  audited) — only the masked fallback. */
  readonly audit?: Pick<AdminAuditLog, 'record'>;
  readonly recompute: () => Promise<RecomputeResult | undefined>;
  /** The shared `non_personal_fields` writer (`index.ts` passes the one the
   *  recompute's auto-approval uses, so their writes share the plugin lock).
   *  Absent → one of its own. */
  readonly editor?: NonPersonalFieldsEditor;
  /** ADR 0430 — the kernel's tool registry, read for the columns plugins
   *  declare not personal. Absent → no declaration is shown. */
  readonly declaringTools?: DeclaringToolSource;
  /** ADR 0482 — runs a decision's rows and its audit rows as one step.
   *  Absent (in-memory store) → the writes run one after the other. */
  readonly transaction?: RunInTransaction;
  readonly now?: () => Date;
}

const listQuerySchema = z.object({
  status: z.enum(FIELD_STATUSES).optional(),
  tool: z.string().min(1).max(200).optional(),
});

const decisionSchema = z.object({
  action: z.enum(DECISION_ACTIONS),
  fingerprint: z.string().min(1).max(200),
  /** ADR 0430 — release a field rated personal; only with `confirm`. */
  override: z.literal(true).optional(),
});

const convertSchema = z.object({
  entry: z.string().trim().min(1).max(400),
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Which action an admin may take on a field in which shown status. */
const ALLOWED_ACTIONS: Readonly<Record<FieldStatus, readonly AdminDecisionAction[]>> = {
  suggested: ['confirm', 'reject', 'keep_masked'],
  needs_clarification: ['confirm', 'reject', 'keep_masked'],
  personal: ['keep_masked'],
  confirmed: ['revert'],
  // `confirm` acknowledges the conflict without touching the setting.
  confirmed_conflict: ['confirm', 'revert'],
  rejected: ['revert'],
  kept_masked: ['revert'],
  // `confirm` takes ownership (no write); `revert` removes the entry.
  auto_approved: ['confirm', 'revert'],
  // `confirm` writes the entry again — refused while the field is personal.
  auto_revoked: ['confirm', 'reject', 'keep_masked'],
};

/** Reason codes the declaration overlay adds (ADR 0430): not why a field
 *  is rated personal, so never listed as overridden. */
const OVERLAY_REASON_CODES: ReadonlySet<FieldReason['code']> = new Set([
  'plugin_declared',
  'declaration_withdrawn',
  'admin_override',
]);

/** Statuses whose field the setting already covers. */
const COVERED_STATUSES: ReadonlySet<FieldStatus> = new Set([
  'confirmed',
  'confirmed_conflict',
  'auto_approved',
]);

export interface FieldClassificationItem {
  readonly id: string;
  readonly toolName: string;
  /** An Odoo model, a dataset id, or `-`. */
  readonly scope: string;
  readonly fieldPath: string;
  /** The field's schema label where the source has one. */
  readonly label: string | null;
  readonly valueShape: string;
  readonly relationModels: readonly string[];
  readonly status: FieldStatus;
  readonly reasons: readonly FieldReason[];
  /** The scoped entry a confirm writes. */
  readonly configEntry: string;
  readonly fingerprint: string;
  /** ADR 0430 — the plugin whose tool declares this column not personal. */
  readonly declaredBy: string | null;
  /** ADR 0430 — the field is rated personal: `confirm` only with
   *  `override: true` ("release anyway"). */
  readonly overridable: boolean;
  /** `by` is the admin's e-mail (or users.id), or `system:auto-classifier`;
   *  `batchId` the bulk accept the decision belongs to. */
  readonly decision: {
    action: DecisionAction;
    by: string | null;
    at: string;
    batchId: string | null;
  } | null;
  readonly firstSeenAt: string;
  readonly lastSeenAt: string;
  readonly seenCount: number;
}

export interface LegacyCoveredField extends CandidateKey {
  readonly id: string;
  /** The scoped entry a conversion writes for this field. */
  readonly configEntry: string;
  /** The classifier rates the field personal: a conversion does NOT write
   *  its scoped entry (it is masked afterwards; the admin decides). */
  readonly personal: boolean;
}

function coveredField(
  c: FieldCandidate,
  verdicts: ReadonlyMap<string, ModelVerdictSummary>,
): LegacyCoveredField {
  return {
    id: c.id,
    toolName: c.toolName,
    scope: c.scope,
    fieldPath: c.fieldPath,
    configEntry: configEntryOf(c),
    personal: baseOf(c, verdicts).status === 'personal',
  };
}

export function toItem(
  candidate: FieldCandidate,
  shown: { status: FieldStatus; reasons: readonly FieldReason[] },
  declarations?: DeclarationLookup,
  overridable = false,
): FieldClassificationItem {
  return {
    id: candidate.id,
    toolName: candidate.toolName,
    scope: candidate.scope,
    fieldPath: candidate.fieldPath,
    label: candidate.label,
    valueShape: candidate.valueShape,
    relationModels: candidate.relationModels,
    status: shown.status,
    reasons: shown.reasons,
    configEntry: configEntryOf(candidate),
    fingerprint: candidate.fingerprint,
    declaredBy: declaringPluginOf(candidate, declarations),
    overridable,
    decision:
      candidate.decision !== null
        ? {
            action: candidate.decision.action,
            by: candidate.decision.byEmail ?? candidate.decision.byId,
            at: candidate.decision.at,
            batchId: candidate.decision.batchId ?? null,
          }
        : null,
    firstSeenAt: candidate.firstSeenAt,
    lastSeenAt: candidate.lastSeenAt,
    seenCount: candidate.seenCount,
  };
}

function emptyCounts(): Record<FieldStatus, number> {
  return Object.fromEntries(FIELD_STATUSES.map((s) => [s, 0])) as Record<FieldStatus, number>;
}

/** Statuses an admin still has to look at. */
function isOpenStatus(status: FieldStatus): boolean {
  return (
    status === 'suggested' ||
    status === 'needs_clarification' ||
    status === 'confirmed_conflict' ||
    status === 'auto_revoked'
  );
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function createFieldClassificationRoutes(deps: FieldClassificationRouteDeps): Router {
  const router = Router();
  const editor =
    deps.editor ??
    createNonPersonalFieldsEditor({
      installedRegistry: deps.installedRegistry,
      ...(deps.catalog !== undefined ? { catalog: deps.catalog } : {}),
    });
  const now = deps.now ?? (() => new Date());
  const declarations: DeclarationLookup | undefined =
    deps.declaringTools !== undefined ? declarationLookupFrom(deps.declaringTools) : undefined;
  /** The live status with the plugin's declaration laid over (ADR 0430). */
  const shownOf = (
    candidate: FieldCandidate,
    config: string | undefined,
    verdicts: ReadonlyMap<string, ModelVerdictSummary>,
    decision: CandidateDecision | null = candidate.decision,
  ): { status: FieldStatus; reasons: readonly FieldReason[] } =>
    withDeclaration(liveStatus(candidate, config, verdicts, decision), candidate, declarations, decision);
  const rawConfig = (): string | undefined =>
    readNonPersonalFieldsConfig(deps.installedRegistry, deps.catalog);
  const shield = (): PrivacyShieldService | undefined =>
    deps.serviceRegistry.get<PrivacyShieldService>(PRIVACY_REDACT_SERVICE_NAME);
  /** Real values: the kernel-only service no plugin can resolve. */
  const fieldSamples = (): PrivacyFieldSampleService | undefined =>
    deps.serviceRegistry.get<PrivacyFieldSampleService>(PRIVACY_FIELD_SAMPLES_SERVICE_NAME);

  router.use((_req: Request, res: Response, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  /** Candidates that form one scoped entry — the only ones ever shown. */
  const listable = async (filter: { toolName?: string } = {}): Promise<FieldCandidate[]> =>
    (await deps.store.list(filter)).filter((c) => isValidFieldIdentity(c));

  /**
   * Append or remove the field's scoped entry. With `ifUndecidedSince` the
   * decision the request was made on is read again inside the plugin lock,
   * before the setting changes: a bulk accept holds that lock until its
   * decisions are committed, so a request that read the field before it is
   * refused (`stale_decision`) with the entry untouched.
   */
  function writeConfigEntry(
    candidate: FieldCandidate,
    mode: 'append' | 'remove',
    opts: { readonly ifUndecidedSince?: boolean } = {},
  ): Promise<ConfigChange> {
    return editor.edit(async (before) => {
      if (opts.ifUndecidedSince === true) {
        const fresh = await deps.store.get(candidate.id);
        if (
          fresh === undefined ||
          fresh.fingerprint !== candidate.fingerprint ||
          !sameDecision(fresh.decision, candidate.decision)
        ) {
          throw new ConfigEditConflict({
            error: 'stale_decision',
            ...(fresh !== undefined ? { fingerprint: fresh.fingerprint } : {}),
          });
        }
      }
      if (mode === 'append') return appendConfigEntry(before, candidate);
      // A legacy entry applies to every model: removing the scoped entry
      // would leave the field in clear text. The page offers to convert it.
      const coverage = configCoverage(before, candidate);
      if (coverage.legacyEntry !== undefined) {
        throw new ConfigEditConflict({ error: 'covered_by_legacy', entry: coverage.legacyEntry });
      }
      return removeConfigEntry(before, candidate);
    });
  }

  /**
   * ADR 0482 — one business step: the store writes and the audit rows commit
   * together. The `non_personal_fields` setting lives in the installed-plugin registry
   * file and stays outside; the callers compensate it when the step fails.
   */
  const runStep: StepRunner = (work) =>
    deps.transaction ? deps.transaction((tx) => work(tx)) : work(undefined);
  /** The audit row inside the step: a failed write rolls the step back. */
  async function auditInStep(
    entry: Parameters<AdminAuditLog['record']>[0],
    tx: Transaction | undefined,
  ): Promise<void> {
    if (deps.audit === undefined) return;
    await deps.audit.record(entry, tx);
  }

  router.get('/', async (req: Request, res: Response) => {
    const actor = fieldVisitorKey(req);
    const parsed = listQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_query', detail: parsed.error.issues });
      return;
    }
    try {
      const candidates = await listable(
        parsed.data.tool !== undefined ? { toolName: parsed.data.tool } : {},
      );
      const verdicts = await cachedVerdicts(deps.store, candidates, now());
      const config = rawConfig();
      const lastVisit = await deps.store.lastVisit(actor);
      const counts = emptyCounts();
      let newSinceLastVisit = 0;
      const items: FieldClassificationItem[] = [];
      for (const candidate of candidates) {
        const shown = shownOf(candidate, config, verdicts);
        counts[shown.status] += 1;
        if (isOpenStatus(shown.status) && (lastVisit === null || candidate.lastStatusChangeAt > lastVisit)) {
          newSinceLastVisit += 1;
        }
        if (parsed.data.status === undefined || parsed.data.status === shown.status) {
          items.push(toItem(candidate, shown, declarations, isRatedPersonal(shown.status, candidate, verdicts)));
        }
      }
      await deps.store.markVisit(actor, now());
      res.json({
        items,
        counts,
        newSinceLastVisit,
        computedAt: await deps.store.lastComputedAt(),
      });
    } catch (err) {
      console.error('[privacy-fields] list failed:', errorText(err));
      res.status(500).json({ error: 'field_classification_query_failed' });
    }
  });

  router.post('/recompute', async (req: Request, res: Response) => {
    if (req.query['dryRun'] === '1' || req.query['dryRun'] === 'true') {
      try {
        const candidates = await listable();
        const verdicts = await cachedVerdicts(deps.store, candidates, now());
        res.json(
          autoApproveDryRun(
            candidates.map((c) => subjectOf(c, verdicts)),
            rawConfig(),
            editor.autoApproveSettings(),
          ),
        );
      } catch (err) {
        console.error('[privacy-fields] auto-approve dry run failed:', errorText(err));
        res.status(500).json({ error: 'field_classification_dry_run_failed' });
      }
      return;
    }
    try {
      const result = await Promise.race([
        deps.recompute(),
        new Promise<undefined>((resolve) => {
          setTimeout(() => resolve(undefined), RECOMPUTE_WAIT_MS).unref();
        }),
      ]);
      res.status(202).json({
        computedAt: result?.computedAt ?? (await deps.store.lastComputedAt()) ?? now().toISOString(),
      });
    } catch (err) {
      console.error('[privacy-fields] recompute failed:', errorText(err));
      res.status(500).json({ error: 'field_classification_recompute_failed' });
    }
  });

  router.get('/legacy', async (_req: Request, res: Response) => {
    try {
      const candidates = await listable();
      const verdicts = await cachedVerdicts(deps.store, candidates, now());
      const entries = legacyEntries(rawConfig()).map((legacy) => ({
        entry: legacy.entry,
        covers: candidates
          .filter((c) => legacyEntryCovers(legacy, c))
          .map((c) => coveredField(c, verdicts)),
      }));
      res.json({ entries });
    } catch (err) {
      console.error('[privacy-fields] legacy list failed:', errorText(err));
      res.status(500).json({ error: 'field_classification_query_failed' });
    }
  });

  /**
   * Replace ONE legacy entry by the scoped entries of every field it covers
   * that the page has seen. Fields it covers that were never seen are masked
   * afterwards (fail safe), and so are covered fields whose BASE status is
   * personal: the response lists them as `skippedPersonal` and the page shows
   * them, so the admin decides instead of a conversion carrying a person's
   * field into a scoped entry. A covered field the admin had confirmed records a
   * `confirm` decision on its current fingerprint; a `confirmed_conflict`
   * field keeps its entry and stays a conflict until acknowledged.
   */
  router.post('/legacy/convert', async (req: Request, res: Response) => {
    assertSignedIn(req);
    const parsed = convertSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_input', detail: parsed.error.issues });
      return;
    }
    const { entry } = parsed.data;
    try {
      const candidates = await listable();
      const verdicts = await cachedVerdicts(deps.store, candidates, now());
      const configBefore = rawConfig();
      const added: string[] = [];
      const skipped: CandidateKey[] = [];
      const skippedPersonal: LegacyCoveredField[] = [];
      const converted: FieldCandidate[] = [];
      const convert = (before: string): string => {
        const legacy = legacyEntries(before).find((l) => l.entry === entry);
        if (legacy === undefined) throw new ConfigEditConflict({ error: 'legacy_entry_not_found', entry });
        for (const c of candidates.filter((x) => legacyEntryCovers(legacy, x))) {
          if (baseOf(c, verdicts).status === 'personal') {
            skippedPersonal.push(coveredField(c, verdicts));
            continue;
          }
          try {
            added.push(configEntryOf(c));
            converted.push(c);
          } catch (err) {
            if (!(err instanceof InvalidFieldEntryError)) throw err;
            skipped.push(fieldKeyOf(c));
          }
        }
        const after = replaceLegacyEntry(before, entry, added);
        if (after === undefined) throw new ConfigEditConflict({ error: 'legacy_entry_not_found', entry });
        return after;
      };

      const actor = auditActorFromRequest(req);
      const at = now().toISOString();
      const conflicts: string[] = [];
      // ADR 0482 — the decision rows and the audit row are one step. The
      // setting (installed-plugin registry file) changes before it, and the
      // step runs under the setting's lock: when it fails the conversion is
      // taken back whole, with no other decision's entry in between.
      await editor.editThen(convert, async (change) => {
        const decisions: Array<{ candidate: FieldCandidate; decision: CandidateDecision | null; status: FieldStatus }> = [];
        for (const candidate of converted) {
          const shownBefore = liveStatus(candidate, configBefore, verdicts);
          const decision: CandidateDecision | null =
            shownBefore.status === 'confirmed'
              ? {
                  action: 'confirm',
                  fingerprint: candidate.fingerprint,
                  byId: actor.id ?? null,
                  byEmail: actor.email ?? null,
                  at,
                }
              : candidate.decision;
          if (shownBefore.status === 'confirmed_conflict') conflicts.push(candidate.id);
          const shownAfter = liveStatus(candidate, change.after, verdicts, decision);
          decisions.push({ candidate, decision, status: shownAfter.status });
        }

        await runStep(async (tx) => {
          for (const d of decisions) {
            await deps.store.saveDecision(d.candidate.id, d.decision, d.status, undefined, tx);
          }
          await auditInStep(
            {
              actor,
              action: FIELD_CLASSIFICATION_AUDIT_ACTION,
              target: `privacy-field-legacy:${entry}`,
              before: { [NON_PERSONAL_FIELDS_KEY]: change.before },
              after: {
                conversion: 'legacy_to_scoped',
                plugin: change.shieldId,
                [NON_PERSONAL_FIELDS_KEY]: change.after,
                added,
                skipped: skipped.length,
                skippedPersonal: skippedPersonal.map((f) => f.configEntry),
              },
            },
            tx,
          );
        });
      });
      res.json({ entry, added, skipped, skippedPersonal, conflicts });
    } catch (err) {
      if (err instanceof ConfigEditConflict) {
        res.status(409).json(err.body);
        return;
      }
      console.error('[privacy-fields] legacy convert failed:', errorText(err));
      res.status(500).json({ error: 'field_classification_convert_failed' });
    }
  });

  // Before the `/:id/…` routes: `/bulk/preview` would match `/:id/preview`.
  const bulkContext = { store: deps.store, editor, rawConfig, listable, runStep, auditInStep, now };
  registerBulkRoutes(router, bulkContext);
  if (deps.declaringTools !== undefined && declarations !== undefined) {
    registerDeclaredRoutes(router, { ...bulkContext, declarations, declaringTools: deps.declaringTools });
  }

  router.get('/:id/preview', async (req: Request, res: Response) => {
    const id = String(req.params['id'] ?? '');
    if (!UUID_RE.test(id)) {
      res.status(400).json({ error: 'invalid_id' });
      return;
    }
    try {
      const candidate = await deps.store.get(id);
      if (candidate === undefined) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      if (!isValidFieldIdentity(candidate)) {
        res.status(409).json({ error: 'invalid_field' });
        return;
      }
      const key = fieldKeyOf(candidate);
      const service = shield();
      let maskedSamples: readonly string[] = candidate.maskedPreview;
      if (maskedSamples.length === 0) {
        maskedSamples = service?.maskedFieldPreview?.({ ...key, limit: PREVIEW_LIMIT }) ?? [];
      }
      // An uploaded dataset's rows are owner-scoped (encrypted per owner):
      // its real values are never shown, only the masked fallback.
      const withheld = candidate.toolName === DATASET_TOOL ? 'owner_scoped_dataset' : null;
      // Real values only with an audit trail to record the view in.
      let samples: readonly string[] = [];
      if (deps.audit !== undefined && withheld === null) {
        samples = (fieldSamples()?.fieldSampleForAdmin({ ...key, limit: ADMIN_SAMPLE_LIMIT }) ?? []).slice(
          0,
          ADMIN_SAMPLE_LIMIT,
        );
        // Audited only when real values go out. Fail closed: no audit row,
        // no values. The row carries the count only — never a value.
        if (samples.length > 0) {
          await deps.audit.record({
            actor: auditActorFromRequest(req),
            action: FIELD_PREVIEW_AUDIT_ACTION,
            target: fieldAuditTarget(candidate),
            after: { count: samples.length },
          });
        }
      }
      res.json({
        samples,
        maskedSamples: maskedSamples.slice(0, PREVIEW_LIMIT),
        samplesWithheld: withheld,
      });
    } catch (err) {
      // Only the error text — the values are never part of it.
      console.error('[privacy-fields] preview failed:', errorText(err));
      res.status(500).json({ error: 'field_classification_preview_failed' });
    }
  });

  router.post('/:id/decision', async (req: Request, res: Response) => {
    assertSignedIn(req);
    const id = String(req.params['id'] ?? '');
    if (!UUID_RE.test(id)) {
      res.status(400).json({ error: 'invalid_id' });
      return;
    }
    const parsed = decisionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_input', detail: parsed.error.issues });
      return;
    }
    const { action, fingerprint } = parsed.data;
    const override = parsed.data.override === true;
    if (override && action !== 'confirm') {
      res.status(400).json({ error: 'invalid_input', detail: 'override only with confirm' });
      return;
    }
    try {
      const candidate = await deps.store.get(id);
      if (candidate === undefined) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      if (!isValidFieldIdentity(candidate)) {
        res.status(409).json({ error: 'invalid_field' });
        return;
      }
      if (candidate.fingerprint !== fingerprint) {
        res.status(409).json({ error: 'stale_fingerprint', fingerprint: candidate.fingerprint });
        return;
      }
      const verdicts = await cachedVerdicts(deps.store, [candidate], now());
      const shownBefore = shownOf(candidate, rawConfig(), verdicts);
      // A field rated personal: `personal`, or a revoked auto-approval of a
      // field that is personal now. Confirm only with the override.
      const ratedPersonal = isRatedPersonal(shownBefore.status, candidate, verdicts);
      if (override && !ratedPersonal) {
        res.status(409).json({ error: 'override_not_applicable', status: shownBefore.status });
        return;
      }
      const allowed =
        (override && ratedPersonal) ||
        (ALLOWED_ACTIONS[shownBefore.status].includes(action) && !(action === 'confirm' && ratedPersonal));
      if (!allowed) {
        res.status(409).json({
          error: 'action_not_allowed',
          status: shownBefore.status,
          ...(action === 'confirm' && ratedPersonal ? { overridable: true } : {}),
        });
        return;
      }

      const actor = auditActorFromRequest(req);
      let configChange: ConfigChange | undefined;
      const covered = COVERED_STATUSES.has(shownBefore.status);
      // On a covered field, confirm only acknowledges: decision row, no write.
      if (action === 'confirm' && !covered) {
        configChange = await writeConfigEntry(candidate, 'append', { ifUndecidedSince: true });
      }
      if (action === 'revert' && covered) {
        configChange = await writeConfigEntry(candidate, 'remove', { ifUndecidedSince: true });
      }
      // Only a write that changed the setting is this decision's to undo.
      if (configChange !== undefined && configChange.before === configChange.after) configChange = undefined;
      // Fail closed: an undo only ever REMOVES an entry this request added.
      // A revert whose decision write lost (an auto-revoke, another admin)
      // or failed leaves the entry out — the field stays masked; re-adding
      // it could clear a field the winning decision just took out.
      const undoConfigChange = async (): Promise<void> => {
        if (configChange === undefined || action !== 'confirm') return;
        await writeConfigEntry(candidate, 'remove').catch(
          (undoErr: unknown) => {
            console.error(
              '[privacy-fields] undoing the setting change after a failed decision write failed:',
              errorText(undoErr),
            );
          },
        );
      };

      const decision: CandidateDecision = {
        action,
        fingerprint: candidate.fingerprint,
        byId: actor.id ?? null,
        byEmail: actor.email ?? null,
        at: now().toISOString(),
        ...(override ? { basis: 'admin_override' as const } : {}),
      };
      const shownAfter = shownOf(candidate, rawConfig(), verdicts, decision);
      const auditEntry: Parameters<AdminAuditLog['record']>[0] = {
        actor,
        action: override ? FIELD_OVERRIDE_AUDIT_ACTION : FIELD_CLASSIFICATION_AUDIT_ACTION,
        target: fieldAuditTarget(candidate),
        before: {
          status: shownBefore.status,
          // The override names what it overrode: reason codes only.
          ...(override
            ? { reasons: shownBefore.reasons.map((r) => r.code).filter((code) => !OVERLAY_REASON_CODES.has(code)) }
            : {}),
          ...(configChange !== undefined ? { [NON_PERSONAL_FIELDS_KEY]: configChange.before } : {}),
        },
        after: {
          decision: action,
          ...(override ? { basis: 'admin_override' } : {}),
          status: shownAfter.status,
          fingerprint: candidate.fingerprint,
          ...(configChange !== undefined
            ? { plugin: configChange.shieldId, [NON_PERSONAL_FIELDS_KEY]: configChange.after }
            : {}),
        },
      };
      let saved: boolean;
      try {
        // ADR 0482 — the decision row and its audit row are one step.
        saved = await runStep(async (tx) => {
          // Compare-and-set: only over the decision this request was made on —
          // a recompute's auto-approval or another admin may have decided
          // since.
          const written = await deps.store.saveDecision(
            id,
            decision,
            shownAfter.status,
            { decision: candidate.decision, fingerprint: candidate.fingerprint },
            tx,
          );
          if (written) await auditInStep(auditEntry, tx);
          return written;
        });
      } catch (err) {
        // No setting change without its decision row and its audit row: undo
        // the write, so a field never reaches the model in clear on a
        // decision nobody can see.
        await undoConfigChange();
        throw err;
      }
      if (!saved) {
        await undoConfigChange();
        const current = await deps.store.get(id);
        res.status(409).json({
          error: 'stale_decision',
          ...(current !== undefined ? { fingerprint: current.fingerprint } : {}),
        });
        return;
      }

      const updated = (await deps.store.get(id)) ?? candidate;
      res.json({
        item: toItem(updated, shownAfter, declarations, isRatedPersonal(shownAfter.status, updated, verdicts)),
      });
    } catch (err) {
      if (err instanceof ConfigEditConflict) {
        res.status(409).json(err.body);
        return;
      }
      if (err instanceof InvalidFieldEntryError) {
        res.status(409).json({ error: 'invalid_field' });
        return;
      }
      console.error('[privacy-fields] decision failed:', errorText(err));
      res.status(500).json({ error: 'field_classification_decision_failed' });
    }
  });

  return router;
}
