import type { DiscretionPort, FieldClassAllowance, ReaderIdentity, Readers } from '@idaria/orchestrator';
import { randomUUID } from 'node:crypto';

import type { Express, RequestHandler } from 'express';
import type { Pool } from 'pg';
import type { AgentRuntimeRegistry } from '@idaria/orchestrator';
import type { ConductorActionOpener, WorkflowStepTurnOpener } from './actionScope.js';
import {
  addressedAgentForEvent,
  speakingIdentityFor,
  type DefaultChannelBotKey,
} from './channelBotOwnership.js';
import type { JsonObject } from '@idaria/conductor-core';

import type { GroupMemberRegistry, GroupMemberSource } from '@idaria/channel-sdk';

import { runConductorMigrations } from './migrator.js';
import { buildGroupMemberRegistry, membersOnly } from './groupMemberResolver.js';
import { ConductorWorkflowStore } from './workflowStore.js';
import { ConductorRunStore } from './runStore.js';
import type { ConductorRun } from './runStore.js';
import { ConductorAwaitStore } from './awaitStore.js';
import type { ConductorAwait } from './awaitStore.js';
import type { ApprovalReminder } from '@idaria/plugin-api';
import { ConductorGroupStore } from './groupStore.js';
import { GroupMembershipSnapshot } from './groupMembership.js';
import { ConductorScheduleStore } from './scheduleStore.js';
import { ConductorChannelBindingStore } from './channelBindingStore.js';
import { ConductorRunExecutor } from './runExecutor.js';
import { transactionRunner, type Transaction } from '../platform/transaction.js';
import { ConductorAwaitWorker } from './awaitWorker.js';
import type { ProactiveSenderLike } from './awaitWorker.js';
import { ConductorRunResumeWorker } from './runResumeWorker.js';
import { ConductorScheduleWorker } from './scheduleWorker.js';
import { ConductorIncidentStore, startIncidentRetention } from './incidentStore.js';
import { ConductorIncidentRecorder } from './incidentRecorder.js';
import { ConductorEventRouter } from './eventRouter.js';
import { ConductorWorkflowCompletionRouter, startWorkflowTriggerReconcile } from './workflowCompletionRouter.js';
import { pgWorkflowTriggerLedger } from './workflowTriggerLedger.js';
import { PgWorkflowTriggerEvaluationMarks } from './workflowTriggerMarks.js';
import { RealStepEffects } from './realStepEffects.js';
import { RunDiscretion, type AgentEgressMode } from './runDiscretion.js';
import { ConductorBuilderAgent } from './builderAgent.js';
import type { ConductorPeopleSearch } from './builderAgent.js';
import { createCompositeTemplateCatalog, loadTemplateCatalog } from './templateCatalog.js';
import type { CompositeTemplateCatalog } from './templateCatalog.js';
import { loadPatternCatalog } from './patternCatalog.js';
import type { PatternCatalog } from './patternCatalog.js';
import { ConductorEphemeralStore } from './ephemeralStore.js';
import { ConductorEphemeralRunService } from './ephemeralRunService.js';
import { ConductorEphemeralRunStateStore } from './ephemeralRunStateStore.js';
import { ConductorEphemeralReaper } from './ephemeralReaper.js';
import { ConductorEphemeralAttachmentsStore } from './ephemeralAttachmentsStore.js';
import { createTemplateStore } from './templateStore.js';
import type { ConductorTemplateStore } from './templateStore.js';
import { createConductorRouter } from './routes.js';
import type { ConductorRouterDeps } from './routes.js';
import { UserStore } from '../auth/userStore.js';
import { actionCatalogId, requiredActionInputsOf, type ActionCatalogEntry } from './mcpActionInvoker.js';
import type { PublishKnownRefs } from './publishValidation.js';
import type { PublishedWorkflowGraph } from './workflowTriggerPublish.js';
import { ConductorDiscussionAdmin } from './discussionAdmin.js';
import { ConductorSayService } from './sayService.js';
import type { AgentBotResolver, ConductorSayDeps } from './sayService.js';
import { ConductorDiscussionService, type DiscussionReservations, type DiscussionServiceDeps } from './discussionService.js';
import type { SecretVault } from '../secrets/vault.js';
import { ConductorWebhookEndpointStore } from './webhookEndpointStore.js';
import { ConductorWebhookSubscriptionStore } from './webhookSubscriptionStore.js';
import { ConductorWebhookDispatcher } from './webhookDispatcher.js';
import { runEndedEvent } from './webhookEvents.js';
import { ConductorWebhookRetryWorker } from './webhookRetryWorker.js';
import { assertOutboundUrlAllowed } from './webhookOutbound.js';
import { projectRunEventPayload } from './webhookPayload.js';
import { resolveRetentionWindows, startWebhookPayloadRetention } from './webhookRetention.js';
import { startTypedResultRetention } from './typedResultRetention.js';
import { ConductorRunContentRetention, startRunContentRetention } from './runContentRetention.js';
import type { ConductorWebhookInboundDeps } from '../routes/conductorWebhooksInbound.js';

/** Issue #437 — the run-lifecycle (`run.completed`/`run.failed`/`run.cancelled`,
 *  #1705) webhook payload shape. Shared between
 *  `notifyRunEnded`'s inline hook and the retry worker's reconciliation pass (below)
 *  so the two paths can never drift into delivering differently-shaped payloads for
 *  the same event. Best-effort workflow-slug/name enrichment: a lookup miss still
 *  delivers the bare run fields rather than dropping the event. */
async function buildRunEventPayload(run: ConductorRun, workflowStore: ConductorWorkflowStore): Promise<JsonObject> {
  const version = await workflowStore.getVersion(run.workflowVersionId).catch(() => null);
  const workflow = version ? await workflowStore.getById(version.workflowId).catch(() => null) : null;
  return {
    runId: run.id,
    status: run.status,
    workflowSlug: workflow?.slug ?? null,
    workflowName: workflow?.name ?? null,
    triggerKind: run.triggerKind,
    context: run.context,
    // #1699 — a `run.failed` subscriber used to learn only THAT a run failed.
    // Null on a run that failed before migration 0013 ("cause not recorded").
    errorCode: run.errorCode,
    errorMessage: run.errorMessage,
  };
}

export { runConductorMigrations } from './migrator.js';
export { ConductorDiscussionAdmin } from './discussionAdmin.js';
export type { RunningDiscussion, StopDiscussionResult } from './discussionAdmin.js';
export { ConductorWorkflowStore } from './workflowStore.js';
export { ConductorRunStore } from './runStore.js';
export { ConductorAwaitStore } from './awaitStore.js';
export { ConductorGroupStore } from './groupStore.js';
export { ConductorRunExecutor, AwaitNotFoundError, AwaitNotPendingError, AwaitResponderNotHolderError, AwaitRunNotParkedError } from './runExecutor.js';
export { ConductorAwaitWorker } from './awaitWorker.js';
export { ConductorRunResumeWorker } from './runResumeWorker.js';
export { ConductorScheduleWorker } from './scheduleWorker.js';
export { ConductorIncidentStore } from './incidentStore.js';
export type { ConductorWorkflowIncident } from './incidentStore.js';
export { ConductorIncidentRecorder } from './incidentRecorder.js';
export { ConductorScheduleStore } from './scheduleStore.js';
export { ConductorChannelBindingStore } from './channelBindingStore.js';
export { ConductorEventRouter } from './eventRouter.js';
export { StubStepEffects } from './stepEffects.js';
export { RealStepEffects } from './realStepEffects.js';
export type { ActionInvocationOutput, StepEffects, StepExecution, StepMeta } from './stepEffects.js';
import type { ActionInvocationOutput } from './stepEffects.js';
export { ConductorBuilderAgent, ConductorBuilderUnavailableError } from './builderAgent.js';
export type { ConductorBuilderTurnInput, ConductorBuilderTurnResult, BuilderChatMessage, TemplateProposal } from './builderAgent.js';
export { applyGraphPatches, emptyGraph } from './graphPatch.js';
export type { GraphPatch } from './graphPatch.js';
export { createConductorRouter } from './routes.js';
export { createTemplateStore, TemplateIdExistsError, TemplateInvalidError } from './templateStore.js';
export type { ConductorTemplateStore, TemplateRecord, TemplateStatus } from './templateStore.js';
export { createCompositeTemplateCatalog, loadTemplateCatalog, userTemplateVisible } from './templateCatalog.js';
export type { CompositeTemplateCatalog, TemplateSummary } from './templateCatalog.js';
export { ConductorWebhookEndpointStore, generateInboundDeliveryId } from './webhookEndpointStore.js';
export type { ConductorWebhookEndpoint, WebhookInboundOutcome, WebhookVerificationSecrets } from './webhookEndpointStore.js';
export { ConductorWebhookSubscriptionStore } from './webhookSubscriptionStore.js';
export type { ConductorWebhookSubscription, ConductorWebhookDelivery, WebhookDeliveryStatus } from './webhookSubscriptionStore.js';
export { ConductorWebhookDispatcher } from './webhookDispatcher.js';
export { ConductorWebhookRetryWorker } from './webhookRetryWorker.js';
export { WEBHOOK_POST_ACTION_ID, WEBHOOK_POST_DEFAULT_POSTCONDITION, invokeWebhookPostAction } from './webhookPostAction.js';
export { assertOutboundUrlAllowed, WebhookUrlNotAllowedError } from './webhookOutbound.js';
export { projectRunEventPayload } from './webhookPayload.js';
export { startWebhookPayloadRetention, resolveRetentionWindows, MIN_RETENTION_DAYS } from './webhookRetention.js';
export { loadPatternCatalog } from './patternCatalog.js';
export type { PatternCatalog } from './patternCatalog.js';
export { ConductorEphemeralStore } from './ephemeralStore.js';
export type { ReapableWorkflow } from './ephemeralStore.js';
export {
  ConductorEphemeralRunService,
  EPHEMERAL_SLUG_PREFIX,
  PatternNotFoundError,
  EphemeralSlotsMissingError,
  EphemeralQuotaExceededError,
  EphemeralInvalidInputError,
} from './ephemeralRunService.js';
export type { CreateEphemeralRunInput, EphemeralRunHandle, EphemeralRunLimits, OwnEphemeralRun, CancelOwnRunResult } from './ephemeralRunService.js';
export { ConductorEphemeralReaper } from './ephemeralReaper.js';
export { bindEphemeralRunsToCaller } from './ephemeralRunsCapability.js';
export { ConductorEphemeralAttachmentsStore } from './ephemeralAttachmentsStore.js';
export type { EphemeralAttachment } from './ephemeralAttachmentsStore.js';

export { ConductorSayService, formatUtterance, stripFencedJson, SAY_TEXT_MAX_CHARS } from './sayService.js';
export type {
  AgentBotResolver,
  ConductorSayInput,
  ConductorSayOutcome,
  ConductorSayDeps,
} from './sayService.js';
export {
  ConductorDiscussionService,
  DiscussionAgentHasNoIdentityError,
  DiscussionAgentNotPresentError,
  DiscussionChatBusyError,
  discussionReservationsOn,
  DiscussionInvalidInputError,
  DISCUSSION_PATTERN_ID,
  DISCUSSION_DEFAULT_TTL_MS,
} from './discussionService.js';
export type { StartDiscussionInput } from './discussionService.js';
export {
  ambientTurnFrom,
  createDiscussionsCapability,
  DiscussionNoChatError,
  DiscussionUnknownOpenerError,
  DiscussionUnknownPartnerError,
} from './discussionHere.js';
export type {
  AmbientTurn,
  AmbientTurnResolver,
  ConductorDiscussionsCapability,
  DiscussionPartner,
  OpenerResolver,
  PartnerLister,
  StartDiscussionHereInput,
} from './discussionHere.js';
export {
  appendTranscript,
  renderTranscript,
  TRANSCRIPT_MAX_ENTRIES,
  TRANSCRIPT_TEXT_MAX_CHARS,
} from './transcript.js';
export type { TranscriptEntry } from './transcript.js';

export interface ConductorWiring {
  workflowStore: ConductorWorkflowStore;
  runStore: ConductorRunStore;
  awaitStore: ConductorAwaitStore;
  groupStore: ConductorGroupStore;
  scheduleStore: ConductorScheduleStore;
  channelBindingStore: ConductorChannelBindingStore;
  executor: ConductorRunExecutor;
  awaitWorker: ConductorAwaitWorker;
  resumeWorker: ConductorRunResumeWorker;
  scheduleWorker: ConductorScheduleWorker;
  eventRouter: ConductorEventRouter;
  builderAgent: ConductorBuilderAgent;
  /** DB-backed user-template store (#478). */
  templateStore: ConductorTemplateStore;
  /** Composite template catalog (bundled + user + plugin) — its plugin
   *  registration seam is what the plugin install service feeds (#478). */
  templateCatalog: CompositeTemplateCatalog;
  /** Issue #437 — inbound endpoints + outbound subscriptions/dispatcher/retry worker. */
  webhookEndpoints: ConductorWebhookEndpointStore;
  webhookSubscriptions: ConductorWebhookSubscriptionStore;
  webhookDispatcher: ConductorWebhookDispatcher;
  webhookRetryWorker: ConductorWebhookRetryWorker;
  /** #330 — curated patterns + create/start seam + lifecycle for agent-generated
   *  JIT workflows; the service is what `conductorEphemeralRuns` exposes to plugins. */
  patternCatalog: PatternCatalog;
  ephemeralStore: ConductorEphemeralStore;
  ephemeralRunService: ConductorEphemeralRunService;
  ephemeralReaper: ConductorEphemeralReaper;
  /** #330 B3 — THE group→member registry (local assignment table + any external
   *  sources). Exposed so the kernel's targeted-delivery fan-out resolves
   *  through the same instance the executor uses for approvals: "who gets the
   *  report" and "who may approve" must never drift apart. */
  groupMemberRegistry: GroupMemberRegistry;
  /** Spec 2042 §5.3 — synchronous "is this person in this group?" for the
   *  management layer's availability check (`group:<key>` entries), from a
   *  snapshot of `groupMemberRegistry`, refreshed every 30 s and after every
   *  group write of this process. */
  groupMembership: GroupMembershipSnapshot;
  /** #330 C2a — auto-provisioned binding/group rows tied to ephemeral workflows;
   *  consumed by the kernel's onEphemeralReaped cleanup + the agent-setup seam. */
  ephemeralAttachments: ConductorEphemeralAttachmentsStore;
  /** Starts an agent topic discussion in a bound chat (the `discussion`
   *  pattern plus the chat floor its `say` steps speak on). */
  discussionService: ConductorDiscussionService;
  /** Lists and stops the runs agents started themselves (administrator surface). */
  discussionAdmin: ConductorDiscussionAdmin;
  /** Deps for the unauthenticated `/api/hooks/:endpointId` router, which is mounted
   *  much earlier in `index.ts` (before `express.json()`) via a forward reference —
   *  `index.ts` assigns this once `wireConductor` returns. */
  webhookInboundDeps: ConductorWebhookInboundDeps;
}

/**
 * Wire the Conductor subsystem into the kernel: run its migrations, construct its stores +
 * run executor (stub step effects for now), and mount the administrator API behind requireAuth.
 * Called from the kernel boot inside the `graphPool` block — Conductor is inert on the
 * in-memory backend (no pool), exactly like routines / agent_schedules.
 */
export async function wireConductor(deps: {
  pool: Pool;
  /** #2090 — the chat reservation agent discussions share with
   *  native moderations (spec 2043 §5.3). */
  chatReservations?: DiscussionReservations;
  app: Express;
  requireAuth: RequestHandler;
  /** resolves an Agent (agent runtime instance) by slug for agent steps. */
  getRegistry: () => AgentRuntimeRegistry | undefined;
  /** The deployment's configured default bot per channel type (Teams:
   *  `28:<appId>` of the Microsoft 365 integration), read per call. Lets a
   *  run started through that bot reach its agent and speak back through it
   *  (`channelBotOwnership.ts`). Absent: provisioned bots only. */
  defaultChannelBotKey?: DefaultChannelBotKey;
  /** invokes a deterministic-action / connector tool by id for action steps. */
  invokeAction?: (toolId: string, input: unknown) => Promise<ActionInvocationOutput | undefined>;
  /** ADR 0424 §8 — the readers of a channel chat, for the scoped tools
   *  of a run a person's channel message set off. */
  chatReaders?: (channelType: string, chatId: string) => Promise<readonly ReaderIdentity[] | undefined>;
  /** ADR-0423 — the plugin whose manifest declares an action id. */
  declaringPluginOf?: (toolId: string) => string | undefined;
  /** #2663 — the kernel's handle on the Conductor action scope (taken once at boot). */
  conductorActions?: ConductorActionOpener;
  /** ADR 0442 — the kernel's handle on the workflow-step turn scope (taken once at boot). */
  workflowStepTurns?: WorkflowStepTurnOpener;
  /** ADR 0417 — the `output_schema` an action's capability declares, if any. */
  actionOutputSchema?: (toolId: string) => string | undefined;
  /** lists registered deterministic-action / tool ids (incl. `mcp:<serverId>:<tool>`) for the
   *  Designer's action-step picker and the builder's capability check. May be async. */
  listActions?: () => ActionCatalogEntry[] | Promise<ActionCatalogEntry[]>;
  /** People-directory union (kernel `PeopleDirectoryRegistry.search`) — builder person
   *  suggestions + `GET /people`. Omit on hosts without channel plugins. */
  searchPeople?: ConductorPeopleSearch;
  /** Channel types that currently contribute a people directory. */
  peopleChannelTypes?: () => readonly string[];
  /** read model of the event-emit catalog (declared `event_emit` capabilities) for the Designer. */
  eventCatalog?: { list(): string[]; byPluginId(): Record<string, string[]> };
  /** resolves a proactive sender for a channel (US5 reminders) — from the routines senderRegistry. */
  getProactiveSender?: (channel: string) => ProactiveSenderLike | undefined;
  /**
   * #333 phase 3 — external group→member sources (Entra group, Odoo HR reporting line) unioned
   * with Conductor's own assignment table. Omit for local-only behaviour, which is what every
   * deployment has today: one source, never a partial lookup.
   *
   * Each source must be one the administrator allowed; the registry rejects a duplicate id, so an
   * external source cannot shadow `conductor-local` and substitute its own approver list.
   */
  groupMemberSources?: readonly GroupMemberSource[];
  /** Chat-send providers, so a `say` step can publish an agent's turn
   *  into the chat. Omit on hosts without a channel plugin — agent dialogue
   *  then degrades to silent turns rather than failing the run. */
  chatSendProviders?: ConductorSayDeps['providers'];
  /** #1018 — the peer gate a `say` step re-checks on every utterance. Omit
   *  on hosts without the policy store; the pre-W1 behaviour then applies. */
  peerGate?: ConductorSayDeps['peerGate'];
  /** ADR-0018 — mutual consultation grants, checked on every discussion
   *  start path and per discussion utterance. */
  mutualGrant?: ConductorSayDeps['mutualGrant'];
  /** #2881 — the channel keys of the bots present in a chat; every discussion
   *  start path requires each participant's speaking bot among them. */
  presentBotKeys?: DiscussionServiceDeps['presentBotKeys'];
  /** Per-agent-scoped secret vault (issue #437) — inbound endpoint secrets and outbound
   *  subscription signing secrets live here under the `core:conductor` namespace, never
   *  in a Postgres column or an API response body beyond their one-time creation reply. */
  vault: SecretVault;
  /** #759 — audit sink for group-member (baton) changes, wired to the kernel's
   *  AdminAuditLog. Late-bound thunk shape at the caller so boot order does
   *  not matter. */
  auditGroupChange?: (entry: {
    actor: string;
    groupKey: string;
    action: 'add' | 'remove';
    memberId: string;
    membersAfter: string[];
  }, tx?: Transaction) => Promise<void>;
  /** #330 — guardrails for agent-generated ephemeral workflows. Every field
   *  optional; defaults: TTL 24h (max 7d), 3 concurrent runs + 10 creates/hour
   *  per agent, 60s reaper poll. */
  ephemeral?: {
    defaultTtlMs?: number;
    maxTtlMs?: number;
    maxActivePerAgent?: number;
    maxCreatesPerHour?: number;
    reaperIntervalMs?: number;
  };
  /** #330 C2a — invoked on BOTH reap paths (terminal-state hook + TTL reaper)
   *  before the definition is disposed of, so auto-provisioned bindings/groups
   *  die with their workflow. Best-effort: a throw is logged, never blocks
   *  the reap. Implemented in src/index.ts — wireConductor has no ConfigStore. */
  onEphemeralReaped?: (workflow: { id: string; slug: string }) => Promise<void>;
  /** #1707 — audit sink for webhook administration (endpoint/subscription create,
   *  rotate, enable/disable, delete, payload scope). Passed straight through to the
   *  admin router; `index.ts` maps it onto `admin_audit`. */
  auditWebhookChange?: NonNullable<ConductorRouterDeps['auditWebhookChange']>;
  auditGovernanceChange?: NonNullable<ConductorRouterDeps['auditGovernanceChange']>;
  /** Global inbound kill switch (`CONDUCTOR_WEBHOOKS_ENABLED`). Default true. */
  webhooksEnabled?: boolean;
  /** Outbound delivery attempt cap + per-attempt timeout — defaults live in webhookDispatcher.ts. */
  webhookMaxAttempts?: number;
  webhookTimeoutMs?: number;
  /** Per-endpoint inbound rate limit (`CONDUCTOR_WEBHOOK_MAX_DELIVERIES_PER_MINUTE`),
   *  enforced atomically alongside the delivery-id dedupe. Default 60/minute. */
  webhookInboundMaxPerMinute?: number;
  /** #1707 — inbound replay window: how far `X-Webhook-Timestamp` may be from this
   *  server's clock (`CONDUCTOR_WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS`, default 300s),
   *  and whether a request without that header is refused outright
   *  (`CONDUCTOR_WEBHOOK_REQUIRE_TIMESTAMP`, default false — pre-#1707 senders sign
   *  the bare body and must keep working until their administrator has moved them over). */
  webhookTimestampToleranceMs?: number;
  webhookRequireTimestamp?: boolean;
  /** #1707 — how long a rotated inbound endpoint secret keeps its predecessor valid
   *  (`CONDUCTOR_WEBHOOK_SECRET_GRACE_SECONDS`, default 3600s). Rotation used to 401
   *  the sender's very next request. */
  webhookSecretGraceMs?: number;
  /** #1707 — retention for stored outbound delivery payloads: redaction age and the
   *  (longer) age at which a terminal delivery row is deleted. Both clamped in
   *  `webhookRetention.ts`; defaults 30 / 180 days. */
  webhookPayloadRetentionDays?: number;
  webhookDeliveryRetentionDays?: number;
  /** Review finding — the kernel's own externally-reachable base URL
   *  (`CONDUCTOR_WEBHOOK_PUBLIC_BASE_URL` falling back to `PUBLIC_BASE_URL`), used to
   *  build the absolute inbound endpoint URL the admin UI displays. */
  webhookInboundBaseUrl?: string;
  /**
   * ADR 0438 — what the discretion label set of a run is checked with: the
   * administrator's integration declarations and the flow audit (`port`), an agent's
   * granted systems, the field rights of a set of readers, the readers of a
   * channel chat as idaria user ids, and the agent egress phase. Every
   * part absent fails closed for a labelled run.
   */
  runDiscretion?: {
    port?: DiscretionPort;
    grantedSystemsOf?: (agentSlug: string) => ReadonlySet<string> | Promise<ReadonlySet<string>>;
    fieldClassesOf?: (readers: Readers) => Promise<FieldClassAllowance>;
    chatLabelReaders?: (channelType: string, chatId: string) => Promise<Readers>;
    agentEgressMode?: AgentEgressMode;
  };
  log?: (msg: string) => void;
}): Promise<ConductorWiring> {
  const log = deps.log ?? (() => undefined);
  await runConductorMigrations(deps.pool, log);

  const workflowStore = new ConductorWorkflowStore(deps.pool);
  const runStore = new ConductorRunStore(deps.pool);
  // ADR 0438 — the flow rule at a run's egresses, shared by the step effects, the
  // executor (human steps) and the outbound webhooks.
  const runDiscretionDeps = deps.runDiscretion ?? {};
  const runDiscretion = new RunDiscretion({
    ...(runDiscretionDeps.port ? { port: runDiscretionDeps.port } : {}),
    ...(runDiscretionDeps.grantedSystemsOf ? { grantedSystemsOf: runDiscretionDeps.grantedSystemsOf } : {}),
    ...(runDiscretionDeps.fieldClassesOf ? { fieldClassesOf: runDiscretionDeps.fieldClassesOf } : {}),
    ...(runDiscretionDeps.agentEgressMode ? { agentEgressMode: runDiscretionDeps.agentEgressMode } : {}),
    log,
  });
  /**
   * ADR 0438 §5 — an outbound run event with `include_context` is an integration
   * egress against a target nobody declared. Refused: the default projection goes
   * out, without context. A run without a label record keeps today's behaviour.
   */
  const contextMayLeave = async (run: ConductorRun): Promise<boolean> => {
    if (run.discretionLabels === null) return true;
    const decision = await runDiscretion.checkIntegration(
      run.discretionLabels,
      { system: 'webhook.subscription', effect: 'write', declared: false },
      { runId: run.id, stepId: '(run end)' },
    );
    return decision.allowed;
  };
  const awaitStore = new ConductorAwaitStore(deps.pool);
  const groupStore = new ConductorGroupStore(deps.pool);
  // #333 phase 3 — group→member resolution goes through a registry, with the local assignment
  // table registered as an ordinary source. `deps.groupMemberSources` is where an integration
  // (Entra group, Odoo HR reporting line) plugs in; empty today, so behaviour is unchanged.
  const groupMemberRegistry = buildGroupMemberRegistry(groupStore, deps.groupMemberSources ?? []);
  const groupMembership = new GroupMembershipSnapshot({
    listGroupKeys: () => groupStore.listGroupKeys(),
    resolveMembers: (key) => groupMemberRegistry.resolveMembers(key),
    log: (m) => console.warn(m),
  });
  groupStore.onChange(() => void groupMembership.refresh());
  void groupMembership.refresh();
  groupMembership.start();
  const scheduleStore = new ConductorScheduleStore(deps.pool);
  // ADR 0419 — unattended runs that failed open a workflow incident the admin UI shows.
  const incidentStore = new ConductorIncidentStore(deps.pool);
  const incidentRecorder = new ConductorIncidentRecorder({ incidentStore, workflowStore, log });
  // ADR 0419 — resolved incidents are deleted 90 days after they were resolved.
  startIncidentRetention({ store: incidentStore, log });
  const channelBindingStore = new ConductorChannelBindingStore(deps.pool);

  // Issue #437 — webhooks. Built before the executor so `notifyRunEnded` can dispatch
  // outbound deliveries the moment a run reaches a terminal state.
  //
  // #1707 — the hardening knobs are resolved HERE, once, because three consumers must
  // agree on them: the inbound router (replay window), the rotate-secret route (grace)
  // and the administrator-facing posture the admin UI renders. A posture that reported
  // anything other than what is enforced would be worse than no posture at all.
  const webhooksEnabled = deps.webhooksEnabled ?? true;
  const webhookTimestampToleranceMs = deps.webhookTimestampToleranceMs ?? 300_000;
  const webhookRequireTimestamp = deps.webhookRequireTimestamp ?? false;
  const webhookSecretGraceMs = deps.webhookSecretGraceMs ?? 3_600_000;
  const webhookInboundRateLimit = { limit: deps.webhookInboundMaxPerMinute ?? 60, windowMs: 60_000 };
  const webhookEndpoints = new ConductorWebhookEndpointStore(deps.pool, deps.vault);
  const webhookSubscriptions = new ConductorWebhookSubscriptionStore(deps.pool, deps.vault);
  const webhookDispatcher = new ConductorWebhookDispatcher({
    store: webhookSubscriptions,
    ...(deps.webhookMaxAttempts !== undefined ? { maxAttempts: deps.webhookMaxAttempts } : {}),
    ...(deps.webhookTimeoutMs !== undefined ? { timeoutMs: deps.webhookTimeoutMs } : {}),
    log,
  });
  // Issue #437 finding — `notifyRunEnded` below dispatches fire-and-forget AFTER the
  // run's terminal status is already committed; a process kill in that exact window
  // loses the webhook permanently (no delivery row is ever created for it). This
  // reconciliation pass finds terminal, non-dry-run runs from the last 24h with no
  // delivery row yet for an enabled subscription and creates the missing one(s) —
  // the already-running retry worker then delivers it on its next `claimDue` poll.
  // 24h is a generous restart-recovery window; the gap this closes is normally only
  // open for the length of a process restart.
  const WEBHOOK_RECONCILE_WINDOW_MS = 24 * 60 * 60 * 1000;
  const reconcileMissingWebhookDeliveries = async (): Promise<void> => {
    const sinceIso = new Date(Date.now() - WEBHOOK_RECONCILE_WINDOW_MS).toISOString();
    const missing = await webhookSubscriptions.listMissingRunDeliveries(sinceIso);
    for (const m of missing) {
      // From the status the JOIN matched (`s.event = ('run.' || r.status)`), NOT from a
      // re-read of the run: deriving it again from a second read could write a delivery
      // whose `event` contradicts the subscription's own `event` if the run moved in
      // between. `null` is unreachable for a status this query returns — bail rather
      // than invent a name (#1705).
      const event = runEndedEvent(m.status);
      if (!event) continue;
      const run = await runStore.get(m.runId).catch(() => null);
      if (!run) continue; // shouldn't happen — the run this delivery would describe is gone
      const payload = await buildRunEventPayload(run, workflowStore);
      const mayLeave = m.includeContext ? await contextMayLeave(run) : false;
      await webhookSubscriptions
        .createDelivery({
          subscriptionId: m.subscriptionId,
          event,
          // #1707 — the SAME projection the inline path applies. Without it a
          // delivery recovered by reconciliation would carry the run context that
          // this subscription is not opted in to. ADR 0438 — nor one its labels refuse.
          payload: projectRunEventPayload(payload, { includeContext: m.includeContext && mayLeave }),
        })
        .catch((err: unknown) => {
          log(`[conductor] webhook reconciliation: creating delivery for run ${m.runId} failed: ${err instanceof Error ? err.message : String(err)}`);
        });
    }
  };

  const webhookRetryWorker = new ConductorWebhookRetryWorker({
    store: webhookSubscriptions,
    dispatcher: webhookDispatcher,
    reconcile: reconcileMissingWebhookDeliveries,
    log,
  });
  webhookRetryWorker.start();
  // #1707 — bounded retention for the stored delivery payloads. Before this, the full
  // run event (step results, free-text human responses) sat in
  // `conductor_webhook_deliveries.payload` for the lifetime of the install.
  const webhookRetentionDays = resolveRetentionWindows({
    payloadRetentionDays: deps.webhookPayloadRetentionDays ?? 30,
    deliveryRetentionDays: deps.webhookDeliveryRetentionDays ?? 180,
  });
  startWebhookPayloadRetention({ store: webhookSubscriptions, ...webhookRetentionDays, log });
  // ADR 0417 — person fields of typed action results leave a run after the
  // workflow's retention (default 90 days); the counts stay.
  startTypedResultRetention({ store: runStore, log });
  // ADR 0443 — an ended run's content (context, results, texts, answers, labels)
  // leaves after the same retention; status, times, step list and codes stay.
  startRunContentRetention({ store: new ConductorRunContentRetention(deps.pool), log });

  // #330 — ephemeral lifecycle store, built before the executor so the terminal
  // hook below can dispose of an agent-generated workflow the moment its run ends
  // (the reaper's TTL poll is the safety net, not the primary path).
  const ephemeralStore = new ConductorEphemeralStore(deps.pool);
  const ephemeralAttachments = new ConductorEphemeralAttachmentsStore(deps.pool);

  // Which bot IS this agent. Read live from the registry on every call: a
  // just-provisioned identity has to work without a restart, and a revoked one
  // has to stop working just as fast. The configured default bot speaks for
  // the agent it routes to — the same answer the inbound check gives.
  const agentBot: AgentBotResolver = (agentSlug, channelType, chatId) => {
    const registry = deps.getRegistry();
    return registry
      ? speakingIdentityFor(registry, agentSlug, channelType, deps.defaultChannelBotKey, chatId)
      : undefined;
  };
  // Shared disposal path (terminal-state hook, TTL reaper safety net, and the
  // administrator's stop of a discussion — #2067). Idempotent: an already
  // reaped or non-ephemeral workflow is a no-op.
  const disposeEphemeralWorkflow = async (workflowId: string, reason: string): Promise<void> => {
    const workflow = await workflowStore.getById(workflowId);
    if (workflow?.origin !== 'ephemeral' || workflow.reapedAt) return;
    // #330 C2a — dispose of auto-provisioned attachments (binding, group) first;
    // best-effort like the webhook dispatch, the TTL reaper is the safety net.
    if (deps.onEphemeralReaped) {
      await deps.onEphemeralReaped({ id: workflow.id, slug: workflow.slug }).catch((err: unknown) => {
        log(`[conductor] ephemeral attachment cleanup for '${workflow.slug}' failed (reap continues): ${err instanceof Error ? err.message : String(err)}`);
      });
    }
    await ephemeralStore.markReaped(workflow.id);
    await ephemeralStore.hardDeleteUnreferenced(workflow.id);
    log(`[conductor] ephemeral '${workflow.slug}' reaped ${reason} (audit trace retained)`);
  };
  const reapIfEphemeral = async (workflowVersionId: string): Promise<void> => {
    const version = await workflowStore.getVersion(workflowVersionId);
    if (version) await disposeEphemeralWorkflow(version.workflowId, 'on terminal run state');
  };

  // ADR 0435 — the `workflow` trigger. Built after the executor (it starts runs through
  // it) and read late by the terminal hook below.
  const workflowTrigger: { router?: ConductorWorkflowCompletionRouter } = {};

  // ADR 0482 — one transaction per business step on the conductor's pool: an
  // administrator's cancel, a human's answer, and the admin routes' writes with
  // their audit row.
  const transaction = transactionRunner(deps.pool);

  const executor = new ConductorRunExecutor({
    transaction,
    workflowStore,
    runStore,
    awaitStore,
    effects: new RealStepEffects({
      getRegistry: deps.getRegistry,
      ...(deps.defaultChannelBotKey ? { defaultChannelBotKey: deps.defaultChannelBotKey } : {}),
      ...(deps.invokeAction ? { invokeAction: deps.invokeAction } : {}),
      ...(deps.chatReaders ? { chatReaders: deps.chatReaders } : {}),
      ...(deps.declaringPluginOf ? { declaringPluginOf: deps.declaringPluginOf } : {}),
      ...(deps.conductorActions ? { conductorActions: deps.conductorActions } : {}),
      ...(deps.workflowStepTurns ? { workflowStepTurns: deps.workflowStepTurns } : {}),
      ...(deps.actionOutputSchema ? { actionOutputSchema: deps.actionOutputSchema } : {}),
      discretion: runDiscretion,
      ...(runDiscretionDeps.chatLabelReaders
        ? { chatLabelReaders: runDiscretionDeps.chatLabelReaders }
        : {}),
      // The agent-dialogue seam: a `say` step's answer reaches the chat through
      // here. Absent providers = silent turns, never a failing run.
      ...(deps.chatSendProviders
        ? {
            say: new ConductorSayService({
              attachments: ephemeralAttachments,
              providers: deps.chatSendProviders,
              identityFor: agentBot,
              ...(deps.peerGate ? { peerGate: deps.peerGate } : {}),
              ...(deps.mutualGrant ? { mutualGrant: deps.mutualGrant } : {}),
              log,
            }),
          }
        : {}),
      log,
    }),
    // #333 phase 3 — resolved through the member registry rather than the assignment table
    // directly. With no external source activated this is byte-for-byte today's behaviour (one
    // source, never partial); once one is, the executor sees `partial` and refuses to complete a
    // quorum='all' or take a fallback on a member list it could not fully read.
    resolveGroupMembers: (key) => groupMemberRegistry.resolveMembers(key),
    discretion: runDiscretion,
    // Issue #437 — run-lifecycle outbound webhooks. Best-effort and fire-and-forget;
    // a delivery lost to a crash in this exact window is recovered by
    // `reconcileMissingWebhookDeliveries` above (issue #437 finding).
    notifyRunEnded: (run) => {
      // #1705 — the event NAME carries the outcome, so a receiver can treat an
      // administrator cancel differently from a crash without parsing the payload. This
      // used to map every non-completed status onto 'run.failed', which delivered a
      // cancel as `run.failed` + `payload.status: "cancelled"`. `null` = a status
      // with no event (not terminal); never a fallback name.
      const event = runEndedEvent(run.status);
      if (event) {
        void (async () => {
          const payload = await buildRunEventPayload(run, workflowStore);
          await webhookDispatcher.deliverEvent(event, payload, { contextMayLeave: await contextMayLeave(run) });
        })().catch((err: unknown) => {
          log(`[conductor] webhook dispatch for run ${run.id} failed: ${err instanceof Error ? err.message : String(err)}`);
        });
      }
      // #330 — an ephemeral workflow is disposed of the moment its run reaches a
      // terminal state. Best-effort like the webhook dispatch: a miss here is
      // recovered by the reaper's poll, never lost.
      void reapIfEphemeral(run.workflowVersionId).catch((err: unknown) => {
        log(`[conductor] ephemeral reap after run ${run.id} failed: ${err instanceof Error ? err.message : String(err)}`);
      });
      // ADR 0419 — open, update or close the workflow's incident. Best-effort
      // like the webhook dispatch; the run row keeps its cause either way.
      void incidentRecorder.onRunEnded(run).catch((err: unknown) => {
        log(`[conductor] incident update after run ${run.id} failed: ${err instanceof Error ? err.message : String(err)}`);
      });
      // ADR 0435 — start the workflows whose `workflow` trigger follows this one.
      // Fire-and-forget like the hooks above; an evaluation a kill loses in this
      // window is caught up by the reconciliation pass below (#2669).
      if (workflowTrigger.router) {
        void workflowTrigger.router.onRunEnded(run).catch((err: unknown) => {
          log(`[conductor] workflow trigger after run ${run.id} failed: ${err instanceof Error ? err.message : String(err)}`);
        });
      }
    },
    log,
  });

  workflowTrigger.router = new ConductorWorkflowCompletionRouter({
    workflowStore,
    executor,
    ledger: pgWorkflowTriggerLedger,
    marks: new PgWorkflowTriggerEvaluationMarks(deps.pool),
    loadRun: (runId) => runStore.get(runId),
    incidents: incidentRecorder,
    // Same owner resolution as the event router and the step-level origin rule.
    addressedAgent: (eventId, payload) => {
      const registry = deps.getRegistry();
      return registry ? addressedAgentForEvent(registry, eventId, payload, deps.defaultChannelBotKey) : undefined;
    },
    log,
  });
  // #2669 — catch up evaluations a process kill lost between the terminal commit and
  // the hook above (exactly once together with the claim in the router).
  startWorkflowTriggerReconcile({ router: workflowTrigger.router, log });

  // Enriches a reminder with the structured approval payload (WHAT is being approved + the
  // workflow's current step/progress) so a channel that renders a rich approve/reject card can.
  // Best-effort: any miss returns undefined and the reminder still delivers its text fallback.
  const describeApproval = async (aw: ConductorAwait): Promise<ApprovalReminder | undefined> => {
    try {
      const run = await runStore.get(aw.runId);
      if (!run) return undefined;
      const version = await workflowStore.getVersion(run.workflowVersionId);
      if (!version) return undefined;
      const workflow = await workflowStore.getById(version.workflowId);
      // NB: we intentionally do NOT derive a "step X of Y" from `version.graph.steps` — that array is
      // authoring order, not execution order (the graph branches via transitions), so a fraction would
      // misread as linear progress. stepIndex/totalSteps stay reserved for a future run-trace-based
      // computation (review M2). "Where we are" is conveyed by the current step label.
      return {
        awaitId: aw.id,
        runId: aw.runId,
        question: aw.message,
        workflowName: workflow?.name || workflow?.slug || 'Workflow',
        stepLabel: aw.stepId,
        quorum: aw.quorum,
      };
    } catch {
      return undefined; // never block a reminder on enrichment
    }
  };

  // Deadline + reminder worker — fires the in-graph fallback on timeout (US5) and nudges waiting
  // holders on their channel when a reminder interval elapses (reminder deps optional / graphPool-gated).
  const awaitWorker = new ConductorAwaitWorker({
    awaitStore,
    executor,
    bindingStore: channelBindingStore,
    // Same registry as the executor, flattened to a list: nudging is the one consumer where a
    // partial lookup degrades safely — reminding fewer people is a missed nudge, not a wrong
    // decision, and the await's deadline still fires. `membersOnly` marks that choice explicitly
    // rather than letting a `.members` access hide it.
    resolveGroupMembers: membersOnly((key) => groupMemberRegistry.resolveMembers(key)),
    ...(deps.getProactiveSender ? { getProactiveSender: deps.getProactiveSender } : {}),
    describeApproval,
    log,
  });
  awaitWorker.start();

  // Resume worker — re-drives runs orphaned by a process restart (US2 / SC-002).
  const resumeWorker = new ConductorRunResumeWorker({ runStore, executor, claimerId: randomUUID(), log });
  resumeWorker.start();

  // Schedule worker — fires workflows on their cron triggers (US4 cron).
  const scheduleWorker = new ConductorScheduleWorker({
    scheduleStore,
    executor,
    onStartFailed: (schedule, err) => incidentRecorder.onScheduledStartFailed(schedule, err),
    log,
  });
  scheduleWorker.start();

  // #330 — curated pattern catalog + the create/start seam agents get via the
  // `conductorEphemeralRuns` service, plus the TTL reaper (scheduleWorker discipline).
  const patternCatalog = loadPatternCatalog({ log });
  const ephemeralRunService = new ConductorEphemeralRunService({
    patterns: patternCatalog,
    workflowStore,
    ephemeralStore,
    executor,
    awaitStore,
    // Durable per-run plugin state (0012) — survives restarts, purged on reap.
    runState: new ConductorEphemeralRunStateStore(deps.pool),
    limits: {
      defaultTtlMs: deps.ephemeral?.defaultTtlMs ?? 24 * 60 * 60 * 1000,
      maxTtlMs: deps.ephemeral?.maxTtlMs ?? 7 * 24 * 60 * 60 * 1000,
      maxActivePerAgent: deps.ephemeral?.maxActivePerAgent ?? 3,
      maxCreatesPerHour: deps.ephemeral?.maxCreatesPerHour ?? 10,
    },
    log,
  });
  const discussionService = new ConductorDiscussionService({
    ephemeralRuns: ephemeralRunService,
    attachments: ephemeralAttachments,
    // The SAME resolver the say service uses — the start gate and the delivery
    // rule must answer "can this agent speak as itself" identically, or a
    // discussion passes the gate and then goes half-silent.
    identityFor: agentBot,
    ...(deps.presentBotKeys ? { presentBotKeys: deps.presentBotKeys } : {}),
    ...(deps.chatReservations ? { reservations: deps.chatReservations } : {}),
    ...(deps.peerGate ? { peerGate: deps.peerGate } : {}),
    ...(deps.mutualGrant ? { mutualGrant: deps.mutualGrant } : {}),
    log,
  });
  const ephemeralReaper = new ConductorEphemeralReaper({
    store: ephemeralStore,
    ...(deps.onEphemeralReaped ? { onReaped: (wf: { id: string; slug: string }) => deps.onEphemeralReaped!(wf) } : {}),
    ...(deps.ephemeral?.reaperIntervalMs !== undefined ? { intervalMs: deps.ephemeral.reaperIntervalMs } : {}),
    log,
  });
  ephemeralReaper.start();

  // Event router — a domain event starts every subscribed workflow's run (US4).
  const eventRouter = new ConductorEventRouter({
    workflowStore,
    executor,
    // Same owner resolution as the step-level origin rule, so a workflow that
    // would be refused at its agent step is not started for that message.
    addressedAgent: (eventId, payload) => {
      const registry = deps.getRegistry();
      return registry
        ? addressedAgentForEvent(registry, eventId, payload, deps.defaultChannelBotKey)
        : undefined;
    },
    ...(runDiscretionDeps.chatLabelReaders
      ? { chatLabelReaders: runDiscretionDeps.chatLabelReaders }
      : {}),
    log,
  });

  // Template surface (#429 bundled files + #478 DB store): one composite,
  // viewer-scoped catalog over both, plus the plugin registration seam.
  const templateStore = createTemplateStore(deps.pool, log);
  const templateCatalog = createCompositeTemplateCatalog({
    bundled: loadTemplateCatalog({ log }),
    store: templateStore,
    log,
  });

  // Every event id this install can already name: what plugins DECLARE they emit plus
  // the ids administrators configured on inbound webhook endpoints (#437) — those are minted
  // by an administrator, never by a manifest, so the plugin catalog alone does not know them
  // (#1713). Feeds the builder prompt, the proposal-prefill vetting and validate()'s
  // `unmatched_event_ref` warning — all suggestion-grade, so an endpoint read that fails
  // degrades to the plugin catalog instead of failing the caller.
  const knownEventIds = async (): Promise<string[]> => {
    const ids = new Set(deps.eventCatalog?.list() ?? []);
    try {
      for (const ep of await webhookEndpoints.list()) ids.add(ep.eventId);
    } catch (err) {
      log(`[conductor] inbound webhook endpoints unavailable for the event catalog: ${String(err)}`);
    }
    return [...ids].sort();
  };

  // ADR 0435 — what a `workflow` trigger may name: library workflows (never ephemeral
  // or removed ones, which `list()` leaves out), and their active graphs for the
  // publish check's cycle, chain and `pass` rules.
  const libraryWorkflowSlugs = async (): Promise<string[]> => (await workflowStore.list()).map((wf) => wf.slug);
  const publishedWorkflowGraphs = async (): Promise<PublishedWorkflowGraph[]> => {
    const graphs: PublishedWorkflowGraph[] = [];
    for (const wf of await workflowStore.list()) {
      const version = wf.activeVersionId ? await workflowStore.getVersion(wf.activeVersionId) : null;
      if (version) graphs.push({ slug: wf.slug, graph: version.graph });
    }
    return graphs;
  };

  // One live catalog for publish, template resolution and builder proposal prefills.
  const templateKnownRefs = async (): Promise<PublishKnownRefs> => {
    const actions = (await deps.listActions?.()) ?? [];
    const requiredActionInputs = requiredActionInputsOf(actions);
    return {
      agentIds: (deps.getRegistry()?.list() ?? []).map((a) => a.agent.slug),
      actionIds: actions.map(actionCatalogId),
      requiredActionInputs,
      groupKeys: await groupStore.listGroupKeys(),
      eventIds: await knownEventIds(),
      workflowSlugs: await libraryWorkflowSlugs(),
    };
  };
  const users = new UserStore(deps.pool);

  // Conversational builder agent (US7) — drives draft co-design via a registry Agent turn. Known
  // refs are sourced live from the event catalog so the builder + validatePublishGraph can flag unknown events.
  // #478 B4: the viewer-scoped composite catalog feeds its prompt digest + proposal allowlist.
  // Known actions/agents feed the PROMPT and the missing-capability signal, deliberately NOT
  // validatePublishGraph: an `unknown_action_ref` would make the self-correction retry delete the very
  // placeholder step the administrator needs to see ("connector missing → connect it inline").
  const builderAgent = new ConductorBuilderAgent({
    getRegistry: deps.getRegistry,
    knownRefs: async () => ({ eventIds: await knownEventIds(), workflowSlugs: await libraryWorkflowSlugs() }),
    ...(deps.listActions ? { listActions: deps.listActions } : {}),
    listAgents: () => (deps.getRegistry()?.list() ?? []).map((a) => a.agent.slug),
    ...(deps.searchPeople ? { searchPeople: deps.searchPeople } : {}),
    templateCatalog,
    templateKnownRefs,
    publishedWorkflowGraphs,
    isAdminAccountId: async (id) => (await users.findById(id)) !== null,
    log,
  });

  // #2067 — what an administrator sees and stops of agent-started runs (hidden from
  // the library by design). Same executor and disposal as the reaper.
  const discussionAdmin = new ConductorDiscussionAdmin({
    workflowStore,
    runStore,
    ephemeralAttachments,
    executor,
    disposeWorkflow: (workflowId) => disposeEphemeralWorkflow(workflowId, 'stopped by an admin'),
    log,
  });

  deps.app.use(
    '/api/v1/admin/conductors',
    deps.requireAuth,
    createConductorRouter({
      transaction,
      workflowStore,
      runStore,
      awaitStore,
      discussionService,
      groupStore,
      scheduleStore,
      listWorkflowSchedules: (id) => scheduleStore.listForWorkflow(id),
      executor,
      eventRouter,
      eventCatalog: deps.eventCatalog,
      // Live agent/action catalogs for the Designer's step pickers (dropdowns).
      agentCatalog: () => (deps.getRegistry()?.list() ?? []).map((a) => ({ slug: a.agent.slug, name: a.agent.name })),
      ...(deps.listActions ? { actionCatalog: deps.listActions } : {}),
      ...(deps.searchPeople ? { searchPeople: deps.searchPeople } : {}),
      ...(deps.peopleChannelTypes ? { peopleChannelTypes: deps.peopleChannelTypes } : {}),
      builderAgent,
      // Composite workflow-template catalog (#429 bundled + #478 user/plugin) + DB store.
      templateCatalog,
      templateStore,
      templateKnownRefs,
      publishedWorkflowGraphs,
      isAdminAccountId: async (id) => (await users.findById(id)) !== null,
      hasOtherActiveAdmin: (actor, subject) => users.hasOtherActiveAdmin(actor.id, actor.email ?? subject),
      ...(deps.auditGovernanceChange ? { auditGovernanceChange: deps.auditGovernanceChange } : {}),
      incidentStore,
      webhookEndpoints,
      webhookSubscriptions,
      ...(deps.auditGroupChange ? { auditGroupChange: deps.auditGroupChange } : {}),
      ...(deps.auditWebhookChange ? { auditWebhookChange: deps.auditWebhookChange } : {}),
      webhookSecretGraceMs,
      // #1707 — the kill switch and the hardening windows the admin UI renders. Built
      // from the SAME values the inbound router and the retention sweep were given,
      // so the page can never show a posture the server is not actually enforcing.
      webhookPosture: {
        configured: true,
        inboundEnabled: webhooksEnabled,
        requireTimestamp: webhookRequireTimestamp,
        timestampToleranceSeconds: Math.round(webhookTimestampToleranceMs / 1000),
        secretGraceSeconds: Math.round(webhookSecretGraceMs / 1000),
        maxInboundDeliveriesPerMinute: webhookInboundRateLimit.limit,
        payloadRetentionDays: webhookRetentionDays.payloadRetentionDays,
        deliveryRetentionDays: webhookRetentionDays.deliveryRetentionDays,
        contextOptIn: true,
      },
      assertOutboundUrlAllowed: (url) => {
        assertOutboundUrlAllowed(url); // throws WebhookUrlNotAllowedError — route catches + 400s it
      },
      ...(deps.webhookInboundBaseUrl ? { webhookInboundBaseUrl: deps.webhookInboundBaseUrl } : {}),
    }),
  );

  // Issue #437 — deps for the unauthenticated inbound router mounted early in
  // `index.ts` (before `express.json()`, via a forward reference this wiring assigns).
  const webhookInboundDeps: ConductorWebhookInboundDeps = {
    enabled: webhooksEnabled,
    timestampToleranceMs: webhookTimestampToleranceMs,
    requireTimestamp: webhookRequireTimestamp,
    getEndpoint: async (endpointId) => {
      const ep = await webhookEndpoints.get(endpointId);
      return ep ? { eventId: ep.eventId, enabled: ep.enabled } : null;
    },
    // #1707 — current secret plus, during a rotation grace, the one it superseded.
    getSecrets: (endpointId) => webhookEndpoints.getVerificationSecrets(endpointId),
    claim: (deliveryId, endpointId) => webhookEndpoints.claim(deliveryId, endpointId, webhookInboundRateLimit),
    setOutcome: (deliveryId, endpointId, outcome) => webhookEndpoints.setOutcome(deliveryId, endpointId, outcome),
    emit: (eventId, payload, source) => eventRouter.emit(eventId, payload, source),
    log,
  };

  return {
    workflowStore, runStore, awaitStore, groupStore, scheduleStore, channelBindingStore, executor, awaitWorker,
    resumeWorker, scheduleWorker, eventRouter, builderAgent, templateStore, templateCatalog,
    webhookEndpoints, webhookSubscriptions, webhookDispatcher, webhookRetryWorker, webhookInboundDeps,
    patternCatalog, ephemeralStore, ephemeralRunService, ephemeralReaper, groupMemberRegistry,
    groupMembership, ephemeralAttachments, discussionService, discussionAdmin,
  };
}
