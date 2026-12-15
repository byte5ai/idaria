// /api/v1/admin/execution (#2090) — what blueprint plugins are currently
// allowed to do, and the administrator's kill switch.
//
//   GET    /                    open execution scopes and set kill switches
//   POST   /kill-switches       set one: { level, agent_slug?, process_id?, reason? }
//                               level agent needs agent_slug; level process needs
//                               process_id, and agent_slug only when the process
//                               id is used by more than one agent
//   DELETE /kill-switches/:id   clear one
//   POST   /discussions/:workflowId/stop   stop a running agent discussion
//   POST   /reservations/:id/release       release one held chat
//
// A set switch refuses every authorization in its reach (the instance, one
// agent, one process of an agent). It ends nothing: clearing it lets the
// scopes continue within their own deadlines and budgets.
//
// Reservations (rollout defect D34): every chat that is held right
// now is listed, whoever holds it, so nothing can block a chat unseen.
// Releasing one frees the chat for the next process; it ends no
// process and no discussion, and a process that read every message there is
// turned down to the messages that address its agent.
//
// Agent discussions (#2067) are Conductor runs agents started themselves, not
// execution scopes: `GET /` lists them next to the scopes, and their stop is
// final — the run is cancelled and its chat released.

import { Router, type Request, type Response } from 'express';

import { auditActorFromRequest, type AuditEntryInput } from '../auth/adminAuditLog.js';
import { signedInEmail } from '../auth/signedInUser.js';
import type { ConductorDiscussionAdmin, RunningDiscussion } from '../conductor/discussionAdmin.js';
import type { ExecutionScopeStore, KillSwitch, ReservationRow, ScopeRow } from '../execution/scopeStore.js';
import type { RunInTransaction, Transaction } from '../platform/transaction.js';
import { answerInternalError, CHANGE_FAILED_TEXT, READ_FAILED_TEXT } from './internalErrorAnswer.js';

const MAX_SCOPES = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AdminExecutionDeps {
  /** Absent = no database: the routes answer 503. */
  readonly store: () => ExecutionScopeStore | undefined;
  /** A live agent by slug, enabled or disabled. */
  readonly agentBySlug: (slug: string) => Promise<{ id: string; slug: string } | undefined>;
  /** Slugs of live agents by id, for display. */
  readonly agentSlugs: () => Promise<ReadonlyMap<string, string>>;
  /** Absent until the Conductor is wired (and without a database): no
   *  discussions are listed and the stop answers 503. */
  readonly discussions?: () => Pick<ConductorDiscussionAdmin, 'list' | 'stop'> | undefined;
  /** Told after a reservation was released: message subscriptions follow. */
  readonly onAccessChanged?: () => void;
  /** `tx` = the step the row commits with (ADR 0482); a failure there must throw. */
  readonly audit?: (entry: AuditEntryInput, tx?: Transaction) => Promise<void>;
  /**
   * ADR 0482 (AUT-114) — setting or clearing a kill switch and releasing a
   * reservation commit with their audit row. Absent = one after the other.
   */
  readonly transaction?: RunInTransaction;
  /** Told after a kill switch was set or cleared: the model gateway's gate
   *  follows at once (spec 2042 §5.10). */
  readonly onKillSwitchesChanged?: () => Promise<void>;
}

type ProcessAgent =
  | { agent: { id: string; slug: string } }
  | { refusal: { status: 400 | 404; code: string; message: string } };

/** The one live agent a process id belongs to, or why there is none. */
async function agentOfProcess(store: ExecutionScopeStore, deps: AdminExecutionDeps, processId: string): Promise<ProcessAgent> {
  const agentIds = await store.agentsOfProcess(processId);
  if (agentIds.length === 0) {
    return { refusal: { status: 404, code: 'execution.unknown_process', message: `no process '${processId}' has an execution scope` } };
  }
  // Only agents that still exist can be stopped, so only they count.
  const slugs = await deps.agentSlugs();
  const live = agentIds.flatMap((id) => {
    const slug = slugs.get(id);
    return slug ? [{ id, slug }] : [];
  });
  if (live.length === 0) {
    return { refusal: { status: 404, code: 'execution.unknown_agent', message: `the agent of process '${processId}' no longer exists` } };
  }
  if (live.length > 1) {
    return {
      refusal: {
        status: 400,
        code: 'execution.ambiguous_process',
        message: `process '${processId}' belongs to more than one agent (${live.map((a) => a.slug).join(', ')}); state agent_slug`,
      },
    };
  }
  return { agent: live[0]! };
}

const MAX_RESERVATIONS = 500;

function reservationDto(r: ReservationRow, slugs: ReadonlyMap<string, string>) {
  return {
    id: r.id,
    channel_type: r.channelType,
    chat_id: r.chatId,
    holder_kind: r.holderKind,
    agent_slug: r.agentId ? (slugs.get(r.agentId) ?? null) : null,
    plugin_id: r.pluginId ?? null,
    process_id: r.processId,
    role: r.role,
    reserved_at: r.reservedAt,
  };
}

function discussionDto(d: RunningDiscussion) {
  return {
    workflow_id: d.workflowId,
    slug: d.slug,
    opened_by: d.openedBy,
    participants: d.participants,
    topic: d.topic,
    chat: d.chat
      ? { channel_type: d.chat.channelType, chat_id: d.chat.chatId }
      : null,
    status: d.status,
    started_at: d.startedAt,
    stop_requested_at: d.stopRequestedAt,
    expires_at: d.expiresAt,
    incomplete: d.incomplete,
  };
}

function killSwitchDto(k: KillSwitch, slugs: ReadonlyMap<string, string>) {
  return {
    id: k.id,
    level: k.level,
    agent_slug: k.agentId ? (slugs.get(k.agentId) ?? null) : null,
    process_id: k.processId ?? null,
    reason: k.reason,
    set_by: k.setBy,
    set_at: k.setAt,
  };
}

function reaches(k: KillSwitch, scope: ScopeRow): boolean {
  if (k.level === 'instance') return true;
  if (k.agentId !== scope.agentId) return false;
  return k.level === 'agent' || k.processId === scope.processId;
}

function scopeDto(scope: ScopeRow, switches: readonly KillSwitch[]) {
  return {
    id: scope.id,
    agent_slug: scope.agentSlug,
    plugin_id: scope.pluginId,
    process_id: scope.processId,
    kind: scope.kind,
    event_id: scope.eventId || null,
    deadline: scope.deadline,
    absolute_limit: scope.absoluteLimit,
    deadline_wait: scope.deadlineWait,
    budget: { actions: scope.budget.actions, model_calls: scope.budget.modelCalls },
    used: { actions: scope.used.actions, model_calls: scope.used.modelCalls },
    chats: scope.targets.filter((t) => t.kind === 'chat').length,
    people: scope.targets.filter((t) => t.kind === 'person').length,
    opened_at: scope.openedAt,
    stopped: switches.some((k) => reaches(k, scope)),
  };
}

export function createAdminExecutionRouter(deps: AdminExecutionDeps): Router {
  const router = Router();
  /** ADR 0482 — one step; the store joins through `tx`, the audit row is not swallowed. */
  const step = <T>(work: (tx: Transaction | undefined) => Promise<T>): Promise<T> =>
    deps.transaction ? deps.transaction(work) : work(undefined);
  const unavailable = (res: Response): void => {
    res.status(503).json({ code: 'execution.unavailable', message: 'execution scopes need a database' });
  };

  router.get('/', async (_req: Request, res: Response) => {
    const store = deps.store();
    if (!store) return unavailable(res);
    try {
      // A failing discussion listing must not take the kill switch off the
      // page: it is reported as such, never as "none running".
      let discussionsFailed = false;
      const listDiscussions = async (): Promise<RunningDiscussion[]> => {
        try {
          return (await deps.discussions?.()?.list()) ?? [];
        } catch (err) {
          discussionsFailed = true;
          console.error('[execution] listing running discussions failed:', err);
          return [];
        }
      };
      const [switches, scopes, slugs, discussions, reservations] = await Promise.all([
        store.listKillSwitches(),
        store.listOpenScopes(MAX_SCOPES),
        deps.agentSlugs(),
        listDiscussions(),
        store.listHeldReservations(MAX_RESERVATIONS),
      ]);
      res.json({
        kill_switches: switches.map((k) => killSwitchDto(k, slugs)),
        scopes: scopes.map((s) => scopeDto(s, switches)),
        discussions: discussions.map(discussionDto),
        discussions_failed: discussionsFailed,
        reservations: reservations.map((r) => reservationDto(r, slugs)),
      });
    } catch (err) {
      answerInternalError(res, { code: 'execution.failed', text: READ_FAILED_TEXT }, err, 'admin-execution');
    }
  });

  router.post('/kill-switches', async (req: Request, res: Response) => {
    const admin = signedInEmail(req);
    const store = deps.store();
    if (!store) return unavailable(res);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const level = body['level'];
    if (level !== 'instance' && level !== 'agent' && level !== 'process') {
      res.status(400).json({ code: 'execution.invalid', message: "level is 'instance', 'agent' or 'process'" });
      return;
    }
    const reason = typeof body['reason'] === 'string' ? body['reason'].trim().slice(0, 500) : '';
    try {
      let agent: { id: string; slug: string } | undefined;
      let processId: string | undefined;
      // An instance switch names no agent; an agent_slug sent with it is not read.
      const slug = level !== 'instance' && typeof body['agent_slug'] === 'string' ? body['agent_slug'].trim() : '';
      if (level === 'process') {
        processId = typeof body['process_id'] === 'string' ? body['process_id'].trim().slice(0, 200) : '';
        if (!processId) {
          res.status(400).json({ code: 'execution.invalid', message: 'process_id is required for level process' });
          return;
        }
      }
      if (level === 'agent' && !slug) {
        res.status(400).json({ code: 'execution.invalid', message: 'agent_slug is required for level agent' });
        return;
      }
      if (slug) {
        agent = await deps.agentBySlug(slug);
        if (!agent) {
          res.status(404).json({ code: 'execution.unknown_agent', message: `no agent with the slug '${slug.slice(0, 100)}'` });
          return;
        }
      } else if (processId) {
        // The process names its agent: a process id belongs to one agent
        // unless two plugins happened to choose the same id.
        const found = await agentOfProcess(store, deps, processId);
        if ('refusal' in found) {
          res.status(found.refusal.status).json({ code: found.refusal.code, message: found.refusal.message });
          return;
        }
        agent = found.agent;
      }
      const actor = auditActorFromRequest(req);
      const set = await step(async (tx) => {
        const row = await store.setKillSwitch(
          {
            level,
            reason,
            setBy: admin,
            ...(agent ? { agentId: agent.id } : {}),
            ...(processId ? { processId } : {}),
          },
          tx,
        );
        await deps.audit?.(
          {
            actor,
            action: 'execution.kill_switch_set',
            target: `kill-switch:${row.id}`,
            after: { level, agent: agent?.slug ?? null, process_id: processId ?? null, reason },
          },
          tx,
        );
        return row;
      });
      await deps.onKillSwitchesChanged?.().catch(() => undefined);
      res.status(201).json({ kill_switch: killSwitchDto(set, new Map(agent ? [[agent.id, agent.slug]] : [])) });
    } catch (err) {
      answerInternalError(res, { code: 'execution.failed', text: CHANGE_FAILED_TEXT }, err, 'admin-execution');
    }
  });

  router.delete('/kill-switches/:id', async (req: Request, res: Response) => {
    const admin = signedInEmail(req);
    const store = deps.store();
    if (!store) return unavailable(res);
    const id = String(req.params['id'] ?? '');
    if (!UUID.test(id)) {
      res.status(404).json({ code: 'execution.unknown_kill_switch', message: 'no such kill switch' });
      return;
    }
    try {
      const actor = auditActorFromRequest(req);
      const cleared = await step(async (tx) => {
        const row = await store.clearKillSwitch(id, admin, tx);
        if (row) {
          await deps.audit?.(
            {
              actor,
              action: 'execution.kill_switch_clear',
              target: `kill-switch:${row.id}`,
              before: { level: row.level, process_id: row.processId ?? null, reason: row.reason },
            },
            tx,
          );
        }
        return row;
      });
      if (!cleared) {
        res.status(404).json({ code: 'execution.unknown_kill_switch', message: 'no such kill switch, or already cleared' });
        return;
      }
      await deps.onKillSwitchesChanged?.().catch(() => undefined);
      res.json({ ok: true });
    } catch (err) {
      answerInternalError(res, { code: 'execution.failed', text: CHANGE_FAILED_TEXT }, err, 'admin-execution');
    }
  });

  router.post('/reservations/:id/release', async (req: Request, res: Response) => {
    const admin = signedInEmail(req);
    const store = deps.store();
    if (!store) return unavailable(res);
    const id = String(req.params['id'] ?? '');
    if (!UUID.test(id)) {
      res.status(404).json({ code: 'execution.unknown_reservation', message: 'no such held reservation' });
      return;
    }
    try {
      const actor = auditActorFromRequest(req);
      const released = await step(async (tx) => {
        const row = await store.releaseReservation(id, `released by ${admin}`, tx);
        if (row) {
          await deps.audit?.(
            {
              actor,
              action: 'execution.reservation_release',
              target: `reservation:${row.id}`,
              before: {
                channel_type: row.channelType,
                chat_id: row.chatId,
                holder_kind: row.holderKind,
                process_id: row.processId,
              },
            },
            tx,
          );
        }
        return row;
      });
      if (!released) {
        res.status(404).json({ code: 'execution.unknown_reservation', message: 'no such held reservation, or already released' });
        return;
      }
      // After the commit: subscriptions follow the released reservation.
      deps.onAccessChanged?.();
      res.json({ ok: true });
    } catch (err) {
      answerInternalError(res, { code: 'execution.failed', text: CHANGE_FAILED_TEXT }, err, 'admin-execution');
    }
  });

  router.post('/discussions/:workflowId/stop', async (req: Request, res: Response) => {
    const admin = signedInEmail(req);
    const discussions = deps.discussions?.();
    if (!discussions) return unavailable(res);
    const workflowId = String(req.params['workflowId'] ?? '');
    if (!UUID.test(workflowId)) {
      res.status(404).json({ code: 'execution.unknown_discussion', message: 'no such running discussion' });
      return;
    }
    try {
      const actor = auditActorFromRequest(req);
      const result = await discussions.stop(workflowId, admin);
      if (result.outcome === 'not_found') {
        res.status(404).json({ code: 'execution.unknown_discussion', message: 'no such running discussion' });
        return;
      }
      if (result.outcome === 'cancel_failed') {
        // Nothing was disposed on purpose: the discussion stays listed so the
        // administrator can retry.
        res.status(502).json({
          code: 'execution.discussion_stop_failed',
          message: `${String(result.failedRuns)} run(s) could not be cancelled; the discussion is still listed, retry`,
        });
        return;
      }
      // ADR 0482 — not a step: the stop cancelled the discussion's runs in
      // the Conductor, which cannot be rolled back; its audit row stays
      // best-effort after the fact.
      await deps
        .audit?.({
          actor,
          action: 'conductor.discussion_stop',
          target: `conductor-workflow:${result.slug}`,
          before: { workflowId },
          after: { cancelledRuns: result.cancelledRuns },
        })
        .catch(() => undefined);
      res.json({ ok: true, cancelled_runs: result.cancelledRuns });
    } catch (err) {
      answerInternalError(res, { code: 'execution.failed', text: CHANGE_FAILED_TEXT }, err, 'admin-execution');
    }
  });

  return router;
}
