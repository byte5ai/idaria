import { publisherOf } from './workflowPublisher.js';
import { Router } from 'express';
import type { Request, Response } from 'express';
import { EMPTY_LABEL_SET } from '@idaria/orchestrator';

import { auditActorFromRequest } from '../auth/adminAuditLog.js';
import type { AuditEntryInput, WebhookAuditEntryInput } from '../auth/adminAuditLog.js';
import { assertSignedIn, signedInEmail, signedInSub } from '../auth/signedInUser.js';
import type { ConductorWebhookPosture } from './webhookRoutes.js';

import type { JsonObject, WorkflowGraph } from '@idaria/conductor-core';
import { WORKFLOW_ITEM_STATUSES, type WorkflowItemStatus } from '@idaria/plugin-api';

import { ConductorBuilderUnavailableError } from './builderAgent.js';
import type { BuilderChatMessage, ConductorBuilderAgent } from './builderAgent.js';
import { emptyGraph } from './graphPatch.js';
import { EPHEMERAL_SLUG_PREFIX } from './ephemeralRunService.js';
import { reservedWorkflowSlugCode } from './workflowSlug.js';
import { WorkflowSlugExistsError } from './workflowStore.js';
import type { ConductorWorkflowStore } from './workflowStore.js';
import type { ConductorRunStore } from './runStore.js';
import { resolveAwaitHolders } from './awaitStore.js';
import {
  DiscussionAgentHasNoIdentityError,
  DiscussionAgentNotPresentError,
  DiscussionChatBusyError,
  DiscussionInvalidInputError,
} from './discussionService.js';
import type { ConductorDiscussionService } from './discussionService.js';
import { DiscussionNotGrantedError, DiscussionPeerDisabledError } from './discussionHere.js';
import type { ConductorAwaitStore } from './awaitStore.js';
import { ConductorGroupExistsError, ConductorGroupInUseError, ConductorGroupNotFoundError, type ConductorGroupStore } from './groupStore.js';
import type { ConductorScheduleStore } from './scheduleStore.js';
import type { ConductorEventRouter } from './eventRouter.js';
import {
  AwaitNotFoundError,
  AwaitNotPendingError,
  AwaitRunNotParkedError,
  AwaitResponderNotHolderError,
  AwaitResponseInvalidError,
  RunAlreadyEndedError,
  WorkflowDisabledError,
  WorkflowNotFoundError,
  WorkflowNotPublishedError,
} from './runExecutor.js';
import type { ConductorRunExecutor } from './runExecutor.js';
import type { ConductorTemplateStore } from './templateStore.js';
import type { TemplateSummary } from './templateCatalog.js';
import { attachTemplateHints } from './templateHints.js';
import { registerTemplateRoutes } from './templateRoutes.js';
import type { ConductorWebhookEndpointStore } from './webhookEndpointStore.js';
import type { ConductorWebhookSubscriptionStore } from './webhookSubscriptionStore.js';
import { registerWebhookRoutes } from './webhookRoutes.js';
import { requireUuidParam } from '../http/uuidParam.js';
import { lockPublishedGroups, PublishGroupUnavailableError, validatePublishGraph, type PublishKnownRefs } from './publishValidation.js';
import type { PublishedWorkflowGraph } from './workflowTriggerPublish.js';
import { actionCatalogId, type ActionCatalogEntry } from './mcpActionInvoker.js';
import type { ConductorIncidentStore } from './incidentStore.js';
import { recordGovernanceAuditInStep, runConductorStep } from './governanceAudit.js';
import type { RunInTransaction, Transaction } from '../platform/transaction.js';
import { itemsPage, MAX_ITEMS_PAGE, pageTypedResults } from './typedResultPage.js';

function isWorkflowItemStatus(value: string): value is WorkflowItemStatus {
  return (WORKFLOW_ITEM_STATUSES as readonly string[]).includes(value);
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function asObject(v: unknown): JsonObject {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as JsonObject) : {};
}

function paramStr(v: string | string[] | undefined): string {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v[0] ?? '';
  return '';
}

export interface ConductorRouterDeps {
  /** ADR 0482 — runs a route's writes and its audit row as one transaction. Absent
   *  (tests with in-memory stores): each write runs on its own. */
  transaction?: RunInTransaction;
  workflowStore: ConductorWorkflowStore;
  runStore: ConductorRunStore;
  awaitStore: ConductorAwaitStore;
  /** Starts an agent topic discussion in a bound chat. Optional: absent
   *  on hosts without Postgres (the whole ephemeral machinery is inert there). */
  discussionService?: ConductorDiscussionService;
  groupStore: ConductorGroupStore;
  scheduleStore: ConductorScheduleStore;
  listWorkflowSchedules?: ConductorScheduleStore['listForWorkflow'];
  executor: ConductorRunExecutor;
  eventRouter: ConductorEventRouter;
  /** Read model of declared emittable events (US4) — powers the Designer's event-trigger picker. */
  eventCatalog?: { list(): string[]; byPluginId(): Record<string, string[]> };
  /** Live agent runtime slugs + names — powers the Designer's agent-step picker (dropdown). */
  agentCatalog?: () => Array<{ slug: string; name: string }>;
  /** Registered deterministic-action / tool ids (incl. `mcp:<serverId>:<tool>`) — powers the
   *  Designer's action-step picker. May be async: the MCP part reads the server store. */
  actionCatalog?: () => ActionCatalogEntry[] | Promise<ActionCatalogEntry[]>;
  /** People-directory union over the channel plugins (Conductor human-step principal
   *  resolution). Optional: absent on hosts without the kernel registry. */
  searchPeople?: (
    query: string,
    opts: { limit: number; channelType?: string },
  ) => Promise<{
    people: readonly { principalRef: string; displayName: string; channelType: string; email?: string; hint?: string }[];
    partial: boolean;
  }>;
  /** Channel types that currently contribute a people directory. */
  peopleChannelTypes?: () => readonly string[];
  /** Conversational builder agent (US7) — co-design a draft graph by chat. Optional: absent on hosts without a registry. */
  builderAgent?: ConductorBuilderAgent;
  /** Composite workflow-template catalog (#429 bundled + #478 user/plugin) —
   *  viewer-scoped: pending/shared user templates are visible install-wide,
   *  private ones only to their author. */
  templateCatalog?: {
    list(viewer: string): Promise<TemplateSummary[]>;
    get(id: string, viewer: string): Promise<TemplateSummary | undefined>;
    staticSource(id: string): 'bundled' | 'plugin' | undefined;
  };
  /** DB-backed user-template store (#478) — CRUD + immutable versions + telemetry. */
  templateStore?: ConductorTemplateStore;
  /** Live known-reference sets for workflow publish, template resolution and builder prefills. */
  templateKnownRefs?: () => Promise<PublishKnownRefs>;
  /** ADR 0435 — the active version of every library workflow, for the publish check of a
   *  `workflow` trigger (cycles, chain length, `pass` paths into agent steps). Absent:
   *  those checks are skipped and the run-time bounds still hold. */
  publishedWorkflowGraphs?: () => Promise<PublishedWorkflowGraph[]>;
  isAdminAccountId?: (id: string) => Promise<boolean>;
  hasOtherActiveAdmin?: (actor: AuditEntryInput['actor'], subject: string) => Promise<boolean>;
  /** Governance audit sink. `tx`: the route's step (ADR 0482) — the row commits with the change. */
  auditGovernanceChange?: (entry: AuditEntryInput, tx?: Transaction) => Promise<void>;
  /** ADR 0419 — open workflow incidents (unattended runs that failed). Optional:
   *  absent on hosts without Postgres; the list then carries no `incident`. */
  incidentStore?: ConductorIncidentStore;
  /** Issue #437 — inbound webhook endpoints (`/api/hooks/:endpointId` reads these) and
   *  outbound subscriptions (the run-lifecycle dispatcher reads these). Optional: absent
   *  on hosts without a Postgres pool (conductor inert), same as the other stores. */
  webhookEndpoints?: ConductorWebhookEndpointStore;
  webhookSubscriptions?: ConductorWebhookSubscriptionStore;
  /** SSRF pre-check applied to a subscription URL at creation time — fails fast with a
   *  400 rather than only discovering the block on the first delivery attempt. */
  assertOutboundUrlAllowed?: (url: string) => void;
  /** Review finding (issue #437): the kernel's own externally-reachable base URL,
   *  used to build the ABSOLUTE inbound endpoint URL (`<base>/api/hooks/:endpointId`)
   *  returned to the admin UI. Never derived from the request's Host header or
   *  `window.location.origin` client-side — in the standard local dev setup those
   *  resolve to the Next.js dev server, which does not proxy `/api/hooks/*`. */
  webhookInboundBaseUrl?: string;
  /**
   * #759 — audit sink for group-member changes. Every add/remove of a baton
   * member is a security-relevant event (any administrator can make themselves an
   * approver — a single-role system has no finer permission today), so it
   * must land in the admin audit trail. Optional so tests and hosts without
   * an audit log keep working. Written inside the route's step (ADR 0482): an
   * audit-write failure rolls the member change back and fails the request.
   */
  auditGroupChange?: (entry: {
    actor: string;
    /** #775 — the session's idaria user uuid, when the session carries one.
     *  `actor` above is the SUB (an email under local auth), which must never
     *  be written to the uuid `admin_audit.actor_id` column. */
    actorUserId?: string;
    groupKey: string;
    action: 'add' | 'remove';
    memberId: string;
    membersAfter: string[];
  }, tx?: Transaction) => Promise<void>;
  /**
   * #1707 — audit sink for webhook administration. Creating, rotating, disabling and
   * deleting an inbound endpoint or an outbound subscription decides what may start a
   * workflow run and where run data is sent; before this, `admin_audit` held no row
   * matching `%webhook%` at all. Optional like `auditGroupChange` (tests and hosts
   * without an audit log keep working). `tx`: the route's step (ADR 0482) — the row
   * commits with the change it describes.
   */
  auditWebhookChange?: (entry: WebhookAuditEntryInput, tx?: Transaction) => Promise<void>;
  /** #1707 — how long a rotated inbound endpoint secret keeps its predecessor valid
   *  (`CONDUCTOR_WEBHOOK_SECRET_GRACE_SECONDS`). 0/absent restores the pre-#1707
   *  instant cutover. */
  webhookSecretGraceMs?: number;
  /** #1707 — the administrator-visible state of the webhook surface, served verbatim by
   *  `GET /webhooks/posture`: whether the inbound route is live at all (the
   *  `CONDUCTOR_WEBHOOKS_ENABLED` kill switch, previously invisible everywhere) plus
   *  the hardening windows in force. */
  webhookPosture?: ConductorWebhookPosture;
}

/**
 * Administrator-facing Conductor API, mounted behind requireAuth at
 * /api/v1/admin/conductors. Lets an administrator publish a workflow (graph
 * validated by @idaria/conductor-core before persist), start manual runs, and
 * read the durable run trace.
 */
// Caps on conversational-builder input — the message + history + graph are all inlined verbatim into
// a prompt sent to the LLM up to twice per request, so unbounded input is an authenticated
// cost/latency amplification vector. Generous enough for real workflows, tight enough to bound cost.
const MAX_BUILDER_MESSAGE_CHARS = 8_000;
const MIN_PEOPLE_QUERY_CHARS = 2;
const DEFAULT_PEOPLE_LIMIT = 10;
const MAX_PEOPLE_LIMIT = 25;
/** Directory enumeration guard: searches per caller per minute (q≥2 + limit≤25 bound each call). */
const PEOPLE_SEARCHES_PER_MINUTE = 60;
const PEOPLE_RATE_WINDOW_MS = 60_000;

/** Minimal in-process sliding window keyed by the administrator's session sub (ip fallback). */
function createPeopleRateLimiter(now: () => number = Date.now): (key: string) => boolean {
  const hits = new Map<string, number[]>();
  return (key) => {
    const t = now();
    const recent = (hits.get(key) ?? []).filter((ts) => t - ts < PEOPLE_RATE_WINDOW_MS);
    if (recent.length >= PEOPLE_SEARCHES_PER_MINUTE) {
      hits.set(key, recent);
      return false;
    }
    recent.push(t);
    hits.set(key, recent);
    return true;
  };
}
const MAX_BUILDER_HISTORY_TURNS = 20;
const MAX_BUILDER_GRAPH_BYTES = 200_000;

export function createConductorRouter(deps: ConductorRouterDeps): Router {
  const router = Router();

  // #1706 — every id below names a Postgres `uuid` column (conductor_runs,
  // conductor_awaits, conductor_workflows, conductor_webhook_subscriptions).
  // Unchecked, a malformed id reached the query, Postgres failed it with
  // `22P02 invalid input syntax for type uuid`, and each handler's catch-all
  // turned that into a 500 carrying the database message. A non-UUID is not an
  // unknown row but an unusable id, so it is a 400 here; a well-formed id with
  // no row behind it keeps the handler's own 404. Codes stay inside the pair the
  // admin UI already localizes (`conductor.invalid_input`/`conductor.not_found`).
  //
  // Registered per router, so they also cover the webhook-subscription routes
  // `registerWebhookRoutes` adds below. Deliberately NOT registered for ':id':
  // `registerTemplateRoutes` uses that name for slug-shaped template ids
  // ('notify-and-escalate'), which is why the subscription routes name theirs
  // ':subscriptionId'. ':slug' and ':key' are never uuids either.
  const uuidId = requireUuidParam('conductor.invalid_input', 400);
  router.param('runId', uuidId);
  router.param('awaitId', uuidId);
  router.param('workflowId', uuidId);
  router.param('subscriptionId', uuidId);

  // List workflows. Rows with template provenance carry the additive
  // `template` update hint (#478) — viewer-scoped, one catalog read per request.
  // ADR 0419 — every row also carries `incident`: the workflow's open incident
  // (an unattended run failed and no clean run followed), or null.
  router.get('/', async (req: Request, res: Response): Promise<void> => {
    const admin = signedInSub(req);
    try {
      const workflows = await deps.workflowStore.list();
      const hinted = await attachTemplateHints(workflows, deps, admin);
      // Best-effort (ADR 0419): a failing incident read must not take the
      // workflow list down with it; the rows then carry `incident: null`.
      const incidents = deps.incidentStore
        ? await deps.incidentStore.listOpen().catch((err: unknown) => {
            console.error('[conductor] listing open incidents failed:', err);
            return [];
          })
        : [];
      const byWorkflow = new Map(incidents.map((i) => [i.workflowId, i]));
      res.json({ workflows: hinted.map((w) => ({ ...w, incident: byWorkflow.get(w.id) ?? null })) });
    } catch (err) {
      res.status(500).json({ code: 'conductor.list_failed', message: errMsg(err) });
    }
  });

  // ADR 0419 — all open incidents, newest failure first (the navigation badge).
  // Registered before `/:slug`; `incidents` is a reserved slug.
  router.get('/incidents', async (_req: Request, res: Response): Promise<void> => {
    try {
      res.json({ incidents: deps.incidentStore ? await deps.incidentStore.listOpen() : [] });
    } catch (err) {
      res.status(500).json({ code: 'conductor.list_incidents_failed', message: errMsg(err) });
    }
  });

  // ADR 0419 — the administrator has seen the incident. It stays open (and listed)
  // until a clean run closes it; a new failure clears the acknowledgement.
  router.post('/:slug/incident/acknowledge', async (req: Request, res: Response): Promise<void> => {
    assertSignedIn(req);
    if (!deps.incidentStore) {
      res.status(404).json({ code: 'conductor.incident_not_found', message: 'no open incident' });
      return;
    }
    try {
      const wf = await deps.workflowStore.getBySlug(paramStr(req.params.slug));
      if (!wf || (wf.origin ?? 'manual') !== 'manual' || wf.reapedAt) {
        res.status(404).json({ code: 'conductor.not_found', message: 'workflow not found' });
        return;
      }
      const incidents = deps.incidentStore;
      // ADR 0482 — the acknowledgement and its audit row commit together.
      const incident = await runConductorStep(deps, async (tx) => {
        // users.id, as the audit actor (ADR 0100), never the session's display subject.
        const acked = await incidents.acknowledge(wf.id, auditActorFromRequest(req).id ?? null, tx);
        if (!acked) return null;
        await recordGovernanceAuditInStep(deps, req, {
          action: 'conductor.incident_acknowledged',
          target: `conductor-workflow:${wf.slug}`,
          after: { incidentId: acked.id, errorCode: acked.error.code, failureCount: acked.failureCount },
        }, tx);
        return acked;
      });
      if (!incident) {
        res.status(404).json({ code: 'conductor.incident_not_found', message: 'no open incident' });
        return;
      }
      res.json({ incident });
    } catch (err) {
      res.status(500).json({ code: 'conductor.incident_ack_failed', message: errMsg(err) });
    }
  });

  // Create or publish a workflow version. Validates the graph first.
  router.post('/', async (req: Request, res: Response): Promise<void> => {
    assertSignedIn(req);
    const body = asObject(req.body);
    const slug = typeof body.slug === 'string' ? body.slug : '';
    const name = typeof body.name === 'string' ? body.name : '';
    if (!slug || !name) {
      res.status(400).json({ code: 'conductor.invalid_input', message: 'slug and name are required' });
      return;
    }
    // #330 — 'eph-' is the agent-generated namespace (createEphemeralRun); a manual
    // workflow squatting on it would collide with the reaper's lifecycle.
    const slugCode = reservedWorkflowSlugCode(slug);
    if (slugCode) {
      res.status(400).json({ code: slugCode, message: `workflow slug '${slug}' is reserved` });
      return;
    }
    const graph = body.graph as unknown as WorkflowGraph;
    try {
      const result = await validatePublishGraph(graph, deps, new Date(), { slug });
      if (!result.ok) {
        res.status(400).json({ code: 'conductor.invalid_graph', errors: result.errors });
        return;
      }
      const out = await deps.workflowStore.createOrPublish({
        // ADR 0424 §9 — the originator of the workflow's unattended runs.
        publishedBy: publisherOf(req),
        slug,
        name,
        description: typeof body.description === 'string' ? body.description : null,
        graph,
        enable: body.enable === true,
        ...(body.expectNew === true ? { expectNew: true } : {}),
        // Reconcile cron schedules atomically with the publish: a reconcile failure rolls the whole
        // publish back rather than leaving stale schedules firing (e.g. a just-removed cron trigger).
        onPublished: async (client, workflowId) => {
          if (deps.templateKnownRefs) await lockPublishedGroups(client, graph);
          await deps.scheduleStore.reconcileOnClient(client, workflowId, graph);
        },
      });
      res.status(201).json({
        workflow: out.workflow,
        version: { id: out.version.id, version: out.version.version },
        // #759 — non-blocking findings (timeout_equals_approval,
        // approval_fail_open): the publish stands, but the designer must SEE
        // a legal-but-dangerous shape to keep it consciously.
        ...(result.warnings && result.warnings.length > 0 ? { warnings: result.warnings } : {}),
      });
    } catch (err) {
      if (err instanceof PublishGroupUnavailableError) {
        res.status(400).json({ code: 'conductor.invalid_graph', errors: err.errors });
        return;
      }
      // Reaped slugs surface here: the upsert's reaped_at guard turns a publish
      // onto a deleted workflow into a slug conflict instead of a silent,
      // hidden resurrection.
      if (err instanceof WorkflowSlugExistsError) {
        res.status(409).json({ code: 'conductor.slug_exists', message: err.message });
        return;
      }
      console.error('[conductor] publish failed:', err);
      res.status(500).json({ code: 'conductor.publish_failed', message: errMsg(err) });
    }
  });

  // Emit a domain event — starts a run for every workflow with a matching event trigger (US4).
  // The kernel-side seam a connector calls; exposed here so the administrator can fire/test events.
  router.post('/emit', async (req: Request, res: Response): Promise<void> => {
    const body = asObject(req.body);
    const eventId = typeof body.eventId === 'string' ? body.eventId : '';
    if (!eventId) {
      res.status(400).json({ code: 'conductor.invalid_input', message: 'eventId is required' });
      return;
    }
    try {
      const result = await deps.eventRouter.emit(eventId, asObject(body.payload));
      res.status(202).json(result);
    } catch (err) {
      console.error('[conductor] emit failed:', err);
      res.status(500).json({ code: 'conductor.emit_failed', message: errMsg(err) });
    }
  });

  // Event catalog (US4) — the events plugins declared they emit, for the Designer's trigger
  // picker and the template form's event slots. Registered before '/:slug' so it is not
  // swallowed by the catch-all workflow route.
  //
  // `endpointEvents` is ADDITIVE (#1713): the ids administrators configured on inbound webhook
  // endpoints (#437). They are emittable on this install too, but no manifest declares them,
  // so they are kept out of `events`/`byPlugin` (which mean "declared by a plugin") and
  // offered as further suggestions. A failed endpoint read degrades to an empty list —
  // suggestions must never 500 a picker, and event ids stay free text either way.
  router.get('/events/catalog', async (_req: Request, res: Response): Promise<void> => {
    try {
      let endpointEvents: string[] = [];
      try {
        const endpoints = (await deps.webhookEndpoints?.list()) ?? [];
        endpointEvents = [...new Set(endpoints.map((ep) => ep.eventId))].sort();
      } catch (err) {
        console.warn('[conductor] inbound webhook endpoints unavailable for the event catalog:', errMsg(err));
      }
      res.json({
        events: deps.eventCatalog?.list() ?? [],
        byPlugin: deps.eventCatalog?.byPluginId() ?? {},
        endpointEvents,
      });
    } catch (err) {
      res.status(500).json({ code: 'conductor.event_catalog_failed', message: errMsg(err) });
    }
  });

  // Agent catalog — live agent runtime slugs + names for the Designer's agent-step dropdown.
  // Before '/:slug' so the catch-all workflow route doesn't swallow it.
  router.get('/agents', (_req: Request, res: Response): void => {
    try {
      res.json({ agents: deps.agentCatalog?.() ?? [] });
    } catch (err) {
      res.status(500).json({ code: 'conductor.agent_catalog_failed', message: errMsg(err) });
    }
  });

  // Action catalog — registered deterministic-action / tool ids for the Designer's action-step dropdown.
  router.get('/actions', async (_req: Request, res: Response): Promise<void> => {
    try {
      const entries = (await deps.actionCatalog?.()) ?? [];
      const serverNames = Object.fromEntries(entries.flatMap((entry) =>
        typeof entry === 'string' || !entry.serverName ? [] : [[entry.id, entry.serverName]],
      ));
      // ADR 0417 — which actions report typed results, so the designer can say so.
      const outputSchemas = Object.fromEntries(entries.flatMap((entry) =>
        typeof entry === 'string' || !entry.outputSchema ? [] : [[entry.id, entry.outputSchema]],
      ));
      res.json({
        actions: entries.map(actionCatalogId),
        ...(Object.keys(serverNames).length > 0 ? { serverNames } : {}),
        ...(Object.keys(outputSchemas).length > 0 ? { outputSchemas } : {}),
      });
    } catch (err) {
      res.status(500).json({ code: 'conductor.action_catalog_failed', message: errMsg(err) });
    }
  });

  // People directory (human-step principal resolution). Union over the channel plugins'
  // providers; `partial` tells the UI that an absent name proves nothing. Before '/:slug'
  // so the catch-all workflow route doesn't swallow it. No provider wired → a real empty
  // answer (200), not an error: the picker then simply offers free text.
  const peopleRateAllow = createPeopleRateLimiter();
  router.get('/people', async (req: Request, res: Response): Promise<void> => {
    const admin = signedInSub(req);
    if (!peopleRateAllow(admin)) {
      res.status(429).json({ code: 'conductor.rate_limited', message: 'too many directory searches — try again in a minute' });
      return;
    }
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length < MIN_PEOPLE_QUERY_CHARS) {
      res.status(400).json({ code: 'conductor.invalid_input', message: `q must be at least ${String(MIN_PEOPLE_QUERY_CHARS)} characters` });
      return;
    }
    const rawLimit = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : NaN;
    const limit = Number.isFinite(rawLimit) ? Math.min(MAX_PEOPLE_LIMIT, Math.max(1, rawLimit)) : DEFAULT_PEOPLE_LIMIT;
    const channelType = typeof req.query.channel === 'string' && req.query.channel.trim() ? req.query.channel.trim() : undefined;
    const channelTypes = deps.peopleChannelTypes?.() ?? [];
    if (!deps.searchPeople) {
      res.json({ people: [], partial: false, channelTypes });
      return;
    }
    try {
      const result = await deps.searchPeople(q, { limit, ...(channelType ? { channelType } : {}) });
      // Public candidate shape only — the channel-native id (`channelUserId`) stays server-side.
      const people = result.people.map((p) => ({
        principalRef: p.principalRef,
        displayName: p.displayName,
        channelType: p.channelType,
        ...(p.email ? { email: p.email } : {}),
        ...(p.hint ? { hint: p.hint } : {}),
      }));
      res.json({ people, partial: result.partial, channelTypes });
    } catch (err) {
      // Provider/registry details stay in the log — a directory error message may name hosts.
      console.error('[conductor] people search failed:', err);
      res.status(500).json({ code: 'conductor.people_search_failed', message: 'people search failed' });
    }
  });

  // Workflow-template routes (#429 catalog/resolve/instantiate + #478 CRUD,
  // versioning, telemetry) — split into templateRoutes.ts for file size. MUST
  // register before the '/:slug' catch-all below.
  registerTemplateRoutes(router, deps);

  // Webhook admin routes (#437 inbound endpoints + outbound subscriptions) — same
  // "before the catch-all" requirement as templates.
  registerWebhookRoutes(router, deps);

  // Conversational builder turn (US7): (draft graph + message) → patched draft + reply + validation.
  // Stateless — the draft lives client-side (parity with the visual Designer); this just transforms it.
  // #478 B4 (additive): the response may carry `templateProposals` (≤3) — already filtered inside the
  // agent seam to viewer-visible template ids with prefill vetted against live KnownRefs; the viewer
  // is passed through so the prompt's catalog digest matches what this administrator can see.
  router.post('/builder/turn', async (req: Request, res: Response): Promise<void> => {
    const admin = signedInSub(req);
    if (!deps.builderAgent) {
      res.status(503).json({ code: 'conductor.builder_unavailable', message: 'conversational builder is not wired (no agent runtime registry)' });
      return;
    }
    const body = asObject(req.body);
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message) {
      res.status(400).json({ code: 'conductor.invalid_input', message: 'message is required' });
      return;
    }
    if (message.length > MAX_BUILDER_MESSAGE_CHARS) {
      res.status(400).json({ code: 'conductor.invalid_input', message: `message exceeds ${String(MAX_BUILDER_MESSAGE_CHARS)} characters` });
      return;
    }
    const graph = (body.graph as unknown as WorkflowGraph | undefined) ?? emptyGraph();
    if (JSON.stringify(graph).length > MAX_BUILDER_GRAPH_BYTES) {
      res.status(400).json({ code: 'conductor.invalid_input', message: 'draft graph is too large' });
      return;
    }
    // Keep only well-formed {role,text} turns (a null/garbage element would otherwise crash prompt
    // assembly) and cap to the most recent N so prompt size stays bounded.
    const history: BuilderChatMessage[] = (Array.isArray(body.history) ? body.history : [])
      .filter((m) => {
        const r = asObject(m);
        return typeof r.text === 'string' && (r.role === 'user' || r.role === 'assistant');
      })
      .slice(-MAX_BUILDER_HISTORY_TURNS)
      .map((m) => {
        const r = asObject(m);
        return { role: r.role as 'user' | 'assistant', text: r.text as string };
      });
    try {
      // The UI's language for the kernel's own sentences in the reply (a
      // "did you mean …?" about a person); a short tag only, anything else ignored.
      const locale = typeof body.locale === 'string' && /^[a-z]{2}(?:-[A-Za-z]{2})?$/.test(body.locale) ? body.locale : undefined;
      const result = await deps.builderAgent.runTurn({
        graph,
        message,
        history,
        viewer: admin,
        ...(locale ? { locale } : {}),
        // The builder's directory searches count against the same per-admin
        // budget as GET /people.
        allowPeopleSearch: () => peopleRateAllow(admin),
      });
      res.json(result);
    } catch (err) {
      if (err instanceof ConductorBuilderUnavailableError) {
        res.status(503).json({ code: 'conductor.builder_unavailable', message: err.message });
      } else {
        console.error('[conductor] builder turn failed:', err);
        res.status(500).json({ code: 'conductor.builder_failed', message: errMsg(err) });
      }
    }
  });

  // Groups + baton management (US6).
  router.get('/groups', async (_req: Request, res: Response): Promise<void> => {
    try {
      res.json({ groups: await deps.groupStore.listGroups() });
    } catch (err) {
      res.status(500).json({ code: 'conductor.groups_failed', message: errMsg(err) });
    }
  });

  router.post('/groups', async (req: Request, res: Response): Promise<void> => {
    const body = asObject(req.body);
    const key = typeof body.key === 'string' ? body.key.trim() : '';
    const label = typeof body.label === 'string' ? body.label.trim() : '';
    if (!key || !label) {
      res.status(400).json({ code: 'conductor.invalid_input', message: 'key and label are required' });
      return;
    }
    try {
      await runConductorStep(deps, async (tx) => {
        const group = await deps.groupStore.createGroup({ key, label, description: typeof body.description === 'string' ? body.description : null }, tx);
        await recordGovernanceAuditInStep(deps, req, { action: 'conductor.group_created', target: `conductor-group:${key}`, after: group }, tx);
      });
      res.status(201).json({ ok: true });
    } catch (err) {
      if (err instanceof ConductorGroupExistsError) {
        res.status(409).json({ code: 'conductor.group_exists', message: 'group key already exists' });
        return;
      }
      console.error('[conductor] group creation failed:', err);
      res.status(500).json({ code: 'conductor.group_create_failed', message: 'could not create group' });
    }
  });

  router.patch('/groups/:key', async (req: Request, res: Response): Promise<void> => {
    const label = asObject(req.body).label;
    if (typeof label !== 'string' || !label.trim()) {
      res.status(400).json({ code: 'conductor.invalid_input', message: 'label is required' });
      return;
    }
    const key = paramStr(req.params.key);
    try {
      const after = await runConductorStep(deps, async (tx) => {
        const change = await deps.groupStore.updateLabel(key, label.trim(), tx);
        await recordGovernanceAuditInStep(deps, req, { action: 'conductor.group_updated', target: `conductor-group:${key}`, before: change.before, after: change.after }, tx);
        return change.after;
      });
      res.json({ group: after });
    } catch (err) {
      if (err instanceof ConductorGroupNotFoundError) {
        res.status(404).json({ code: 'conductor.group_not_found', message: 'group not found' });
        return;
      }
      console.error('[conductor] group update failed:', err);
      res.status(500).json({ code: 'conductor.group_update_failed', message: 'could not update group' });
    }
  });

  router.delete('/groups/:key', async (req: Request, res: Response): Promise<void> => {
    const key = paramStr(req.params.key);
    try {
      await runConductorStep(deps, async (tx) => {
        const before = await deps.groupStore.deleteGroup(key, tx);
        await recordGovernanceAuditInStep(deps, req, { action: 'conductor.group_deleted', target: `conductor-group:${key}`, before }, tx);
      });
      res.sendStatus(204);
    } catch (err) {
      if (err instanceof ConductorGroupNotFoundError) {
        res.status(404).json({ code: 'conductor.group_not_found', message: 'group not found' });
        return;
      }
      if (err instanceof ConductorGroupInUseError) {
        res.status(409).json({ code: 'conductor.group_in_use', message: 'group has members or is referenced by a published workflow' });
        return;
      }
      console.error('[conductor] group deletion failed:', err);
      res.status(500).json({ code: 'conductor.group_delete_failed', message: 'could not delete group' });
    }
  });

  // Assign (add) or move (unassign) a baton member.
  router.post('/groups/:key/members', async (req: Request, res: Response): Promise<void> => {
    const admin = signedInEmail(req);
    const body = asObject(req.body);
    const memberId = typeof body.memberId === 'string' ? body.memberId : '';
    const action = body.action === 'remove' ? 'remove' : 'add';
    if (!memberId) {
      res.status(400).json({ code: 'conductor.invalid_input', message: 'memberId is required' });
      return;
    }
    try {
      const key = paramStr(req.params.key);
      // #759 — baton moves decide who may approve; they belong in the audit
      // trail. ADR 0482 — the move and its audit row commit together: a failed
      // audit write rolls the move back and the request fails.
      const members = await runConductorStep(deps, async (tx) => {
        if (action === 'remove') await deps.groupStore.removeMember(key, memberId, tx);
        else await deps.groupStore.addMember(key, memberId, tx);
        const after = await deps.groupStore.resolve(key, tx);
        await deps.auditGroupChange?.({
          actor: admin,
          actorUserId: auditActorFromRequest(req).id,
          groupKey: key,
          action,
          memberId,
          membersAfter: after,
        }, tx);
        return after;
      });
      res.status(200).json({ members });
    } catch (err) {
      if (err instanceof ConductorGroupNotFoundError) {
        res.status(404).json({ code: 'conductor.group_not_found', message: 'group not found' });
        return;
      }
      console.error('[conductor] group member update failed:', err);
      res.status(500).json({ code: 'conductor.group_assign_failed', message: 'could not update group member' });
    }
  });

  /**
   * Start a topic discussion between two agents in one chat. The run
   * is an ordinary ephemeral run: an administrator sees and stops it under
   * `/api/v1/admin/execution` (`discussions`, #2067).
   */
  router.post('/discussions', async (req: Request, res: Response): Promise<void> => {
    if (!deps.discussionService) {
      res
        .status(501)
        .json({ code: 'conductor.discussions_unavailable', message: 'discussions not wired on this host' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      const handle = await deps.discussionService.start({
        channelType: typeof body.channelType === 'string' ? body.channelType : 'teams',
        chatId: body.chatId as string,
        // Two or more, in speaking order; the first opens and closes. The older
        // agentA/agentB spelling still works so an existing caller or smoke
        // script does not break on the widening.
        participants: Array.isArray(body.participants)
          ? (body.participants as string[])
          : [body.agentA, body.agentB].filter((s): s is string => typeof s === 'string'),
        topic: body.topic as string,
        ...(typeof body.guidingQuestion === 'string' ? { guidingQuestion: body.guidingQuestion } : {}),
        ...(typeof body.maxTurns === 'number' ? { maxTurns: body.maxTurns } : {}),
        ...(typeof body.ttlMs === 'number' ? { ttlMs: body.ttlMs } : {}),
        // ADR 0438 — an administrator's start carries no labels (a start payload adds none).
        discretionLabels: EMPTY_LABEL_SET,
      });
      res.status(201).json(handle);
    } catch (err) {
      if (err instanceof DiscussionInvalidInputError) {
        res.status(400).json({ code: 'conductor.discussion_invalid', message: err.message });
        return;
      }
      if (err instanceof DiscussionChatBusyError) {
        res.status(409).json({ code: 'conductor.discussion_chat_busy', message: err.message });
        return;
      }
      // ADR-0018 — the administrator route needs the same authorization as a start
      // from the chat: peer switches and mutual consultation grants.
      if (err instanceof DiscussionNotGrantedError) {
        res.status(403).json({
          code: 'conductor.discussion_not_granted',
          message: err.message,
          agentA: err.agentA,
          agentB: err.agentB,
        });
        return;
      }
      if (err instanceof DiscussionPeerDisabledError) {
        res.status(403).json({
          code: 'conductor.discussion_peer_disabled',
          message: err.message,
          agentSlug: err.agentSlug,
        });
        return;
      }
      if (err instanceof DiscussionAgentHasNoIdentityError) {
        res.status(400).json({
          code: 'conductor.discussion_agent_has_no_identity',
          message: err.message,
          agentSlug: err.agentSlug,
        });
        return;
      }
      if (err instanceof DiscussionAgentNotPresentError) {
        res.status(400).json({
          code: 'conductor.discussion_agent_not_present',
          message: err.message,
          agentSlug: err.agentSlug,
        });
        return;
      }
      const name = err instanceof Error ? err.name : '';
      if (name === 'EphemeralQuotaExceededError' || name === 'EphemeralSlotsMissingError' || name === 'EphemeralInvalidInputError') {
        res.status(400).json({ code: 'conductor.discussion_refused', message: errMsg(err) });
        return;
      }
      res.status(500).json({ code: 'conductor.discussion_start_failed', message: errMsg(err) });
    }
  });

  router.get('/awaits/pending', async (_req: Request, res: Response): Promise<void> => {
    try {
      const awaits = await deps.awaitStore.listWaiting();
      const enriched = await Promise.all(
        awaits.map(async (aw) => ({
          ...aw, // includes `unreachable` so the administrator sees awaits whose holders have no channel binding
          resolvedHolders: await resolveAwaitHolders(aw, (key) => deps.groupStore.resolve(key)),
        })),
      );
      res.json({ awaits: enriched });
    } catch (err) {
      res.status(500).json({ code: 'conductor.awaits_failed', message: errMsg(err) });
    }
  });

  // Answer a pending human await — records the response, resolves the await, resumes the run.
  router.post('/awaits/:awaitId/respond', async (req: Request, res: Response): Promise<void> => {
    const responder = signedInSub(req);
    const awaitId = paramStr(req.params.awaitId);
    const response = asObject(req.body).response ?? asObject(req.body);
    try {
      const run = await deps.executor.resolveAwait(awaitId, responder, response);
      res.json({ run });
    } catch (err) {
      if (err instanceof AwaitNotFoundError) {
        // #1706 — no such await row at all. 409 await_not_pending read as "your
        // await is closed" and sent the administrator looking for a run that never
        // had this id.
        res.status(404).json({ code: 'conductor.not_found', message: err.message });
      } else if (err instanceof AwaitNotPendingError) {
        res.status(409).json({ code: 'conductor.await_not_pending', message: err.message });
      } else if (err instanceof AwaitRunNotParkedError) {
        // The await is listed before its run is parked; nothing was recorded and the
        // same answer goes through a moment later.
        res.status(409).json({ code: 'conductor.await_not_ready', message: err.message });
      } else if (err instanceof AwaitResponderNotHolderError) {
        // A non-holder tried to answer. The authz gate already refused; surface it as 403,
        // not a generic 500.
        res.status(403).json({ code: 'conductor.await_forbidden', message: err.message });
      } else if (err instanceof AwaitResponseInvalidError) {
        // #2639 — the response does not match the step's responseSchema; nothing recorded.
        res.status(422).json({ code: 'conductor.response_invalid', message: err.message, problems: err.problems });
      } else {
        console.error('[conductor] respond failed:', err);
        res.status(500).json({ code: 'conductor.respond_failed', message: errMsg(err) });
      }
    }
  });

  // Fetch a workflow + its active version graph (for the visual editor to load).
  // Carries the same additive `template` update hint as the list (#478).
  router.get('/:slug', async (req: Request, res: Response): Promise<void> => {
    const admin = signedInSub(req);
    try {
      const wf = await deps.workflowStore.getBySlug(paramStr(req.params.slug));
      // A logically removed workflow is deleted from the administrator's point of
      // view — it must not be readable (or leak its existence) via GET either.
      if (!wf || !wf.activeVersionId || wf.reapedAt) {
        res.status(404).json({ code: 'conductor.not_found', message: 'workflow or active version missing' });
        return;
      }
      const version = await deps.workflowStore.getVersion(wf.activeVersionId);
      const [enriched] = await attachTemplateHints([wf], deps, admin);
      const schedules = await deps.listWorkflowSchedules?.(wf.id);
      res.json({ workflow: enriched, graph: version?.graph ?? null, ...(schedules ? { schedules } : {}) });
    } catch (err) {
      res.status(500).json({ code: 'conductor.get_failed', message: errMsg(err) });
    }
  });

  // Enable / disable a workflow.
  router.post('/:slug/status', async (req: Request, res: Response): Promise<void> => {
    const status = asObject(req.body).status;
    if (status !== 'enabled' && status !== 'disabled') {
      res.status(400).json({ code: 'conductor.invalid_input', message: "status must be 'enabled' or 'disabled'" });
      return;
    }
    // #330 — ephemeral workflows are lifecycle-managed by their reaper, never by
    // administrators: re-enabling a reaped definition would create a permanently
    // startable zombie the reaper can no longer see (reaped_at is stamped once).
    if (paramStr(req.params.slug).startsWith(EPHEMERAL_SLUG_PREFIX)) {
      res.status(400).json({ code: 'conductor.reserved_slug_prefix', message: `status of '${EPHEMERAL_SLUG_PREFIX}' workflows is managed by the ephemeral lifecycle` });
      return;
    }
    try {
      if (!(await deps.workflowStore.setStatus(paramStr(req.params.slug), status))) {
        res.status(404).json({ code: 'conductor.not_found', message: 'workflow not found' });
        return;
      }
      res.status(204).end();
    } catch (err) {
      res.status(500).json({ code: 'conductor.status_failed', message: errMsg(err) });
    }
  });

  // Delete a workflow. Two removal shapes, mirroring the #330 ephemeral reaper:
  // physical DELETE when no run references any version (versions/drafts/schedules
  // cascade with the row), logical removal otherwise (disabled + reaped_at — the
  // run history stays as audit trace, the list() filter hides the row from the
  // library AND the event router, and the cron worker skips disabled workflows).
  // Active (running/waiting) runs block with 409 — the administrator cancels first.
  router.delete('/:slug', async (req: Request, res: Response): Promise<void> => {
    const slug = paramStr(req.params.slug);
    // #330 — ephemeral workflows are lifecycle-managed by their reaper, never by administrators.
    if (slug.startsWith(EPHEMERAL_SLUG_PREFIX)) {
      res.status(400).json({ code: 'conductor.reserved_slug_prefix', message: `deletion of '${EPHEMERAL_SLUG_PREFIX}' workflows is managed by the ephemeral lifecycle` });
      return;
    }
    try {
      const wf = await deps.workflowStore.getBySlug(slug);
      if (!wf || (wf.origin ?? 'manual') !== 'manual' || wf.reapedAt) {
        res.status(404).json({ code: 'conductor.not_found', message: 'workflow not found' });
        return;
      }
      if (await deps.workflowStore.hasActiveRuns(wf.id)) {
        res.status(409).json({ code: 'conductor.has_active_runs', message: 'workflow has running or waiting runs — cancel them first' });
        return;
      }
      // TOCTOU guard: a run inserted between the NOT-EXISTS snapshot and the
      // DELETE commit raises FK 23503 (conductor_runs blocks the cascade) —
      // that race falls back to the logical shape instead of a 500.
      let hard = false;
      try {
        hard = await deps.workflowStore.hardDeleteUnreferenced(wf.id);
      } catch (err) {
        if ((err as { code?: string }).code !== '23503') throw err;
      }
      if (!hard) await deps.workflowStore.removeLogical(wf.id);
      res.status(200).json({ deleted: true, mode: hard ? 'hard' : 'soft' });
    } catch (err) {
      console.error('[conductor] delete failed:', err);
      res.status(500).json({ code: 'conductor.delete_failed', message: errMsg(err) });
    }
  });

  // Dry-run / preview (US8): simulate the path with no side effects, no durable awaits.
  router.post('/:slug/preview', async (req: Request, res: Response): Promise<void> => {
    const slug = paramStr(req.params.slug);
    const body = asObject(req.body);
    try {
      const result = await deps.executor.previewRun(slug, asObject(body.payload), asObject(body.humanResponses));
      res.json(result);
    } catch (err) {
      if (err instanceof WorkflowNotFoundError) {
        res.status(404).json({ code: 'conductor.not_found', message: err.message });
      } else if (err instanceof WorkflowNotPublishedError) {
        res.status(409).json({ code: 'conductor.not_published', message: err.message });
      } else {
        console.error('[conductor] preview failed:', err);
        res.status(500).json({ code: 'conductor.preview_failed', message: errMsg(err) });
      }
    }
  });

  // Start a manual run; returns the (synchronously driven) run plus its step trace.
  router.post('/:slug/runs', async (req: Request, res: Response): Promise<void> => {
    const slug = paramStr(req.params.slug);
    const payload = asObject(asObject(req.body).payload);
    // #330 — an ephemeral workflow is run-scoped: exactly one run, started by
    // createEphemeralRun. A manual run would delay the reap (listReapable waits
    // for all-terminal) and count against the creating agent's quota.
    if (slug.startsWith(EPHEMERAL_SLUG_PREFIX)) {
      res.status(400).json({ code: 'conductor.reserved_slug_prefix', message: `runs of '${EPHEMERAL_SLUG_PREFIX}' workflows are managed by the ephemeral lifecycle` });
      return;
    }
    try {
      // Async: the run is created + driven in the background (real agent turns are slow).
      // 202 Accepted; the client polls GET /:slug/runs/:runId for the final status + trace.
      const run = await deps.executor.startRun({ slug, payload, triggerKind: 'manual' });
      const steps = await deps.runStore.stepsForRun(run.id);
      res.status(202).json({ run, steps });
    } catch (err) {
      if (err instanceof WorkflowNotFoundError) {
        console.warn('[conductor] manual trigger suppressed (workflow_not_found)', { slug });
        res.status(404).json({ code: 'conductor.not_found', message: err.message });
      } else if (err instanceof WorkflowDisabledError) {
        console.warn('[conductor] manual trigger suppressed (workflow_disabled)', { slug });
        res.status(409).json({ code: 'conductor.disabled', message: err.message });
      } else if (err instanceof WorkflowNotPublishedError) {
        res.status(409).json({ code: 'conductor.not_published', message: err.message });
      } else {
        console.error('[conductor] run start failed:', err);
        res.status(500).json({ code: 'conductor.run_failed', message: errMsg(err) });
      }
    }
  });

  // #1710 — the workflow's runs across ALL of its versions, each row carrying
  // its version number (see `runStore.listForWorkflow`).
  router.get('/:slug/runs', async (req: Request, res: Response): Promise<void> => {
    try {
      const wf = await deps.workflowStore.getBySlug(paramStr(req.params.slug));
      if (!wf) {
        res.status(404).json({ code: 'conductor.not_found', message: 'workflow not found' });
        return;
      }
      // No version yet → an empty history, not a 404 (the old
      // `!wf.activeVersionId` guard 404'd a published workflow whose active
      // version had been cleared).
      res.json({ runs: await deps.runStore.listForWorkflow(wf.id) });
    } catch (err) {
      res.status(500).json({ code: 'conductor.list_runs_failed', message: errMsg(err) });
    }
  });

  // #759 — cancel a run. 'waiting' finalizes immediately (awaits close as
  // 'cancelled'); 'running' flags the driver, honoured at the next step
  // boundary; terminal runs answer 409.
  router.post('/:slug/runs/:runId/cancel', async (req: Request, res: Response): Promise<void> => {
    const requestedBy = signedInSub(req);
    const runId = paramStr(req.params.runId);
    try {
      const run = await deps.executor.cancelRun(runId, requestedBy);
      res.json({ run });
    } catch (err) {
      if (err instanceof WorkflowNotFoundError) {
        res.status(404).json({ code: 'conductor.not_found', message: err.message });
      } else if (err instanceof RunAlreadyEndedError) {
        res.status(409).json({ code: 'conductor.run_already_ended', message: err.message });
      } else {
        console.error('[conductor] cancel failed:', err);
        res.status(500).json({ code: 'conductor.cancel_failed', message: errMsg(err) });
      }
    }
  });

  // Single run with its ordered step trace (audit / US9 surface).
  router.get('/:slug/runs/:runId', async (req: Request, res: Response): Promise<void> => {
    try {
      // ADR 0417 — the trace carries typed-result overviews now: a run is read
      // only under its own workflow's slug, like its positions.
      const wf = await deps.workflowStore.getBySlug(paramStr(req.params.slug));
      const run = wf ? await deps.runStore.get(paramStr(req.params.runId)) : null;
      const version = run ? await deps.workflowStore.getVersion(run.workflowVersionId) : null;
      if (!wf || !run || version?.workflowId !== wf.id) {
        res.status(404).json({ code: 'conductor.not_found', message: 'run not found' });
        return;
      }
      const steps = await deps.runStore.stepsForRun(run.id, { withResult: true });
      res.json({ run, steps });
    } catch (err) {
      res.status(500).json({ code: 'conductor.get_run_failed', message: errMsg(err) });
    }
  });

  // ADR 0417 — the positions and messages of a run's typed action results, per
  // step execution. Behind the same admin gate as the run itself; the trace above
  // carries only their counts. `status` filters positions, `stepId` the steps.
  router.get('/:slug/runs/:runId/items', async (req: Request, res: Response): Promise<void> => {
    try {
      const wf = await deps.workflowStore.getBySlug(paramStr(req.params.slug));
      if (!wf) {
        res.status(404).json({ code: 'conductor.not_found', message: 'workflow not found' });
        return;
      }
      const runId = paramStr(req.params.runId);
      const stepId = typeof req.query.stepId === 'string' && req.query.stepId ? req.query.stepId : undefined;
      // `status` filters positions; several values are comma-separated
      // (`status=open,reminded,second_reminder`). It filters each step's ENTRY
      // by the status it has in that step, not a position by its latest status
      // across the run: a position escalated in a later step still shows up
      // under `open` with its earlier entry. A view that groups positions by
      // their latest status loads the run unfiltered and groups itself
      // (coordination decision 2026-12-08: a Pleo run fits one page).
      const statuses = typeof req.query.status === 'string' && req.query.status
        ? [...new Set(req.query.status.split(',').map((s) => s.trim()).filter(Boolean))].sort()
        : undefined;
      if (statuses !== undefined && (statuses.length === 0 || !statuses.every(isWorkflowItemStatus))) {
        res.status(400).json({ code: 'conductor.invalid_status', message: `status must be one of ${WORKFLOW_ITEM_STATUSES.join(', ')}` });
        return;
      }
      const status = statuses?.join(',');
      const page = itemsPage(req.query.cursor, req.query.limit, { stepId, ...(status ? { status } : {}) });
      if (!page) {
        res.status(400).json({ code: 'conductor.invalid_page', message: `cursor must come from nextCursor of the same filters, limit 1..${String(MAX_ITEMS_PAGE)}` });
        return;
      }
      const results = await deps.runStore.typedResultsForRun(runId, wf.id, {
        ...(stepId ? { stepId } : {}),
        fromSeq: page.seq,
        maxRows: page.limit + 1,
      });
      if (!results) {
        res.status(404).json({ code: 'conductor.not_found', message: 'run not found' });
        return;
      }
      res.json({ runId, ...pageTypedResults(results, page, statuses) });
    } catch (err) {
      res.status(500).json({ code: 'conductor.get_run_items_failed', message: errMsg(err) });
    }
  });

  return router;
}
