/**
 * ADR-0384 / ADR-0386 — administrator API for agent teams. Mounted beside
 * `/api/v1/admin/agents` (same auth gate):
 *
 *   GET    /api/v1/admin/agent-teams                         every team: { teams: [{ lead, member }] }
 *   GET    /api/v1/admin/agents/:slug/team                   lead, members, revision
 *   PUT    /api/v1/admin/agents/:slug/team/members/:member   add a member to the team of :slug
 *   DELETE /api/v1/admin/agents/:slug/team/members/:member   remove it
 *   GET    /api/v1/admin/agents/:slug/team/invitations       co-invitations :slug led
 *
 * The team is a config resource of the LEAD (`team`, ADR-0277): a stale
 * `expected_revision` answers 409 `config_revision_conflict`. Every change is
 * audited on both agents (`agent.team_change`).
 *
 * A team is the consultation permission lead → direct member (ADR-0387): who
 * may use the lead reaches what the member answers with its own rights.
 * Several leads per member (migration 0132).
 */

import { Router, type Request, type Response } from 'express';
import { z } from 'zod';

import {
  AgentConfigRevisionConflictError,
  blueprintOmits,
  type AgentRow,
  type ConfigStore,
} from '@idaria/orchestrator';

import { auditActorFromRequest, type AuditEntryInput } from '../auth/adminAuditLog.js';
import { signedInEmail } from '../auth/signedInUser.js';
import type { TeamCoInvite } from '../agentTeams/teamCoInvite.js';
import { requireTeamReachConfirmation } from '../agents/broadReachGate.js';
import type { ReachSources } from '../agents/agentReachSources.js';
import { teamPairsOf } from '../agentTeams/teamView.js';
import { teamConsultationBlock, type TeamConsultationBlock } from '../consultation/teamConsultationStanding.js';
import { TeamMembershipError, type AgentTeamStore, type TeamInviteRecord } from '../agentTeams/agentTeamStore.js';
import type { ConsultationGrant, ConsultationStore } from '../consultation/consultationStore.js';
import { isPreviewDraftAgentSlug } from '../plugins/builder/previewDraftAgents.js';

/** A path segment as Express decodes it into `req.params`; a malformed one stays as is. */
function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}
import { splitExpectedRevision } from './adminAgents.js';
import { withBroadReachLock } from '../agents/broadReachLock.js';
import type { RunInTransaction, Transaction } from '../platform/transaction.js';

export interface AdminAgentTeamsRouterOptions {
  readonly getConfigStore: () =>
    | (Pick<ConfigStore, 'getAgentBySlug' | 'getAgentById' | 'listAgents' | 'claimConfigRevision' | 'configRevisions'> &
        Partial<Pick<ConfigStore, 'listAgentPlugins'>>)
    | undefined;
  readonly teamStore: Pick<
    AgentTeamStore,
    'listEdges' | 'membersOf' | 'leadsOf' | 'addMember' | 'removeMember' | 'invitesOfLead'
  >;
  readonly consultationStore: Pick<
    ConsultationStore,
    'getSwitches' | 'getGrant' | 'setSwitches' | 'ensureTeamGrant' | 'deleteTeamGrant'
  >;
  /** `tx` = the step the audit row commits with (ADR 0482); a failure must throw. */
  readonly recordAudit?: (entry: AuditEntryInput, tx?: Transaction) => Promise<void>;
  /**
   * ADR 0482 (AUT-114) — the edge, the lead's `team` revision and the audit
   * rows commit together. Absent (no database seam) = one after the other.
   */
  readonly transaction?: RunInTransaction;
  /** ADR-0366 — the instance default agent, for which a team consultation does not apply. */
  readonly instanceDefaultSlug?: () => string | undefined;
  /**
   * A team changed. ADR-0387: the consultation broker re-reads whom it offers.
   * ADR-0386: the room exception follows the team at once.
   */
  readonly onTeamChanged?: () => void | Promise<void>;
  /**
   * ADR-0386 — a member taken out of a team is no longer there for its lead
   * in any room; the bots the kernel brought in go. A member added to a team
   * follows its lead into the rooms the lead is coupled to.
   */
  readonly teamCoupling?: Pick<TeamCoInvite, 'memberLeftTeam' | 'memberJoinedTeam'> | undefined;
  /**
   * #2054 / ADR-0384 — what the broad-reach confirmation reads. With it, a
   * member that holds anything beyond the base modules joins a lead
   * everyone may use only with `confirmBroadReach: true`. Absent (test
   * seams): nothing can be classified.
   */
  readonly reachSources?: () => ReachSources;
  /**
   * ADR-0387 — who an agent's leads are available to, for the administrator: every
   * lead reaches the member with the member's rights, so whoever may use one
   * of its leads has that access. Read only; absent = not shown.
   */
  readonly listAvailabilityPrincipals?: () => Promise<readonly { readonly agentId: string; readonly principal: string }[]>;
}

/**
 * Whether the lead can ask this member when a person asks the lead, as the
 * consultation broker decides it (`teamConsultationBlock`, the same rule).
 * ADR-0387: the team assignment is the permission unless `reason` names why
 * it is not; then only an explicit consultation grant with both switches
 * (ADR-0018) lets the lead ask. The three flags state that grant. Read-only.
 */
export interface ConsultationReadiness {
  readonly ready: boolean;
  /** What makes it ready: the assignment itself, an explicit grant, or nothing. */
  readonly by: 'team' | 'grant' | null;
  /** Why the assignment alone does not permit it; `null` when it does. */
  readonly reason: TeamConsultationBlock | null;
  readonly lead_may_consult: boolean;
  readonly member_consultable: boolean;
  readonly granted: boolean;
}

const EmptyBodySchema = z.object({}).strict();
/** `PUT …/team/members/:member`: the broad-reach confirmation of #2054, nothing else. */
const AddMemberBodySchema = z
  .object({ confirmBroadReach: z.boolean().optional(), confirmToken: z.string().max(200).optional() })
  .strict();
/** Bound of the pre-check's walk up a chain of teams; the store has no bound. */
const MAX_TEAM_AGENTS_WALKED = 1024;

function inviteView(record: TeamInviteRecord, slugs: ReadonlyMap<string, string>): Record<string, unknown> {
  return {
    channel_type: record.channelType,
    chat_id: record.chatId,
    lead: slugs.get(record.leadAgentId) ?? record.leadAgentId,
    member: slugs.get(record.memberAgentId) ?? record.memberAgentId,
    scope_id: record.scopeId,
    status: record.status,
    detail: record.detail,
    // The kernel is still trying to take this member's bot out of the room.
    removal_pending: record.removalPending === true,
    invite_url: record.inviteUrl,
    invited_by: record.invitedBy,
    created_at: record.createdAt.toISOString(),
    updated_at: record.updatedAt.toISOString(),
  };
}

export function createAdminAgentTeamsRouter(options: AdminAgentTeamsRouterOptions): Router {
  const router = Router();

  const teamChanged = async (): Promise<void> => {
    try {
      await options.onTeamChanged?.();
    } catch (err) {
      // The broker re-reads on its own within its snapshot age; every call checks fresh.
      console.error('[admin-agent-teams] onTeamChanged failed:', err instanceof Error ? err.message : err);
    }
  };
  /** ADR 0482 — one step; the stores join through `tx`. */
  const step = <T>(work: (tx: Transaction | undefined) => Promise<T>): Promise<T> =>
    options.transaction ? options.transaction(work) : work(undefined);
  /** ADR 0482 — the audit row of a team change, inside its step: never swallowed. */
  const auditInStep = async (entry: AuditEntryInput, tx: Transaction | undefined): Promise<void> => {
    if (options.recordAudit) await options.recordAudit(entry, tx);
    else console.warn(`[security-audit] ${entry.action} ${entry.target}`);
  };

  function fail(res: Response, err: unknown): void {
    if (err instanceof z.ZodError) {
      res.status(400).json({
        error: 'invalid_body',
        issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
      return;
    }
    if (err instanceof AgentConfigRevisionConflictError) {
      res.status(409).json({
        error: 'config_revision_conflict',
        code: 'admin_agents.config_revision_conflict',
        message: err.message,
        resource: err.resource,
        expected_revision: err.expectedRevision,
        current_revision: err.currentRevision,
      });
      return;
    }
    if (err instanceof TeamMembershipError) {
      res.status(409).json({ error: err.code, message: err.message });
      return;
    }
    console.error('[agent-teams] administrator route failed:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'internal_error' });
  }

  async function agentOr404(req: Request, res: Response, param = 'slug'): Promise<AgentRow | undefined> {
    const store = options.getConfigStore();
    if (!store) {
      res.status(503).json({ error: 'management_layer_unavailable' });
      return undefined;
    }
    const slug = req.params[param];
    if (typeof slug !== 'string' || slug.length === 0) {
      res.status(400).json({ error: 'invalid_slug' });
      return undefined;
    }
    const agent = await store.getAgentBySlug(slug);
    if (!agent) {
      res.status(404).json({ error: 'not_found', slug });
      return undefined;
    }
    return agent;
  }

  function standing(lead: AgentRow, member: AgentRow, byGrant: boolean): Pick<ConsultationReadiness, 'ready' | 'by' | 'reason'> {
    const reason = teamConsultationBlock({ lead, member, instanceDefaultSlug: options.instanceDefaultSlug?.() }) ?? null;
    if (reason === null) return { ready: true, by: 'team', reason };
    // Neither agent is asked while it is disabled or a moderator, grant or not.
    const grantWorks = byGrant && reason === 'lead_is_default_agent';
    return { ready: grantWorks, by: grantWorks ? 'grant' : null, reason };
  }

  async function readiness(lead: AgentRow, member: AgentRow): Promise<ConsultationReadiness> {
    const [leadSwitches, memberSwitches, grant] = await Promise.all([
      options.consultationStore.getSwitches(lead.id),
      options.consultationStore.getSwitches(member.id),
      options.consultationStore.getGrant(lead.id, member.id),
    ]);
    const leadMayConsult = leadSwitches?.mayConsult ?? false;
    const memberConsultable = memberSwitches?.consultable ?? false;
    const granted = grant !== undefined;
    return {
      ...standing(lead, member, leadMayConsult && memberConsultable && granted),
      lead_may_consult: leadMayConsult,
      member_consultable: memberConsultable,
      granted,
    };
  }

  /**
   * Why `member` cannot join the team of `lead` as things stand, if so. An
   * agent may have several leads; only a cycle is refused. Walks up every
   * lead of the lead: meeting the member means the edge closes a cycle.
   */
  async function membershipRefusal(lead: AgentRow, member: AgentRow): Promise<TeamMembershipError | undefined> {
    const seen = new Set<string>();
    const open = [lead.id];
    for (let current = open.pop(); current !== undefined && seen.size < MAX_TEAM_AGENTS_WALKED; current = open.pop()) {
      if (current === member.id) {
        return new TeamMembershipError('team_cycle', 'the agent is above this lead already; a team cannot contain its own lead');
      }
      if (seen.has(current)) continue;
      seen.add(current);
      open.push(...(await options.teamStore.leadsOf(current)).map((edge) => edge.leadAgentId));
    }
    return undefined;
  }

  // #2049 — the draft agent of a Plugin Builder preview is read and deleted,
  // never configured: it neither leads nor joins a team.
  router.use('/agents/:slug/team', (req: Request, res: Response, next) => {
    // `req.path` is not decoded; the handlers read decoded params, so the
    // guard decodes too (`%62uilder-preview-…` is `builder-preview-…`).
    const slugs = [req.params['slug'], ...(req.path.match(/^\/members\/([^/]+)/)?.slice(1) ?? []).map(decodeSegment)];
    const preview = slugs.find((s) => typeof s === 'string' && isPreviewDraftAgentSlug(s));
    if (preview && !['GET', 'HEAD', 'DELETE'].includes(req.method)) {
      res.status(409).json({
        error: 'preview_draft_agent',
        message: `"${preview}" is the draft agent of a Plugin Builder preview; it can only be read or deleted`,
      });
      return;
    }
    next();
  });

  // Every team of the instance in one read: `{ teams: [{ lead, member }] }`.
  /** A team's own grant as the audit shows it. */
  const teamGrantView = (lead: AgentRow, member: AgentRow, grant: ConsultationGrant): Record<string, unknown> => ({
    from: lead.slug,
    to: member.slug,
    channelScope: grant.channelScope,
    allowedCapabilities: grant.allowedCapabilities,
    memoryAccess: grant.memoryAccess,
    disclosure: grant.disclosure,
    maxCallsPerTurn: grant.maxCallsPerTurn,
    maxCallsPerDay: grant.maxCallsPerDay,
    viaTeam: grant.viaTeam,
  });

  /**
   * The consultation settings a new team edge implies, stored in the edge's
   * step so the settings of both agents show what the team permits: asking on
   * for the lead, being asked on for the member, and a grant marked as the
   * team's. Each write that changes something is audited like the same change
   * by hand. The two agent rows are locked in id order, as the delete of an
   * agent takes them.
   */
  const storeTeamConsultation = async (
    lead: AgentRow,
    member: AgentRow,
    admin: string,
    actor: AuditEntryInput['actor'],
    tx: Transaction | undefined,
  ): Promise<void> => {
    const turnOn = async (agent: AgentRow, key: 'mayConsult' | 'consultable'): Promise<void> => {
      const before = await options.consultationStore.getSwitches(agent.id, tx, true);
      if (!before || before[key]) return;
      const after = await options.consultationStore.setSwitches(agent.id, { [key]: true }, tx);
      await auditInStep({ actor, action: 'agent.consultation_change', target: `agent:${agent.slug}`, before, after }, tx);
    };
    const writes: Array<[AgentRow, 'mayConsult' | 'consultable']> = [
      [lead, 'mayConsult'],
      [member, 'consultable'],
    ];
    writes.sort(([a], [b]) => (a.id < b.id ? -1 : 1));
    for (const [agent, key] of writes) await turnOn(agent, key);
    const grant = await options.consultationStore.ensureTeamGrant(lead.id, member.id, admin, tx);
    if (!grant) return;
    for (const slug of [lead.slug, member.slug]) {
      await auditInStep({
        actor,
        action: 'agent.consultation_change',
        target: `agent:${slug}`,
        before: null,
        after: teamGrantView(lead, member, grant),
      }, tx);
    }
  };

  /**
   * The team's own grant leaves with the edge. A grant an administrator set
   * or edited stays, and so do the switches: other grants may rest on them,
   * and without a grant they permit nothing.
   */
  const dropTeamConsultation = async (
    lead: AgentRow,
    member: AgentRow,
    actor: AuditEntryInput['actor'],
    tx: Transaction | undefined,
  ): Promise<void> => {
    const grant = await options.consultationStore.deleteTeamGrant(lead.id, member.id, tx);
    if (!grant) return;
    for (const slug of [lead.slug, member.slug]) {
      await auditInStep({
        actor,
        action: 'agent.consultation_change',
        target: `agent:${slug}`,
        before: teamGrantView(lead, member, grant),
        after: null,
      }, tx);
    }
  };

  router.get('/agent-teams', async (_req, res) => {
    try {
      const store = options.getConfigStore();
      if (!store) {
        res.status(503).json({ error: 'management_layer_unavailable' });
        return;
      }
      const [edges, agents] = await Promise.all([options.teamStore.listEdges(), store.listAgents()]);
      const slugs = new Map(
        agents.filter((a) => !isPreviewDraftAgentSlug(a.slug)).map((a) => [a.id, a.slug] as const),
      );
      res.json({ teams: teamPairsOf(edges, (id) => slugs.get(id)) });
    } catch (err) {
      fail(res, err);
    }
  });

  router.get('/agents/:slug/team', async (req, res) => {
    try {
      const agent = await agentOr404(req, res);
      if (!agent) return;
      const store = options.getConfigStore();
      const [edges, leadEdges, revisions] = await Promise.all([
        options.teamStore.membersOf(agent.id),
        options.teamStore.leadsOf(agent.id),
        store?.configRevisions(agent.id),
      ]);
      // Who reaches this agent through its leads, in one place: each lead
      // with whom it is available to. Not shown when that cannot be read.
      const principals =
        leadEdges.length > 0 && options.listAvailabilityPrincipals
          ? await options.listAvailabilityPrincipals().catch((err: unknown) => {
              console.error('[agent-teams] could not read the availability of the leads:', err instanceof Error ? err.message : err);
              return undefined;
            })
          : undefined;
      const leads: Record<string, unknown>[] = [];
      for (const edge of leadEdges) {
        const lead = await store?.getAgentById(edge.leadAgentId);
        if (!lead) continue;
        leads.push({
          slug: lead.slug,
          name: lead.name,
          ...(principals
            ? {
                status: lead.status,
                availability: {
                  everyone: lead.availableToEveryone === true,
                  channels: lead.availableChannels ?? null,
                  principals: principals.filter((p) => p.agentId === lead.id).map((p) => p.principal),
                },
              }
            : {}),
        });
      }
      const members: Record<string, unknown>[] = [];
      for (const edge of edges) {
        const member = await store?.getAgentById(edge.memberAgentId);
        if (!member) continue;
        members.push({
          slug: member.slug,
          name: member.name,
          added_by: edge.createdBy,
          added_at: edge.createdAt.toISOString(),
          consultation: await readiness(agent, member),
        });
      }
      res.json({
        slug: agent.slug,
        revision: revisions?.team ?? 0,
        // `lead` is the first of `leads` (oldest edge), for readers that know one.
        lead: leads[0] ? { slug: leads[0]['slug'], name: leads[0]['name'] } : null,
        leads,
        members,
      });
    } catch (err) {
      fail(res, err);
    }
  });

  router.put('/agents/:slug/team/members/:member', withBroadReachLock(async (req, res) => {
    const admin = signedInEmail(req);
    try {
      const { expected, rest } = splitExpectedRevision(req.body ?? {});
      const body = AddMemberBodySchema.parse(rest ?? {});
      const lead = await agentOr404(req, res);
      if (!lead) return;
      const member = await agentOr404(req, res, 'member');
      if (!member) return;
      if (lead.id === member.id) {
        res.status(400).json({ error: 'self_member', message: 'an agent cannot be a member of its own team' });
        return;
      }
      // A team is a group of colleagues who can ask each other; a blueprint
      // that neither consults nor is consulted (a moderator) stays outside.
      if (blueprintOmits(lead, 'consultation') || blueprintOmits(member, 'consultation')) {
        res.status(409).json({ error: 'blueprint_omits', message: 'moderators neither lead nor join a team' });
        return;
      }
      const store = options.getConfigStore();
      if (!store) {
        res.status(503).json({ error: 'management_layer_unavailable' });
        return;
      }
      // Checked before the revision is claimed, so a refused add moves no
      // counter (ADR-0277). The store checks again inside its transaction.
      const refusal = await membershipRefusal(lead, member);
      if (refusal) throw refusal;
      // Already a member: nothing changes, so no revision moves either.
      if ((await options.teamStore.leadsOf(member.id)).some((edge) => edge.leadAgentId === lead.id)) {
        res.json({
          ok: true,
          lead: lead.slug,
          member: member.slug,
          created: false,
          revision: (await store.configRevisions(lead.id)).team,
          consultation: await readiness(lead, member),
        });
        return;
      }
      const actor = auditActorFromRequest(req);
      // #2054 / ADR-0384 — before anything is written: everyone who may use
      // the lead gets what this member delivers with its own rights.
      const gate = await requireTeamReachConfirmation({
        sources: options.reachSources?.() ?? {},
        lead,
        leadForEveryone: lead.availableToEveryone === true,
        members: [{ id: member.id, slug: member.slug, plugins: (await store.listAgentPlugins?.(member.id)) ?? [] }],
        change: 'team_member',
        confirmed: body.confirmBroadReach === true,
        confirmToken: body.confirmToken,
        actor,
      });
      if (!gate.ok) {
        res.status(gate.status).json(gate.body);
        return;
      }
      // #2515 (ADR-0277) — the revision is claimed inside the store's
      // transaction, after its own check: a concurrent writer that makes that
      // check fail (or adds the edge first) leaves the revision where it was.
      // ADR 0482 — that transaction is this step: the audit rows join it.
      const added = await step(async (tx) => {
        const result = await options.teamStore.addMember(lead.id, member.id, admin, {
          claimTeamRevision: { expected },
        }, tx);
        // A store that inserted without claiming would move no revision for a change.
        if (result.created && result.revision === undefined) {
          throw new Error('agent team store: an inserted member must claim the team revision');
        }
        if (result.created) {
          if (gate.audit) await auditInStep(gate.audit, tx);
          // ADR-0366 — the instance default asks nobody over a team, so nothing
          // is stored that would let it.
          if (lead.slug !== options.instanceDefaultSlug?.()) {
            await storeTeamConsultation(lead, member, admin, actor, tx);
          }
          // Audited on both agents, like a consultation grant.
          for (const slug of [lead.slug, member.slug]) {
            await auditInStep({
              actor,
              action: 'agent.team_change',
              target: `agent:${slug}`,
              before: null,
              after: { lead: lead.slug, member: member.slug },
            }, tx);
          }
        }
        return result;
      });
      const revision = added.revision ?? (await store.configRevisions(lead.id)).team;
      if (added.created) {
        await teamChanged();
        // In the background; bringing a bot into a room asks the platform.
        void options.teamCoupling?.memberJoinedTeam(lead.id, member.id).catch((err: unknown) => {
          console.error('[admin-agent-teams] could not bring a new member into the rooms of its lead:', err instanceof Error ? err.message : err);
        });
      }
      res.json({
        ok: true,
        lead: lead.slug,
        member: member.slug,
        created: added.created,
        revision,
        consultation: await readiness(lead, member),
      });
    } catch (err) {
      fail(res, err);
    }
  }));

  router.delete('/agents/:slug/team/members/:member', async (req, res) => {
    try {
      const { expected, rest } = splitExpectedRevision(req.body ?? {});
      EmptyBodySchema.parse(rest ?? {});
      const lead = await agentOr404(req, res);
      if (!lead) return;
      const member = await agentOr404(req, res, 'member');
      if (!member) return;
      const store = options.getConfigStore();
      if (!store) {
        res.status(503).json({ error: 'management_layer_unavailable' });
        return;
      }
      const edges = await options.teamStore.membersOf(lead.id);
      if (!edges.some((edge) => edge.memberAgentId === member.id)) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      // ADR 0482 — the revision, the edge and both audit rows: one step.
      const actor = auditActorFromRequest(req);
      const { revision, removed } = await step(async (tx) => {
        const claimed = await store.claimConfigRevision(lead.id, 'team', expected, tx);
        const edge = await options.teamStore.removeMember(lead.id, member.id, tx);
        if (edge) {
          await dropTeamConsultation(lead, member, actor, tx);
          for (const slug of [lead.slug, member.slug]) {
            await auditInStep({
              actor,
              action: 'agent.team_change',
              target: `agent:${slug}`,
              before: { lead: lead.slug, member: member.slug },
              after: null,
            }, tx);
          }
        }
        return { revision: claimed, removed: edge };
      });
      if (removed) {
        await teamChanged();
        // In the background; taking a bot out of a room asks the platform.
        void options.teamCoupling?.memberLeftTeam(lead.id, member.id).catch((err: unknown) => {
          console.error('[admin-agent-teams] could not end the coupled rooms of a member:', err instanceof Error ? err.message : err);
        });
      }
      res.json({ ok: true, revision });
    } catch (err) {
      fail(res, err);
    }
  });

  router.get('/agents/:slug/team/invitations', async (req, res) => {
    try {
      const agent = await agentOr404(req, res);
      if (!agent) return;
      const store = options.getConfigStore();
      const records = await options.teamStore.invitesOfLead(agent.id);
      const slugs = new Map<string, string>([[agent.id, agent.slug]]);
      for (const id of new Set(records.map((record) => record.memberAgentId))) {
        const other = await store?.getAgentById(id);
        if (other) slugs.set(id, other.slug);
      }
      res.json({ invitations: records.map((record) => inviteView(record, slugs)) });
    } catch (err) {
      fail(res, err);
    }
  });

  return router;
}
