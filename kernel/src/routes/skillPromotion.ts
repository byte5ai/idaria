import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';

import {
  SkillLifecycleTransitionRejected,
  type PgSkillOwnershipLifecycleStore,
  type SkillOwnershipLifecycleRow,
  SkillPromotionRefusedError,
} from '../services/skillLifecycleStore.js';
import { SkillAutomationWriteBlocked, SkillManifestError } from '../services/skillLifecycle.js';
import { recordAdminAuditInStep, type AdminAuditLog } from '../auth/adminAuditLog.js';
import type { RunInTransaction } from '../platform/transaction.js';
import { answerInternalError, CHANGE_FAILED_TEXT } from './internalErrorAnswer.js';
import { sessionOf } from '../auth/requestIdentity.js';

/**
 * #778 W1 — REST surface for `PgSkillOwnershipLifecycleStore.promoteSkillOwnerScope`
 * (#577 P3), the only path a skill ever reaches `group`/`org` ownership.
 * Mounted under `/api/v1/admin/skill-promotions`.
 *
 * Endpoints:
 *   GET  /                   → #2320: every skill's owner scope, lifecycle
 *                               status and required capabilities (admin view).
 *   POST /:skillId/promote   → promote an already-published skill to a
 *                               team (group) or org home, re-signing its
 *                               manifest at the new owner scope. Written to
 *                               the admin audit trail as `skill.promote`.
 *
 * Auth follows the EXACT `routes/bulkPromotion.ts` precedent
 * (`sessionOf(req).idaria_user_id`, single-tenant install — every authenticated
 * session is an administrator). `promoteSkillOwnerScope` itself has no notion of
 * roles; this route's session check IS the "admin-gated" half #577 P3's PR
 * description explicitly left to the route layer. A subtly wrong auth check
 * here is a security regression — this is why the route was not rushed
 * alongside the service layer.
 */

const TargetScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('group'), groupRef: z.string().min(1) }),
  z.object({ kind: z.literal('org'), orgId: z.string().min(1) }),
]);

const PromoteBodySchema = z.object({
  targetScope: TargetScopeSchema,
});

function requireSessionUserId(req: Request, res: Response): string | null {
  const id = sessionOf(req)?.idaria_user_id;
  if (!id) {
    res.status(401).json({ code: 'auth.required', message: 'login required' });
    return null;
  }
  return id;
}

function toSkillBody(row: SkillOwnershipLifecycleRow) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    ownerScope: row.ownerScope,
    lifecycleStatus: row.lifecycleStatus,
    manifestSignedAt: row.manifestSignedAt ? row.manifestSignedAt.toISOString() : null,
  };
}

export interface SkillPromotionRouteDeps {
  /** Narrowed to the one method this route calls (`Pick`, not the concrete
   *  class) so a test double can stand in without a real `Pool`. */
  readonly store: Pick<PgSkillOwnershipLifecycleStore, 'promoteSkillOwnerScope' | 'listSkills' | 'getSkill'>;
  /** HMAC key `promoteSkillOwnerScope` re-signs the manifest with — see
   *  `services/skillManifestSigningKey.ts`. */
  readonly signingKey: string;
  /** #2320 — ADR-0100 trail for promotions; absent in tests and without a pool. */
  readonly adminAudit?: Pick<AdminAuditLog, 'record'>;
  /** ADR 0482 — the locked read, the promotion and its audit row commit together. */
  readonly transaction: RunInTransaction;
}

export function createSkillPromotionRouter(deps: SkillPromotionRouteDeps): Router {
  const router = Router();

  router.get('/', async (req: Request, res: Response): Promise<void> => {
    if (!requireSessionUserId(req, res)) return;
    try {
      const rows = await deps.store.listSkills();
      res.json({
        skills: rows.map((row) => ({
          id: row.id,
          slug: row.slug,
          name: row.name,
          owner_scope: row.ownerScope,
          lifecycle_status: row.lifecycleStatus,
          manifest_signed_at: row.manifestSignedAt ? row.manifestSignedAt.toISOString() : null,
          updated_at: row.updatedAt.toISOString(),
          required_capabilities: row.requiredCapabilities,
          promotable: row.lifecycleStatus === 'published' && row.ownerScope !== null,
        })),
      });
    } catch (err) {
      console.error('[skill-promotion] list failed:', err);
      res.status(500).json({ code: 'skill_promotion.list_failed', message: 'could not list skills' });
    }
  });

  router.post('/:skillId/promote', async (req: Request, res: Response): Promise<void> => {
    const sessionUserId = requireSessionUserId(req, res);
    if (!sessionUserId) return;

    const skillId = req.params.skillId as string;
    const parsed = PromoteBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ code: 'skill_promotion.invalid_request', issues: parsed.error.issues });
      return;
    }

    try {
      // ADR 0482 — one step: the row is read under `FOR UPDATE`, re-signed and
      // audited together; a failed audit write rolls the promotion back.
      const updated = await deps.transaction(async (tx) => {
        // #2320 — the owner scope before the move, for the audit row only;
        // `promoteSkillOwnerScope` does its own checks on the locked row.
        const previousOwnerScope = deps.adminAudit
          ? ((await deps.store.getSkill(skillId, tx))?.ownerScope ?? null)
          : null;
        const promoted = await deps.store.promoteSkillOwnerScope(
          skillId,
          parsed.data.targetScope,
          { actorScope: { kind: 'personal', userId: sessionUserId }, signingKey: deps.signingKey },
          tx,
        );
        await recordAdminAuditInStep(deps.adminAudit, req, {
          action: 'skill.promote',
          target: `skill:${promoted.id}`,
          before: { slug: promoted.slug, ownerScope: previousOwnerScope },
          after: { slug: promoted.slug, ownerScope: promoted.ownerScope },
        }, tx);
        return promoted;
      });
      res.json(toSkillBody(updated));
    } catch (err) {
      if (err instanceof SkillAutomationWriteBlocked) {
        // Unreachable today (actorScope is always 'personal' here, never
        // 'system') but handled explicitly rather than falling into the
        // generic 500 branch below — a machine actor being rejected is a
        // 403, not a server error.
        res.status(403).json({ code: 'skill_promotion.automation_blocked', message: err.message });
        return;
      }
      if (err instanceof SkillLifecycleTransitionRejected) {
        res.status(409).json({
          code: 'skill_promotion.transition_rejected',
          reason: err.reason,
          ...(err.missing ? { missing: err.missing } : {}),
          message: err.message,
        });
        return;
      }
      if (err instanceof SkillPromotionRefusedError) {
        res.status(err.reason === 'not_found' ? 404 : 409).json({ code: `skill_promotion.${err.reason}`, message: err.message });
        return;
      }
      // the skill's own frontmatter names the field to fix
      if (err instanceof SkillManifestError) {
        res.status(409).json({ code: 'skill_promotion.not_eligible', message: err.message });
        return;
      }
      answerInternalError(res, { code: 'skill_promotion.failed', text: CHANGE_FAILED_TEXT }, err, 'skill-promotion');
    }
  });

  return router;
}
