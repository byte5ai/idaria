/**
 * ADR-0385 — "prompt to workforce", the administrator API:
 *
 *   POST /api/v1/admin/workforce/plan          { prompt, plan? } → a plan a model wrote, checked and compiled
 *   POST /api/v1/admin/workforce/plan/compile  { plan }          → the same for a plan the client holds, no model
 *
 * Both answer `{ plan, issues, steps }`. Neither writes configuration: the
 * steps are calls of the existing administrator routes, which the administrator's
 * client makes one by one after the administrator confirmed the plan. Compiling
 * again after some of them ran lists only what is still missing.
 *
 * `/plan` is an administrator job (`WORKFORCE_PLAN`, `adminJobRoutes.ts`). One
 * administrator runs one plan at a time (409 `workforce.plan_running`), and a plan
 * nobody waits for any more (the client left, the job was cancelled or hit
 * its deadline) aborts its model call.
 */

import { createHash } from 'node:crypto';

import { Router, type Request, type Response } from 'express';
import { z } from 'zod';

import { auditActorFromRequest, type AuditEntryInput } from '../auth/adminAuditLog.js';
import { adminJobSignal } from '../platform/modelWorkRuns.js';
import { checkWorkforcePlan, hasBlockingIssue } from '../workforce/workforcePlanCheck.js';
import {
  compileWorkforcePlan,
  identityProposals,
  type WorkforceCompileOptions,
  type WorkforceIdentityProposal,
  type WorkforceStep,
} from '../workforce/workforcePlanCompile.js';
import {
  generateWorkforcePlan,
  WorkforcePlanGenerationError,
  type WorkforcePlanModel,
} from '../workforce/workforcePlanGenerator.js';
import type { InventoryCapability, WorkforceInventory } from '../workforce/workforceInventory.js';
import type { WorkforcePlan, WorkforcePlanIssue } from '../workforce/workforcePlan.js';

export const MAX_WORKFORCE_PROMPT_CHARS = 8000;

export interface AdminWorkforceRouterOptions {
  /** `undefined`: no agent registry on this boot. */
  readonly readInventory: () => Promise<WorkforceInventory | undefined>;
  /** `undefined`: the instance has no usable model access. */
  readonly resolveModel: () => Promise<WorkforcePlanModel | undefined>;
  /** `teamRequest: teamMemberRequest` once the inventory lists teams. */
  readonly compile?: WorkforceCompileOptions;
  readonly recordAudit?: (entry: AuditEntryInput) => Promise<void>;
}

const GenerateSchema = z
  .object({
    prompt: z.string().trim().min(1).max(MAX_WORKFORCE_PROMPT_CHARS),
    /** The draft a follow-up prompt changes; checked like any plan. */
    plan: z.unknown().optional(),
  })
  .strict();

const CompileSchema = z.object({ plan: z.unknown() }).strict();

interface WorkforcePlanResponse {
  readonly plan: WorkforcePlan | null;
  readonly issues: readonly WorkforcePlanIssue[];
  /** Empty while an issue blocks the plan. */
  readonly steps: readonly WorkforceStep[];
  /** ADR-0387 — on this instance a team lets the lead ask its direct members; the preview explains a team with it. */
  readonly team_consultation: boolean;
  /** An agent may be a member of several teams on this instance. */
  readonly team_multiple_leads: boolean;
  /** What the plan would overwrite on agents that exist; only confirmed fields are in a step. */
  readonly proposals: readonly WorkforceIdentityProposal[];
  /** What the preview says about each capability the plan names. */
  readonly capabilities: readonly WorkforcePlanCapability[];
}

/** A capability the plan names. `state` says how far the system is connected, never with what. */
type WorkforcePlanCapability = Pick<InventoryCapability, 'id' | 'name' | 'kind' | 'writes' | 'unavailable' | 'state' | 'requires'> & {
  /** The plugin's agent templates by name, so a preview can say what an agent started from. */
  readonly templates: readonly { id: string; name: string }[];
};

export function createAdminWorkforceRouter(options: AdminWorkforceRouterOptions): Router {
  const router = Router();
  /** Administrators with a plan in flight. Per kernel process: a second replica would let one more through. */
  const planning = new Set<string>();

  const respond = (
    plan: WorkforcePlan | null,
    issues: readonly WorkforcePlanIssue[],
    inventory: WorkforceInventory,
  ): WorkforcePlanResponse => ({
    plan,
    issues,
    steps: plan && !hasBlockingIssue(issues) ? compileWorkforcePlan(plan, inventory, options.compile) : [],
    team_consultation: inventory.teamConsultation,
    team_multiple_leads: inventory.teamMultipleLeads,
    proposals: plan ? identityProposals(plan, inventory) : [],
    capabilities: inventory.capabilities
      .filter((capability) => plan?.agents.some((agent) => agent.capabilities.includes(capability.id)))
      .map(({ id, name, kind, writes, unavailable, state, requires, templates }) => ({
        id,
        name,
        kind,
        writes,
        unavailable,
        state,
        requires,
        templates: templates.map((template) => ({ id: template.id, name: template.name })),
      })),
  });

  function fail(res: Response, err: unknown): void {
    if (err instanceof z.ZodError) {
      res.status(400).json({
        error: 'invalid_body',
        code: 'workforce.invalid_body',
        issues: err.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      });
      return;
    }
    console.error('[workforce] administrator route failed:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'internal_error', code: 'workforce.internal_error' });
  }

  async function inventoryOr503(res: Response): Promise<WorkforceInventory | undefined> {
    const inventory = await options.readInventory();
    if (!inventory) {
      res.status(503).json({ error: 'multi_orchestrator_unavailable', code: 'workforce.unavailable' });
    }
    return inventory;
  }

  router.post('/workforce/plan/compile', async (req: Request, res: Response) => {
    try {
      const body = CompileSchema.parse(req.body);
      const inventory = await inventoryOr503(res);
      if (!inventory) return;
      const check = checkWorkforcePlan(body.plan, inventory);
      res.json(respond(check.plan, check.issues, inventory));
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/workforce/plan', async (req: Request, res: Response) => {
    const actor = auditActorFromRequest(req);
    // The same key the administrator job is started under (`modelWorkRuns.ts`).
    const admin = actor.email ?? actor.id;
    // Aborted when nobody waits for the answer any more: the client closed
    // the connection (also before this handler ran), or the administrator job was
    // cancelled or ran out of time.
    const abandoned = new AbortController();
    const onClose = (): void => {
      if (!res.writableFinished) abandoned.abort();
    };
    res.once('close', onClose);
    if (res.socket === null || res.socket.destroyed) abandoned.abort();
    const jobSignal = adminJobSignal(res);
    const signal = jobSignal ? AbortSignal.any([abandoned.signal, jobSignal]) : abandoned.signal;
    try {
      const body = GenerateSchema.parse(req.body);
      const inventory = await inventoryOr503(res);
      if (!inventory) return;
      // A draft that does not read is the client's error, before a model is asked.
      const draft = body.plan === undefined ? undefined : checkWorkforcePlan(body.plan, inventory);
      if (draft && !draft.plan) {
        res.status(400).json({ error: 'invalid_plan', code: 'workforce.invalid_plan', issues: draft.issues });
        return;
      }
      const model = await options.resolveModel();
      if (!model) {
        res.status(503).json({
          error: 'model_unavailable',
          code: 'workforce.model_unavailable',
          message: 'no model access is configured for this instance',
        });
        return;
      }
      if (admin !== undefined && planning.has(admin)) {
        res.status(409).json({
          error: 'plan_running',
          code: 'workforce.plan_running',
          message: 'a workforce plan of yours is still being written; wait for it before asking for another',
        });
        return;
      }
      // Held while the model is asked, released once its calls ended or were
      // cancelled (ADR-0399), so one administrator never runs two plans at once.
      if (admin !== undefined) planning.add(admin);
      // The prompt itself stays out of the audit; its hash ties a run to it.
      // Every run that reached the model step is recorded, also one that was
      // aborted or failed, because model calls may have been made (#2533);
      // `attempts` says how many (0 when the inventory or draft was too large).
      const audit = (outcome: Record<string, unknown>): Promise<void> =>
        options
          .recordAudit?.({
            actor,
            action: 'workforce.plan_generate',
            target: 'workforce:plan',
            after: {
              model: model.modelId,
              prompt_chars: body.prompt.length,
              prompt_sha256: createHash('sha256').update(body.prompt, 'utf8').digest('hex'),
              follow_up: draft !== undefined,
              ...outcome,
            },
          })
          .catch((err: unknown) => {
            console.error('[security-audit] workforce.plan_generate could not be recorded:', err instanceof Error ? err.message : err);
          }) ?? Promise.resolve();
      let run: { ok: true; result: Awaited<ReturnType<typeof generateWorkforcePlan>> } | { ok: false; err: unknown };
      try {
        run = {
          ok: true,
          result: await generateWorkforcePlan({
            prompt: body.prompt,
            ...(draft?.plan ? { draft: draft.plan } : {}),
            inventory,
            model,
            signal,
          }),
        };
      } catch (err) {
        run = { ok: false, err };
      } finally {
        if (admin !== undefined) planning.delete(admin);
      }
      if (!run.ok) {
        const { err } = run;
        await audit({
          outcome: signal.aborted ? 'aborted' : 'failed',
          error_code: err instanceof WorkforcePlanGenerationError ? `workforce.${err.code}` : 'workforce.internal_error',
          // Unknown for an error from outside the generator.
          attempts: err instanceof WorkforcePlanGenerationError ? err.modelCalls : null,
        });
        throw err;
      }
      const { result } = run;
      await audit({
        outcome: 'generated',
        attempts: result.attempts,
        agents: result.plan.agents.map((agent) => agent.slug),
        blocked: hasBlockingIssue(result.issues),
      });
      res.json(respond(result.plan, result.issues, inventory));
    } catch (err) {
      if (err instanceof WorkforcePlanGenerationError) {
        console.warn(`[workforce] plan generation failed (${err.code}): ${err.message}`);
        if (err.code === 'prompt_too_large') {
          res.status(413).json({
            error: err.code,
            code: `workforce.${err.code}`,
            message: 'the draft or the instance is too large for one plan; shorten the draft or plan in parts',
          });
          return;
        }
        // The provider's own message stays in the log (it may name internals).
        res.status(502).json({
          error: err.code,
          code: `workforce.${err.code}`,
          message:
            err.code === 'malformed'
              ? 'the model did not return a workforce plan; try again or word the request differently'
              : 'the model call failed',
        });
        return;
      }
      fail(res, err);
    } finally {
      res.off('close', onClose);
    }
  });

  return router;
}
