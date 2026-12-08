import type { Request, Response, Router } from 'express';

import type { InstalledRegistry } from '../plugins/installedRegistry.js';
import type { SendLogStore } from '../channels/operatorDirectSend/sendLog.js';

/**
 * ADR-0420 — `GET /installed/:id/direct-sends`: whom a plugin let an agent
 * write to, newest first, from the send log (`operator_direct_sends`). Rows
 * carry person id, agent, channel, outcome and code, never the text.
 *
 * Mounted on the runtime router, which sits behind `requireAuth` like every
 * other operator endpoint. `?limit=` (1..200, default 50) and `?before=` (an
 * ISO instant: rows decided strictly before it) page through the 90 days.
 */

export interface DirectSendLogRouteDeps {
  readonly installedRegistry: InstalledRegistry;
  readonly operatorDirectSendLog?: SendLogStore;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function parseLimit(raw: unknown): number | undefined {
  if (raw === undefined) return DEFAULT_LIMIT;
  if (typeof raw !== 'string' || !/^\d{1,3}$/.test(raw)) return undefined;
  const value = Number(raw);
  return value >= 1 && value <= MAX_LIMIT ? value : undefined;
}

function parseBefore(raw: unknown): Date | null | undefined {
  if (raw === undefined) return null;
  if (typeof raw !== 'string' || raw.length > 40) return undefined;
  const at = new Date(raw);
  return Number.isNaN(at.getTime()) ? undefined : at;
}

export function registerDirectSendLogRoute(router: Router, deps: DirectSendLogRouteDeps): void {
  router.get('/installed/:id/direct-sends', async (req: Request, res: Response) => {
    const id = req.params['id'];
    if (typeof id !== 'string' || id.length === 0) {
      res.status(400).json({ code: 'runtime.invalid_id', message: 'missing id' });
      return;
    }
    if (!deps.installedRegistry.has(id)) {
      res.status(404).json({ code: 'runtime.not_installed', message: `agent '${id}' is not installed` });
      return;
    }
    const limit = parseLimit(req.query['limit']);
    const before = parseBefore(req.query['before']);
    if (limit === undefined || before === undefined) {
      res.status(400).json({
        code: 'runtime.invalid_query',
        message: `limit must be 1..${String(MAX_LIMIT)} and before an ISO-8601 instant`,
      });
      return;
    }
    if (!deps.operatorDirectSendLog) {
      res.status(503).json({
        code: 'runtime.direct_sends_unavailable',
        message: 'the direct-send log requires a database — none is configured',
      });
      return;
    }
    try {
      const sends = await deps.operatorDirectSendLog.list(id, { limit, ...(before ? { before } : {}) });
      res.json({ sends, retention_days: 90 });
    } catch (err) {
      console.error(
        `[operator-direct-send] reading the send log of ${JSON.stringify(id)} failed:`,
        err instanceof Error ? err.message : err,
      );
      res.status(503).json({
        code: 'runtime.direct_sends_unavailable',
        message: 'the direct-send log could not be read — try again',
      });
    }
  });
}
