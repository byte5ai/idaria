// Administrator routes for an agent's own bots on channels other than Teams
// (spec 2042 §5.3). Mounted next to the admin-agents router:
//
//   GET    /api/v1/admin/agents/:slug/bots
//          → which channels can run a bot for this agent, the fields the
//            administrator fills in, and the agent's bot per channel with status
//   PUT    /api/v1/admin/agents/:slug/bots/:channelType
//          body { credentials: { <field>: <value> } }
//          → the plugin checks and starts the bot; the routing key is stored
//   DELETE /api/v1/admin/agents/:slug/bots/:channelType
//          → the plugin stops the bot and forgets the credentials; the row goes
//
// Teams has its own provisioning chain (`/:slug/teams-identity`).
// Credentials are never echoed, stored or put into the audit trail.

import { Router } from 'express';
import type { Request, Response } from 'express';

import { auditActorFromRequest, type AuditEntryInput } from '../auth/adminAuditLog.js';
import type { AgentBotService, IdentityAgent } from '../platform/agentBotService.js';
import type { Transaction } from '../platform/transaction.js';
import { isPreviewDraftAgentSlug } from '../plugins/builder/previewDraftAgents.js';

const CHANNEL_TYPE_RE = /^[a-z][a-z0-9_-]{0,31}$/;

export interface AdminAgentBotsOptions {
  /** Undefined while the database or the agent runtime registry is not up. */
  readonly getService: () => AgentBotService | undefined;
  /** A live agent by slug; deleted agents are not found. */
  readonly findAgent: (slug: string) => Promise<IdentityAgent | undefined>;
  /**
   * `tx` = the step of the bot's row (ADR 0482): the audit row commits with
   * it, and a failure must throw so the row rolls back.
   */
  readonly recordAudit?: (entry: AuditEntryInput, tx?: Transaction) => Promise<void>;
}

export function createAdminAgentBotsRouter(options: AdminAgentBotsOptions): Router {
  const router = Router();

  /** ADR 0482 — the audit row of a stored change, inside its step: never swallowed. */
  const auditInStep = async (entry: AuditEntryInput, tx: Transaction | undefined): Promise<void> => {
    if (options.recordAudit) await options.recordAudit(entry, tx);
    else console.log(`[security-audit] ${entry.action} ${entry.target}`);
  };

  /** A refused attempt changes nothing: its record never fails the request. */
  const audit = async (entry: AuditEntryInput): Promise<void> => {
    try {
      if (options.recordAudit) await options.recordAudit(entry);
      else console.log(`[security-audit] ${entry.action} ${entry.target}`);
    } catch (err) {
      console.error(
        `[security-audit] ${entry.action} ${entry.target} could not be recorded:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  };

  /** Service and agent, or the response is already sent. */
  async function context(req: Request, res: Response): Promise<{ service: AgentBotService; agent: IdentityAgent } | undefined> {
    const service = options.getService();
    if (!service) {
      res.status(503).json({ error: 'agent_bots_unavailable', message: 'the agent registry is not running' });
      return undefined;
    }
    const slug = req.params['slug'];
    if (typeof slug !== 'string' || slug === '') {
      res.status(400).json({ error: 'invalid_slug' });
      return undefined;
    }
    // #2049 — the draft agent of a Plugin Builder preview is read and deleted,
    // never configured; it never gets a bot of its own.
    if (req.method === 'PUT' && isPreviewDraftAgentSlug(slug)) {
      res.status(409).json({
        error: 'preview_draft_agent',
        message: `"${slug}" is the draft agent of a Plugin Builder preview; it cannot have a bot of its own`,
      });
      return undefined;
    }
    const agent = await options.findAgent(slug);
    if (!agent) {
      res.status(404).json({ error: 'not_found' });
      return undefined;
    }
    return { service, agent };
  }

  function channelTypeParam(req: Request, res: Response): string | undefined {
    const raw = req.params['channelType'];
    if (typeof raw !== 'string' || !CHANNEL_TYPE_RE.test(raw) || raw === 'teams') {
      res.status(400).json({ error: 'invalid_channel_type' });
      return undefined;
    }
    return raw;
  }

  const fail = (res: Response, err: unknown): void => {
    console.error('[agent-identities] request failed:', err instanceof Error ? err.message : String(err));
    if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
  };

  router.get('/:slug/bots', async (req: Request, res: Response) => {
    try {
      const ctx = await context(req, res);
      if (!ctx) return;
      res.json({ agent: ctx.agent.slug, ...(await ctx.service.overview(ctx.agent)) });
    } catch (err) {
      fail(res, err);
    }
  });

  router.put('/:slug/bots/:channelType', async (req: Request, res: Response) => {
    try {
      const channelType = channelTypeParam(req, res);
      if (!channelType) return;
      const ctx = await context(req, res);
      if (!ctx) return;
      const body = (req.body ?? {}) as { credentials?: unknown };
      const actor = auditActorFromRequest(req);
      const result = await ctx.service.provision(ctx.agent, channelType, body.credentials, (tx, record) =>
        auditInStep({
          actor,
          action: 'agent.bot.set',
          target: `agent:${ctx.agent.id}`,
          after: { channelType, channelKey: record.channelKey },
        }, tx));
      if (!result.ok) {
        // A refused attempt is in the trail too (someone tried another
        // agent's bot or the default bot); the code only, no credential.
        if (result.error !== 'invalid_input') {
          await audit({
            actor: auditActorFromRequest(req),
            action: 'agent.bot.set',
            target: `agent:${ctx.agent.id}`,
            after: { channelType, refused: result.error },
          });
        }
        res.status(result.status).json({ error: result.error, message: result.message });
        return;
      }
      res.status(201).json({ ok: true, bot: result.bot });
    } catch (err) {
      fail(res, err);
    }
  });

  router.delete('/:slug/bots/:channelType', async (req: Request, res: Response) => {
    try {
      const channelType = channelTypeParam(req, res);
      if (!channelType) return;
      const ctx = await context(req, res);
      if (!ctx) return;
      // The plugin stops the bot first; the row and this audit row then
      // commit together (ADR 0482).
      const result = await ctx.service.remove(ctx.agent, channelType, (tx, record, released) =>
        auditInStep({
          actor: auditActorFromRequest(req),
          action: 'agent.bot.delete',
          target: `agent:${ctx.agent.id}`,
          before: { channelType, channelKey: record.channelKey },
          after: { released },
        }, tx));
      if (!result.ok) {
        res.status(result.status).json({ error: result.error, message: result.message });
        return;
      }
      res.json({ ok: true, released: result.released });
    } catch (err) {
      fail(res, err);
    }
  });

  return router;
}
