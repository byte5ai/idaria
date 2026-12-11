import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';

import type { AgentPrioritiesStore } from '@idaria/plugin-api';
import { answerInternalError, READ_FAILED_TEXT, WRITE_FAILED_TEXT } from './internalErrorAnswer.js';

interface AgentPrioritiesDeps {
  store: AgentPrioritiesStore;
}

/**
 * #1820 — the entry kinds recall applies: a turn (`turn:<scope>:<time>`) or a
 * whole session (`session:<scope>`, the graph's Session node id), which then
 * applies to every turn of that session. The old `Session::` form matched no
 * node and is refused.
 */
const ENTRY_EXTERNAL_ID_RE = /^(turn|session):\S/;

const UpsertBodySchema = z.object({
  action: z.enum(['block', 'boost']),
  weight: z.number().finite().min(0).optional(),
  reason: z.string().max(500).nullable().optional(),
});

/**
 * Administrator-facing per-Agent priorities admin endpoints (palaia Phase 5 /
 * OB-74 Slice 5). Mounted at `/api/v1/admin/kg-priorities` behind the
 * administrator session gate whenever `agentPriorities@1` is published, mirroring
 * the kg-lifecycle pattern — see `routes/graphRouterMounts.ts` and issue #669,
 * which moved both off the unauthenticated `/api/dev` prefix. The web-ui page
 * at `/admin/kg-priorities` is the consumer.
 *
 *   GET    /:agentId                 — list (block | boost) entries
 *   POST   /:agentId/:entryId        — upsert (action, weight, reason)
 *   DELETE /:agentId/:entryId        — remove
 *
 * `entryId` is URL-encoded by the caller (entry external IDs contain
 * colons). Server validates the format matches `turn:*` or `session:*`
 * (#1820) to defend against accidental writes from malformed admin payloads.
 */
export function createAgentPrioritiesRouter(
  deps: AgentPrioritiesDeps,
): Router {
  const router = Router();

  router.get('/:agentId', async (req: Request, res: Response) => {
    const agentId = String(req.params['agentId'] ?? '').trim();
    if (agentId.length === 0) {
      res.status(400).json({ error: 'agentId required' });
      return;
    }
    try {
      const records = await deps.store.listForAgent(agentId);
      res.json({ records });
    } catch (err) {
      answerInternalError(res, { code: 'agent_priorities.read_failed', text: READ_FAILED_TEXT, extra: { error: READ_FAILED_TEXT } }, err, 'agent-priorities');
    }
  });

  router.post('/:agentId/:entryId', async (req: Request, res: Response) => {
    const agentId = String(req.params['agentId'] ?? '').trim();
    const entryExternalId = decodeURIComponent(
      String(req.params['entryId'] ?? ''),
    ).trim();
    if (agentId.length === 0) {
      res.status(400).json({ error: 'agentId required' });
      return;
    }
    if (!ENTRY_EXTERNAL_ID_RE.test(entryExternalId)) {
      res.status(400).json({
        error:
          'invalid entry_external_id — expected `turn:<scope>:<time>` or `session:<scope>`',
      });
      return;
    }
    const parsed = UpsertBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'invalid_request',
        issues: parsed.error.issues,
      });
      return;
    }
    const body = parsed.data;
    const weight = body.weight ?? 1.3;
    const reason = body.reason ?? null;
    try {
      await deps.store.upsert({
        agentId,
        entryExternalId,
        action: body.action,
        weight,
        reason,
      });
      res.json({ ok: true });
    } catch (err) {
      answerInternalError(res, { code: 'agent_priorities.write_failed', text: WRITE_FAILED_TEXT, extra: { ok: false, error: WRITE_FAILED_TEXT } }, err, 'agent-priorities');
    }
  });

  router.delete('/:agentId/:entryId', async (req: Request, res: Response) => {
    const agentId = String(req.params['agentId'] ?? '').trim();
    const entryExternalId = decodeURIComponent(
      String(req.params['entryId'] ?? ''),
    ).trim();
    if (agentId.length === 0 || entryExternalId.length === 0) {
      res.status(400).json({ error: 'agentId and entryId required' });
      return;
    }
    try {
      await deps.store.remove(agentId, entryExternalId);
      res.json({ ok: true });
    } catch (err) {
      answerInternalError(res, { code: 'agent_priorities.delete_failed', text: WRITE_FAILED_TEXT, extra: { ok: false, error: WRITE_FAILED_TEXT } }, err, 'agent-priorities');
    }
  });

  return router;
}
