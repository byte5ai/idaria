/**
 * ADR-0384 — the administrator routes of an agent team: members are added and
 * removed on the lead with its own revision, a member may have several leads, a team
 * never contains its lead, moderators stay outside, and every change is
 * audited on both agents. The answers name what a consultation lead → member
 * lacks and write none of it.
 */

import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';

import express from 'express';
// From the package, not its source: the router matches the conflict by class.
import { AgentConfigRevisionConflictError, type AgentConfigResource, type AgentRow } from '@idaria/orchestrator';

import {
  TeamMembershipError,
  closesTeamCycle,
  leadsByMember,
  type AddMemberOptions,
  type TeamEdge,
  type TeamInviteRecord,
} from '../src/agentTeams/agentTeamStore.js';
import type { AuditEntryInput } from '../src/auth/adminAuditLog.js';
import type { ConsultationGrant } from '../src/consultation/consultationStore.js';
import { twoSystems } from './_helpers/twoConnectedSystems.js';
import { createAdminAgentTeamsRouter, type AdminAgentTeamsRouterOptions } from '../src/routes/adminAgentTeams.js';
import { signedInAs, TEST_ADMIN } from './_helpers/requestIdentity.js';
import { inMemoryTransaction } from './_helpers/inMemoryTransaction.js';

function agent(slug: string, overrides: Partial<AgentRow> = {}): AgentRow {
  return {
    id: `id-${slug}`,
    slug,
    name: slug.toUpperCase(),
    description: null,
    privacyProfile: 'default',
    status: 'enabled',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  } as AgentRow;
}

/** The grant a team writes: the table's default terms, marked as the team's. */
function teamGrant(fromAgentId: string, toAgentId: string): ConsultationGrant {
  return {
    fromAgentId,
    toAgentId,
    channelScope: null,
    allowedCapabilities: [],
    memoryAccess: 'none',
    disclosure: {},
    maxCallsPerTurn: 2,
    maxCallsPerDay: 50,
    createdBy: 'admin',
    createdAt: new Date(0),
    updatedBy: null,
    updatedAt: new Date(0),
    viaTeam: true,
  };
}

class FakeTeams {
  edges: TeamEdge[] = [];
  invites: TeamInviteRecord[] = [];
  /** #2515 — the store claims the lead's `team` revision inside its add, after its own check. */
  claim: (leadAgentId: string, expected: number | undefined) => number = () => 0;
  /** A concurrent writer that makes the store's own check fail after the route's check passed. */
  refuseInStore: TeamMembershipError | undefined;

  async membersOf(leadAgentId: string): Promise<readonly TeamEdge[]> {
    return this.edges.filter((e) => e.leadAgentId === leadAgentId);
  }
  async leadsOf(memberAgentId: string): Promise<readonly TeamEdge[]> {
    return this.edges.filter((e) => e.memberAgentId === memberAgentId);
  }
  async addMember(leadAgentId: string, memberAgentId: string, createdBy: string, options: AddMemberOptions = {}) {
    const existing = this.edges.find((e) => e.leadAgentId === leadAgentId && e.memberAgentId === memberAgentId);
    if (existing) return { edge: existing, created: false };
    if (this.refuseInStore) throw this.refuseInStore;
    if (closesTeamCycle(leadsByMember(this.edges), leadAgentId, memberAgentId)) throw new TeamMembershipError('team_cycle', 'cycle');
    const revision = options.claimTeamRevision ? this.claim(leadAgentId, options.claimTeamRevision.expected) : undefined;
    const edge: TeamEdge = { leadAgentId, memberAgentId, createdBy, createdAt: new Date(this.edges.length) };
    this.edges.push(edge);
    return { edge, created: true, ...(revision !== undefined ? { revision } : {}) };
  }
  async removeMember(leadAgentId: string, memberAgentId: string): Promise<TeamEdge | undefined> {
    const found = this.edges.find((e) => e.leadAgentId === leadAgentId && e.memberAgentId === memberAgentId);
    this.edges = this.edges.filter((e) => e !== found);
    return found;
  }
  async invitesOfLead(leadAgentId: string): Promise<readonly TeamInviteRecord[]> {
    return this.invites.filter((i) => i.leadAgentId === leadAgentId);
  }
}

describe('admin teams router (ADR-0384)', () => {
  let server: Server;
  let base: string;
  let agents: AgentRow[];
  let teams: FakeTeams;
  let revisions: Map<string, number>;
  let audits: AuditEntryInput[];
  /** ADR-0386 — the pairs the route reported as ended. */
  let left: string[] = [];
  /** #2054 — the plugins each agent holds; the instance has two connected systems. */
  let grantsOf = new Map<string, string[]>();
  /** …and the pairs it reported as new. */
  let joined: string[] = [];
  let switches: Map<string, { consultable: boolean; mayConsult: boolean }>;
  let grants: Set<string>;
  /** The grants a team wrote and nobody edited since. */
  let teamGrants: Set<string>;
  let defaultSlug: string | undefined;
  /** ADR 0482 — makes the next audit insert fail. */
  let auditFails = false;

  before(async () => {
    const app = express();
    app.use(signedInAs());
    app.use(express.json());
    const options: AdminAgentTeamsRouterOptions = {
      getConfigStore: () => ({
        getAgentBySlug: async (slug: string) => agents.find((a) => a.slug === slug),
        getAgentById: async (id: string) => agents.find((a) => a.id === id),
        listAgentPlugins: async (agentId: string) =>
          (grantsOf.get(agentId) ?? []).map((pluginId) => ({ agentId, pluginId, config: {}, enabled: true, createdAt: new Date(0) })),
        listAgents: async () => agents,
        claimConfigRevision: async (agentId: string, resource: AgentConfigResource, expected?: number) => {
          const key = `${agentId}:${resource}`;
          const current = revisions.get(key) ?? 0;
          if (expected !== undefined && expected !== current) {
            throw new AgentConfigRevisionConflictError(resource, expected, current);
          }
          revisions.set(key, current + 1);
          return current + 1;
        },
        configRevisions: async (agentId: string) =>
          ({ team: revisions.get(`${agentId}:team`) ?? 0 }) as Record<AgentConfigResource, number>,
      }),
      teamStore: {
        listEdges: async () => teams.edges,
        membersOf: (id) => teams.membersOf(id),
        leadsOf: (id) => teams.leadsOf(id),
        addMember: (lead, member, by, opts, tx) => {
          assert.ok(tx, 'the edge joins the step');
          return teams.addMember(lead, member, by, opts);
        },
        removeMember: (lead, member, tx) => {
          assert.ok(tx, 'the edge joins the step');
          return teams.removeMember(lead, member);
        },
        invitesOfLead: (id) => teams.invitesOfLead(id),
      },
      consultationStore: {
        getSwitches: async (id: string) => switches.get(id) ?? { consultable: false, mayConsult: false },
        getGrant: async (from: string, to: string) =>
          grants.has(`${from}>${to}`)
            ? ({ fromAgentId: from, toAgentId: to } as Awaited<
                ReturnType<AdminAgentTeamsRouterOptions['consultationStore']['getGrant']>
              >)
            : undefined,
        setSwitches: async (id: string, patch: Partial<{ consultable: boolean; mayConsult: boolean }>, tx) => {
          assert.ok(tx, 'a switch joins the step');
          const now = { ...(switches.get(id) ?? { consultable: false, mayConsult: false }), ...patch };
          switches.set(id, now);
          return now;
        },
        ensureTeamGrant: async (from: string, to: string, _actor: string, tx) => {
          assert.ok(tx, 'the grant joins the step');
          if (grants.has(`${from}>${to}`)) return undefined;
          grants.add(`${from}>${to}`);
          teamGrants.add(`${from}>${to}`);
          return teamGrant(from, to);
        },
        deleteTeamGrant: async (from: string, to: string, tx) => {
          assert.ok(tx, 'the grant joins the step');
          if (!teamGrants.delete(`${from}>${to}`)) return undefined;
          grants.delete(`${from}>${to}`);
          return teamGrant(from, to);
        },
      },
      recordAudit: async (entry) => {
        if (auditFails) throw new Error('audit insert failed');
        audits.push(entry);
      },
      // The rollback puts the edges and the revisions back as they were.
      transaction: inMemoryTransaction(() => {
        const edges = [...teams.edges];
        const revs = new Map(revisions);
        const [switchesBefore, grantsBefore, teamGrantsBefore] = [new Map(switches), new Set(grants), new Set(teamGrants)];
        return () => {
          switches = switchesBefore;
          grants = grantsBefore;
          teamGrants = teamGrantsBefore;
          teams.edges = edges;
          revisions.clear();
          for (const [k, v] of revs) revisions.set(k, v);
        };
      }),
      reachSources: () => twoSystems(),
      listAvailabilityPrincipals: async () => [
        { agentId: 'id-hr', principal: 'user:olga@example.org' },
        { agentId: 'id-clerk', principal: 'user:nobody@example.org' },
      ],
      teamCoupling: {
        memberLeftTeam: async (leadId, memberId) => {
          left.push(`${leadId}>${memberId}`);
          return [];
        },
        memberJoinedTeam: async (leadId, memberId) => {
          joined.push(`${leadId}>${memberId}`);
          return [];
        },
      },
      instanceDefaultSlug: () => defaultSlug,
    };
    app.use('/api/v1/admin', createAdminAgentTeamsRouter(options));
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/v1/admin/agents`;
  });

  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  beforeEach(() => {
    agents = [
      agent('management'),
      agent('accounting'),
      agent('hr'),
      agent('clerk'),
      agent('moderator', { blueprint: 'moderator' } as Partial<AgentRow>),
    ];
    teams = new FakeTeams();
    revisions = new Map();
    teams.claim = (leadAgentId, expected) => {
      const key = `${leadAgentId}:team`;
      const current = revisions.get(key) ?? 0;
      if (expected !== undefined && expected !== current) {
        throw new AgentConfigRevisionConflictError('team', expected, current);
      }
      revisions.set(key, current + 1);
      return current + 1;
    };
    audits = [];
    left = [];
    grantsOf = new Map();
    joined = [];
    switches = new Map();
    grants = new Set();
    teamGrants = new Set();
    defaultSlug = undefined;
    auditFails = false;
  });

  describe('ADR-0387: `consultation` says what the broker would do when a person asks the lead', () => {
    const consultationOf = async (lead: string, index = 0) =>
      ((await json(await fetch(`${base}/${lead}/team`)))['members'] as Array<Record<string, unknown>>)[index]?.['consultation'];

    it('the instance default agent as lead gets no team consultation: not ready, with the reason', async () => {
      defaultSlug = 'management';
      const added = await json(await put('management', 'accounting'));
      assert.deepEqual(added['consultation'], {
        ready: false,
        by: null,
        reason: 'lead_is_default_agent',
        lead_may_consult: false,
        member_consultable: false,
        granted: false,
      });
      // Its members' own teams are not affected.
      await put('accounting', 'clerk');
      assert.deepEqual(await consultationOf('accounting'), {
        ready: true,
        by: 'team',
        reason: null,
        lead_may_consult: true,
        member_consultable: true,
        granted: true,
      });
      // ADR-0366 — nothing was stored that would let the default agent ask.
      assert.equal(switches.get('id-management'), undefined);
      assert.equal(grants.has('id-management>id-accounting'), false);
    });

    it('for the default agent an explicit grant with both switches still lets it ask, and says so', async () => {
      defaultSlug = 'management';
      await put('management', 'accounting');
      switches.set('id-management', { consultable: false, mayConsult: true });
      switches.set('id-accounting', { consultable: true, mayConsult: false });
      assert.equal(((await consultationOf('management')) as { ready: boolean }).ready, false, 'no grant yet');
      grants.add('id-management>id-accounting');
      assert.deepEqual(await consultationOf('management'), {
        ready: true,
        by: 'grant',
        reason: 'lead_is_default_agent',
        lead_may_consult: true,
        member_consultable: true,
        granted: true,
      });
    });

    it('a disabled member or lead is not asked, grant or not', async () => {
      await put('management', 'accounting');
      switches.set('id-management', { consultable: false, mayConsult: true });
      switches.set('id-accounting', { consultable: true, mayConsult: false });
      grants.add('id-management>id-accounting');
      agents = agents.map((a) => (a.slug === 'accounting' ? { ...a, status: 'disabled' } : a));
      const member = (await consultationOf('management')) as Record<string, unknown>;
      assert.deepEqual([member['ready'], member['by'], member['reason']], [false, null, 'member_not_active']);
      agents = agents.map((a) => ({ ...a, status: a.slug === 'management' ? 'disabled' : 'enabled' }));
      const lead = (await consultationOf('management')) as Record<string, unknown>;
      assert.deepEqual([lead['ready'], lead['by'], lead['reason']], [false, null, 'lead_not_active']);
    });
  });

  const put = (lead: string, member: string, body?: unknown): Promise<Response> =>
    fetch(`${base}/${lead}/team/members/${member}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
  const del = (lead: string, member: string, body?: unknown): Promise<Response> =>
    fetch(`${base}/${lead}/team/members/${member}`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
  const json = async (res: Response): Promise<Record<string, unknown>> =>
    (await res.json()) as Record<string, unknown>;

  it('ADR 0482 — add: an audit row that cannot be written leaves no edge, no revision, no coupling', async () => {
    auditFails = true;
    const res = await put('management', 'accounting');
    assert.equal(res.status, 500);
    assert.deepEqual(teams.edges, []);
    assert.equal(revisions.get('id-management:team'), undefined);
    assert.deepEqual(joined, []);
    assert.deepEqual([...switches], [], 'no switch stays on');
    assert.deepEqual([...grants], [], 'and no grant');
  });

  it('ADR 0482 — remove: an audit row that cannot be written keeps the edge and the revision', async () => {
    assert.equal((await put('management', 'accounting')).status, 200);
    auditFails = true;
    const res = await del('management', 'accounting');
    assert.equal(res.status, 500);
    assert.equal(teams.edges.length, 1);
    assert.equal(revisions.get('id-management:team'), 1);
    assert.deepEqual(left, []);
  });

  it('adds members to a lead and lists the team from both ends', async () => {
    const first = await put('management', 'accounting');
    assert.equal(first.status, 200);
    assert.deepEqual(await json(first), {
      ok: true,
      lead: 'management',
      member: 'accounting',
      created: true,
      revision: 1,
      consultation: { ready: true, by: 'team', reason: null, lead_may_consult: true, member_consultable: true, granted: true },
    });
    assert.equal((await put('management', 'hr')).status, 200);

    const team = await json(await fetch(`${base}/management/team`));
    assert.equal(team['revision'], 2);
    assert.equal(team['lead'], null);
    assert.deepEqual(
      (team['members'] as Array<Record<string, unknown>>).map((m) => [m['slug'], m['name'], m['added_by']]),
      [
        ['accounting', 'ACCOUNTING', TEST_ADMIN.email],
        ['hr', 'HR', TEST_ADMIN.email],
      ],
    );
    const member = await json(await fetch(`${base}/hr/team`));
    assert.deepEqual(member['lead'], { slug: 'management', name: 'MANAGEMENT' });
    assert.deepEqual(member['members'], []);
  });

  it('lists every team of the instance as pairs of slugs', async () => {
    await put('management', 'accounting');
    await put('accounting', 'clerk');
    const res = await fetch(`${base.replace(/\/agents$/, '')}/agent-teams`);
    assert.equal(res.status, 200);
    assert.deepEqual(await json(res), {
      teams: [
        { lead: 'management', member: 'accounting' },
        { lead: 'accounting', member: 'clerk' },
      ],
    });
  });

  it('audits a change once on each agent of the edge', async () => {
    await put('management', 'accounting');
    assert.deepEqual(
      audits.filter((a) => a.action === 'agent.team_change').map((a) => [a.action, a.target, a.before, a.after]),
      [
        ['agent.team_change', 'agent:management', null, { lead: 'management', member: 'accounting' }],
        ['agent.team_change', 'agent:accounting', null, { lead: 'management', member: 'accounting' }],
      ],
    );
    audits = [];
    assert.equal((await del('management', 'accounting')).status, 200);
    // ADR-0386 — the member is no longer there for its lead in any room.
    assert.deepEqual(left, ['id-management>id-accounting']);
    assert.deepEqual(
      audits.filter((a) => a.action === 'agent.team_change').map((a) => [a.target, a.before, a.after]),
      [
        ['agent:management', { lead: 'management', member: 'accounting' }, null],
        ['agent:accounting', { lead: 'management', member: 'accounting' }, null],
      ],
    );
  });

  it('adding the same member again changes and audits nothing', async () => {
    await put('management', 'accounting');
    audits = [];
    const again = await json(await put('management', 'accounting'));
    assert.equal(again['created'], false);
    assert.equal(again['revision'], 1, 'nothing changed, so the revision stays');
    assert.equal(revisions.get('id-management:team'), 1);
    assert.equal(teams.edges.length, 1);
    assert.deepEqual(audits, []);
  });

  it('adding a member stores what the team permits: both switches and a grant marked as the team\'s', async () => {
    const added = await json(await put('management', 'accounting'));
    // ADR-0387 — the assignment itself stays the permission; the flags now
    // show the stored settings as well.
    assert.deepEqual(added['consultation'], {
      ready: true,
      by: 'team',
      reason: null,
      lead_may_consult: true,
      member_consultable: true,
      granted: true,
    });
    assert.deepEqual(switches.get('id-management'), { consultable: false, mayConsult: true });
    assert.deepEqual(switches.get('id-accounting'), { consultable: true, mayConsult: false });
    assert.deepEqual([...teamGrants], ['id-management>id-accounting']);
    const view = { from: 'management', to: 'accounting', channelScope: null, allowedCapabilities: [], memoryAccess: 'none', disclosure: {}, maxCallsPerTurn: 2, maxCallsPerDay: 50, viaTeam: true };
    // Audited like the same change by hand, before the edge's own rows.
    assert.deepEqual(
      audits.filter((a) => a.action === 'agent.consultation_change').map((a) => [a.target, a.before, a.after]),
      [
        ['agent:accounting', { consultable: false, mayConsult: false }, { consultable: true, mayConsult: false }],
        ['agent:management', { consultable: false, mayConsult: false }, { consultable: false, mayConsult: true }],
        ['agent:management', null, view],
        ['agent:accounting', null, view],
      ],
    );
  });

  it('a switch that is on and a grant that exists are left as they are, and not audited', async () => {
    switches.set('id-management', { consultable: false, mayConsult: true });
    switches.set('id-accounting', { consultable: true, mayConsult: false });
    grants.add('id-management>id-accounting');
    await put('management', 'accounting');
    assert.deepEqual([...teamGrants], [], 'the administrator\'s grant stays its own');
    assert.deepEqual(audits.filter((a) => a.action === 'agent.consultation_change'), []);
  });

  it('removing a member takes the team\'s own grant with it; switches and an administrator\'s grant stay', async () => {
    await put('management', 'accounting');
    grants.add('id-management>id-hr');
    await put('management', 'hr');
    audits = [];
    assert.equal((await del('management', 'accounting')).status, 200);
    assert.equal((await del('management', 'hr')).status, 200);
    assert.deepEqual([...grants], ['id-management>id-hr']);
    assert.deepEqual(switches.get('id-management'), { consultable: false, mayConsult: true });
    assert.deepEqual(switches.get('id-accounting'), { consultable: true, mayConsult: false });
    const removed = audits.filter((a) => a.action === 'agent.consultation_change');
    assert.deepEqual(removed.map((a) => [a.target, a.after]), [['agent:management', null], ['agent:accounting', null]]);
    assert.equal((removed[0]?.before as { to?: string }).to, 'accounting');
  });

  it('lets an agent have several leads, each with its own revision and audit', async () => {
    assert.equal((await put('management', 'accounting')).status, 200);
    audits = [];
    const res = await put('hr', 'accounting');
    assert.equal(res.status, 200, 'a second lead does not replace the first');
    assert.deepEqual(joined, ['id-management>id-accounting', 'id-hr>id-accounting'], 'a new member follows its lead');
    assert.equal((await put('hr', 'accounting')).status, 200);
    assert.equal(joined.length, 2, 'an existing member is not brought in again');
    const body = await json(res);
    assert.equal(body['created'], true);
    assert.equal(body['revision'], 1);
    assert.equal(teams.edges.length, 2);
    assert.equal(revisions.get('id-hr:team'), 1);
    assert.equal(revisions.get('id-management:team'), 1, 'the other lead\'s team did not change');
    assert.deepEqual(
      audits.filter((a) => a.action === 'agent.team_change').map((a) => a.target),
      ['agent:hr', 'agent:accounting'],
    );

    const team = await json(await fetch(`${base}/accounting/team`));
    assert.deepEqual(team['lead'], { slug: 'management', name: 'MANAGEMENT' }, 'the first lead, for readers that know one');
    // ADR-0387 — who reaches the member through its leads, in one place.
    const leads = team['leads'] as { slug: string; availability: { everyone: boolean; principals: string[] } }[];
    assert.deepEqual(leads.map((l) => l.slug), ['management', 'hr']);
    assert.deepEqual(leads.map((l) => l.availability.principals), [[], ['user:olga@example.org']]);
    assert.equal(typeof leads[0]?.availability.everyone, 'boolean');
    const all = await json(await fetch(`${base.replace(/\/agents$/, '')}/agent-teams`));
    assert.deepEqual(all['teams'], [
      { lead: 'management', member: 'accounting' },
      { lead: 'hr', member: 'accounting' },
    ]);

    // Leaving one team leaves the other untouched.
    assert.equal((await del('management', 'accounting')).status, 200);
    assert.deepEqual(left, ['id-management>id-accounting']);
    const after = await json(await fetch(`${base}/accounting/team`));
    assert.deepEqual((after['leads'] as { slug: string }[]).map((l) => l.slug), ['hr']);
    assert.deepEqual(after['lead'], { slug: 'hr', name: 'HR' });
  });

  it('E2: a member that holds anything joins a lead everyone may use only with confirmBroadReach', async () => {
    agents = agents.map((a) => (a.slug === 'management' ? { ...a, availableToEveryone: true } : a));
    grantsOf.set('id-accounting', ['@acme/integration-odoo']);
    const refused = await put('management', 'accounting');
    assert.equal(refused.status, 409);
    const body = await json(refused);
    assert.equal(body['error'], 'broad_reach_confirmation_required');
    assert.equal(body['change'], 'team_member');
    assert.equal(body['lead'], 'management');
    assert.deepEqual((body['changes'] as { change: string; lead: string }[]).map((c) => [c.change, c.lead]), [['team_member', 'management']]);
    assert.deepEqual(body['members'], ['accounting']);
    assert.deepEqual(body['exposed'], [
      {
        member: 'accounting',
        grants: ['plugin:@acme/integration-odoo'],
        systems: [{ key: 'plugin:@acme/integration-odoo', name: 'Odoo', read: true, write: true }],
      },
    ]);
    assert.equal(teams.edges.length, 0, 'nothing was written');
    assert.equal(revisions.get('id-management:team'), undefined, 'a refused add moves no revision');
    assert.deepEqual(joined, []);

    // A member that holds nothing beyond the base modules needs no confirmation.
    assert.equal((await put('management', 'hr')).status, 200);
    // Confirmed: written, and the confirmation is audited.
    audits = [];
    // ADR-0388 — a token for other checks than apply now holds the request again.
    const wrong = await put('management', 'accounting', { confirmBroadReach: true, confirmToken: 'brc3:other' });
    assert.equal(wrong.status, 409);
    assert.equal((await json(wrong))['staleConfirmation'], true);
    assert.equal(teams.edges.length, 1, 'only hr was written');
    const ok = await put('management', 'accounting', { confirmBroadReach: true, confirmToken: body['confirmToken'] });
    assert.equal(ok.status, 200);
    assert.equal(audits[0]?.action, 'agent.broad_reach_team');
    assert.deepEqual(audits[0]?.after, {
      lead: 'management',
      members: ['accounting'],
      grants: { accounting: ['plugin:@acme/integration-odoo'] },
      change: 'team_member',
      changes: ['team_member'],
      confirmed: true,
    });
    // Under a lead for named people nobody is asked.
    assert.equal((await put('clerk', 'accounting')).status, 200);
    // Any other field is still refused.
    assert.equal((await put('management', 'clerk', { members: ['x'] })).status, 400);
  });

  it('refuses a cycle through any of several leads', async () => {
    assert.equal((await put('management', 'accounting')).status, 200);
    assert.equal((await put('hr', 'accounting')).status, 200);
    assert.equal((await put('accounting', 'clerk')).status, 200);
    for (const top of ['management', 'hr']) {
      const res = await put('clerk', top);
      assert.equal(res.status, 409, top);
      assert.equal((await json(res))['error'], 'team_cycle');
    }
    assert.equal((await put('management', 'management')).status, 400, 'an agent is not its own member');
    assert.equal(teams.edges.length, 3);
    assert.equal(revisions.get('id-clerk:team'), undefined, 'a refused add moves no revision');
  });

  it('allows a chain and refuses a cycle', async () => {
    assert.equal((await put('management', 'accounting')).status, 200);
    assert.equal((await put('accounting', 'clerk')).status, 200, 'a member may lead a team of its own');
    const cycle = await put('clerk', 'management');
    assert.equal(cycle.status, 409);
    assert.equal((await json(cycle))['error'], 'team_cycle');
    assert.equal(revisions.get('id-clerk:team'), undefined, 'a refused add moves no revision');
  });

  it('#2515 — an add the store refuses after the route\'s check moves no revision', async () => {
    // A concurrent writer (an agent deletion, a plan step) makes the store's
    // own check fail after the route's check passed.
    teams.refuseInStore = new TeamMembershipError('team_cycle', 'cycle');
    const res = await put('management', 'accounting', { expected_revision: 0 });
    assert.equal(res.status, 409);
    assert.equal((await json(res))['error'], 'team_cycle');
    assert.equal(revisions.get('id-management:team'), undefined, 'a refused add moves no revision');
    assert.equal(teams.edges.length, 0);
    teams.refuseInStore = undefined;
    const ok = await put('management', 'accounting', { expected_revision: 0 });
    assert.equal(ok.status, 200);
    assert.equal((await json(ok))['revision'], 1);
  });

  it('refuses an agent as its own member', async () => {
    const res = await put('management', 'management');
    assert.equal(res.status, 400);
    assert.equal((await json(res))['error'], 'self_member');
  });

  it('keeps moderators outside, as lead and as member', async () => {
    for (const [lead, member] of [
      ['management', 'moderator'],
      ['moderator', 'hr'],
    ] as const) {
      const res = await put(lead, member);
      assert.equal(res.status, 409, `${lead} → ${member}`);
      assert.equal((await json(res))['error'], 'blueprint_omits');
    }
    assert.equal(teams.edges.length, 0);
  });

  it('refuses a stale revision and writes nothing', async () => {
    await put('management', 'accounting');
    const stale = await put('management', 'hr', { expected_revision: 0 });
    assert.equal(stale.status, 409);
    const body = await json(stale);
    assert.equal(body['error'], 'config_revision_conflict');
    assert.equal(body['code'], 'admin_agents.config_revision_conflict');
    assert.equal(body['resource'], 'team');
    assert.equal(body['expected_revision'], 0);
    assert.equal(body['current_revision'], 1);
    assert.equal(teams.edges.length, 1);
    assert.equal((await put('management', 'hr', { expected_revision: 1 })).status, 200);
    const staleDelete = await del('management', 'hr', { expected_revision: 1 });
    assert.equal(staleDelete.status, 409);
    assert.equal(teams.edges.length, 2);
    assert.deepEqual(left, [], 'a refused removal ends nothing');
  });

  it('answers 404 for an unknown agent and for a member that is not in the team', async () => {
    assert.equal((await put('management', 'nobody')).status, 404);
    assert.equal((await put('nobody', 'hr')).status, 404);
    assert.equal((await fetch(`${base}/nobody/team`)).status, 404);
    assert.equal((await del('management', 'hr')).status, 404);
  });

  it('refuses unknown fields in the body', async () => {
    const res = await put('management', 'hr', { grant: true });
    assert.equal(res.status, 400);
    assert.equal(teams.edges.length, 0);
  });

  it('never configures the draft agent of a Plugin Builder preview', async () => {
    agents.push(agent('builder-preview-d1'));
    for (const [lead, member] of [
      ['builder-preview-d1', 'hr'],
      ['management', 'builder-preview-d1'],
      // An encoded segment is the same slug once Express decodes it.
      ['management', '%62uilder-preview-d1'],
    ] as const) {
      const res = await put(lead, member);
      assert.equal(res.status, 409);
      assert.equal((await json(res))['error'], 'preview_draft_agent');
    }
  });

  it('lists the co-invitations a lead caused', async () => {
    teams.invites = [
      {
        channelType: 'slack',
        chatId: 'C1',
        scopeId: null,
        broughtByKernel: false,
        leadAgentId: 'id-management',
        memberAgentId: 'id-hr',
        status: 'needs_human',
        detail: 'private channel',
        inviteUrl: 'https://example.org/add',
        invitedBy: 'user:marta@example.org',
        createdAt: new Date(0),
        updatedAt: new Date(1000),
      },
    ];
    const body = await json(await fetch(`${base}/management/team/invitations`));
    assert.deepEqual(body['invitations'], [
      {
        channel_type: 'slack',
        chat_id: 'C1',
        lead: 'management',
        member: 'hr',
        scope_id: null,
        status: 'needs_human',
        detail: 'private channel',
        removal_pending: false,
        invite_url: 'https://example.org/add',
        invited_by: 'user:marta@example.org',
        created_at: '1970-01-01T00:00:00.000Z',
        updated_at: '1970-01-01T00:00:01.000Z',
      },
    ]);
    assert.deepEqual((await json(await fetch(`${base}/hr/team/invitations`)))['invitations'], []);
  });
});
