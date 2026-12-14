/**
 * #2090 — where execution scopes meet the rest of the kernel: agent
 * discussions take the shared chat reservation (spec 2043 §5.3), and
 * the administrator sees open scopes and sets the kill switch.
 */

import { strict as assert } from 'node:assert';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { after, before, beforeEach, describe, it } from 'node:test';

import express from 'express';

import { inMemoryTransaction } from './_helpers/inMemoryTransaction.js';
import { listenLoopback } from './_helpers/listenLoopback.js';

import type { AuditEntryInput } from '../src/auth/adminAuditLog.js';
import {
  ConductorDiscussionService,
  DiscussionChatBusyError,
  discussionReservationsOn,
  type DiscussionReservationStore,
  type DiscussionReservations,
} from '../src/conductor/discussionService.js';
import type { ExecutionScopeStore, KillSwitch, ReservationRow, ScopeRow } from '../src/execution/scopeStore.js';
import type { RunningDiscussion, StopDiscussionResult } from '../src/conductor/discussionAdmin.js';
import { createAdminExecutionRouter } from '../src/routes/adminExecution.js';
import { signIn } from './_helpers/requestIdentity.js';

const RESERVATION: ReservationRow = {
  id: '44444444-4444-4444-8444-444444444444',
  channelType: 'teams',
  chatId: '19:stale@thread.v2',
  holderKind: 'agent_discussion',
  processId: 'discussion:17',
  role: 'home',
  reservedAt: '2026-11-19T06:00:00.000Z',
};

const DISCUSSION: RunningDiscussion = {
  workflowId: '33333333-3333-4333-8333-333333333333',
  slug: 'eph-discussion-ab12cd34',
  openedBy: 'hr',
  participants: ['hr', 'accounting'],
  topic: 'Budget 2027',
  chat: { channelType: 'teams', chatId: 'conv-1' },
  status: 'running',
  startedAt: '2026-11-19T07:00:00.000Z',
  stopRequestedAt: null,
  expiresAt: '2026-11-20T07:00:00.000Z',
  incomplete: false,
};

const START = { channelType: 'teams', chatId: 'conv-1', participants: ['hr', 'accounting'], topic: 'Budget' };

function discussion(opts: { reserve: boolean; runFails?: boolean }) {
  const calls: string[] = [];
  const reservations: DiscussionReservations = {
    reserve: (channelType, chatId) => {
      calls.push(`reserve(${channelType}, ${chatId})`);
      return Promise.resolve(opts.reserve ? 'res-1' : false);
    },
    release: (channelType, chatId, reservationId, reason) => {
      calls.push(`release(${channelType}, ${chatId}, ${String(reservationId)}, ${reason})`);
      return Promise.resolve();
    },
  };
  const service = new ConductorDiscussionService({
    identityFor: () => ({ channelKey: 'bot' }),
    reservations,
    ephemeralRuns: {
      createEphemeralRun: () => {
        calls.push('createEphemeralRun');
        return opts.runFails
          ? Promise.reject(new Error('pattern missing'))
          : Promise.resolve({ runId: 'run-1', workflowId: 'wf-1', workflowSlug: 'eph', expiresAt: new Date(Date.now() + 60_000).toISOString() });
      },
    },
    attachments: {
      getByChat: () => Promise.resolve(undefined),
      upsertPending: () => {
        calls.push('upsertPending');
        return Promise.resolve({});
      },
      attachToWorkflow: () => Promise.resolve(undefined),
    } as never,
  });
  return { service, calls };
}

describe('#2090 agent discussions share the chat reservation', () => {
  it('takes the reservation before it claims the floor', async () => {
    const { service, calls } = discussion({ reserve: true });
    await service.start(START);
    assert.deepEqual(calls, ['reserve(teams, conv-1)', 'upsertPending', 'createEphemeralRun']);
  });

  it('is refused while a moderation holds the chat, and claims nothing', async () => {
    const { service, calls } = discussion({ reserve: false });
    await assert.rejects(
      () => service.start(START),
      (err: unknown) => err instanceof DiscussionChatBusyError && /a moderation or another discussion start holds this chat/.test(err.message),
    );
    assert.deepEqual(calls, ['reserve(teams, conv-1)']);
  });

  it('gives the reservation back when the discussion does not start', async () => {
    const { service, calls } = discussion({ reserve: true, runFails: true });
    await assert.rejects(() => service.start(START), /pattern missing/);
    // Only the reservation this start took, by its id.
    assert.equal(calls.at(-1), 'release(teams, conv-1, res-1, discussion did not start)');
  });

  it('an in-flight start keeps its reservation: the second start is refused, and the first binds and holds it', async () => {
    // A fake execution store: one active discussion reservation per chat.
    let held: { processId: string; reservedAt: string } | undefined;
    const store: DiscussionReservationStore = {
      reserve: ({ processId }) => {
        if (held) return Promise.resolve({ ok: false, heldBy: { holderKind: 'agent_discussion', ...held } });
        held = { processId, reservedAt: new Date().toISOString() };
        return Promise.resolve({ ok: true });
      },
      release: ({ processId }) => {
        if (!held || (processId !== undefined && processId !== held.processId)) return Promise.resolve(0);
        held = undefined;
        return Promise.resolve(1);
      },
    };
    let n = 0;
    const reservations = discussionReservationsOn(() => store, () => `discussion:${String(++n)}`);
    let bound: string | undefined;
    const attachments = {
      getByChat: () => Promise.resolve(undefined),
      upsertPending: () => Promise.resolve({}),
      attachToWorkflow: ({ workflowId }: { workflowId: string }) => {
        if (bound) return Promise.resolve(undefined);
        bound = workflowId;
        return Promise.resolve({ id: `att-${workflowId}` });
      },
      delete: () => Promise.resolve(),
    } as never;
    let bOutcome: unknown;
    const serviceB = new ConductorDiscussionService({
      identityFor: () => ({ channelKey: 'bot' }),
      reservations,
      ephemeralRuns: {
        createEphemeralRun: () => Promise.reject(new Error('B must not reach its run')),
      },
      attachments,
    });
    const serviceA = new ConductorDiscussionService({
      identityFor: () => ({ channelKey: 'bot' }),
      reservations,
      ephemeralRuns: {
        // A has reserved; B attempts while A is in flight; then A binds.
        createEphemeralRun: async (_input: unknown, options?: { beforeStart?: (id: string, at: Date) => Promise<void> }) => {
          bOutcome = await serviceB.start(START).then(() => 'started', (err: unknown) => err);
          await options?.beforeStart?.('wf-a', new Date(Date.now() + 60_000));
          return { runId: 'run-a', workflowId: 'wf-a', workflowSlug: 'eph', expiresAt: new Date(Date.now() + 60_000).toISOString() };
        },
      } as never,
      attachments,
    });
    assert.equal((await serviceA.start(START)).runId, 'run-a');
    assert.ok(bOutcome instanceof DiscussionChatBusyError, String(bOutcome));
    assert.equal(bound, 'wf-a');
    // The winner still holds its own reservation.
    assert.equal(held?.processId, 'discussion:1');
  });

  it('replaces only a stale discussion reservation, releasing it by its own process id', async () => {
    const released: Array<string | undefined> = [];
    let held: { processId: string; reservedAt: string } | undefined = {
      processId: 'discussion:crashed',
      reservedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    };
    const store: DiscussionReservationStore = {
      reserve: ({ processId }) => {
        if (held) return Promise.resolve({ ok: false, heldBy: { holderKind: 'agent_discussion', ...held } });
        held = { processId, reservedAt: new Date().toISOString() };
        return Promise.resolve({ ok: true });
      },
      release: ({ processId }) => {
        released.push(processId);
        if (held && processId === held.processId) held = undefined;
        return Promise.resolve(1);
      },
    };
    const reservations = discussionReservationsOn(() => store, () => 'discussion:new');
    assert.equal(await reservations.reserve('teams', 'conv-1'), 'discussion:new');
    assert.deepEqual(released, ['discussion:crashed']);
    assert.equal(held?.processId, 'discussion:new');
  });
});

const SCOPE: ScopeRow = {
  id: '11111111-1111-4111-8111-111111111111',
  agentId: 'id-mara',
  agentSlug: 'mara',
  pluginId: '@idaria/agent-facilitator',
  processId: 'fac-7',
  kind: 'active',
  eventId: '',
  state: 'open',
  deadline: '2026-12-01T10:00:00.000Z',
  absoluteLimit: '2027-11-19T10:00:00.000Z',
  deadlineWait: false,
  budget: { actions: 100, modelCalls: 40 },
  used: { actions: 12, modelCalls: 5 },
  targets: [
    { kind: 'chat', channelType: 'teams', chatId: '19:offsite@thread.v2' },
    { kind: 'person', channelType: 'teams', principalId: 'aad:anna' },
  ],
  openedAt: '2026-11-19T10:00:00.000Z',
};

describe('#2090 administrator routes: open scopes and the kill switch', () => {
  let server: Server;
  let base: string;
  let switches: KillSwitch[];
  let audits: AuditEntryInput[];
  let hasStore: boolean;
  let discussionsWired: boolean;
  let discussionListFails: boolean;
  let stopOutcome: StopDiscussionResult;
  let stops: string[];
  let reservations: ReservationRow[];
  let releaseReasons: string[];
  let accessChanges: number;
  let auditFails = false;
  let haltRefreshes = 0;

  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: (await res.json()) as Record<string, any> };
  };

  before(async () => {
    const store = {
      listKillSwitches: () => Promise.resolve(switches),
      agentsOfProcess: (processId: string) =>
        Promise.resolve(
          ({ 'fac-7': ['id-mara'], 'fac-9': ['id-finn'], 'fac-shared': ['id-finn', 'id-mara'], 'fac-orphan': ['id-gone'], 'fac-half': ['id-gone', 'id-finn'] } as Record<string, string[]>)[processId] ?? [],
        ),
      listHeldReservations: () => Promise.resolve(reservations),
      releaseReservation: (id: string, reason: string) => {
        const found = reservations.find((r) => r.id === id);
        reservations = reservations.filter((r) => r.id !== id);
        if (found) releaseReasons.push(reason);
        return Promise.resolve(found);
      },
      listOpenScopes: () => Promise.resolve([SCOPE, { ...SCOPE, id: '2', agentId: 'id-finn', agentSlug: 'finn', processId: 'fac-9' }]),
      setKillSwitch: (input: { level: KillSwitch['level']; agentId?: string; processId?: string; reason: string; setBy: string }) => {
        const made: KillSwitch = {
          id: `22222222-2222-4222-8222-22222222222${String(switches.length)}`,
          level: input.level,
          reason: input.reason,
          setBy: input.setBy,
          setAt: '2026-11-19T12:00:00.000Z',
          ...(input.agentId ? { agentId: input.agentId } : {}),
          ...(input.processId ? { processId: input.processId } : {}),
        };
        switches.push(made);
        return Promise.resolve(made);
      },
      clearKillSwitch: (id: string) => {
        const found = switches.find((k) => k.id === id);
        switches = switches.filter((k) => k.id !== id);
        return Promise.resolve(found);
      },
    } as unknown as ExecutionScopeStore;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      signIn(req, { email: 'op@example.test' });
      next();
    });
    app.use(
      '/execution',
      createAdminExecutionRouter({
        store: () => (hasStore ? store : undefined),
        agentBySlug: (slug) => Promise.resolve(slug === 'mara' ? { id: 'id-mara', slug } : undefined),
        agentSlugs: () => Promise.resolve(new Map([['id-mara', 'mara'], ['id-finn', 'finn']])),
        discussions: () =>
          discussionsWired
            ? {
                list: () => (discussionListFails ? Promise.reject(new Error('conductor down')) : Promise.resolve([DISCUSSION])),
                stop: (workflowId, actor) => {
                  stops.push(`${workflowId} by ${actor}`);
                  return Promise.resolve(stopOutcome);
                },
              }
            : undefined,
        onAccessChanged: () => {
          accessChanges += 1;
        },
        audit: (entry, tx) => {
          if (entry.action !== 'conductor.discussion_stop') assert.ok(tx, 'the audit row is written inside the step');
          if (auditFails) return Promise.reject(new Error('audit insert failed'));
          audits.push(entry);
          return Promise.resolve();
        },
        onKillSwitchesChanged: () => {
          haltRefreshes += 1;
          return Promise.resolve();
        },
        transaction: inMemoryTransaction(() => {
          const k = [...switches];
          const r = [...reservations];
          const rr = [...releaseReasons];
          return () => {
            switches = k;
            reservations = r;
            releaseReasons = rr;
          };
        }),
      }),
    );
    server = await listenLoopback(app);
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/execution`;
  });

  after(async () => {
    await new Promise<void>((done) => server.close(() => done()));
  });

  beforeEach(() => {
    switches = [];
    audits = [];
    hasStore = true;
    discussionsWired = true;
    discussionListFails = false;
    stopOutcome = { outcome: 'stopped', slug: DISCUSSION.slug, cancelledRuns: 1 };
    stops = [];
    reservations = [RESERVATION];
    releaseReasons = [];
    accessChanges = 0;
    auditFails = false;
    haltRefreshes = 0;
  });

  it('ADR 0482: a switch whose audit row cannot be written is not set, and the gateway is not told', async () => {
    auditFails = true;
    const res = await call('POST', '/kill-switches', { level: 'instance', reason: 'incident' });
    assert.equal(res.status, 500);
    assert.deepEqual(switches, []);
    assert.equal(haltRefreshes, 0);
    auditFails = false;
    assert.equal((await call('POST', '/kill-switches', { level: 'instance', reason: 'incident' })).status, 201);
    assert.equal(haltRefreshes, 1);
  });

  it('ADR 0482: a clear or a release whose audit row cannot be written changes nothing', async () => {
    const id = (await call('POST', '/kill-switches', { level: 'instance' })).json['kill_switch'].id as string;
    auditFails = true;
    assert.equal((await call('DELETE', `/kill-switches/${id}`)).status, 500);
    assert.equal(switches.length, 1);
    assert.equal((await call('POST', `/reservations/${RESERVATION.id}/release`)).status, 500);
    assert.deepEqual(reservations, [RESERVATION]);
    assert.deepEqual(releaseReasons, []);
    assert.equal(accessChanges, 0);
  });

  it('lists open scopes with their budgets and no participant ids', async () => {
    const res = await call('GET', '/');
    assert.equal(res.status, 200);
    assert.deepEqual(res.json['scopes'][0], {
      id: SCOPE.id,
      agent_slug: 'mara',
      plugin_id: '@idaria/agent-facilitator',
      process_id: 'fac-7',
      kind: 'active',
      event_id: null,
      deadline: SCOPE.deadline,
      absolute_limit: SCOPE.absoluteLimit,
      deadline_wait: false,
      budget: { actions: 100, model_calls: 40 },
      used: { actions: 12, model_calls: 5 },
      chats: 1,
      people: 1,
      opened_at: SCOPE.openedAt,
      stopped: false,
    });
    assert.ok(!JSON.stringify(res.json).includes('aad:anna'));
  });

  it('a process switch marks exactly its scope as stopped; an instance switch marks all', async () => {
    const set = await call('POST', '/kill-switches', { level: 'process', agent_slug: 'mara', process_id: 'fac-7', reason: ' runaway ' });
    assert.equal(set.status, 201);
    assert.deepEqual(set.json['kill_switch'], {
      id: set.json['kill_switch'].id,
      level: 'process',
      agent_slug: 'mara',
      process_id: 'fac-7',
      reason: 'runaway',
      set_by: 'op@example.test',
      set_at: '2026-11-19T12:00:00.000Z',
    });
    let list = await call('GET', '/');
    assert.deepEqual(list.json['scopes'].map((s: { stopped: boolean }) => s.stopped), [true, false]);
    await call('POST', '/kill-switches', { level: 'instance' });
    list = await call('GET', '/');
    assert.deepEqual(list.json['scopes'].map((s: { stopped: boolean }) => s.stopped), [true, true]);
    assert.equal(list.json['kill_switches'].length, 2);
    assert.deepEqual(audits.map((a) => a.action), ['execution.kill_switch_set', 'execution.kill_switch_set']);
    assert.deepEqual(audits[0]?.after, { level: 'process', agent: 'mara', process_id: 'fac-7', reason: 'runaway' });
    assert.deepEqual(audits[0]?.actor, { email: 'op@example.test' });
  });

  it('refuses a malformed switch and an unknown agent', async () => {
    assert.equal((await call('POST', '/kill-switches', { level: 'everything' })).status, 400);
    assert.equal((await call('POST', '/kill-switches', { level: 'agent', agent_slug: 'nobody' })).status, 404);
    const noSlug = await call('POST', '/kill-switches', { level: 'agent' });
    assert.equal(noSlug.status, 400);
    assert.equal(noSlug.json['message'], 'agent_slug is required for level agent');
    assert.equal((await call('POST', '/kill-switches', { level: 'process', agent_slug: 'nobody', process_id: 'fac-7' })).status, 404);
    assert.equal((await call('POST', '/kill-switches', { level: 'process', agent_slug: 'mara' })).status, 400);
    assert.deepEqual(switches, []);
    assert.deepEqual(audits, []);
  });

  it('a process switch without agent_slug takes the agent from the process', async () => {
    const set = await call('POST', '/kill-switches', { level: 'process', process_id: 'fac-9' });
    assert.equal(set.status, 201);
    assert.equal(set.json['kill_switch'].agent_slug, 'finn');
    assert.equal(set.json['kill_switch'].process_id, 'fac-9');
    assert.equal(switches[0]?.agentId, 'id-finn');
    assert.deepEqual(audits[0]?.after, { level: 'process', agent: 'finn', process_id: 'fac-9', reason: '' });
    const list = await call('GET', '/');
    assert.deepEqual(list.json['scopes'].map((s: { stopped: boolean }) => s.stopped), [false, true]);
  });

  it('a process switch without agent_slug says why it cannot name the agent', async () => {
    const unknown = await call('POST', '/kill-switches', { level: 'process', process_id: 'fac-nowhere' });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.json['code'], 'execution.unknown_process');
    const shared = await call('POST', '/kill-switches', { level: 'process', process_id: 'fac-shared' });
    assert.equal(shared.status, 400);
    assert.equal(shared.json['code'], 'execution.ambiguous_process');
    assert.match(shared.json['message'], /finn, mara.*agent_slug/);
    const orphan = await call('POST', '/kill-switches', { level: 'process', process_id: 'fac-orphan' });
    assert.equal(orphan.status, 404);
    assert.equal(orphan.json['code'], 'execution.unknown_agent');
    assert.deepEqual(switches, []);
    // An agent that no longer exists does not make the process ambiguous.
    const half = await call('POST', '/kill-switches', { level: 'process', process_id: 'fac-half' });
    assert.equal(half.status, 201);
    assert.equal(half.json['kill_switch'].agent_slug, 'finn');
    switches = [];
    // Stated, the agent decides.
    assert.equal((await call('POST', '/kill-switches', { level: 'process', agent_slug: 'mara', process_id: 'fac-shared' })).status, 201);
  });

  it('an instance switch reads no agent_slug, known or not', async () => {
    for (const agent_slug of ['mara', 'nobody']) {
      const set = await call('POST', '/kill-switches', { level: 'instance', agent_slug, process_id: 'fac-7' });
      assert.equal(set.status, 201);
      assert.equal(set.json['kill_switch'].agent_slug, null);
    }
    assert.ok(switches.every((k) => k.agentId === undefined && k.processId === undefined));
  });

  it('clears a switch once, with an audit entry', async () => {
    const set = await call('POST', '/kill-switches', { level: 'agent', agent_slug: 'mara' });
    const id = set.json['kill_switch'].id as string;
    assert.equal((await call('DELETE', `/kill-switches/${id}`)).status, 200);
    assert.equal((await call('DELETE', `/kill-switches/${id}`)).status, 404);
    assert.equal((await call('DELETE', '/kill-switches/not-a-uuid')).status, 404);
    assert.deepEqual(audits.map((a) => a.action), ['execution.kill_switch_set', 'execution.kill_switch_clear']);
  });

  it('answers 503 without a database', async () => {
    hasStore = false;
    for (const [method, path] of [['GET', '/'], ['POST', '/kill-switches'], ['DELETE', '/kill-switches/x']] as const) {
      const res = await call(method, path, method === 'POST' ? { level: 'instance' } : undefined);
      assert.equal(res.status, 503);
      assert.equal(res.json['code'], 'execution.unavailable');
    }
  });

  it('lists running agent discussions next to the scopes', async () => {
    const res = await call('GET', '/');
    assert.equal(res.json['discussions_failed'], false);
    assert.deepEqual(res.json['discussions'], [
      {
        workflow_id: DISCUSSION.workflowId,
        slug: DISCUSSION.slug,
        opened_by: 'hr',
        participants: ['hr', 'accounting'],
        topic: 'Budget 2027',
        chat: { channel_type: 'teams', chat_id: 'conv-1' },
        status: 'running',
        started_at: DISCUSSION.startedAt,
        stop_requested_at: null,
        expires_at: DISCUSSION.expiresAt,
        incomplete: false,
      },
    ]);
  });

  it('keeps scopes and switches when the discussion listing fails, and says so', async () => {
    discussionListFails = true;
    const res = await call('GET', '/');
    assert.equal(res.status, 200);
    assert.equal(res.json['scopes'].length, 2);
    assert.deepEqual(res.json['discussions'], []);
    assert.equal(res.json['discussions_failed'], true);
  });

  it('lists no discussions before the Conductor is wired, and its stop answers 503', async () => {
    discussionsWired = false;
    const list = await call('GET', '/');
    assert.deepEqual(list.json['discussions'], []);
    assert.equal(list.json['discussions_failed'], false);
    assert.equal((await call('POST', `/discussions/${DISCUSSION.workflowId}/stop`)).status, 503);
  });

  it('stops a discussion as the signed-in administrator, with an audit entry', async () => {
    const res = await call('POST', `/discussions/${DISCUSSION.workflowId}/stop`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { ok: true, cancelled_runs: 1 });
    assert.deepEqual(stops, [`${DISCUSSION.workflowId} by op@example.test`]);
    assert.equal(audits.length, 1);
    assert.equal(audits[0]?.action, 'conductor.discussion_stop');
    assert.equal(audits[0]?.target, `conductor-workflow:${DISCUSSION.slug}`);
    assert.deepEqual(audits[0]?.after, { cancelledRuns: 1 });
  });

  it('answers 404 for an unknown discussion and 502 when a cancel failed, without an audit entry', async () => {
    assert.equal((await call('POST', '/discussions/not-a-uuid/stop')).status, 404);
    assert.deepEqual(stops, []);
    stopOutcome = { outcome: 'not_found' };
    assert.equal((await call('POST', `/discussions/${DISCUSSION.workflowId}/stop`)).status, 404);
    stopOutcome = { outcome: 'cancel_failed', cancelledRuns: 0, failedRuns: 1 };
    const failed = await call('POST', `/discussions/${DISCUSSION.workflowId}/stop`);
    assert.equal(failed.status, 502);
    assert.equal(failed.json['code'], 'execution.discussion_stop_failed');
    assert.deepEqual(audits, []);
  });

  it('lists every held chat, also one no running discussion stands behind (D34)', async () => {
    reservations = [RESERVATION, { ...RESERVATION, id: '55555555-5555-4555-8555-555555555555', holderKind: 'blueprint_process', agentId: 'id-mara', pluginId: '@idaria/agent-facilitator', processId: 'fac-7' }];
    const res = await call('GET', '/');
    assert.deepEqual(res.json['reservations'], [
      {
        id: RESERVATION.id,
        channel_type: 'teams',
        chat_id: '19:stale@thread.v2',
        holder_kind: 'agent_discussion',
        agent_slug: null,
        plugin_id: null,
        process_id: 'discussion:17',
        role: 'home',
        reserved_at: RESERVATION.reservedAt,
      },
      {
        id: '55555555-5555-4555-8555-555555555555',
        channel_type: 'teams',
        chat_id: '19:stale@thread.v2',
        holder_kind: 'blueprint_process',
        agent_slug: 'mara',
        plugin_id: '@idaria/agent-facilitator',
        process_id: 'fac-7',
        role: 'home',
        reserved_at: RESERVATION.reservedAt,
      },
    ]);
  });

  it('releases a held chat once, as the signed-in administrator, with an audit entry', async () => {
    const res = await call('POST', `/reservations/${RESERVATION.id}/release`);
    assert.equal(res.status, 200);
    assert.deepEqual(releaseReasons, ['released by op@example.test']);
    assert.equal(accessChanges, 1);
    assert.equal(audits[0]?.action, 'execution.reservation_release');
    assert.deepEqual(audits[0]?.before, {
      channel_type: 'teams',
      chat_id: '19:stale@thread.v2',
      holder_kind: 'agent_discussion',
      process_id: 'discussion:17',
    });
    assert.equal((await call('POST', `/reservations/${RESERVATION.id}/release`)).status, 404);
    assert.equal((await call('POST', '/reservations/not-a-uuid/release')).status, 404);
    assert.equal(audits.length, 1);
    assert.equal(accessChanges, 1);
  });
});
