import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { GraphNode, KnowledgeGraph } from '@idaria/plugin-api';

import { recordAdminAudit, type AdminAuditLog } from '../auth/adminAuditLog.js';
import { sessionOf } from '../auth/requestIdentity.js';

/**
 * ADR-0185 (#1829, #1831) — the administrator's view of memorable knowledge that
 * has no owner: entries the system created (scratch reaper, seeded rules,
 * rules planted before ADR-0033). `deleteMemory` requires the actor to be an
 * owner, so before this route only a full Danger-Zone purge or SQL could
 * remove one.
 *
 * Mounted at `/api/v1/admin/memory/ownerless` behind `requireAuth`, beside
 * the purge and promotion routers (cookie session, an attributable person).
 * Owned memory is never reachable here: the graph refuses an entry with an
 * owner (`409 has_owners`), so this is not a way around an owner's ACL.
 * The delete writes its `memory_acl_audit` row in its own transaction; the
 * `admin_audit` row follows a delete that went through (ADR 0481).
 */

const ListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

const DeleteBodySchema = z
  .object({ reason: z.string().min(1).max(1000).optional() })
  .partial();

export interface MemoryOwnerlessDeps {
  knowledgeGraph?: KnowledgeGraph;
  /** Absent on a database-less boot: the delete then runs unrecorded. */
  adminAudit?: AdminAuditLog;
}

/** What the page shows of an entry; no content beyond the summary. */
function toItem(node: GraphNode): Record<string, unknown> {
  const p = node.props;
  return {
    id: node.id,
    kind: p['kind'] ?? null,
    summary: p['summary'] ?? '',
    createdBy: p['created_by'] ?? null,
    originAgent: p['origin_agent'] ?? null,
    createdAt: p['created_at'] ?? null,
    isRule: typeof p['rationale'] === 'string' && p['rationale'].startsWith('source-memory-path: /memories/_rules/'),
  };
}

function errorCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err) {
    const code = (err as { code: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

export function createMemoryOwnerlessRouter(deps: MemoryOwnerlessDeps): Router {
  const router = Router();

  router.get('/', async (req: Request, res: Response) => {
    const kg = deps.knowledgeGraph;
    if (!kg?.listOwnerlessMemorableKnowledge) {
      res.json({ supported: false, items: [] });
      return;
    }
    const parsed = ListQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ code: 'memory.invalid_query', issues: parsed.error.issues });
      return;
    }
    try {
      const nodes = await kg.listOwnerlessMemorableKnowledge(
        parsed.data.limit !== undefined ? { limit: parsed.data.limit } : {},
      );
      res.json({ supported: true, items: nodes.map(toItem) });
    } catch (err) {
      console.error('[memory-ownerless] list failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ code: 'memory.internal_error' });
    }
  });

  router.delete('/:id', async (req: Request, res: Response) => {
    const kg = deps.knowledgeGraph;
    if (!kg?.deleteOwnerlessMemory) {
      res.status(501).json({ code: 'memory.ownerless_unsupported' });
      return;
    }
    // memory_acl_audit records the knowledge-graph user id of the actor.
    const idariaUserId = sessionOf(req)?.idaria_user_id;
    if (!idariaUserId) {
      res.status(401).json({ code: 'auth.required', message: 'login required' });
      return;
    }
    const id = String(req.params['id'] ?? '');
    const body = DeleteBodySchema.safeParse(req.body ?? {});
    const reason = body.success ? body.data.reason : undefined;

    // ADR 0481 — the delete and its `memory_acl_audit` row commit together in
    // the graph's own transaction (the graph plugin cannot join a kernel
    // transaction). The `admin_audit` row follows only a delete that went
    // through, so a refused (404/409) or failed delete leaves no record of an
    // action that never happened; a failed write of it after the commit is
    // logged and does not undo the delete.
    try {
      await kg.deleteOwnerlessMemory(id, {
        actorIdariaUserId: idariaUserId,
        ...(reason ? { reason } : {}),
      });
    } catch (err) {
      const code = errorCode(err);
      if (code === 'memory_not_found') {
        res.status(404).json({ code: 'memory.not_found' });
      } else if (code === 'has_owners') {
        res.status(409).json({ code: 'memory.has_owners' });
      } else {
        console.error('[memory-ownerless] delete failed:', err instanceof Error ? err.message : err);
        res.status(500).json({ code: 'memory.internal_error' });
      }
      return;
    }
    await recordAdminAudit(deps.adminAudit, req, {
      action: 'memory.ownerless_delete',
      target: `memory:${id}`,
      ...(reason ? { before: { reason } } : {}),
    });
    res.status(204).end();
  });

  return router;
}
