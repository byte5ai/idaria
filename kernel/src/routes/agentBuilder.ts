/**
 * Agent Builder canvas — REST surface (P1/P2).
 *
 * Backs the editable `/admin/builder` canvas. Mounted at `/api/v1/admin`
 * (after the admin-agents router, so the `/agents/:slug/graph|helpers|…`
 * subpaths fall through to here). Every write routes through `ConfigStore` /
 * `AgentGraphStore`, whose triggers fire the `agents_changed` notify → the
 * registry hot-reloads; we also call `registry.reload()` inline so the
 * response already reflects the applied diff.
 *
 * Node-id scheme (must match web-ui `graphMapping.nodeId`):
 *   channel:<type>:<key> · agent:<id> · helper:<id> · skill:<id> ·
 *   tool:<ref> · mcp:<id> · schedule:<id>
 */

import { randomUUID } from 'node:crypto';

import {
  mcpOAuthCallbackLocale,
  mcpOAuthCallbackPage,
  mcpOAuthTeamsHandBackPage,
  type McpOAuthCallbackMessage,
} from './mcpOAuthCallbackPage.js';
import {
  STANDARD_BLUEPRINT,
  blueprintOf,
  assertBlueprintAllows,
  assertHelperModelAllowed,
  helpersOutOfService,
  assertHelperNameFree,
  ConfigValidationError,
  HelperRefusalError,
  mcpGrantHeldBy,
  type AgentGraphStore,
  type AgentRow,
  type ConfigStore,
  type McpConfigField,
  type McpSourceRow,
  type McpServerConfig,
  type HelperOutOfService,
  type McpServerRow,
  DEFAULT_MODEL_POLICY,
  type AgentRuntimeRegistry,
  type WorkingModeLinkRow,
  type ScheduleRow,
  type SkillRow,
  type HelperRow,
  type ToolGrantRow,
} from '@idaria/orchestrator';
import { respondModeratorRefusal } from '../platform/moderatorGuard.js';
import { ModeratorContractError } from '../services/moderatorContract.js';
import { assertWorkingModeAllowed } from '../services/workingModeContract.js';

import {
  isDeprecatedMcpTransport,
  isMcpConfigEnvUnavailable,
  looksUnauthorized,
  McpManager,
  mcpNativeToolName,
  mcpNativeToolNameCollision,
  mcpToolNameFromRef,
  turnContext,
  today,
  type McpCallLogEntry,
} from '@idaria/orchestrator';
import { Router, type Request, type Response } from 'express';

import { auditActorFromRequest, type AuditActor, type AuditEntryInput } from '../auth/adminAuditLog.js';
import { endBoundRoom, giveBoundRoom, roomAccessView, type BindingRoomAccess } from './bindingRoomAccess.js';
import {
  evaluateBroadReach,
  requireBroadReachConfirmation,
  unconfirmedRefusal,
  type BroadReachCheck,
} from '../agents/broadReachGate.js';
import type { ReachSources } from '../agents/agentReachSources.js';

import {
  parseRequiresTools,
  mcpRowToConfig,
  substituteMcpConfig,
  unfilledMcpPlaceholders,
  deriveMcpConfigSchema,
} from '../agents/helperToolHydration.js';
import { sessionIdentity } from '../auth/sessionIdentity.js';
import {
  auditIdentity,
  signInBlockedMessage,
  parseSignInMode,
  retiredSignInModeFieldRefusal,
  resolveMcpUserKey,
} from '../services/mcpSignInMode.js';
import { DISCOVERY_UNAVAILABLE, McpAuthDiscoveryError } from '../services/mcpAuthDiscovery.js';
import { McpOAuthError } from '../services/mcpOAuthClient.js';
import type { McpRevocationOutcome, McpStoredAuthorization } from '../services/mcpOAuthService.js';
import {
  checkAdminOutboundUrl,
  createMcpConnectGuard,
  isMcpEndpointRefusal,
  MCP_STDIO_DISABLED_MESSAGE,
} from '../services/mcpOutboundHostGuard.js';
import { rescanAllMcpServers } from '../services/mcpRescan.js';
import type { McpStdioIsolationProbe } from '../services/mcpStdioIsolationProbe.js';
import {
  isHeaderRefusal,
  planHeaders,
  reconcileConfigSchema,
  validateHeaderInput,
  viewHeaders,
} from '../services/mcpStaticHeaders.js';
import {
  droppedStdioSecretKeys,
  isStdioSchemaRefusal,
  storedStdioEnvKeyRefusal,
  validateStdioConfigSchema,
  type StdioSchemaRefusal,
} from '../services/mcpStdioConfigSchema.js';
import {
  checkMcpName,
  isMcpInputRefusal,
  isUniqueViolation,
  requireUuidMcpId,
  validateMcpServerInput,
  type McpInputRefusal,
} from './mcpServerInput.js';
import { redactSecrets } from '../services/secretRedaction.js';
import {
  MCP_SEVERITIES_NEEDING_ACKNOWLEDGEMENT,
  refreshMcpGrantPolicy,
} from '../services/mcpGrantPolicy.js';
import {
  McpSourceClient,
  McpSourceError,
  type McpSourceConfig,
} from '../services/mcpSourceClient.js';
import { persistDiscoveredTools } from '../services/mcpDiscoveryPersist.js';
import { diffMcpToolAllowlist } from '../services/mcpToolGuard.js';
import { scanSkillForRisks } from '../services/skillGuard.js';
import { importSkillMarkdown, type SkillImportStore } from '../services/skillImport.js';
import { serializeSkillMarkdown } from '../services/skillLoader.js';
import {
  combineWithLlmSeverity,
  computeVerdict,
  CURRENT_VERIFIER_VERSION,
  getOrComputeVerdict,
  type Severity,
  type SkillVerdictRiskCodesEntry,
  type SkillVerdictRow,
  type SkillVerdictStore,
} from '../services/skillVerdict.js';
import {
  getOrComputeLlmVerdict,
  sanitizeVerdictRationale,
  type LlmVerdictStore,
  type LlmVerifier,
} from '../services/skillVerdictLlmVerifier.js';
import {
  createPublicMcpBindingsRouter,
  type BindingExistenceCheck,
  type AdminSessionCheck,
} from './publicMcpBindingsRouter.js';
import type { AgentTeamStore } from '../agentTeams/agentTeamStore.js';
import { NO_TEAM, teamViewOf, type AgentTeamView } from '../agentTeams/teamView.js';
import type { PublicMcpKeyBindingAdminStore } from '../mcp/publicMcpKeyBindingsAdmin.js';
import { withBroadReachLock } from '../agents/broadReachLock.js';
import { registerMcpCatalogRoutes } from './mcpCatalogRoutes.js';
import type { McpCuratedCatalog } from '../services/mcpCuratedCatalog.js';
import type { KernelBuiltMarker } from '@idaria/orchestrator/dist/kernelBuilt.js';
import { answerInternalError, describeInternalError, failedText, CHANGE_FAILED_TEXT } from './internalErrorAnswer.js';
import { sessionOf } from '../auth/requestIdentity.js';
import { createKeyedMutex } from '../platform/keyedMutex.js';
import { CommitOutcomeUnknownError, type RunInTransaction, type Transaction } from '../platform/transaction.js';
import { assertSignedIn, signedInSub } from '../auth/signedInUser.js';

/** #2459 2g — `confirmTokenIn` already answered 400. */
const INVALID_TOKEN: unique symbol = Symbol('invalid confirmToken');

/** Fields a working-mode request could use to bring an identity along. */
const WORKING_MODE_IDENTITY_FIELDS = [
  'displayName',
  'display_name',
  'name',
  'persona',
  'personality',
  'identity',
  'speaker',
  'avatar',
  'asAgent',
  'channelIdentity',
] as const;

export interface AgentBuilderRouterOptions {
  /** ADR 0447 rule 2 — the kernel's marker for the MCP manager these routes build (kernel wiring only). */
  readonly markKernelBuilt?: KernelBuiltMarker;
  /** ADR-0384 — the agent's team in its graph (`agent.team`); absent = none. */
  readonly agentTeams?: Pick<AgentTeamStore, 'membersOf' | 'leadsOf'>;
  /** #2082 — a schedule was created or deleted: arm or end its trigger now. */
  readonly onSchedulesChanged?: () => void;
  /** ADR-0389 item 12 — a binding gives the people of the chat the agent there. */
  readonly roomAccess?: () => BindingRoomAccess | undefined;
  /** #2082 — re-enable a schedule with a fresh deadline (ADR-0020). */
  readonly renewSchedule?: (scheduleId: string, by: string) => Promise<ScheduleRow | undefined>;
  readonly getConfigStore: () => ConfigStore | undefined;
  /** #2054 — the plugin side of an agent's reach (catalog + installed
   *  registry), for the broad-reach confirmation on MCP grants. Absent = MCP
   *  servers are the only connected systems the check sees. */
  readonly getReachPluginSources?: () => Pick<ReachSources, 'catalog' | 'installed'>;
  /** #2054 — the admin audit for confirmed broad-reach grants; absent = the
   *  change is logged only. With `tx` the row joins the step (ADR 0482) and a
   *  failed write is thrown, rolling the step back. */
  readonly recordAudit?: (entry: AuditEntryInput, tx?: Transaction) => Promise<void>;
  /** ADR 0482 — one transaction per business step: the rows of a change, its
   *  audit row and its epoch bumps commit together. Absent (no graph pool,
   *  tests) ⇒ the steps run without a transaction. */
  readonly transaction?: RunInTransaction;
  readonly getGraphStore: () => AgentGraphStore | undefined;
  readonly getRegistry: () => AgentRuntimeRegistry | undefined;
  /** The agent runtime's single configured LLM provider id (live-read from the
   *  installed `@idaria/orchestrator` config, default `anthropic`). Scopes
   *  per-Agent / helper model writes to this provider so a cross-provider
   *  pick is rejected instead of silently dropped at build (issue #296). */
  readonly getActiveProvider?: () => string | undefined;
  /** Phase 1b (issue #436) — resolves the configured LLM instruction-intent
   *  verifier, or `undefined` if no LLM provider is configured/available.
   *  Deliberately explicit-trigger only (see `/verdict/llm-scan` below), never
   *  auto-fired from a list/bulk path, to keep LLM cost a deliberate action. */
  readonly getLlmVerifier?: () => Promise<LlmVerifier | undefined>;
  /** Epic #459 W6 (issue #463): audit observer + dispatch guard for the
   *  router's own McpManager, so sandbox test-calls share the same
   *  enforcement + audit trail as runtime dispatch. */
  readonly mcpCallObserver?: (entry: McpCallLogEntry) => void;
  readonly mcpCallGuard?: (serverId: string, toolName: string) => string | null;
  /** Issue #563 — invoked after a request changed an MCP server's identity,
   *  config or token. The router already drops its OWN pooled connection; this
   *  is how the runtime `McpManager` in `index.ts` (a different instance, with
   *  a different auth provider) gets told to drop this server's too. */
  readonly onMcpServerChanged?: (serverId: string) => void;
  /** #2903 — hands the kernel the close of the router's own MCP pool, which
   *  the kernel's shutdown awaits beside the runtime pool's. */
  readonly onShutdownCloseMcp?: (closeAll: () => Promise<void>) => void;
  /** ADR-0418 — the curated MCP catalog (plugin sources' `mcp-catalog.json`). */
  readonly mcpCatalog?: () => McpCuratedCatalog | undefined;
  /** ADR-0418 — published workflows with a step `mcp:<serverId>:*`, named in
   *  the 409 of the `plugin_only` switch. */
  readonly workflowsUsingMcpServer?: (serverId: string) => Promise<readonly { slug: string; name: string }[]>;
  /** Epic #459 W7 (issue #458 UX): lists installed plugins so the administrator
   *  grant surface can show which plugins declare `permissions.mcp` and their
   *  manifest `servers_hint`. Returns the plugin id, display name, the mcp
   *  permission flag, and the servers hint. */
  readonly listMcpPluginCandidates?: () => ReadonlyArray<{
    id: string;
    name: string;
    mcp: boolean;
    serversHint: readonly string[];
  }>;
  /** Generic MCP OAuth service (epic #459 W9). Decoupled to a minimal surface
   *  so the router stays testable; the concrete impl is McpOAuthService. */
  readonly mcpOAuth?: {
    readonly redirectUri: string;
    isProtected(server: McpServerRow): Promise<boolean>;
    issuerFor(server: McpServerRow): Promise<string | null>;
    describeAuth(server: McpServerRow): Promise<{
      protected: boolean;
      issuer: string | null;
      issuerHost: string | null;
      brokered: boolean;
      /** W2-4 — which link of the client-acquisition chain applies. */
      acquisitionMode: 'stored' | 'cimd' | 'dcr' | 'manual';
      cimdSupported: boolean;
      cimdBlockedReason: string | null;
      /** `protected` rests on a failed metadata read, not on an advertisement. */
      discoveryUnavailable?: boolean;
      /** #1924 — the metadata was read and is unusable: why. */
      discoveryError?: string;
    }>;
    /** #1947 — drop the stored client of an issuer no server uses any more. */
    forgetClient(issuer: string): Promise<boolean>;
    /** ADR-0301 — how a pending flow is completed; `teams-sso` flows are handed back to Teams. */
    flowCompletion?(state: string): Promise<'session' | 'teams-sso' | undefined>;
    /** #1947 — a server's issuer; `undefined` when it cannot be told now. */
    issuerUse(server: McpServerRow): Promise<string | null | undefined>;
    beginAuthorization(server: McpServerRow, userKey: string, actor?: AuditActor): Promise<{ authorizeUrl: string }>;
    /** `iss` is the RFC 9207 authorization-response parameter (W0-1, D1),
     *  validated against the flow-bound issuer before any exchange. */
    completeAuthorization(
      state: string,
      code: string,
      iss: string | null,
      /** #1908 (ADR-0175): the user key of the session finishing the flow. */
      completingUserKeyFor: (flow: { serverId: string; userKey: string }) => Promise<string | null>,
    ): Promise<{ serverId: string; actor?: AuditActor }>;
    /** One writer of an issuer's stored client at a time, automatic registration included. */
    withClientLock<T>(issuer: string, work: () => Promise<T>): Promise<T>;
    /** The client secret into the Vault under a reference of its own, ahead of the step; `restore`
     *  removes it after a rolled-back step unless the stored row names it, `retire` removes the
     *  replaced one after the commit. */
    stageManualClientSecret(
      issuer: string,
      clientSecret: string | null,
    ): Promise<{ secretRef: string | null; restore: () => Promise<void>; retire: () => Promise<void> }>;
    /** The client row; with `tx` it joins the step. */
    setManualClient(issuer: string, clientId: string, secretRef: string | null, tx?: Transaction): Promise<void>;
    getValidAccessToken(server: McpServerRow, userKey: string): Promise<string | null>;
    /** #1923 — whether the stored authorization of (server, user) still counts. */
    tokenState(
      serverId: string,
      userKey: string,
    ): Promise<{
      connected: boolean;
      invalid: 'expired' | 'refresh_failed' | 'rejected' | null;
      /** #2308 — who stored the token on Connect. */
      storedBy?: { email: string | null; at: Date } | null;
    }>;
    /** #1923 — the MCP server refused a call that carried `rejectedToken`,
     *  this user's token at the time the call read it. */
    markTokenRejected(serverId: string, userKey: string, rejectedToken: string): Promise<void>;
    /** #1925 — revoke one user's grant at the provider (unless `revoke` is
     *  false) and remove the stored token. Returns what the provider did. */
    disconnect(
      server: McpServerRow,
      userKey: string,
      opts: { readonly revoke: boolean },
    ): Promise<McpRevocationOutcome>;
    /** A server's authorizations, read in the step that deletes it. */
    authorizationsOf(serverId: string, tx?: Transaction): Promise<readonly McpStoredAuthorization[]>;
    /** The same for every authorization a deleted server had, after
     *  the delete committed. */
    disconnectAll(
      server: McpServerRow,
      opts: { readonly revoke: boolean; readonly authorizations: readonly McpStoredAuthorization[] },
    ): Promise<readonly { userKey: string; revocation: McpRevocationOutcome }[]>;
    /** Remove the token values the Vault still holds under a server's id. */
    purgeTokens(serverId: string): Promise<void>;
  };
  readonly mcpOAuthUserKey?: string;
  /** ADR 0449 — the router that gets `GET /mcp-oauth/callback`, which serves a
   *  public path. The kernel mounts it outside the session gate. Default: the
   *  returned router. */
  readonly mcpOAuthCallbackRouter?: Router;
  /** Schema-driven MCP config with Vault-backed secrets (epic #459). */
  readonly mcpConfig?: {
    getSecret(serverId: string, key: string): Promise<string | undefined>;
    setSecret(serverId: string, key: string, value: string): Promise<void>;
    deleteSecret(serverId: string, key: string): Promise<void>;
    secretsSet(server: McpServerRow): Promise<Record<string, boolean>>;
    secretValuesFor(server: McpServerRow): Promise<readonly string[]>;
    getConfigHeaders(cfg: McpServerConfig): Promise<Record<string, string>>;
    getConfigEnv(cfg: McpServerConfig): Promise<Record<string, string>>;
  };
  /** Vault-backed MCP source bearer tokens (issue #463 item 5). The token is
   *  never persisted on the DB row — the create route stores it here, the
   *  catalog/search proxy resolves it here, delete removes it. Absent → the
   *  registry is treated as keyless. */
  readonly mcpSourceSecrets?: {
    getToken(mcpSourceId: string): Promise<string | undefined>;
    setToken(mcpSourceId: string, value: string): Promise<void>;
    deleteToken(mcpSourceId: string): Promise<void>;
  };
  /** W5-1 — the WRITE half of `public_mcp_key_bindings`, for the MCP Control
   *  Center's Bindings tab. The public MCP endpoint gets the READ store and
   *  only the read store (`wirePublicMcp.ts`); this one never reaches it.
   *  Absent (no graph pool) ⇒ the sub-routes 503. */
  readonly getPublicMcpBindingStore?: () => PublicMcpKeyBindingAdminStore | undefined;
  /** W5-1 — admin-session check for the binding routes. Absent ⇒ they refuse
   *  to serve at all, rather than relying on the `requireAuth` that happens to
   *  sit in front of this router's mount. */
  readonly adminSession?: AdminSessionCheck;
  /** #571 — resolves whether a binding's `agent_id` / `key_id` actually exist,
   *  so a typo is a 400 (agent) or a warning (key) instead of a
   *  fully-configured-looking dead row. Forwarded verbatim to the binding
   *  router; absent ⇒ existence is never checked. Built in `index.ts`, the one
   *  place with both the registry and the API-key vault in scope. */
  readonly publicMcpBindingExistence?: BindingExistenceCheck;
  /** Issue #1342 — `MCP_STDIO_ENABLED`. `false` refuses to save stdio servers
   *  (manual and catalog import) and the router's McpManager refuses existing
   *  stdio rows at connect time. Omitted → enabled (pre-#1342 behaviour). */
  readonly mcpStdioEnabled?: boolean;
  /** #2306 / ADR-0270 — `MCP_STDIO_RUN_AS` plus its probe. Discover and
   *  test-call start stdio children as that user, and refuse to start one
   *  when the switch fails. Omitted → the kernel's own user. */
  readonly mcpStdioIsolation?: {
    readonly runAsUser: string;
    readonly probe: McpStdioIsolationProbe;
  };
  /** Issue #1342 — durable trace for a saved stdio server, which runs as a
   *  child process of the kernel. Best-effort: a failed write is logged,
   *  never turned into a failed request. Never receives the command line
   *  (its args can carry tokens). Absent → only the log line is written. */
  readonly auditMcpStdioServerSaved?: (entry: {
    readonly actor: string | null;
    readonly actorUserId?: string;
    readonly serverId: string;
    readonly serverName: string;
    readonly source: 'manual' | 'marketplace';
  }, tx?: Transaction) => Promise<void>;
  /** Issue #1925 — durable trace of a removed MCP OAuth authorization: who
   *  removed whose token, why (a disconnect or the server's deletion), and
   *  whether the provider revoked the grant. Best-effort like the hook above.
   *  Never receives a token. Absent → only the log line is written. */
  readonly auditMcpOAuthDisconnect?: (entry: {
    readonly actor: string | null;
    readonly actorUserId?: string;
    readonly serverId: string;
    readonly serverName: string;
    readonly identity: string;
    readonly cause: 'disconnect' | 'server_delete';
    readonly revocation: McpRevocationOutcome;
  }) => Promise<void>;
}

interface Live {
  readonly config: ConfigStore;
  readonly graph: AgentGraphStore;
  readonly registry: AgentRuntimeRegistry | undefined;
}

/** #3366 — the skill library: the config store only where a route needs it. */
type SkillsLive = Omit<Live, 'config'> & { readonly config: ConfigStore | undefined };

interface SkillVerdictField {
  readonly severity: Severity | null;
  readonly riskCodes: readonly string[];
  readonly notYetScanned: boolean;
}

const EMPTY_SKILL_VERDICTS = new Map<string, SkillVerdictRow>();

/** Adapter from the agent runtime's model-scoped verdict methods to the
 *  `LlmVerdictStore` port `skillVerdictLlmVerifier.ts` depends on. */
function llmVerdictStoreFor(l: Pick<Live, 'graph'>): LlmVerdictStore {
  return {
    getVerdictByModel: (contentHash, verifierVersion, modelId, promptHash) =>
      l.graph.getSkillVerdictByModel(contentHash, verifierVersion, modelId, promptHash),
    upsertVerdict: (row) => l.graph.upsertSkillVerdict(row),
  };
}

/** Adapter for the deterministic (regex) verifier's cache-aside compute —
 *  cheap and synchronous-safe (no LLM/network I/O), so it's fine to `await`
 *  directly in a mutating request handler (import/patch), unlike the LLM
 *  path which stays explicit-trigger + backgrounded. */
function deterministicVerdictStoreFor(l: Pick<Live, 'graph'>): SkillVerdictStore {
  return {
    getVerdict: (contentHash, verifierVersion) => l.graph.getSkillVerdict(contentHash, verifierVersion),
    upsertVerdict: (row) => l.graph.upsertSkillVerdict(row),
    getAcknowledgement: (contentHash, verifierVersion) => l.graph.getSkillVerdictAcknowledgement(contentHash, verifierVersion),
    upsertAcknowledgement: (contentHash, verifierVersion, acknowledgedBy) =>
      l.graph.upsertSkillVerdictAcknowledgement(contentHash, verifierVersion, acknowledgedBy).then(() => undefined),
  };
}

/** Flattens the nested per-verifier risk-code entries to a plain list of
 *  codes — the wire shape the web-ui's `SkillVerdict.riskCodes: string[]`
 *  actually expects (post-review fix: the nested shape was leaking straight
 *  to the client and crashing the "why" panel render). */
function flattenRiskCodes(entries: readonly SkillVerdictRiskCodesEntry[]): string[] {
  return entries.flatMap((entry) => entry.risks.map((risk) => risk.code));
}

function skillVerdictField(
  contentHash: string | null,
  verdicts: ReadonlyMap<string, SkillVerdictRow>,
): SkillVerdictField {
  const row = contentHash ? verdicts.get(contentHash) : undefined;
  if (!row) {
    return { severity: null, riskCodes: [], notYetScanned: true };
  }
  return {
    severity: row.severity,
    riskCodes: flattenRiskCodes(row.riskCodes),
    notYetScanned: false,
  };
}

export function createAgentBuilderRouter(
  options: AgentBuilderRouterOptions,
): Router {
  const router = Router();

  // W5-1 — public MCP key bindings. Its own router because its auth gate must
  // travel with it rather than depend on this mount sitting behind
  // `requireAuth`; see `publicMcpBindingsRouter.ts`. Mounted first so the
  // prefix cannot be shadowed by a later `/:slug`-shaped route.
  router.use(
    '/public-mcp-bindings',
    createPublicMcpBindingsRouter({
      getStore: () => options.getPublicMcpBindingStore?.(),
      ...(options.recordAudit ? { audit: { record: options.recordAudit } } : {}),
      ...(options.transaction ? { transaction: options.transaction } : {}),
      ...(options.adminSession ? { adminSession: options.adminSession } : {}),
      ...(options.publicMcpBindingExistence
        ? { existence: options.publicMcpBindingExistence }
        : {}),
    }),
  );

  const mcpStdioEnabled = options.mcpStdioEnabled ?? true;
  const markBuiltMcp: KernelBuiltMarker = options.markKernelBuilt ?? ((holder) => holder);
  const mcp = markBuiltMcp(new McpManager({
    ...(options.mcpCallObserver ? { onToolCall: options.mcpCallObserver } : {}),
    // Issues #1341 / #1342 — every Discover, test-call and Re-scan all connect
    // passes the administrator outbound host rule and the stdio switch first.
    connectGuard: createMcpConnectGuard({
      stdioEnabled: mcpStdioEnabled,
      ...(options.mcpStdioIsolation
        ? { stdioIsolationProbe: options.mcpStdioIsolation.probe }
        : {}),
    }),
    ...(options.mcpStdioIsolation
      ? { stdioIsolation: { runAsUser: options.mcpStdioIsolation.runAsUser } }
      : {}),
    ...(options.mcpCallGuard ? { guard: options.mcpCallGuard } : {}),
    // Resolve Vault-backed config (stdio env + http secret headers) and OAuth
    // tokens at connect time — the SAME provider the agent runtime's manager
    // gets. Without it, discover/test-call spawn stdio servers with NO env, so
    // a server needing credentials dies with "-32000 Connection closed" even
    // though its config is saved (epic #459).
    auth: {
      getToken: async (cfg: McpServerConfig): Promise<string | null> => {
        if (!options.mcpOAuth) return null;
        const graph = options.getGraphStore();
        const server = graph
          ? (await graph.listMcpServers()).find((s) => s.id === cfg.id)
          : undefined;
        if (!server) return null;
        // Per-user token (bugfix, mirrors the runtime McpManager in index.ts):
        // tokens are STORED under the request's session-derived key at connect
        // time, so lookup must use the same key.
        //
        // W0-1 (D2): the previous `?? 'operator'` tail is gone. A `per_user`
        // server with no resolvable identity now yields no token and the call
        // fails closed, instead of quietly using the administrator's authority.
        const userKey = resolveMcpUserKey(
          server,
          turnContext.current()?.mcpUserKey,
          options.mcpOAuthUserKey,
        );
        if (userKey === null) return null;
        return options.mcpOAuth.getValidAccessToken(server, userKey);
      },
      resolveIdentity: async (cfg: McpServerConfig): Promise<string | null> => {
        const graph = options.getGraphStore();
        const server = graph
          ? (await graph.listMcpServers()).find((s) => s.id === cfg.id)
          : undefined;
        if (!server) return null;
        return auditIdentity(server, turnContext.current()?.mcpUserKey, options.mcpOAuthUserKey);
      },
      // #1906 — same rule as the runtime manager: a `per_user` OAuth server
      // with no identity to act as gets no request from a test call either.
      blockedReason: async (cfg: McpServerConfig): Promise<string | null> => {
        if (!options.mcpOAuth) return null;
        const graph = options.getGraphStore();
        const server = graph
          ? (await graph.listMcpServers()).find((s) => s.id === cfg.id)
          : undefined;
        if (!server) return null;
        const userKey = resolveMcpUserKey(
          server,
          turnContext.current()?.mcpUserKey,
          options.mcpOAuthUserKey,
        );
        if (userKey !== null) return null;
        return (await options.mcpOAuth.isProtected(server)) ? signInBlockedMessage(server.name) : null;
      },
      // Discover/test-call surface needs-auth via the route's describeAuth path,
      // so the manager itself doesn't need to synthesize a prompt here.
      onAuthFailure: async (): Promise<string | null> => null,
      // #1923 — a Discover or test-call that the server answered with 401 must
      // show up in auth-status, the same way a chat call does.
      onTokenRejected: async (cfg: McpServerConfig, token: string): Promise<void> => {
        if (!options.mcpOAuth) return;
        const graph = options.getGraphStore();
        const server = graph
          ? (await graph.listMcpServers()).find((s) => s.id === cfg.id)
          : undefined;
        if (!server) return;
        const userKey = resolveMcpUserKey(
          server,
          turnContext.current()?.mcpUserKey,
          options.mcpOAuthUserKey,
        );
        if (userKey !== null) await options.mcpOAuth.markTokenRejected(server.id, userKey, token);
      },
      ...(options.mcpConfig
        ? {
            getConfigHeaders: (cfg: McpServerConfig): Promise<Record<string, string>> =>
              options.mcpConfig!.getConfigHeaders(cfg),
            getConfigEnv: (cfg: McpServerConfig): Promise<Record<string, string>> =>
              options.mcpConfig!.getConfigEnv(cfg),
          }
        : {}),
    },
  }));
  // #2903 — the kernel's shutdown closes this pool too: stdio servers started by
  // a Discover, test-call or Re-scan are child processes that would otherwise
  // outlive the kernel.
  options.onShutdownCloseMcp?.(() => mcp.closeAll());
  /** #1315 — the one actor rule for an audit row: users.id (uid claim) and the
   *  session email, not the knowledge-graph id. The sub only stands in when the
   *  session carries no email. */
  const auditActor = (req: Request): { actor: string | null; actorUserId?: string } => {
    const { id, email } = auditActorFromRequest(req);
    return { actor: email ?? sessionIdentity(req), ...(id ? { actorUserId: id } : {}) };
  };
  /** Issue #1342 — a stdio server runs as a child process of the kernel,
   *  with its OS user, filesystem and network, so saving one leaves a trace:
   *  a log line always, an `admin_audit` row when the hook is wired. Id, name
   *  and source only — the command line can carry tokens in its args.
   *  ADR 0482 — the row joins the save's step: a failed write rolls the save
   *  back. */
  const recordStdioServerSavedInStep = async (
    req: Request,
    row: McpServerRow,
    source: 'manual' | 'marketplace',
    tx: Transaction | undefined,
  ): Promise<void> => {
    const actor = sessionIdentity(req);
    console.log(
      `[mcp] stdio server saved: id=${row.id} name=${JSON.stringify(row.name)} source=${source} actor=${actor ?? 'unknown'}`,
    );
    await options.auditMcpStdioServerSaved?.({ ...auditActor(req), serverId: row.id, serverName: row.name, source }, tx);
  };
  /** Issue #1925 — a removed OAuth authorization leaves a trace: a log line
   *  always, an `admin_audit` row when the hook is wired. One per token. */
  /** #1933 — log + admin audit of a sign-in mode change. ADR 0482: the row
   *  joins the caller's step, a failed write rolls the change back. */
  const recordSignInModeChange = async (
    req: Request,
    server: McpServerRow,
    to: 'per_user' | 'service',
    tx: Transaction | undefined,
  ): Promise<void> => {
    console.log(
      `[mcp] sign-in mode change: id=${server.id} name=${JSON.stringify(server.name)} from=${server.signInMode} to=${to} actor=${sessionIdentity(req) ?? 'unknown'}`,
    );
    await auditMcpServerInStep(req, server.id, 'mcp_server.sign_in_mode_change',
      { signInMode: server.signInMode }, { name: server.name, signInMode: to }, tx);
  };
  /** #1947 — once no remaining server resolves to `issuer`, its stored client
   *  and vault secret go too. Best-effort: a failure leaves a client row. */
  const forgetIssuerClientIfUnused = async (l: Live, issuer: string): Promise<void> => {
    if (!options.mcpOAuth) return;
    try {
      // Fail closed: a server whose issuer cannot be told right now (its
      // metadata is down, a placeholder does not resolve) may be using it.
      for (const other of await l.graph.listMcpServers()) {
        if (other.transport === 'stdio' || (await oauthEndpointRefusal(other)) !== null) continue;
        const used = await options.mcpOAuth.issuerUse(other).catch(() => undefined);
        if (used === undefined || used === issuer) return;
      }
      if (await options.mcpOAuth.forgetClient(issuer)) {
        console.log(`[mcp] oauth client removed: issuer=${JSON.stringify(issuer)} (no server uses it)`);
      }
    } catch (err) {
      console.warn(`[mcp] oauth client cleanup failed for issuer=${JSON.stringify(issuer)}: ${msg(err)}`);
    }
  };
  const recordOAuthDisconnect = async (
    req: Request,
    server: McpServerRow,
    entry: {
      readonly identity: string;
      readonly cause: 'disconnect' | 'server_delete';
      readonly revocation: McpRevocationOutcome;
    },
  ): Promise<void> => {
    console.log(
      `[mcp] oauth disconnect: id=${server.id} name=${JSON.stringify(server.name)} identity=${JSON.stringify(entry.identity)} cause=${entry.cause} revocation=${entry.revocation} actor=${sessionIdentity(req) ?? 'unknown'}`,
    );
    if (!options.auditMcpOAuthDisconnect) return;
    try {
      await options.auditMcpOAuthDisconnect({
        ...auditActor(req),
        serverId: server.id,
        serverName: server.name,
        ...entry,
      });
    } catch (err) {
      console.warn(`[mcp] oauth disconnect audit write failed for id=${server.id}: ${msg(err)}`);
    }
  };
  /** Issues #1341 / #1342 — the administrator outbound host rule for a stored
   *  server's OAuth surface (`describeAuth`, `beginAuthorization` and
   *  `issuerFor` all fetch metadata from the endpoint). Checks the endpoint as
   *  it is dialled, placeholders substituted. stdio rows never reach the OAuth
   *  discovery, so they pass. */
  const oauthEndpointRefusal = async (server: McpServerRow): Promise<string | null> => {
    if (server.transport === 'stdio' || !server.endpoint) return null;
    const refusal = await checkAdminOutboundUrl(
      substituteMcpConfig(server.endpoint, server.config),
    );
    return refusal?.code === 'blocked_host' ? refusal.message : null;
  };
  /** Issue #563 — a server's identity, config or token just changed on disk, so
   *  every live connection built from the old values is stale. Drops this
   *  router's own pooled connection and lets the runtime manager drop its one.
   *  The notification is best-effort: an invalidation failure must never turn a
   *  successful write into a failed request. */
  const invalidateMcpServer = async (serverId: string): Promise<void> => {
    await mcp.close(serverId).catch(() => {
      /* best-effort — the entry is already removed from the pool */
    });
    try {
      options.onMcpServerChanged?.(serverId);
    } catch {
      /* an observer must never break the route */
    }
  };

  // Marketplace catalog client (epic #459 W3, issue #455): server-side proxy
  // with a 5-minute cache, so registry tokens never reach the browser.
  const mcpSourceClient = new McpSourceClient();

  // Build the client's runtime config from the persisted row, resolving the
  // bearer token from the Vault (issue #463 item 5) — it is never on the row.
  async function toMcpSourceConfig(row: McpSourceRow): Promise<McpSourceConfig> {
    const token =
      row.authKind === 'bearer' && options.mcpSourceSecrets
        ? ((await options.mcpSourceSecrets.getToken(row.id)) ?? null)
        : null;
    return {
      id: row.id,
      name: row.name,
      url: row.url,
      authKind: row.authKind,
      token,
      kind: row.kind,
    };
  }

  /**
   * #1912 — validate and store a server's static headers. Returns a refusal
   * (nothing written) or `undefined` once headers, schema and Vault agree.
   * http/sse only: a stdio server takes its credentials as environment
   * variables (config fields), not headers.
   */
  async function applyServerHeaders(
    graph: AgentGraphStore,
    row: McpServerRow,
    raw: unknown,
    /** ADR 0482 — more writes of the same step (audit row, epoch bump).
     *  `current` is the server as read under the secrets lock. */
    inStep?: (headers: Record<string, string>, tx: Transaction | undefined, current: McpServerRow) => Promise<void>,
  ): Promise<{ code: string; message: string } | undefined> {
    if (row.transport === 'stdio') {
      return { code: 'headers_not_supported', message: 'a stdio server takes config fields, not headers' };
    }
    const input = validateHeaderInput(raw);
    if (isHeaderRefusal(input)) return input;
    const plan = planHeaders(input);
    const hasSecrets = plan.secretWrites.size > 0 || plan.keptSecretKeys.length > 0;
    const vault = options.mcpConfig;
    if (hasSecrets && !vault) {
      return { code: 'secrets_unavailable', message: 'no vault is configured for MCP secrets' };
    }
    return withServerSecretsLock(row.id, async () => {
      // Read again under the lock: the schema a save reconciles against, and
      // the secrets it therefore keeps or deletes, are the ones the save
      // before it committed, not the ones this request saw on arrival.
      const current = (await graph.listMcpServers()).find((s) => s.id === row.id);
      if (!current) return { code: SERVER_GONE, message: 'the MCP server no longer exists' };
      return storeServerHeaders(graph, current, plan, inStep);
    });
  }

  /** Refusal code of a save whose server was deleted while it waited. */
  const SERVER_GONE = 'mcp_server_not_found';

  /**
   * One save of a server's secrets at a time, from its first Vault read to
   * its commit or its compensation. A secret sits under (server, key) for
   * every save: without this, the compensation of a failed save would put an
   * old value back over the one a later save stored under the same key, or
   * bring back a secret a later save deleted.
   */
  const withServerSecretsLock = createKeyedMutex();

  async function storeServerHeaders(
    graph: AgentGraphStore,
    row: McpServerRow,
    plan: ReturnType<typeof planHeaders>,
    inStep:
      | ((headers: Record<string, string>, tx: Transaction | undefined, current: McpServerRow) => Promise<void>)
      | undefined,
  ): Promise<{ code: string; message: string } | undefined> {
    const vault = options.mcpConfig;
    for (const key of plan.keptSecretKeys) {
      if ((await vault?.getSecret(row.id, key)) == null) {
        return { code: 'header_secret_required', message: 'a new secret header needs a value' };
      }
    }
    // ADR 0482 — the Vault is outside the transaction. New secret values go
    // first (the step's header templates point at them), and so do the
    // deletes of secrets the new schema no longer names; a failed step puts
    // every touched key back as it was, so the Vault and the stored headers
    // never disagree after a save that answered an error.
    const { schema, removedSecretKeys } = reconcileConfigSchema(
      row.endpoint,
      plan.headers,
      row.configSchema,
    );
    const restore = await writeVaultSecrets(row.id, plan.secretWrites, removedSecretKeys);
    try {
      await step(async (tx) => {
        await lockServerOfSave(graph, row.id, tx);
        await graph.setMcpServerHeaders(row.id, plan.headers, tx);
        await graph.setMcpServerConfigSchema(row.id, schema as never, tx);
        await inStep?.(plan.headers, tx, row);
      });
    } catch (err) {
      await undoVaultOfFailedSave(graph, row.id, err, restore);
      if (err instanceof McpServerGoneError) return { code: SERVER_GONE, message: err.message };
      throw err;
    }
    return undefined;
  }

  /**
   * First statement of a save's step: the server row, locked until the
   * commit. The secrets lock holds for one kernel process; a deletion from
   * another one can commit after the save read the server, and the setters
   * would then update no row while the audit row still committed. A server
   * that is gone rolls the step back.
   */
  async function lockServerOfSave(graph: AgentGraphStore, serverId: string, tx: Transaction | undefined): Promise<void> {
    if (tx && !(await graph.lockMcpServer(serverId, tx))) throw new McpServerGoneError();
  }

  /**
   * The Vault after a save whose step threw. A rolled-back step gets every
   * touched key back. A commit whose outcome is unknown does not: the stored
   * schema may name the new secrets, and putting the old ones back would
   * leave it pointing at values the administrator replaced.
   *
   * A server that is gone gets nothing back: another process may have removed
   * its secrets already, and a restored value would outlive it. The same holds
   * for a server deleted while the keys were put back, so its row is looked up
   * after the restore. A deletion that commits later still removes the
   * restored keys itself, because its cleanup follows its commit.
   */
  async function undoVaultOfFailedSave(
    graph: AgentGraphStore,
    serverId: string,
    err: unknown,
    undo: VaultUndo,
  ): Promise<void> {
    if (err instanceof CommitOutcomeUnknownError) {
      console.warn(`[mcp] the save of server ${serverId} may have committed; its Vault changes are kept: ${msg(err)}`);
      return;
    }
    if (err instanceof McpServerGoneError) {
      await undo.forget();
      return;
    }
    await undo.restore();
    try {
      if (!(await graph.listMcpServers()).some((s) => s.id === serverId)) await undo.forget();
    } catch (readErr) {
      console.warn(`[mcp] could not check that server ${serverId} still exists after a failed save: ${msg(readErr)}`);
    }
  }

  /** The two ways to take back the Vault changes of a save. */
  interface VaultUndo {
    /** Every touched key back to the value it held, or deleted when it held none. */
    restore(): Promise<void>;
    /** Every touched key deleted, for a server that no longer exists. */
    forget(): Promise<void>;
  }

  /**
   * ADR 0482 — apply a save's Vault changes ahead of its step and return the
   * compensation: every touched key back to the value it held, or deleted
   * when it held none. `removals` are the secrets of fields the step drops.
   * They go here and not after the commit, because the stored schema is the
   * only record of which keys a server has: a delete that the Vault refused
   * after the schema lost the field could not be found again. A failed write
   * or delete compensates the keys before it and rethrows, so the save
   * answers an error with nothing changed. A failed compensation is logged.
   */
  async function writeVaultSecrets(
    serverId: string,
    writes: Iterable<readonly [string, string]>,
    removals: Iterable<string> = [],
  ): Promise<VaultUndo> {
    const vault = options.mcpConfig;
    const previous = new Map<string, string | undefined>();
    const restore = async (): Promise<void> => {
      for (const [key, value] of previous) {
        try {
          if (value === undefined) await vault?.deleteSecret(serverId, key);
          else await vault?.setSecret(serverId, key, value);
        } catch (err) {
          console.warn(`[mcp] could not restore secret ${key} of server ${serverId} after a failed save: ${msg(err)}`);
        }
      }
    };
    const forget = async (): Promise<void> => {
      for (const key of previous.keys()) {
        try {
          await vault?.deleteSecret(serverId, key);
        } catch (err) {
          console.warn(`[mcp] could not delete secret ${key} of deleted server ${serverId}: ${msg(err)}`);
        }
      }
    };
    if (!vault) return { restore, forget };
    try {
      // A key is remembered once, with the value it held before this save.
      const remember = async (key: string): Promise<void> => {
        if (!previous.has(key)) previous.set(key, (await vault.getSecret(serverId, key)) ?? undefined);
      };
      for (const [key, value] of writes) {
        await remember(key);
        await vault.setSecret(serverId, key, value);
      }
      for (const key of removals) {
        await remember(key);
        await vault.deleteSecret(serverId, key);
      }
    } catch (err) {
      await restore();
      throw err;
    }
    return { restore, forget };
  }

  /**
   * Epic #459 — the config fields a server declares, self-healed on demand, plus
   * which REQUIRED fields still have no value. A marketplace server imported
   * before env-var capture has an empty `config_schema` (and a stdio command has
   * no endpoint placeholders to derive from), so re-resolve its registry entry
   * once and persist the declared fields. `missing` lists required fields with
   * no value yet (non-secret from the row, secret from the Vault) — the caller
   * turns that into a config prompt instead of letting the process crash.
   */
  async function resolveServerConfigSchema(
    graph: AgentGraphStore,
    row: McpServerRow,
  ): Promise<{
    schema: readonly McpConfigField[];
    missing: string[];
    /** #2532 — the registry schema the self-heal refused, when it did. */
    refusal?: StdioSchemaRefusal;
  }> {
    // #1912 — for http/sse the fields ARE the endpoint/header placeholders, so
    // a stored schema is reconciled with them (new placeholders appear, gone
    // ones drop). A stdio schema declares environment variables and is kept.
    let schema: readonly McpConfigField[] =
      row.transport !== 'stdio'
        ? reconcileConfigSchema(row.endpoint, row.headers, row.configSchema).schema
        : row.configSchema.length > 0
          ? row.configSchema
          : deriveMcpConfigSchema(row.endpoint, row.headers);
    let refusal: StdioSchemaRefusal | undefined;
    // Registry fallback only for stdio: an http/sse schema IS its placeholders,
    // and re-reading env fields from the registry would churn on every read.
    if (
      schema.length === 0 &&
      row.transport === 'stdio' &&
      row.source === 'marketplace' &&
      row.mcpSourceId
    ) {
      try {
        const source = (await graph.listMcpSources()).find((r) => r.id === row.mcpSourceId);
        if (source) {
          const entry = await mcpSourceClient.resolve(await toMcpSourceConfig(source), row.name);
          if (entry.configSchema && entry.configSchema.length > 0) {
            // #2532 / ADR-0402 — source names pass the same check as an
            // administrator save; a refused schema is not stored.
            const checked = validateStdioConfigSchema(entry.configSchema, row.endpoint);
            if (isStdioSchemaRefusal(checked)) {
              refusal = checked;
            } else {
              schema = checked;
              await graph.setMcpServerConfigSchema(row.id, schema as never);
            }
          }
        }
      } catch {
        /* registry unreachable — keep the empty/derived schema */
      }
    }
    const secretsSet = options.mcpConfig
      ? await options.mcpConfig.secretsSet({ ...row, configSchema: schema })
      : {};
    const missing = schema
      .filter((f) => f.required)
      .filter((f) =>
        f.secret ? !secretsSet[f.key] : row.config[f.key] == null || row.config[f.key] === '',
      )
      .map((f) => f.key);
    return { schema, missing, ...(refusal ? { refusal } : {}) };
  }

  function live(res: Response): Live | undefined {
    const config = options.getConfigStore();
    const graph = options.getGraphStore();
    if (!config || !graph) {
      res.status(503).json({ error: 'management_layer_unavailable' });
      return undefined;
    }
    return { config, graph, registry: options.getRegistry() };
  }

  /**
   * #3366 — skills live in the graph store; the config store comes from the
   * agent runtime, which does not start without a usable LLM provider. The
   * skill library needs only the graph; a route that needs the agent
   * configuration checks `config` itself.
   */
  function liveSkills(res: Response): SkillsLive | undefined {
    const graph = options.getGraphStore();
    if (!graph) {
      res.status(503).json({ error: 'management_layer_unavailable' });
      return undefined;
    }
    return { config: options.getConfigStore(), graph, registry: options.getRegistry() };
  }

  /**
   * #2054 — spec 2042 §5.7: an MCP tool grant that gives the agent access to
   * every connected system needs `confirmBroadReach: true` and is audited
   * (`broadReachGate.ts`). Answers 409 and `undefined` when refused; else the
   * audit to record once the grant is written (`null` = nothing to audit).
   */
  async function mcpGrantBroadReachGate(
    l: Live,
    req: Request,
    res: Response,
    agent: AgentRow,
    added: readonly { mcpServerId: string; toolName: string }[],
  ): Promise<AuditEntryInput | null | undefined> {
    if (added.length === 0) return null;
    const token = confirmTokenIn(req, res);
    if (token === INVALID_TOKEN) return undefined;
    const gate = await requireBroadReachConfirmation({
      sources: reachSourcesOf(l),
      agent,
      change: 'grant',
      currentPlugins: await l.config.listAgentPlugins(agent.id),
      proposed: { addMcpToolGrants: added },
      confirmed: (req.body as { confirmBroadReach?: unknown } | undefined)?.confirmBroadReach === true,
      confirmToken: token,
      actor: auditActorFromRequest(req),
      // ADR-0366 — the instance default agent holds the base modules only.
      instanceDefault: l.registry?.instanceDefaultSlug() === agent.slug,
    });
    if (!gate.ok) {
      res.status(gate.status).json(gate.body);
      return undefined;
    }
    return gate.audit ?? null;
  }

  /**
   * #2054 — the broad-reach check of a plugin MCP grant, for every agent with
   * an enabled grant of the plugin. Answers 409 (naming the agents) and
   * `undefined` when one would become broad without `confirmBroadReach`;
   * else the audits to record once the grant is written.
   */
  async function pluginMcpGrantBroadReachGate(
    l: Live,
    req: Request,
    res: Response,
    pluginId: string,
    mcpServerId: string,
  ): Promise<AuditEntryInput[] | undefined> {
    const token = confirmTokenIn(req, res);
    if (token === INVALID_TOKEN) return undefined;
    const [agents, rows] = await Promise.all([l.config.listAgents(), l.config.listAllAgentPlugins()]);
    // The instance default is asked about like every holder (ADR-0401): it
    // does not use its stored rows now (ADR-0366), but they become live the
    // moment another agent becomes the instance default, and that move runs
    // no grant check of its own.
    const holders = agents.filter((a) => rows.some((r) => r.agentId === a.id && r.pluginId === pluginId && r.enabled));
    const confirmed = (req.body as { confirmBroadReach?: unknown } | undefined)?.confirmBroadReach === true;
    // One pass, for every agent that holds the plugin: one confirmation
    // covers them all, so the refusal names every check of every one of
    // them, the token is over all of them (ADR-0388), and the audits come
    // from the same state the checks were taken from.
    const refusedSlugs: string[] = [];
    const checks: BroadReachCheck[] = [];
    const audits: AuditEntryInput[] = [];
    for (const agent of holders) {
      const evaluation = await evaluateBroadReach({
        sources: reachSourcesOf(l),
        agent,
        change: 'grant',
        currentPlugins: rows.filter((r) => r.agentId === agent.id),
        proposed: { addPluginMcpGrants: [{ pluginId, mcpServerId }] },
        actor: auditActorFromRequest(req),
      });
      // Refused outright only with `instanceDefault`, which is not passed here.
      if (!evaluation.ok) continue;
      if (evaluation.checks.length > 0) refusedSlugs.push(agent.slug);
      checks.push(...evaluation.checks);
      if (evaluation.audit) audits.push(evaluation.audit);
    }
    const refusal = unconfirmedRefusal(checks, confirmed, token);
    if (refusal) {
      res.status(409).json({ ...refusal, slugs: refusedSlugs });
      return undefined;
    }
    return audits;
  }

  /**
   * ADR-0388 — the `confirmToken` a confirmation sends back. A token that is
   * there but no string or longer than 200 characters answers 400, like the
   * zod-validated routes (#2459 2g): it must not confirm unbound.
   */
  function confirmTokenIn(req: Request, res: Response): string | undefined | typeof INVALID_TOKEN {
    const token = (req.body as { confirmToken?: unknown } | undefined)?.confirmToken;
    if (token === undefined) return undefined;
    if (typeof token === 'string' && token.length <= 200) return token;
    res.status(400).json({ error: 'invalid_confirm_token', message: 'confirmToken must be a string of at most 200 characters' });
    return INVALID_TOKEN;
  }

  async function recordBroadReachAudit(entry: AuditEntryInput | null): Promise<void> {
    if (!entry) return;
    try {
      if (options.recordAudit) await options.recordAudit(entry);
      else console.log(`[security-audit] ${entry.action} ${entry.target}`);
    } catch (err) {
      console.error(
        `[security-audit] ${entry.action} ${entry.target} could not be recorded:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  function auditMutation(req: Request, entry: Omit<AuditEntryInput, 'actor'>): Promise<void> {
    return recordBroadReachAudit({ ...entry, actor: auditActorFromRequest(req) });
  }

  const auditMcpServer = (
    req: Request,
    serverId: string,
    action: AuditEntryInput['action'],
    before?: unknown,
    after?: unknown,
  ) => auditMutation(req, { action, target: 'mcp-server:' + serverId, before, after });

  // ── ADR 0482: one transaction per business step ────────────────────────
  // The rows of a change, its audit row and its epoch bumps commit together
  // or not at all. Without a pool (`options.transaction` absent) the step
  // runs without a transaction. Effects outside Postgres (vault, MCP pool,
  // registry reload, policy refresh, room access) run after the step.

  function step<T>(work: (tx: Transaction | undefined) => Promise<T>): Promise<T> {
    return options.transaction ? options.transaction(work) : work(undefined);
  }

  /** The audit row inside a step: a failed write throws and rolls the step back. */
  async function auditInStep(entry: AuditEntryInput | null, tx: Transaction | undefined): Promise<void> {
    if (!entry) return;
    if (options.recordAudit) await options.recordAudit(entry, tx);
    else console.log(`[security-audit] ${entry.action} ${entry.target}`);
  }

  function auditMutationInStep(
    req: Request,
    entry: Omit<AuditEntryInput, 'actor'>,
    tx: Transaction | undefined,
  ): Promise<void> {
    return auditInStep({ ...entry, actor: auditActorFromRequest(req) }, tx);
  }

  const auditMcpServerInStep = (
    req: Request,
    serverId: string,
    action: AuditEntryInput['action'],
    before: unknown,
    after: unknown,
    tx: Transaction | undefined,
  ) => auditMutationInStep(req, { action, target: 'mcp-server:' + serverId, before, after }, tx);

  /** A server's reach changed: bump both epochs so the registry rebuilds the
   *  agents that see it. In the step; the policy refresh and the reload
   *  follow the commit (`afterReachCommit`). */
  async function bumpReachEpochs(graph: AgentGraphStore, serverId: string, tx: Transaction | undefined): Promise<void> {
    await graph.bumpMcpGrantEpoch(serverId, tx);
    await graph.bumpSkillBindingEpoch(serverId, tx);
  }

  async function agentOr404(
    l: Live,
    slug: string,
    res: Response,
  ): Promise<AgentRow | undefined> {
    const agent = await l.config.getAgentBySlug(slug);
    if (!agent) {
      res.status(404).json({ error: 'agent_not_found', slug });
      return undefined;
    }
    return agent;
  }

  /** #2054 — what the grant confirmation reads, with the agent's leads that everyone may use (ADR-0384). */
  function reachSourcesOf(l: Live): ReachSources {
    return {
      ...(options.getReachPluginSources?.() ?? {}),
      graph: l.graph,
      leadsForEveryone: async (agentId: string) => {
        if (!options.agentTeams) return [];
        const slugs: string[] = [];
        for (const edge of await options.agentTeams.leadsOf(agentId)) {
          const lead = await l.config.getAgentById(edge.leadAgentId);
          if (lead?.availableToEveryone === true) slugs.push(lead.slug);
        }
        return slugs;
      },
    };
  }

  /** ADR-0384 — the agent's leads and members as slugs; grouping only. */
  async function teamOf(l: Live, agentId: string): Promise<AgentTeamView> {
    if (!options.agentTeams) return NO_TEAM;
    const [members, leads] = await Promise.all([
      options.agentTeams.membersOf(agentId),
      options.agentTeams.leadsOf(agentId),
    ]);
    const edges = [...members, ...leads];
    const slugs = new Map<string, string>();
    for (const id of new Set(edges.flatMap((edge) => [edge.leadAgentId, edge.memberAgentId]))) {
      const other = await l.config.getAgentById(id);
      if (other) slugs.set(id, other.slug);
    }
    return teamViewOf(agentId, edges, (id) => slugs.get(id));
  }

  // ── GET graph ──────────────────────────────────────────────────────────
  router.get('/agents/:slug/graph', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const agent = await agentOr404(l, str(req.params.slug), res);
      if (!agent) return;
      const [bindings, helpers, skills, grants, servers, schedules, workingModeLinks] =
        await Promise.all([
          l.config.listChannelBindingsForAgent(agent.id),
          l.graph.listAllHelpers(),
          l.graph.listSkills(),
          l.graph.listAllToolGrants(),
          l.graph.listMcpServers().then((rows) => withToolVerdicts(l, rows)),
          l.graph.listSchedulesForAgent(agent.id),
          l.graph.listWorkingModes(agent.id),
        ]);
      const graph = assembleGraph(
          agent,
          bindings,
          helpers,
          skills,
          grants,
          servers,
          schedules,
          l.registry,
          workingModeLinks,
          // #2050 — what the runtime does with each helper, with the reason.
          helpersOutOfService(
            helpers.filter((s) => s.parentAgentId === agent.id),
            {
              policy: agent.modelPolicy ?? DEFAULT_MODEL_POLICY,
              activeProvider: options.getActiveProvider?.(),
              reservedToolNames: reservedToolNamesFor(l, agent),
            },
          ),
        );
      // ADR-0384 — the lead and the members, for the org chart only.
      res.json({ ...graph, agent: { ...graph.agent, team: await teamOf(l, agent.id) } });
    } catch (err) {
      fail(res, err);
    }
  });

  // ── edges ──────────────────────────────────────────────────────────────
  router.post('/agents/:slug/graph/edges', withBroadReachLock(async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const agent = await agentOr404(l, str(req.params.slug), res);
      if (!agent) return;
      const audit = await mcpGrantBroadReachGate(
        l,
        req,
        res,
        agent,
        await mcpGrantOfEdge(l, req.body ?? {}),
      );
      if (audit === undefined) return;
      // ADR 0482 — the edge's rows and its audit rows in one step; the
      // registry reload and the room access follow the commit.
      const edge = await step(async (tx) => {
        const created = await createEdge(l, agent, req.body ?? {}, (entry) => auditMutationInStep(req, entry, tx), tx);
        await auditInStep(audit, tx);
        return created;
      });
      const diff = await reload(l);
      // ADR-0389 item 12 — a line from a room to the agent gives the room's people the agent.
      const bound = edge.kind === 'channel_bind' ? parseChannel(edge.source) : undefined;
      const roomAccess = bound
        ? await giveBoundRoom(options.roomAccess?.(), req, bound.channelType, bound.channelKey, agent)
        : undefined;
      res.json({ edge, diff, ...roomAccessView(roomAccess) });
    } catch (err) {
      fail(res, err);
    }
  }));

  router.delete(
    '/agents/:slug/graph/edges/:id',
    async (req: Request, res: Response) => {
      const l = live(res);
      if (!l) return;
      try {
        const agent = await agentOr404(l, str(req.params.slug), res);
        if (!agent) return;
        const kind = str(req.query['kind']);
        // ADR-0389 item 12 — a removed binding ends its access there, in the
        // step of the delete and for the agent the removed row named. The
        // room-access index reload follows the commit.
        let roomReload: (() => Promise<void>) | undefined;
        await step((tx) => {
          roomReload = undefined;
          return deleteEdge(l, agent, str(req.params.id), kind,
            options.recordAudit ? (entry) => auditMutationInStep(req, entry, tx) : undefined, tx,
            async (unbound) => {
              roomReload = await endBoundRoom(options.roomAccess?.(), req, unbound.channelType, unbound.channelKey, unbound.agentId, tx);
            });
        });
        await roomReload?.();
        await reload(l);
        res.status(204).end();
      } catch (err) {
        fail(res, err);
      }
    },
  );

  // ── helpers ───────────────────────────────────────────────────────────
  router.post('/agents/:slug/helpers', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const agent = await agentOr404(l, str(req.params.slug), res);
      if (!agent) return;
      assertBlueprintAllows(agent, 'helper');
      const b = req.body ?? {};
      const name = String(b.name ?? '').trim();
      // #2050 — a helper is internal to its agent: a collision-free tool name
      // and a model the agent's policy allows, refused here with a code.
      await assertHelperWriteAllowed(
        l,
        agent,
        { name, model: b.model ?? null },
        options.getActiveProvider?.(),
      );
      // ADR 0482 — the helper and its audit row in one step.
      const row = await step(async (tx) => {
        const created = await l.graph.createHelper(
          {
            parentAgentId: agent.id,
            name,
            skillId: b.skillId ?? null,
            model: b.model ?? null,
            maxTokens: b.maxTokens ?? null,
            maxIterations: b.maxIterations ?? null,
            systemPromptOverride: b.systemPromptOverride ?? null,
            status: b.status ?? 'enabled',
            position: b.position ?? null,
          },
          options.getActiveProvider?.(),
          tx,
        );
        await auditMutationInStep(req, {
          action: 'agent.helper_change',
          target: 'agent:' + agent.slug,
          after: helperAuditView(created),
        }, tx);
        return created;
      });
      await reload(l);
      res.json(helperNode(row));
    } catch (err) {
      fail(res, err);
    }
  });

  router.patch(
    '/agents/:slug/helpers/:id',
    async (req: Request, res: Response) => {
      const l = live(res);
      if (!l) return;
      try {
        const agent = await agentOr404(l, str(req.params.slug), res);
        if (!agent) return;
        const id = str(req.params.id);
        const body = (req.body ?? {}) as Record<string, unknown>;
        // #2050 — the helper must belong to the agent in the path, and a
        // rename / re-enable / model change passes the same checks as create.
        const current = (await l.graph.listAllHelpers()).find(
          (s) => s.id === id && s.parentAgentId === agent.id,
        );
        if (!current) {
          res.status(404).json({ error: 'helper_not_found', id });
          return;
        }
        const renamesOrEnables = typeof body['name'] === 'string' || body['status'] === 'enabled';
        await assertHelperWriteAllowed(
          l,
          agent,
          {
            selfId: id,
            ...(renamesOrEnables
              ? { name: typeof body['name'] === 'string' ? body['name'].trim() : current.name }
              : {}),
            ...('model' in body ? { model: (body['model'] as string | null) ?? null } : {}),
          },
          options.getActiveProvider?.(),
        );
        // ADR 0482 — the update and its audit row in one step.
        const row = await step(async (tx) => {
          const updated = await l.graph.updateHelper(
            id,
            req.body ?? {},
            options.getActiveProvider?.(),
            tx,
          );
          await auditMutationInStep(req, {
            action: 'agent.helper_change',
            target: 'agent:' + agent.slug,
            before: helperAuditView(current),
            after: {
              ...helperAuditView(updated),
              instructionsChanged: current.systemPromptOverride !== updated.systemPromptOverride,
            },
          }, tx);
          return updated;
        });
        await reload(l);
        res.json(helperNode(row));
      } catch (err) {
        fail(res, err);
      }
    },
  );

  router.delete(
    '/agents/:slug/helpers/:id',
    async (req: Request, res: Response) => {
      const l = live(res);
      if (!l) return;
      try {
        const id = str(req.params.id);
        // ADR 0482 — read, delete and audit row in one step; a failed read
        // fails the step instead of deleting without a record.
        await step(async (tx) => {
          const previous = options.recordAudit
            ? (await l.graph.listAllHelpers(tx)).find((row) => row.id === id)
            : undefined;
          await l.graph.deleteHelper(id, tx);
          if (previous) {
            await auditMutationInStep(req, {
              action: 'agent.helper_change',
              target: 'agent:' + previous.parentAgentId,
              before: helperAuditView(previous),
              after: null,
            }, tx);
          }
        });
        await reload(l);
        res.status(204).end();
      } catch (err) {
        fail(res, err);
      }
    },
  );

  // ── model routing + positions ────────────────────────────────────────────
  router.patch(
    '/agents/:slug/model-routing',
    async (req: Request, res: Response) => {
      const l = live(res);
      if (!l) return;
      try {
        const agent = await agentOr404(l, str(req.params.slug), res);
        if (!agent) return;
        const routing = (req.body ?? {}).modelRouting ?? null;
        const updated = await l.config.setModelRouting(
          agent.id,
          routing,
          options.getActiveProvider?.(),
        );
        await reload(l);
        res.json(agentNode(updated, l.registry));
      } catch (err) {
        fail(res, err);
      }
    },
  );

  // ── working modes (#2051) ──────────────────────────────────────────────
  // Attached straight to the Agent, no helper in between: the per-turn
  // classifier (`routeTurnWorkingMode`) picks at most one mode, composed
  // beneath the agent's identity — it never changes who answers. Current
  // links + names come back on `/agents/:slug/graph` (`agent.workingModeIds`
  // + `skills`) — no separate GET here to avoid a second source of truth.
  router.post(
    '/agents/:slug/working-modes',
    async (req: Request, res: Response) => {
      const l = live(res);
      if (!l) return;
      try {
        const agent = await agentOr404(l, str(req.params.slug), res);
        if (!agent) return;
        assertBlueprintAllows(agent, 'working_mode');
        const body = (req.body ?? {}) as Record<string, unknown>;
        // #2060 — a working mode changes how an agent works, never who it is.
        // A request that tries to bring its own identity along is refused
        // outright for an agent with a fixed one, whatever the skill says.
        const identityFields = WORKING_MODE_IDENTITY_FIELDS.filter((f) => body[f] !== undefined);
        if (identityFields.length > 0 && blueprintOf(agent) !== STANDARD_BLUEPRINT) {
          throw new ModeratorContractError(
            identityFields.map((f) => ({
              path: f,
              rule: 'identity_replacement',
              message: 'a working mode changes how the agent works, never who speaks',
            })),
            'working mode',
          );
        }
        const skillId = str(body['skillId']);
        if (!isUuid(skillId)) {
          res.status(400).json({ error: 'invalid_skill_id' });
          return;
        }
        const skill = await l.graph.getSkill(skillId);
        if (!skill) {
          res.status(400).json({ error: 'skill_not_found', skillId });
          return;
        }
        assertWorkingModeAllowed(agent, skill);
        // A working mode drives the TOP-LEVEL agent runtime with its full
        // tool access — a bigger blast radius than a scoped helper skill
        // grant. Re-scan at attach time (not just import time), same
        // warn-only guard as Wave 5; the UI surfaces `risks` before the
        // administrator confirms, but the attach itself is never blocked.
        const risks = scanSkillForRisks(skill.frontmatter, skill.body, skill.description);
        // ADR 0482 — the link and its audit row in one step.
        const link = await step(async (tx) => {
          const added = await l.graph.addWorkingMode(agent.id, skillId, undefined, tx);
          await auditMutationInStep(req, {
            action: 'agent.working_mode_change',
            target: 'agent:' + agent.slug,
            after: { skillId: added.skillId, attached: true },
          }, tx);
          return added;
        });
        await reload(l);
        res.json({
          agentId: link.agentId,
          skillId: link.skillId,
          position: link.position,
          risks,
        });
      } catch (err) {
        fail(res, err);
      }
    },
  );

  router.delete(
    '/agents/:slug/working-modes/:skillId',
    async (req: Request, res: Response) => {
      const l = live(res);
      if (!l) return;
      try {
        const agent = await agentOr404(l, str(req.params.slug), res);
        if (!agent) return;
        const skillId = str(req.params.skillId);
        // ADR 0482 — read, delete and audit row in one step.
        await step(async (tx) => {
          const previous = options.recordAudit
            ? (await l.graph.listWorkingModes(agent.id, tx)).find((row) => row.skillId === skillId)
            : undefined;
          await l.graph.removeWorkingMode(agent.id, skillId, tx);
          if (previous) {
            await auditMutationInStep(req, {
              action: 'agent.working_mode_change',
              target: 'agent:' + agent.slug,
              before: { skillId, attached: true },
              after: { skillId, attached: false },
            }, tx);
          }
        });
        await reload(l);
        res.status(204).end();
      } catch (err) {
        fail(res, err);
      }
    },
  );

  router.patch('/agents/:slug/positions', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const agent = await agentOr404(l, str(req.params.slug), res);
      if (!agent) return;
      const b = req.body ?? {};
      // ADR 0482 — one layout save, all positions or none.
      await step(async (tx) => {
        if (b.agent) await l.config.setCanvasPosition(agent.id, b.agent, tx);
        for (const s of b.helpers ?? []) {
          await l.graph.updateHelper(s.id, { position: s.position }, undefined, tx);
        }
        for (const c of b.channels ?? []) {
          await l.config.setChannelBindingPosition(c.channelType, c.channelKey, c.position, tx);
        }
      });
      res.status(204).end(); // positions are cosmetic — no reload needed
    } catch (err) {
      fail(res, err);
    }
  });

  // ── skills (global) ────────────────────────────────────────────────────────
  router.get('/skills', async (_req: Request, res: Response) => {
    const l = liveSkills(res);
    if (!l) return;
    try {
      const rows = await l.graph.listSkills();
      const hashes = rows
        .map((s) => s.contentHash)
        .filter((hash): hash is string => typeof hash === 'string' && hash.length > 0);
      // Read-only lookup only: GET /skills must never compute verdicts or
      // trigger any LLM/scan path for this field.
      const verdicts = await l.graph.getSkillVerdictsByContentHashes(
        hashes,
        CURRENT_VERIFIER_VERSION,
      );
      // `risks` (Wave 5 heuristic scan, cheap/regex — no LLM call) rides on
      // the bulk list so any skill-browsing surface (Registry, the Wave 8
      // working-mode picker) shows CURRENT risk state, not just a
      // point-in-time snapshot from import/attach time.
      const skills = rows.map((s) => ({
        ...skillNode(s),
        verdict: skillVerdictField(s.contentHash, verdicts),
        risks: scanSkillForRisks(s.frontmatter, s.body, s.description),
      }));
      res.json({ skills });
    } catch (err) {
      fail(res, err);
    }
  });

  router.get('/skills/:id', async (req: Request, res: Response) => {
    const l = liveSkills(res);
    if (!l) return;
    try {
      const id = str(req.params.id);
      // Guard the id shape so a malformed id is a clean 404 rather than a
      // Postgres "invalid input syntax for type uuid" 500 that leaks the raw
      // DB error.
      if (!isUuid(id)) {
        res.status(404).json({ error: 'skill_not_found', id });
        return;
      }
      const skill = await l.graph.getSkill(id);
      if (!skill) {
        res.status(404).json({ error: 'skill_not_found', id });
        return;
      }
      // Read-only lookup only: detail fetch may surface a persisted verdict but
      // must never compute one on demand (the LLM scan is explicit-trigger
      // only, via POST /verdict/llm-scan below — never fired from a GET).
      const [row, acknowledgement, llmVerifier, usedBy, usedByAgents] = await Promise.all([
        skill.contentHash === null
          ? Promise.resolve(undefined)
          : l.graph.getSkillVerdict(skill.contentHash, CURRENT_VERIFIER_VERSION),
        // Same key as `POST /verdict/acknowledgement`, so a suppression shows after a
        // reload and lapses with the verifier version or a content change.
        skill.contentHash === null
          ? Promise.resolve(undefined)
          : l.graph.getSkillVerdictAcknowledgement(skill.contentHash, CURRENT_VERIFIER_VERSION),
        options.getLlmVerifier?.() ?? Promise.resolve(undefined),
        l.graph.listHelpersBySkillId(skill.id),
        l.graph.listAgentsByWorkingModeSkillId(skill.id),
      ]);
      const llmRow =
        skill.contentHash !== null && llmVerifier
          ? await l.graph.getSkillVerdictByModel(
              skill.contentHash,
              CURRENT_VERIFIER_VERSION,
              llmVerifier.modelId,
              llmVerifier.promptHash,
            )
          : undefined;
      const deterministicField = skillVerdictField(
        skill.contentHash,
        row ? new Map<string, SkillVerdictRow>([[row.contentHash, row]]) : EMPTY_SKILL_VERDICTS,
      );
      res.json({
        ...skillNode(skill),
        verdict: {
          ...deterministicField,
          // Combined severity (deterministic ⊕ LLM, worst-wins) is what the
          // frontend's single badge renders — the LLM layer can only
          // escalate, never soften, the deterministic finding.
          severity:
            llmRow && deterministicField.severity
              ? combineWithLlmSeverity(deterministicField.severity, llmRow.severity)
              : llmRow?.severity ?? deterministicField.severity,
          // OM-26 read-path scrub: rows persisted BEFORE the verifier started
          // storing `scan_failed:<code>` still hold the raw provider JSON
          // (`request_id` and all). Redacting only in the web-ui renderer would
          // still put it in this response body.
          llm: llmRow
            ? {
                severity: llmRow.severity,
                rationale: sanitizeVerdictRationale(llmRow.severity, llmRow.rationale),
                computedAt: llmRow.computedAt,
              }
            : null,
          ...(acknowledgement ? { acknowledgedBy: acknowledgement.acknowledgedBy, acknowledgedAt: acknowledgement.acknowledgedAt } : {}),
        },
        usedByCount: usedBy.length,
        usedByAgentsCount: usedByAgents.length,
      });
    } catch (err) {
      fail(res, err);
    }
  });

  // Audit + RBAC note: this is the first persisted audit trail for a skill-side
  // mutation (`acknowledged_by`/`acknowledged_at` records who acted and when). Access stays
  // at the router-level `requireAuth` gate, matching every other skill route:
  // idaria does not have role differentiation today (`sessionJwt.ts`
  // hardcodes `role:'admin'`), so a finer-grained "who may suppress a
  // high_risk verdict" policy is a pre-existing platform gap and must not be
  // invented unilaterally here. Acknowledgements key to `(content_hash, verifier_version)`,
  // so a suppression never carries forward across a verifier upgrade.
  router.post('/skills/:id/verdict/acknowledgement', async (req: Request, res: Response) => {
    const l = liveSkills(res);
    if (!l) return;
    try {
      const id = str(req.params.id);
      if (!isUuid(id)) {
        res.status(404).json({ error: 'skill_not_found', id });
        return;
      }
      const skill = await l.graph.getSkill(id);
      if (!skill) {
        res.status(404).json({ error: 'skill_not_found', id });
        return;
      }
      // Acknowledgements are keyed by canonical `(content_hash, verifier_version)`, so a
      // skill that has never been hashed cannot carry a durable suppression.
      if (skill.contentHash === null) {
        res.status(409).json({ error: 'skill_not_hashed', id });
        return;
      }
      const actor = sessionOf(req)?.sub || sessionOf(req)?.email;
      if (!actor) {
        res.status(401).json({ error: 'unauthenticated' });
        return;
      }
      const acknowledgement = await l.graph.upsertSkillVerdictAcknowledgement(
        skill.contentHash,
        CURRENT_VERIFIER_VERSION,
        actor,
      );
      // Post-review fix: the response must be a full verdict (severity +
      // riskCodes), not just the acknowledgement fields — the client does a wholesale
      // `setVerdict(response)` and was previously left with an
      // effectively-empty verdict object, which flipped the badge back to
      // "not yet scanned" instead of showing the acknowledged finding.
      const verdictRow = await getOrComputeVerdict(
        deterministicVerdictStoreFor(l),
        skill.contentHash,
        skill.frontmatter,
        skill.body,
        skill.description,
      );
      res.json({
        severity: verdictRow.severity,
        riskCodes: flattenRiskCodes(verdictRow.riskCodes),
        computedAt: verdictRow.computedAt,
        acknowledgedBy: acknowledgement.acknowledgedBy,
        acknowledgedAt: acknowledgement.acknowledgedAt,
      });
    } catch (err) {
      fail(res, err);
    }
  });

  // Phase 1b (issue #436) — explicit trigger only. Deliberately NOT fired
  // automatically from any GET: an LLM call is a real cost, so an admin
  // (or a future "scan on import" opt-in) must ask for it. Returns
  // immediately — `getOrComputeLlmVerdict` persists a `pending` row and runs
  // the actual scan in a detached background task, never blocking this
  // response on the LLM call itself.
  router.post('/skills/:id/verdict/llm-scan', async (req: Request, res: Response) => {
    const l = liveSkills(res);
    if (!l) return;
    try {
      const id = str(req.params.id);
      if (!isUuid(id)) {
        res.status(404).json({ error: 'skill_not_found', id });
        return;
      }
      const skill = await l.graph.getSkill(id);
      if (!skill) {
        res.status(404).json({ error: 'skill_not_found', id });
        return;
      }
      if (skill.contentHash === null) {
        res.status(409).json({ error: 'skill_not_hashed', id });
        return;
      }
      const verifier = await options.getLlmVerifier?.();
      if (!verifier) {
        res.status(503).json({ error: 'llm_verifier_unavailable' });
        return;
      }
      const row = await getOrComputeLlmVerdict(
        llmVerdictStoreFor(l),
        verifier,
        skill.contentHash,
        skill.frontmatter,
        skill.body,
      );
      // Same OM-26 read-path scrub as GET /skills/:id — this endpoint also
      // serves whatever is already persisted when the verdict is cache-hit.
      res.json({
        llm: {
          severity: row.severity,
          rationale: sanitizeVerdictRationale(row.severity, row.rationale),
          computedAt: row.computedAt,
        },
      });
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/skills', async (req: Request, res: Response) => {
    const l = liveSkills(res);
    if (!l) return;
    try {
      const b = req.body ?? {};
      // Validate provenance fields at the boundary: `source` is a closed set,
      // `frontmatter` must be a plain object. Bad input falls back to defaults
      // rather than tripping a DB CHECK.
      const source = b.source === 'file' ? 'file' : b.source === 'db' ? 'db' : undefined;
      const frontmatter =
        b.frontmatter && typeof b.frontmatter === 'object' && !Array.isArray(b.frontmatter)
          ? (b.frontmatter as Record<string, unknown>)
          : undefined;
      const row = await l.graph.upsertSkill({
        slug: String(b.slug ?? '').trim(),
        name: String(b.name ?? '').trim(),
        description: b.description ?? null,
        body: b.body ?? '',
        frontmatter,
        source,
        sourcePath: typeof b.sourcePath === 'string' ? b.sourcePath : null,
      });
      res.json(skillNode(row));
    } catch (err) {
      fail(res, err);
    }
  });

  // Import a SKILL.md (paste or uploaded file content) into the registry as a
  // `source:'file'` skill. `dryRun:true` returns the computed outcome +
  // normalized preview without persisting. Only frontmatter+body are ingested;
  // bundled executable code is never run (that is the signed plugin path).
  router.post('/skills/import', async (req: Request, res: Response) => {
    const l = liveSkills(res);
    if (!l) return;
    try {
      const b = req.body ?? {};
      const raw = typeof b.raw === 'string' ? b.raw : '';
      if (!raw.trim()) {
        res.status(400).json({ error: 'empty_skill', message: 'raw SKILL.md content is required' });
        return;
      }
      const sourcePath = typeof b.sourcePath === 'string' ? b.sourcePath : undefined;
      const dryRun = b.dryRun === true;
      // Validate bundled resources at the boundary: array of {name, content}.
      const resources = Array.isArray(b.resources)
        ? b.resources
            .filter(
              (r: unknown): r is { name: string; content: string } =>
                !!r &&
                typeof r === 'object' &&
                typeof (r as { name?: unknown }).name === 'string' &&
                typeof (r as { content?: unknown }).content === 'string' &&
                isSafeResourceName((r as { name: string }).name),
            )
            .map((r: { name: string; content: string }) => ({ name: r.name, content: r.content }))
        : undefined;
      // ADR 0482 — the skill row and its bundled resources in one step:
      // `replaceSkillResources` joins it instead of opening its own transaction.
      const result = dryRun
        ? await importSkillMarkdown(l.graph, { raw, sourcePath, resources }, { dryRun })
        : await step((tx) =>
            importSkillMarkdown(skillImportStoreIn(l.graph, tx), { raw, sourcePath, resources }, { dryRun }),
          );
      if (!dryRun && result.outcome !== 'unchanged') {
        await reload(l);
      }
      // Post-review fix: the deterministic verdict was previously only ever
      // computed by the offline backfill script — a skill imported through
      // this route (the primary onboarding path) never got scanned until
      // someone manually ran that script. Cheap (regex-only), so safe to
      // await inline here, unlike the Phase 1b LLM path.
      //
      // OM-25: the verdict used to be computed and then THROWN AWAY, so an
      // import that landed as "⚠ MARKIERT — PRÜFUNG EMPFOHLEN" in the registry
      // was confirmed to the user as a plain success. It now travels on the
      // response. Deriving it client-side from `result.risks` was rejected on
      // purpose: `risks` cannot express `too_large_to_scan` or `scan_failed`,
      // and duplicating `computeVerdict`'s thresholds guarantees drift.
      const verdict = dryRun
        ? // Dry run persists nothing, so read no store — `computeVerdict` is the
          // same pure thresholding the persisted path uses, so the preview and
          // the committed verdict cannot disagree.
          computeVerdict(result.contentHash, result.risks)
        : await getOrComputeVerdict(
            deterministicVerdictStoreFor(l),
            result.contentHash,
            result.skill.frontmatter,
            result.skill.body,
            result.skill.description,
          );
      res.json({
        ...result,
        // Flatten to the plain code list the web-ui's `SkillVerdict.riskCodes`
        // expects — the nested per-verifier shape crashed the "why" panel once
        // already (see `flattenRiskCodes`).
        verdict: {
          severity: verdict.severity,
          riskCodes: flattenRiskCodes(verdict.riskCodes),
        },
      });
    } catch (err) {
      fail(res, err);
    }
  });

  router.patch('/skills/:id', async (req: Request, res: Response) => {
    const l = liveSkills(res);
    if (!l) return;
    try {
      // Validate at the boundary like POST: only forward known fields, and
      // reject a non-object `frontmatter` so it can't corrupt the jsonb column
      // (there is no DB CHECK on frontmatter shape) or break the
      // Record<string, unknown> contract that skillNode now exposes.
      const b = req.body ?? {};
      const patch: {
        name?: string;
        description?: string | null;
        body?: string;
        frontmatter?: Record<string, unknown>;
      } = {};
      if (typeof b.name === 'string') patch.name = b.name;
      if (b.description === null || typeof b.description === 'string') {
        patch.description = b.description;
      }
      if (typeof b.body === 'string') patch.body = b.body;
      if (b.frontmatter && typeof b.frontmatter === 'object' && !Array.isArray(b.frontmatter)) {
        patch.frontmatter = b.frontmatter as Record<string, unknown>;
      }
      // #2060 — a skill that is a working mode of an agent with a fixed
      // identity (a moderator) is checked again with its new text: an edit
      // must not bring in what attaching it would have been refused for.
      const current = await l.graph.getSkill(str(req.params.id));
      if (current) {
        const next = { ...current, ...patch };
        const agentIds = await l.graph.listAgentsByWorkingModeSkillId(current.id);
        const config = l.config;
        if (agentIds.length > 0 && !config) {
          // #3366 — the check needs the agent configuration.
          res.status(503).json({ error: 'management_layer_unavailable' });
          return;
        }
        for (const agentId of agentIds) {
          const agent = await config?.getAgentById(agentId);
          if (agent) assertWorkingModeAllowed(agent, next);
        }
      }
      const row = await l.graph.updateSkill(str(req.params.id), patch);
      await reload(l);
      // Post-review fix: re-scan on edit — the same "never scanned outside
      // manual backfill" gap as the import route, for the edit path. #1219:
      // the description is part of both the hash and the scan, so a
      // description-only edit lands on a new hash and is scanned, not served
      // the old verdict.
      if (row.contentHash !== null) {
        await getOrComputeVerdict(
          deterministicVerdictStoreFor(l),
          row.contentHash,
          row.frontmatter,
          row.body,
          row.description,
        );
      }
      res.json(skillNode(row));
    } catch (err) {
      fail(res, err);
    }
  });

  router.delete('/skills/:id', async (req: Request, res: Response) => {
    const l = liveSkills(res);
    if (!l) return;
    try {
      await l.graph.deleteSkill(str(req.params.id));
      await reload(l);
      res.status(204).end();
    } catch (err) {
      fail(res, err);
    }
  });

  // Fork an imported (source:'file') skill into an editable db copy (fork-on-
  // edit). Migrates helper references to the fork; preserves provenance.
  router.post('/skills/:id/fork', async (req: Request, res: Response) => {
    const l = liveSkills(res);
    if (!l) return;
    try {
      const id = str(req.params.id);
      if (!isUuid(id)) {
        res.status(404).json({ error: 'skill_not_found', id });
        return;
      }
      const row = await l.graph.forkSkill(id);
      await reload(l);
      res.json(skillNode(row));
    } catch (err) {
      fail(res, err);
    }
  });

  // Export a skill back to a portable SKILL.md (frontmatter + body).
  router.get('/skills/:id/export', async (req: Request, res: Response) => {
    const l = liveSkills(res);
    if (!l) return;
    try {
      const id = str(req.params.id);
      if (!isUuid(id)) {
        res.status(404).json({ error: 'skill_not_found', id });
        return;
      }
      const skill = await l.graph.getSkill(id);
      if (!skill) {
        res.status(404).json({ error: 'skill_not_found', id });
        return;
      }
      const frontmatter: Record<string, unknown> = {
        ...skill.frontmatter,
        name: skill.name,
        ...(skill.description !== null ? { description: skill.description } : {}),
      };
      // Sanitize the filename: slugs are server-generated kebab, but db-source
      // slugs come from POST /skills unvalidated, so never trust them in a header.
      const safeName = skill.slug.replace(/[^a-zA-Z0-9._-]/g, '_') || 'skill';
      res.setHeader('content-type', 'text/markdown; charset=utf-8');
      res.setHeader('content-disposition', `attachment; filename="${safeName}.SKILL.md"`);
      res.send(serializeSkillMarkdown(frontmatter, skill.body));
    } catch (err) {
      fail(res, err);
    }
  });

  // List a skill's bundled resources (#391 bundles).
  router.get('/skills/:id/resources', async (req: Request, res: Response) => {
    const l = liveSkills(res);
    if (!l) return;
    try {
      const id = str(req.params.id);
      if (!isUuid(id)) {
        res.status(404).json({ error: 'skill_not_found', id });
        return;
      }
      // `?names=1` returns metadata only — the registry lists names and
      // shouldn't pull potentially large resource bodies to do so.
      const namesOnly = str(req.query.names) === '1';
      const resources = (await l.graph.listSkillResources(id)).map((r) =>
        namesOnly ? { name: r.name } : { name: r.name, content: r.content },
      );
      res.json({ resources });
    } catch (err) {
      fail(res, err);
    }
  });

  // ── mcp servers ───────────────────────────────────────────────────────────
  // #1955 — a non-UUID `:id` is a 404 before any handler, not a pg 500.
  router.use('/mcp-servers', requireUuidMcpId(new Set(['rescan-all', 'from-source', 'from-catalog'])));

  // ADR-0418 — curated catalog, metadata check, creation from an entry, the
  // `plugin_only` switch and the wizard's read-only test route.
  registerMcpCatalogRoutes(router, {
    catalog: () => options.mcpCatalog?.(),
    graph: (res) => live(res)?.graph,
    agentSlugs: async () => {
      const config = options.getConfigStore();
      const agents = config ? await config.listAgents() : [];
      return new Map(agents.map((a) => [a.id, a.slug]));
    },
    ...(options.workflowsUsingMcpServer ? { workflowsUsingServer: options.workflowsUsingMcpServer } : {}),
    audit: (req, serverId, action, before, after) => auditMcpServer(req, serverId, action, before, after),
    step,
    auditInStep: auditMcpServerInStep,
    // Same recipe as a status change: the visible tool surface (epoch bumps
    // in the step + rebuild) and the call guard (policy refresh) both follow.
    bumpReachEpochs: async (serverId, tx) => {
      const graph = options.getGraphStore();
      if (graph) await bumpReachEpochs(graph, serverId, tx);
    },
    afterReachCommit: async () => {
      await refreshMcpGrantPolicy();
      const registry = options.getRegistry();
      if (registry) {
        try {
          await registry.reload();
        } catch {
          // a failed rebuild keeps the previous registry; the call guard still bites
        }
      }
    },
    callTool: (cfg, toolName, args) => mcp.callToolResult(cfg, toolName, args),
    toConfig: toMcpConfig,
    node: mcpNode,
    fail,
  });
  router.use('/mcp-sources', requireUuidMcpId(new Set()));

  router.get('/mcp-servers', async (_req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      // #2306 — the probe's verdict, so the UI can name a broken switch before
      // a Discover fails on it. Cached by the probe (success for the process,
      // failure for 30 s), so a list costs at most one `sudo … true`.
      const stdioIsolationError =
        mcpStdioEnabled && options.mcpStdioIsolation
          ? await options.mcpStdioIsolation.probe()
          : null;
      res.json({
        servers: (await withToolVerdicts(l, await l.graph.listMcpServers())).map(mcpNode),
        // #1957 — the UI greys out stdio (manual form and catalog Connect)
        // when the deployment refuses it, instead of failing after submit.
        stdioEnabled: mcpStdioEnabled,
        // #2306 — whether stdio children run as their own OS user; the UI
        // words the stdio trust hint after it.
        stdioIsolated: options.mcpStdioIsolation !== undefined,
        ...(stdioIsolationError !== null ? { stdioIsolationError } : {}),
      });
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/mcp-servers', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const valid = validateMcpServerInput(req.body);
      if (isMcpInputRefusal(valid)) {
        sendRefusal(res, valid);
        return;
      }
      // #1912 — optional static headers, checked BEFORE the row exists so a
      // bad header never leaves a half-configured server behind.
      const rawHeaders: unknown = (req.body ?? {}).headers;
      let headerPlan: ReturnType<typeof planHeaders> | undefined;
      if (rawHeaders !== undefined) {
        const checked = validateHeaderInput(rawHeaders);
        if (!isHeaderRefusal(checked)) headerPlan = planHeaders(checked);
        const headerRefusal = isHeaderRefusal(checked)
          ? checked
          : valid.transport === 'stdio'
            ? { code: 'headers_not_supported', message: 'a stdio server takes config fields, not headers' }
            : headerPlan && headerPlan.keptSecretKeys.length > 0
              ? { code: 'header_secret_required', message: 'a new secret header needs a value' }
              : headerPlan && headerPlan.secretWrites.size > 0 && !options.mcpConfig
                ? { code: 'secrets_unavailable', message: 'no vault is configured for MCP secrets' }
                : undefined;
        if (headerRefusal) {
          res.status(400).json({ error: 'invalid_mcp_headers', ...headerRefusal });
          return;
        }
      }
      const transport: unknown = valid.transport;
      const endpoint: unknown = valid.endpoint;
      if (transport === 'stdio' && !mcpStdioEnabled) {
        res.status(400).json({
          error: 'mcp_stdio_disabled',
          code: 'stdio_disabled',
          message: MCP_STDIO_DISABLED_MESSAGE,
        });
        return;
      }
      // Issue #1342 — a manual http/sse endpoint is administrator configuration, the
      // same trust class as a registry URL, so the same host rule applies.
      // Only `blocked_host` is refused: an endpoint that does not parse yet may
      // still hold `{placeholder}` templates that become a valid URL after
      // config substitution, and the connect guard checks that final URL.
      if ((transport === 'http' || transport === 'sse') && typeof endpoint === 'string') {
        const refusal = await checkAdminOutboundUrl(endpoint);
        if (refusal?.code === 'blocked_host') {
          res.status(400).json({
            error: 'mcp_endpoint_refused',
            code: 'blocked_host',
            message: refusal.message,
          });
          return;
        }
      }
      // ADR 0482 — the row, its headers, the schema they imply and the audit
      // row in one step. The id is chosen here, so the header secrets go to
      // the Vault under it ahead of the step; a failed step removes them, and
      // the same request can be sent again.
      const id = randomUUID();
      const secretsUndo = await writeVaultSecrets(id, headerPlan?.secretWrites ?? []);
      let row: McpServerRow;
      try {
        row = await step(async (tx) => {
          const created = await l.graph.createMcpServer({
            id,
            name: valid.name,
            transport: valid.transport,
            endpoint: valid.endpoint,
            status: valid.status,
            ...(headerPlan
              ? {
                  headers: headerPlan.headers,
                  configSchema: reconcileConfigSchema(valid.endpoint ?? null, headerPlan.headers, []).schema,
                }
              : {}),
          }, tx);
          if (created.transport === 'stdio') await recordStdioServerSavedInStep(req, created, 'manual', tx);
          else await auditMcpServerInStep(req, created.id, 'mcp_server.create', null, mcpServerAuditView(created), tx);
          return created;
        });
      } catch (err) {
        // A commit that may stand has stored a server that names these secrets.
        if (!(err instanceof CommitOutcomeUnknownError)) await secretsUndo.restore();
        throw err;
      }
      res.json(mcpNode(row));
    } catch (err) {
      if (isUniqueViolation(err)) {
        res.status(409).json({
          error: 'mcp_server_exists',
          code: 'name_taken',
          message: 'an MCP server with this name already exists',
        });
        return;
      }
      fail(res, err);
    }
  });

  /** Enable/disable a server (issue #460). Disabling does not delete grants;
   *  the registry reload drops the server's tools from live agent runtimes. */
  router.patch('/mcp-servers/:id', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const id = str(req.params.id);
      const status = req.body?.status as unknown;
      const privacyBypass = req.body?.privacyBypass as unknown;
      const kgIngest = req.body?.kgIngest as unknown;
      const hasStatus = status === 'enabled' || status === 'disabled';
      const hasBypass = typeof privacyBypass === 'boolean';
      const hasKg = typeof kgIngest === 'boolean';
      if (status !== undefined && !hasStatus) {
        res.status(400).json({ error: 'invalid_status' });
        return;
      }
      if (!hasStatus && !hasBypass && !hasKg) {
        res.status(400).json({ error: 'invalid_patch' });
        return;
      }
      const row = (await l.graph.listMcpServers()).find((s) => s.id === id);
      if (!row) {
        res.status(404).json({ error: 'mcp_server_not_found' });
        return;
      }
      // Enable gate (issue #455): a server with unacknowledged acknowledgement-requiring
      // verdicts cannot be enabled — the administrator reviews and acknowledges first.
      if (status === 'enabled') {
        const verdicts = await l.graph.listMcpToolVerdicts(CURRENT_VERIFIER_VERSION);
        const acknowledgements = await l.graph.listMcpToolVerdictAcknowledgements(CURRENT_VERIFIER_VERSION);
        const acknowledgementByTool = new Map(
          acknowledgements.filter((a) => a.serverId === id).map((a) => [a.toolName, a]),
        );
        const unacknowledged = verdicts
          .filter((v) => v.serverId === id && MCP_SEVERITIES_NEEDING_ACKNOWLEDGEMENT.has(v.severity))
          .filter((v) => {
            const acknowledgement = acknowledgementByTool.get(v.toolName);
            return !acknowledgement || acknowledgement.contentHash !== v.contentHash;
          })
          .map((v) => ({ toolName: v.toolName, severity: v.severity }));
        if (unacknowledged.length > 0) {
          res.status(409).json({ error: 'mcp_server_has_unacknowledged_risks', tools: unacknowledged });
          return;
        }
      }
      // ADR 0482 — the three updates, their audit rows and both epoch bumps
      // in one step; the policy refresh reads the committed rows after it.
      await step(async (tx) => {
        if (hasStatus) {
          await l.graph.setMcpServerStatus(id, status as 'enabled' | 'disabled', tx);
          if (row.status !== status) {
            await auditMcpServerInStep(req, id, 'mcp_server.update', { status: row.status }, { status }, tx);
          }
        }
        // Privacy-bypass (epic #459) is read live off the rebuilt DomainTool, so a
        // reload below is what makes the toggle take effect.
        if (hasBypass) {
          await l.graph.setMcpServerPrivacyBypass(id, privacyBypass as boolean, tx);
          if (row.privacyBypass !== privacyBypass) {
            await auditMcpServerInStep(req, id, 'mcp_server.update', { privacyBypass: row.privacyBypass }, { privacyBypass }, tx);
          }
        }
        if (hasKg) {
          await l.graph.setMcpServerKgIngest(id, kgIngest as boolean, tx);
          if (row.kgIngest !== kgIngest) {
            await auditMcpServerInStep(req, id, 'mcp_server.update', { kgIngest: row.kgIngest }, { kgIngest }, tx);
          }
        }
        // Status changes must reach both enforcement layers: the dispatch guard
        // (policy refresh) and the visible tool surface (epoch bump + rebuild).
        await bumpReachEpochs(l.graph, id, tx);
      });
      await refreshMcpGrantPolicy();
      await reload(l);
      const updated = (await l.graph.listMcpServers()).find((s) => s.id === id);
      const [decorated] = await withToolVerdicts(l, updated ? [updated] : []);
      res.json(decorated ? mcpNode(decorated) : { id, status });
    } catch (err) {
      fail(res, err);
    }
  });

  router.delete('/mcp-servers/:id', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const id = str(req.params.id);
      const oauth = options.mcpOAuth;
      // ADR 0482 — the delete and its audit row in one step. The step waits
      // for a config or header save of this server (the secrets lock) and
      // reads the server behind the lock on its row, so the secrets removed
      // below are those of the schema the last save committed. The users'
      // authorizations are read there too: the cascade removes their rows,
      // and they are ended only after the commit, so a delete that fails
      // leaves every user of the retained server connected.
      const deleted = await withServerSecretsLock(id, () =>
        step(async (tx) => {
          if (tx && !(await l.graph.lockMcpServer(id, tx))) return undefined;
          const server = (await l.graph.listMcpServers(tx)).find((s) => s.id === id);
          if (!server) return undefined;
          const authorizations = oauth ? await oauth.authorizationsOf(id, tx) : [];
          await l.graph.deleteMcpServer(id, tx);
          await auditMcpServerInStep(req, id, 'mcp_server.delete', mcpServerAuditView(server), null, tx);
          return { server, authorizations };
        }),
      );
      await invalidateMcpServer(id);
      if (!deleted) {
        // Nothing to delete. Token values an earlier delete of this server
        // could not remove are read by nothing; this repeat removes them.
        if (oauth && isUuid(id)) {
          await oauth.purgeTokens(id).catch((err: unknown) => {
            console.warn(`[mcp] could not remove the token values of deleted server ${id}: ${msg(err)}`);
          });
        }
        await reload(l);
        res.status(204).end();
        return;
      }
      const { server, authorizations } = deleted;
      if (oauth) {
        // The cascade only removed the token rows: end every user's
        // grant at the provider and clear the vault. The server is gone, so
        // a failure here cannot fail the delete; what it leaves in the vault
        // is unreachable and goes with a repeated delete.
        const reachable = (await oauthEndpointRefusal(server)) === null;
        try {
          for (const { userKey, revocation } of await oauth.disconnectAll(server, { revoke: reachable, authorizations })) {
            await recordOAuthDisconnect(req, server, { identity: userKey, cause: 'server_delete', revocation });
          }
        } catch (err) {
          console.warn(`[mcp] could not end every authorization of deleted server ${id}: ${msg(err)}`);
        }
        // After the revocation, which still needs the client.
        const issuer = reachable ? await oauth.issuerFor(server).catch(() => null) : null;
        if (issuer) await forgetIssuerClientIfUnused(l, issuer);
      }
      await reload(l);
      // #1912 — the server's config secrets (secret fields, secret headers)
      // would otherwise outlive it in the Vault. Best effort, AFTER the
      // connection is gone: a Vault hiccup must not leave a deleted server's
      // tools registered or turn a done delete into a 500.
      if (options.mcpConfig) {
        const secretKeys = new Set(
          [
            ...server.configSchema,
            ...reconcileConfigSchema(server.endpoint, server.headers ?? {}, server.configSchema)
              .schema,
          ]
            .filter((field) => field.secret)
            .map((field) => field.key),
        );
        for (const key of secretKeys) {
          await options.mcpConfig.deleteSecret(id, key).catch((err: unknown) => {
            console.warn(`[mcp] could not delete secret ${key} of deleted server ${id}: ${String(err)}`);
          });
        }
      }
      res.status(204).end();
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/mcp-servers/:id/discover', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    // Establish the per-request MCP OAuth identity (bugfix): the shared
    // McpManager's getToken reads turnContext.mcpUserKey to look up the token
    // under the SAME key it was stored under (see auth-status/authorize
    // below), instead of silently missing it. `enter` (not `run`) because this
    // scope is naturally bounded by the request's own async chain.
    //
    // W0-1: this carries the session's CANDIDATE identity. Whether it may be
    // replaced by a shared one is decided per server by `resolveMcpUserKey` in
    // the auth provider — not by a default here.
    const discoverIdentity = sessionIdentity(req);
    turnContext.enter({
      turnId: `mcp-discover-${str(req.params.id)}`,
      turnDate: today(),
      ...(discoverIdentity ? { mcpUserKey: discoverIdentity } : {}),
    });
    // Only what the connection itself reports is shown to the administrator.
    let connecting = false;
    try {
      const servers = await l.graph.listMcpServers();
      const row = servers.find((s) => s.id === str(req.params.id));
      if (!row) {
        res.status(404).json({ error: 'mcp_server_not_found' });
        return;
      }
      // Fail fast with a clear message when the endpoint still has an UNFILLED
      // template placeholder AFTER config substitution (e.g. an M365 entry left
      // as `.../tenants/{tenant_id}/...` with no configured tenant_id) —
      // otherwise the upstream 400 surfaces as a cryptic 502 (issue #459).
      // #1912 — a SECRET field with a value in the Vault is configured too: it
      // is filled into the endpoint at connect time (`getConfigEndpoint`).
      const secretsSet = options.mcpConfig ? await options.mcpConfig.secretsSet(row) : {};
      // #2531 — read from the template: a filled value may contain braces.
      const placeholders = unfilledMcpPlaceholders(row.endpoint ?? '', row.config, secretsSet);
      if (placeholders.length > 0) {
        res.status(422).json({
          error: 'mcp_endpoint_placeholder',
          serverId: row.id,
          serverName: row.name,
          placeholders,
        });
        return;
      }
      // Fail fast (the stdio analog of the placeholder guard): a server that
      // declares required config/env fields can't even start until they're set.
      // Self-heal the schema for pre-capture imports and prompt the config form
      // with a clear 422 instead of letting the process crash into an opaque
      // 502 — "nicht erst gegen einen Fehler laufen lassen" (issue #459).
      const { missing, refusal } = await resolveServerConfigSchema(l.graph, row);
      // #2532 — the registry declares a name ADR-0402 refuses: nothing was
      // stored, and the server is not started without the fields it needs.
      if (refusal) {
        res.status(422).json({ error: 'invalid_mcp_config_schema', serverId: row.id, ...refusal });
        return;
      }
      if (missing.length > 0) {
        res.status(422).json({
          error: 'mcp_config_required',
          serverId: row.id,
          serverName: row.name,
          missing,
        });
        return;
      }
      // #545 — Discovery bypasses the tool-list cache: what gets scanned and
      // persisted below must be what the server exposes NOW, not a cached view.
      connecting = true;
      const tools = await mcp.listTools(toMcpConfig(row), { fresh: true });
      connecting = false;
      // Scan gate (epic #459 W1, issue #454): every discovered tool is scanned
      // and its verdict persisted BEFORE the tool list itself is stored, so no
      // unscanned tool ever becomes visible or grantable.
      // Prune verdicts for tools this server no longer exposes (codex fold):
      // a hidden/renamed tool must not keep a stale clean verdict. #1917 — an
      // empty list after a non-empty one is not stored (`persistDiscoveredTools`).
      // ADR 0482 — the external `listTools` is done; verdicts, tool list,
      // audit row and epoch bumps commit together in one step.
      const persisted = await step(async (tx) => {
        const outcome = await persistDiscoveredTools({
          ...(tx ? { lockServer: (serverId: string) => l.graph.lockMcpServer(serverId, tx) } : {}),
          upsertMcpToolVerdict: (verdict) => l.graph.upsertMcpToolVerdict(verdict, tx),
          pruneMcpToolVerdicts: (serverId, keep) => l.graph.pruneMcpToolVerdicts(serverId, keep, tx),
          setMcpDiscoveredTools: (serverId, list) => l.graph.setMcpDiscoveredTools(serverId, list, tx),
        }, row, tools);
        if (outcome.emptyListIgnored) return outcome;
        await auditMcpServerInStep(req, row.id, 'mcp_server.discover',
          { toolCount: row.discoveredTools?.length ?? 0 }, { toolCount: tools.length }, tx);
        // Re-discovery can change verdicts (and thus the runtime blocklist) and
        // tool specs. Bump the server's grant epoch so the reload's diff
        // actually rebuilds the affected agents — verdict rows alone are
        // invisible to the graph signature (codex finding).
        await bumpReachEpochs(l.graph, row.id, tx);
        return outcome;
      });
      if (persisted.emptyListIgnored) {
        res.status(409).json({
          error: 'mcp_tool_list_empty',
          message:
            'The server listed no tools. The previous tool list was kept; run Discover again once the server is back.',
          serverId: row.id,
        });
        return;
      }
      // After the commit: the dispatch guard in McpManager enforces the new
      // policy immediately; the rebuild re-aligns the visible tool surface.
      await refreshMcpGrantPolicy();
      await reload(l);
      const updated = (await l.graph.listMcpServers()).find((s) => s.id === row.id);
      const [decorated] = await withToolVerdicts(l, [updated ?? row]);
      res.json(mcpNode(decorated ?? updated ?? row));
    } catch (err) {
      if (!connecting) {
        answerInternalError(
          res,
          { code: 'mcp_discover_failed', text: CHANGE_FAILED_TEXT, extra: { error: 'mcp_discover_failed' } },
          err,
          'agent-builder',
        );
        return;
      }
      const raw = msg(err);
      // Refused by the connect guard (#1341 / #1342): nothing was dialled. The
      // auth branch below is skipped on purpose — `describeAuth` would fetch
      // OAuth metadata from the very host that was just refused.
      if (isMcpEndpointRefusal(err)) {
        res.status(502).json({ error: 'mcp_discover_failed', code: err.code, message: err.message });
        return;
      }
      // #2530 — the stdio config env could not be resolved: nothing was started.
      if (isMcpConfigEnvUnavailable(err)) {
        res.status(502).json({ error: 'mcp_discover_failed', code: err.code, message: err.message });
        return;
      }
      // A protected server can't even list tools without a token — a failed
      // discovery is almost always "not authorized yet". Tell the client to
      // prompt Connect instead of surfacing a cryptic 502 (issue #459).
      if (options.mcpOAuth) {
        try {
          const row = (await l.graph.listMcpServers()).find((s) => s.id === str(req.params.id));
          const desc = row ? await options.mcpOAuth.describeAuth(row) : null;
          // With the metadata unreadable, `protected` alone proves nothing: only
          // the connect's own 401 tells an unauthorized server from one that is
          // down, and a server that is down stays a 502.
          if (desc?.protected && (!desc.discoveryUnavailable || looksUnauthorized(raw))) {
            res.status(409).json({
              error: 'mcp_needs_auth',
              needsAuth: true,
              serverId: str(req.params.id),
              serverName: row?.name ?? null,
              issuer: desc.issuer,
              issuerHost: desc.issuerHost,
              brokered: desc.brokered,
              message: raw,
            });
            return;
          }
        } catch {
          /* discovery of the auth metadata itself failed — fall through */
        }
      }
      // Discovery talks to an external process — report as a 502, not a 5xx crash.
      res.status(502).json({ error: 'mcp_discover_failed', message: raw });
    }
  });

  // Config schema + values (epic #459). GET returns the declared fields (derived
  // from endpoint/header placeholders when none saved yet), the non-secret
  // values, and which secret fields are set (never the secret values).
  router.get('/mcp-servers/:id/config', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const id = str(req.params.id);
      const row = (await l.graph.listMcpServers()).find((s) => s.id === id);
      if (!row) {
        res.status(404).json({ error: 'mcp_server_not_found' });
        return;
      }
      // Self-heals a pre-capture marketplace server's schema and reports
      // required-but-unset fields (shared with the discover config guard).
      const { schema } = await resolveServerConfigSchema(l.graph, row);
      const secretsSet = options.mcpConfig
        ? await options.mcpConfig.secretsSet({ ...row, configSchema: schema })
        : {};
      res.json({ schema, config: row.config, secretsSet });
    } catch (err) {
      fail(res, err);
    }
  });

  // ── #1912 static headers (ADR-0210) ──────────────────────────────────────
  // GET lists the header templates; a secret header shows only whether its
  // Vault value is set. PUT replaces the list: secret values go to the Vault,
  // the row keeps `{header_<name>}` templates, the schema is reconciled and
  // the secrets of headers that are gone are deleted.
  router.get('/mcp-servers/:id/headers', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const row = (await l.graph.listMcpServers()).find((s) => s.id === str(req.params.id));
      if (!row) {
        res.status(404).json({ error: 'mcp_server_not_found' });
        return;
      }
      const { schema } = await resolveServerConfigSchema(l.graph, row);
      const secretsSet = options.mcpConfig
        ? await options.mcpConfig.secretsSet({ ...row, configSchema: schema })
        : {};
      res.json({ headers: viewHeaders(row.headers ?? {}, secretsSet) });
    } catch (err) {
      fail(res, err);
    }
  });

  router.put('/mcp-servers/:id/headers', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const id = str(req.params.id);
      const row = (await l.graph.listMcpServers()).find((s) => s.id === id);
      if (!row) {
        res.status(404).json({ error: 'mcp_server_not_found' });
        return;
      }
      // ADR 0482 — headers, schema, audit row and epoch bump in one step.
      const refusal = await applyServerHeaders(l.graph, row, (req.body ?? {}).headers, async (headers, tx, current) => {
        // Header names only: a value can be a credential (ADR-0210).
        await auditMcpServerInStep(req, id, 'mcp_server.config_change',
          { headers: Object.keys(current.headers ?? {}) },
          { headers: Object.keys(headers) }, tx);
        await l.graph.bumpMcpGrantEpoch(id, tx);
      });
      if (refusal?.code === SERVER_GONE) {
        res.status(404).json({ error: 'mcp_server_not_found' });
        return;
      }
      if (refusal) {
        res.status(400).json({ error: 'invalid_mcp_headers', ...refusal });
        return;
      }
      await refreshMcpGrantPolicy();
      // The live connection still carries the old headers.
      await invalidateMcpServer(id);
      await reload(l);
      const updated = (await l.graph.listMcpServers()).find((s) => s.id === id) ?? row;
      const secretsSet = options.mcpConfig ? await options.mcpConfig.secretsSet(updated) : {};
      res.json({ headers: viewHeaders(updated.headers ?? {}, secretsSet) });
    } catch (err) {
      fail(res, err);
    }
  });

  // PUT saves the schema (incl. per-field secret flags), the non-secret values,
  // and any provided secret values (secrets → Vault, never the DB row).
  router.put('/mcp-servers/:id/config', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const id = str(req.params.id);
      const body = (req.body ?? {}) as {
        schema?: unknown;
        config?: unknown;
        secrets?: unknown;
      };
      // The server is read under the secrets lock, and the whole save is
      // planned from that row: which secrets a save drops depends on the
      // schema the save before it committed.
      const outcome = await withServerSecretsLock(id, async () => {
        const row = (await l.graph.listMcpServers()).find((s) => s.id === id);
        if (!row) return { missing: true as const };
        // #2414 — a stdio schema declares environment variables; check it
        // before anything is written.
        let stdioSchema: McpConfigField[] | undefined;
        if (row.transport === 'stdio' && Array.isArray(body.schema)) {
          const checked = validateStdioConfigSchema(body.schema, row.endpoint);
          if (isStdioSchemaRefusal(checked)) return { refusal: checked };
          stdioSchema = checked;
        }
        const before = {
          fields: Object.keys(row.config ?? {}).length,
          schemaFields: row.configSchema?.length ?? 0,
        };
        const after = { ...before, secretsWritten: 0 };
        // ADR 0482 — plan first, then the Vault, then one step. New secret
        // values are written and the secrets of fields that went are deleted
        // before the step; a Vault that refuses either answers an error with
        // nothing changed, and a failed step puts every touched key back.
        let schemaToWrite: McpConfigField[] | undefined;
        const droppedSecretKeys = new Set<string>();
        if (Array.isArray(body.schema)) {
          // #1912 — the posted schema keeps its labels/secret flags, but for
          // http/sse it is reconciled with the endpoint/header placeholders, so
          // a field the form still sends after its placeholder went is dropped
          // and its Vault secret deleted.
          const posted = body.schema as McpConfigField[];
          if (stdioSchema) {
            // A removed (or no longer secret) field must not leave its secret
            // behind in the Vault.
            for (const key of droppedStdioSecretKeys(row.configSchema, stdioSchema)) droppedSecretKeys.add(key);
            schemaToWrite = stdioSchema;
          } else {
            const { schema } = reconcileConfigSchema(row.endpoint, row.headers, posted);
            schemaToWrite = [...schema];
            // Against the STORED schema too: a secret field the form left out
            // must not be orphaned in the Vault.
            const kept = new Set(schema.map((f) => f.key));
            for (const f of [...row.configSchema, ...posted]) {
              if (f.secret && !kept.has(f.key)) droppedSecretKeys.add(f.key);
            }
          }
          after.schemaFields = schemaToWrite.length;
        }
        const configToWrite =
          body.config && typeof body.config === 'object' ? (body.config as Record<string, unknown>) : undefined;
        if (configToWrite) after.fields = Object.keys(configToWrite).length;
        const secretWrites: Array<readonly [string, string]> = [];
        if (body.secrets && typeof body.secrets === 'object' && options.mcpConfig) {
          // stdio: only a declared secret field takes a Vault value.
          const secretKeys =
            row.transport === 'stdio'
              ? new Set((stdioSchema ?? row.configSchema).filter((f) => f.secret).map((f) => f.key))
              : undefined;
          for (const [k, v] of Object.entries(body.secrets as Record<string, unknown>)) {
            if (secretKeys && !secretKeys.has(k)) continue;
            if (typeof v === 'string' && v.length > 0) secretWrites.push([k, v]);
          }
        }
        after.secretsWritten = secretWrites.length;
        const schemaWritten = schemaToWrite !== undefined;
        const configWritten = configToWrite !== undefined;
        const restore = await writeVaultSecrets(id, secretWrites, droppedSecretKeys);
        try {
          await step(async (tx) => {
            await lockServerOfSave(l.graph, id, tx);
            if (schemaToWrite) await l.graph.setMcpServerConfigSchema(id, schemaToWrite as never, tx);
            if (configToWrite) await l.graph.setMcpServerConfig(id, configToWrite, tx);
            if (configWritten || schemaWritten || after.secretsWritten > 0) {
              await auditMcpServerInStep(req, id, 'mcp_server.config_change', before,
                { ...after, configWritten, schemaWritten }, tx);
            }
            // Config feeds connect-time substitution — the epoch bump rebuilds.
            await l.graph.bumpMcpGrantEpoch(id, tx);
          });
        } catch (err) {
          await undoVaultOfFailedSave(l.graph, id, err, restore);
          if (err instanceof McpServerGoneError) return { missing: true as const };
          throw err;
        }
        return { row };
      });
      if ('missing' in outcome) {
        res.status(404).json({ error: 'mcp_server_not_found' });
        return;
      }
      if ('refusal' in outcome) {
        res.status(400).json({ error: 'invalid_mcp_config_schema', ...outcome.refusal });
        return;
      }
      const { row } = outcome;
      await refreshMcpGrantPolicy();
      // …and drop the live connection, which still holds the OLD env/headers.
      await invalidateMcpServer(id);
      await reload(l);
      const updated = (await l.graph.listMcpServers()).find((s) => s.id === id);
      const [decorated] = await withToolVerdicts(l, [updated ?? row]);
      res.json(mcpNode(decorated ?? updated ?? row));
    } catch (err) {
      fail(res, err);
    }
  });

  // Administrator acknowledgement for a high-risk MCP tool verdict (issue #454). Mirrors the
  // skill-side `/skills/:id/verdict/acknowledgement` audit-trail semantics: keyed by
  // (server, tool, verifier_version) and pinned to the verdict's content hash,
  // so neither a verifier upgrade nor a content change on re-discover lets a
  // stale acknowledgement carry forward.
  router.post(
    '/mcp-servers/:id/tools/:toolName/verdict/acknowledgement',
    async (req: Request, res: Response) => {
      const l = live(res);
      if (!l) return;
      try {
        const id = str(req.params.id);
        const toolName = str(req.params.toolName);
        const verdict = await l.graph.getMcpToolVerdict(id, toolName, CURRENT_VERIFIER_VERSION);
        if (!verdict) {
          res.status(404).json({ error: 'mcp_tool_verdict_not_found', serverId: id, toolName });
          return;
        }
        const actor = sessionOf(req)?.sub || sessionOf(req)?.email;
        if (!actor) {
          res.status(401).json({ error: 'unauthenticated' });
          return;
        }
        // ADR 0482 — the acknowledgement, its audit row and the epoch bumps
        // in one step.
        const acknowledgement = await step(async (tx) => {
          const previous = options.recordAudit
            ? await l.graph.getMcpToolVerdictAcknowledgement(id, toolName, CURRENT_VERIFIER_VERSION, tx)
            : undefined;
          const written = await l.graph.upsertMcpToolVerdictAcknowledgement(
            id,
            toolName,
            CURRENT_VERIFIER_VERSION,
            verdict.contentHash,
            actor,
            tx,
          );
          await auditMcpServerInStep(req, id, 'mcp_server.verdict_acknowledgement',
            { toolName, acknowledged: previous?.contentHash === verdict.contentHash },
            { toolName: written.toolName, acknowledged: true, severity: verdict.severity }, tx);
          await bumpReachEpochs(l.graph, id, tx);
          return written;
        });
        // An acknowledgement unblocks the (server, tool) pair. After the
        // commit: refresh the policy (the dispatch guard allows immediately),
        // then reload so hydration re-materializes the previously-filtered
        // tool spec without a restart.
        await refreshMcpGrantPolicy();
        await reload(l);
        res.json({
          serverId: id,
          toolName,
          severity: verdict.severity,
          riskCodes: flattenRiskCodes(verdict.riskCodes),
          acknowledged: true,
          acknowledgedBy: acknowledgement.acknowledgedBy,
          acknowledgedAt: acknowledgement.acknowledgedAt.toISOString(),
        });
      } catch (err) {
        fail(res, err);
      }
    },
  );

  // ── plugin mcp grants (epic #459 W5, issue #458) ──────────────────────────

  /** MCP-capable plugins + their current server grants (W7 UX): one payload
   *  that drives the administrator's plugin-grant surface. A plugin only appears if
   *  its manifest declares `permissions.mcp`; the servers_hint is the author's
   *  suggestion, binding stays an explicit administrator action. */
  router.get('/mcp-plugin-candidates', async (_req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const candidates = (options.listMcpPluginCandidates?.() ?? []).filter((p) => p.mcp);
      const [grants, servers] = await Promise.all([
        l.graph.listPluginMcpGrants(),
        l.graph.listMcpServers(),
      ]);
      const grantsByPlugin = new Map<string, string[]>();
      for (const g of grants) {
        const list = grantsByPlugin.get(g.pluginId) ?? [];
        list.push(g.mcpServerId);
        grantsByPlugin.set(g.pluginId, list);
      }
      res.json({
        servers: servers.map((s) => ({ id: s.id, name: s.name, status: s.status })),
        plugins: candidates.map((p) => ({
          pluginId: p.id,
          name: p.name,
          serversHint: p.serversHint,
          grantedServerIds: grantsByPlugin.get(p.id) ?? [],
        })),
      });
    } catch (err) {
      fail(res, err);
    }
  });

  router.get('/plugin-mcp-grants', async (_req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const [grants, servers] = await Promise.all([
        l.graph.listPluginMcpGrants(),
        l.graph.listMcpServers(),
      ]);
      const serverById = new Map(servers.map((s) => [s.id, s]));
      res.json({
        grants: grants.map((g) => ({
          pluginId: g.pluginId,
          serverId: g.mcpServerId,
          serverName: serverById.get(g.mcpServerId)?.name ?? null,
          grantedBy: g.grantedBy,
          grantedAt: g.grantedAt.toISOString(),
        })),
      });
    } catch (err) {
      fail(res, err);
    }
  });

  /** Server-level grant (issue #458): explicit and auditable, never ambient.
   *  Per-tool safety comes from the dispatch guard, which applies to plugin
   *  calls unchanged (unscanned or unacknowledged-risk tools are denied). */
  router.put('/plugin-mcp-grants', withBroadReachLock(async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const pluginId = String(req.body?.pluginId ?? '').trim();
      const mcpServerId = String(req.body?.mcpServerId ?? '');
      if (pluginId === '' || !isUuid(mcpServerId)) {
        res.status(400).json({ error: 'invalid_grant' });
        return;
      }
      // The plugin must exist in the live catalog AND currently declare
      // permissions.mcp (codex W7 fold): otherwise a direct request could
      // create a stale grant that silently becomes effective if a plugin with
      // that id later declares MCP. Matches the candidate route's policy.
      const candidate = (options.listMcpPluginCandidates?.() ?? []).find(
        (p) => p.id === pluginId && p.mcp,
      );
      if (!candidate) {
        res.status(404).json({ error: 'plugin_not_mcp_capable', pluginId });
        return;
      }
      const server = (await l.graph.listMcpServers()).find((s) => s.id === mcpServerId);
      if (!server) {
        res.status(404).json({ error: 'mcp_server_not_found' });
        return;
      }
      // ADR-0418 — this route writes a server-wide grant, which a server
      // reserved for plugins does not take. Its tools are granted by name
      // through the plugin's consent surface (`PUT /installed/:id/grants`,
      // `mcp_tools`), bounded by the plugin's `mcp_dependencies`.
      if (server.pluginOnly === true) {
        res.status(409).json({ error: 'mcp_server_plugin_only', code: 'use_plugin_grants', serverId: mcpServerId });
        return;
      }
      // A grant that already names tools is not widened to the whole server here.
      const existing = await l.graph.getPluginMcpGrant(pluginId, mcpServerId);
      if (existing && Array.isArray(existing.tools) && existing.tools.length > 0) {
        res.status(409).json({ error: 'plugin_grant_has_tool_list', code: 'use_plugin_grants', serverId: mcpServerId });
        return;
      }
      const actor = sessionOf(req)?.sub || sessionOf(req)?.email;
      if (!actor) {
        res.status(401).json({ error: 'unauthenticated' });
        return;
      }
      // #2054 — the server becomes reachable for every agent that holds the
      // plugin; each one that would thereby reach every connected system
      // needs the confirmation, and each is audited.
      const audits = await pluginMcpGrantBroadReachGate(l, req, res, pluginId, mcpServerId);
      if (audits === undefined) return;
      // ADR 0482 — the grant, its audit row and the broad-reach rows in one step.
      await step(async (tx) => {
        const previouslyGranted = options.recordAudit
          ? (await l.graph.listGrantedServerIdsForPlugin(pluginId, tx)).includes(mcpServerId)
          : 'unknown';
        await l.graph.upsertPluginMcpGrant(pluginId, mcpServerId, actor, null, tx);
        await auditMcpServerInStep(req, mcpServerId, 'mcp_server.plugin_grant_change',
          { pluginId, granted: previouslyGranted }, { pluginId, granted: true }, tx);
        for (const entry of audits) await auditInStep(entry, tx);
      });
      res.json({ pluginId, serverId: mcpServerId, grantedBy: actor });
    } catch (err) {
      fail(res, err);
    }
  }));

  router.delete('/plugin-mcp-grants', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const pluginId = String(req.body?.pluginId ?? '').trim();
      const mcpServerId = String(req.body?.mcpServerId ?? '');
      if (pluginId === '' || !isUuid(mcpServerId)) {
        res.status(400).json({ error: 'invalid_grant' });
        return;
      }
      // ADR 0482 — the delete and its audit row in one step.
      await step(async (tx) => {
        if (await l.graph.deletePluginMcpGrant(pluginId, mcpServerId, tx)) {
          await auditMcpServerInStep(req, mcpServerId, 'mcp_server.plugin_grant_change',
            { pluginId, granted: true }, { pluginId, granted: false }, tx);
        }
      });
      res.status(204).end();
    } catch (err) {
      fail(res, err);
    }
  });

  // ── generic MCP OAuth (epic #459 W9) ──────────────────────────────────────
  // Tokens are keyed to the authenticated administrator's identity (codex W9 fold):
  // one administrator's token is never reused for another.
  //
  // W0-1 (D2): the identity the SESSION offers, with no fallback baked in. The
  // old `|| 'operator'` tail is gone — whether an unresolved identity may
  // borrow a shared one is now the server's sign-in mode, applied by
  // `resolveMcpUserKey`, never an implicit default here.
  //
  // W4-1: `sessionIdentity` now lives in `../auth/sessionIdentity.js` (behaviour
  // unchanged) so the chat routes can produce the SAME key these routes consume.
  /** The key to act as for THIS server, or null when a `per_user` server has
   *  no resolvable identity (fail closed — never silently the administrator). */
  const oauthUserKeyFor = (req: Request, server: McpServerRow): string | null =>
    resolveMcpUserKey(server, sessionIdentity(req));

  /** Auth status for a server: is it OAuth-protected, is the user connected,
   *  and (if protected) does its issuer still need a one-time manual client. */
  router.get('/mcp-servers/:id/auth-status', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const server = (await l.graph.listMcpServers()).find((s) => s.id === str(req.params.id));
      if (!server) {
        res.status(404).json({ error: 'mcp_server_not_found' });
        return;
      }
      if (!options.mcpOAuth) {
        res.json({
          protected: false,
          connected: false,
          issuer: null,
          needsClient: false,
          brokered: false,
          acquisitionMode: 'manual',
          cimdSupported: false,
          cimdBlockedReason: null,
          signInMode: server.signInMode,
          identityResolved: sessionIdentity(req) !== null,
        });
        return;
      }
      // `describeAuth` fetches OAuth metadata from the endpoint (#1341 / #1342).
      const refused = await oauthEndpointRefusal(server);
      if (refused) {
        res.status(502).json({ error: 'mcp_endpoint_refused', code: 'blocked_host', message: refused });
        return;
      }
      const desc = await options.mcpOAuth.describeAuth(server);
      if (!desc.protected) {
        res.json({
          protected: false,
          connected: false,
          issuer: null,
          needsClient: false,
          brokered: false,
          acquisitionMode: 'manual',
          cimdSupported: false,
          cimdBlockedReason: null,
          signInMode: server.signInMode,
          identityResolved: sessionIdentity(req) !== null,
        });
        return;
      }
      // W0-1: null under `per_user` with no session identity — report it as
      // not-connected rather than probing the shared administrator token.
      const userKey = oauthUserKeyFor(req, server);
      // #1923 — a stored row is not an authorization: the token may have
      // expired without a refresh token, or been refused since.
      const token =
        userKey === null
          ? { connected: false, invalid: null, storedBy: null }
          : await options.mcpOAuth.tokenState(server.id, userKey);
      const client = desc.issuer ? await l.graph.getMcpOAuthClient(desc.issuer) : undefined;
      res.json({
        protected: true,
        connected: token.connected,
        // Why a stored token no longer counts, null when it is fine or absent.
        tokenInvalid: token.invalid,
        issuer: desc.issuer,
        issuerHost: desc.issuerHost,
        // W0-1 (D2): whose authority calls to this server act under, and
        // whether this session actually has an identity to act as.
        signInMode: server.signInMode,
        identityResolved: userKey !== null,
        // A brokered server needs no manual client even without one stored —
        // either a Client ID Metadata Document (W2-4) or DCR acquires one at
        // connect. Only a server with neither does.
        brokered: desc.brokered,
        // W2-4 — which acquisition mode this issuer is on, so the UI can badge
        // CIMD, explain a CIMD-capable-but-unreachable install, and make clear
        // the manual client remains the Entra ID / Okta path.
        acquisitionMode: desc.acquisitionMode,
        cimdSupported: desc.cimdSupported,
        cimdBlockedReason: desc.cimdBlockedReason,
        needsClient: !desc.brokered && desc.issuer !== null && client === undefined,
        // Issuer and acquisition mode above are placeholders while this is set.
        discoveryUnavailable: desc.discoveryUnavailable === true,
        // #1924 — the metadata is unusable, and why.
        ...(desc.discoveryError ? { discoveryError: desc.discoveryError } : {}),
        // #1933 — under `service` every caller shares one authorization; the
        // UI must not call it "yours".
        sharedAuthorization: server.signInMode === 'service',
        // #2308 — under `service`, whose authorization every caller shares.
        ...(server.signInMode === 'service' && token.storedBy
          ? {
              sharedAuthorizationStoredBy: {
                email: token.storedBy.email,
                at: token.storedBy.at.toISOString(),
              },
            }
          : {}),
        redirectUri: options.mcpOAuth.redirectUri,
      });
    } catch (err) {
      fail(res, err);
    }
  });

  /** Start the OAuth flow — returns the authorize URL to open. */
  router.post('/mcp-servers/:id/authorize', async (req: Request, res: Response) => {
    assertSignedIn(req);
    const l = live(res);
    if (!l) return;
    try {
      if (!options.mcpOAuth) {
        res.status(501).json({ error: 'mcp_oauth_unavailable' });
        return;
      }
      const server = (await l.graph.listMcpServers()).find((s) => s.id === str(req.params.id));
      if (!server) {
        res.status(404).json({ error: 'mcp_server_not_found' });
        return;
      }
      // W0-1 (D2): authorizing under a borrowed identity is exactly the
      // confused deputy — a `per_user` server with no session identity has
      // nobody to store the token for, so refuse before starting the flow.
      const userKey = oauthUserKeyFor(req, server);
      if (userKey === null) {
        res.status(403).json({ error: 'sign_in_mode_identity_unresolved' });
        return;
      }
      // `beginAuthorization` (and `issuerFor` below) fetch OAuth metadata from
      // the endpoint (#1341 / #1342).
      const refused = await oauthEndpointRefusal(server);
      if (refused) {
        res.status(502).json({ error: 'mcp_endpoint_refused', code: 'blocked_host', message: refused });
        return;
      }
      try {
        const { authorizeUrl } = await options.mcpOAuth.beginAuthorization(server, userKey, auditActorFromRequest(req));
        res.json({ authorizeUrl });
      } catch (err) {
        // Issuer without DCR needs a one-time manual client first.
        if (err instanceof Error && err.name === 'McpOAuthNeedsClientError') {
          const issuer = await options.mcpOAuth.issuerFor(server);
          res.status(409).json({ error: 'needs_oauth_client', issuer });
          return;
        }
        if (err instanceof McpAuthDiscoveryError && err.code === DISCOVERY_UNAVAILABLE) {
          res.status(503).json({ error: 'mcp_auth_discovery_unavailable', message: err.message });
          return;
        }
        // #1924 — a provider configuration that cannot be used is the
        // server's problem, not an internal error.
        if (err instanceof McpAuthDiscoveryError) {
          res.status(422).json({ error: 'mcp_oauth_discovery_failed', code: err.code, message: err.message });
          return;
        }
        // the provider's registration endpoint gave no answer
        if (err instanceof McpOAuthError) {
          res.status(502).json({ code: 'mcp_oauth_registration_failed', error: 'mcp_oauth_registration_failed', message: redactSecrets(err.message) });
          return;
        }
        throw err;
      }
    } catch (err) {
      fail(res, err);
    }
  });

  /** Register a one-time OAuth client for an issuer that lacks DCR. */
  router.put('/mcp-oauth-clients', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      if (!options.mcpOAuth) {
        res.status(501).json({ error: 'mcp_oauth_unavailable' });
        return;
      }
      const issuer = String(req.body?.issuer ?? '').trim();
      const clientId = String(req.body?.clientId ?? '').trim();
      const clientSecret =
        typeof req.body?.clientSecret === 'string' && req.body.clientSecret !== ''
          ? req.body.clientSecret
          : null;
      if (!/^https?:\/\//.test(issuer) || clientId === '') {
        res.status(400).json({ error: 'invalid_oauth_client' });
        return;
      }
      const issuerHost = URL.canParse(issuer) ? new URL(issuer).hostname : null;
      const oauth = options.mcpOAuth;
      // One writer per issuer at a time, shared with the automatic
      // registration on Connect: a save retires the secret the row named
      // before it, and must not retire the one a later save or a
      // registration stored.
      await oauth.withClientLock(issuer, async () => {
        // ADR 0482 — the client row and its audit row in one step. The secret
        // goes to the Vault ahead of it under a reference of its own, so the
        // committed row and its secret stay a pair while the step is open; a
        // rolled-back step removes the staged secret, a committed one the
        // secret the row named before.
        const staged = await oauth.stageManualClientSecret(issuer, clientSecret);
        try {
          await step(async (tx) => {
            const previous = options.recordAudit ? await l.graph.getMcpOAuthClient(issuer, tx) : undefined;
            await oauth.setManualClient(issuer, clientId, staged.secretRef, tx);
            await auditMutationInStep(req, {
              action: 'mcp_server.oauth_client_change',
              target: 'mcp-oauth-client',
              before: previous ? { issuerHost, hasSecret: Boolean(previous.clientSecretRef) } : null,
              after: {
                issuerHost,
                hasSecret: Boolean(clientSecret),
                clientChanged: previous?.clientId !== clientId,
              },
            }, tx);
          });
        } catch (err) {
          // Only a rollback makes the staged secret garbage. After a commit
          // whose outcome is unknown the stored row may name it.
          if (err instanceof CommitOutcomeUnknownError) {
            console.warn(`[mcp] the save of an OAuth client may have committed; its staged secret is kept: ${msg(err)}`);
          } else {
            await staged.restore().catch((restoreErr: unknown) => {
              console.warn(`[mcp] the staged client secret is kept after a failed save, it could not be removed: ${msg(restoreErr)}`);
            });
          }
          throw err;
        }
        await staged.retire().catch((retireErr: unknown) => {
          console.warn(`[mcp] could not remove the replaced client secret, no client names it any more: ${msg(retireErr)}`);
        });
      });
      res.json({ issuer, clientId });
    } catch (err) {
      fail(res, err);
    }
  });

  /** Disconnect: revoke this user's grant at the provider where it offers that,
   *  and drop the stored token. Answers with what the provider did, so the UI
   *  can say when access is still live there (#1925). */
  router.delete('/mcp-servers/:id/token', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const server = (await l.graph.listMcpServers()).find((s) => s.id === str(req.params.id));
      if (!server) {
        res.status(404).json({ error: 'mcp_server_not_found' });
        return;
      }
      // W0-1: only ever delete the token this caller actually owns. With the
      // old shared fallback an identity-less session could disconnect the
      // administrator's token.
      const userKey = oauthUserKeyFor(req, server);
      if (userKey === null) {
        res.status(403).json({ error: 'sign_in_mode_identity_unresolved' });
        return;
      }
      let revocation: McpRevocationOutcome = 'not_connected';
      if (options.mcpOAuth) {
        // Revocation fetches OAuth metadata from the endpoint (#1341 / #1342).
        // A refused host is not contacted; the token is removed all the same.
        const revoke = (await oauthEndpointRefusal(server)) === null;
        revocation = await options.mcpOAuth.disconnect(server, userKey, { revoke });
        if (revocation !== 'not_connected') {
          await recordOAuthDisconnect(req, server, {
            identity: userKey,
            cause: 'disconnect',
            revocation,
          });
        }
      } else {
        await l.graph.deleteMcpOAuthToken(server.id, userKey);
      }
      // The removed token is still attached to a pooled connection; without
      // this, "Disconnect" leaves an authorized session serving calls.
      await invalidateMcpServer(server.id);
      res.json({ revocation });
    } catch (err) {
      fail(res, err);
    }
  });

  /** Set a server's sign-in mode (W0-1, D2). `per_user` requires each
   *  caller to have its own identity; `service` is the explicit opt-in to one
   *  shared identity. Migration 0031 grandfathers already-connected servers
   *  into `service`, so this is how an administrator moves one to `per_user`. */
  router.put('/mcp-servers/:id/sign-in-mode', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const id = str(req.params.id);
      // #1933 — a malformed id names no server (ADR-0038).
      if (!isUuid(id)) {
        res.status(404).json({ error: 'mcp_server_not_found' });
        return;
      }
      const retiredField = retiredSignInModeFieldRefusal(req.body);
      if (retiredField) {
        res.status(400).json(retiredField);
        return;
      }
      const signInMode = parseSignInMode(req.body?.signInMode);
      if (signInMode === null) {
        res.status(400).json({ error: 'invalid_sign_in_mode' });
        return;
      }
      const before = (await l.graph.listMcpServers()).find((s) => s.id === id);
      if (!before) {
        res.status(404).json({ error: 'mcp_server_not_found' });
        return;
      }
      // #1933 — `service` makes every chat, routine and workflow that calls
      // this server act under one shared authorization. The caller confirms
      // it knowingly (the UI asks first).
      if (signInMode === 'service' && before.signInMode !== 'service' && req.body?.confirm !== true) {
        res.status(409).json({
          error: 'sign_in_mode_confirmation_required',
          affects: ['chats', 'routines', 'workflows'],
        });
        return;
      }
      const from = before.signInMode;
      // ADR 0482 — the mode and its audit row in one step.
      const updated = await step(async (tx) => {
        const changed = await l.graph.setMcpServerSignInMode(id, signInMode, tx);
        if (changed && from !== changed.signInMode) {
          await recordSignInModeChange(req, { ...before, signInMode: from }, changed.signInMode, tx);
        }
        return changed;
      });
      if (!updated) {
        res.status(404).json({ error: 'mcp_server_not_found' });
        return;
      }
      res.json({ id: updated.id, signInMode: updated.signInMode });
    } catch (err) {
      fail(res, err);
    }
  });

  /** OAuth callback: exchange the code, store the token, show a done page.
   *  Hit by the starter's own browser redirect. `state` only finds the flow;
   *  the completing SESSION must map to the user who started it (#1908,
   *  ADR-0175). The path is public (no 401 before the handler), so the session
   *  is attached best-effort by `attachOptionalSession` in index.ts.
   *  Successful token writes are audited with the initiator from the flow. */
  (options.mcpOAuthCallbackRouter ?? router).get('/mcp-oauth/callback', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    // #1959 — localized; the detail (provider error text) is escaped (codex
    // W9 fold: reflected XSS on an auth-gated admin origin otherwise).
    const locale = mcpOAuthCallbackLocale(req);
    const donePage = (ok: boolean, message: McpOAuthCallbackMessage, detail?: string): string =>
      mcpOAuthCallbackPage(locale, ok, message, detail);
    try {
      if (!options.mcpOAuth) {
        res.status(501).send(donePage(false, 'notConfigured'));
        return;
      }
      const code = typeof req.query['code'] === 'string' ? req.query['code'] : '';
      const state = typeof req.query['state'] === 'string' ? req.query['state'] : '';
      const providerError = typeof req.query['error'] === 'string' ? req.query['error'] : '';
      // RFC 9207 issuer identifier (W0-1, D1). `state` proves the response
      // belongs to a flow we started; it does NOT prove which authorization
      // server minted the code. A repeated `iss` (Express gives an array) is
      // itself a tampering signal — treat it as a mismatch, not a "pick one".
      const rawIss = req.query['iss'];
      if (rawIss !== undefined && typeof rawIss !== 'string') {
        res.status(400).send(donePage(false, 'malformedIssuer'));
        return;
      }
      const iss = typeof rawIss === 'string' ? rawIss : null;
      // #2312 / ADR-0301 — a flow a directory person started with their Teams
      // SSO token is not exchanged here: the page returns the code to the
      // Teams authentication window, which completes it with the same
      // person's SSO token. The flow stays pending until then.
      if (state !== '' && (await options.mcpOAuth.flowCompletion?.(state)) === 'teams-sso') {
        // Bounded before it is reflected into the page (the completion caps it too).
        if (state.length > 4096 || code.length > 4096 || (iss?.length ?? 0) > 4096 || providerError.length > 512) {
          res.status(400).send(donePage(false, 'missingCodeOrState'));
          return;
        }
        const page = mcpOAuthTeamsHandBackPage(locale, { state, code, iss, error: providerError || null });
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Content-Security-Policy', page.csp);
        res.status(200).send(page.html);
        return;
      }
      if (providerError) {
        res.status(400).send(donePage(false, 'providerError', providerError));
        return;
      }
      if (code === '' || state === '') {
        res.status(400).send(donePage(false, 'missingCodeOrState'));
        return;
      }
      // The service validates `iss` against the flow-bound issuer BEFORE
      // exchanging the code, so a rejected callback stores nothing.
      const completingUserKeyFor = async (flow: {
        serverId: string;
        userKey: string;
      }): Promise<string | null> => {
        if (!sessionOf(req)) return null;
        const server = (await l.graph.listMcpServers()).find((s) => s.id === flow.serverId);
        return server ? oauthUserKeyFor(req, server) : null;
      };
      const authorization = await options.mcpOAuth.completeAuthorization(state, code, iss, completingUserKeyFor);
      await recordBroadReachAudit({
        actor: authorization.actor ?? {},
        action: 'mcp_server.oauth_connect',
        target: 'mcp-server:' + authorization.serverId,
        after: { authorized: true },
      });
      res.status(200).send(donePage(true, 'connected'));
    } catch (err) {
      if (err instanceof Error && err.name === 'McpOAuthCompleterMismatchError') {
        res
          .status(403)
          .send(
            donePage(false, 'completerMismatch'),
          );
        return;
      }
      // Never echo the raw error here: it can carry the code or the PKCE
      // verifier (D5). The issuer-mismatch case gets an explicit message.
      if (err instanceof Error && err.name === 'McpOAuthIssuerMismatchError') {
        res
          .status(400)
          .send(
            donePage(false, 'issuerMismatch'),
          );
        return;
      }
      // What the provider answered or idaria worded itself; a store or vault
      // failure stays in the log (#2735).
      if (err instanceof McpOAuthError || (err instanceof Error && err.name === 'McpOAuthNeedsClientError')) {
        res.status(400).send(donePage(false, 'failed', redactSecrets(err.message)));
        return;
      }
      console.error(`[agent-builder] mcp oauth callback failed: ${redactSecrets(describeInternalError(err))}`);
      res.status(400).send(donePage(false, 'failed'));
    }
  });

  // ── agent runtime MCP grants from the Control Center (epic #459 W8) ────────
  // The missing "make it usable" step: registering + scanning a server only
  // makes its tools available; they still have to be GRANTED to the
  // agent runtime that handles a chat. This is the same grant the Builder
  // canvas creates (same fail-closed gate), reachable without the canvas.

  router.get('/mcp-agents', async (_req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const agents = await l.config.listAgents();
      res.json({ agents: agents.map((a) => ({ id: a.id, slug: a.slug, name: a.name })) });
    } catch (err) {
      fail(res, err);
    }
  });

  /** Grant one server tool to an agent runtime (top-level agent), or — with
   *  `toolNames: string[]` — replace the agent's whole tool allowlist for that
   *  server (issue #862). The allowlist IS the set of `agent_tool_grants` rows
   *  for the (agent, server) pair; there is no separate allowlist storage.
   *  Every tool that would be granted runs the same fail-closed verdict gate
   *  as the canvas BEFORE any row is written; one rejection aborts the whole
   *  edit. Then reloads so the agent runtime picks the change up on its next
   *  turn.
   *
   *  `signInMode` (optional, 'service' | 'per_user') sets the SERVER's
   *  sign-in mode at assignment time. The mode lives per server
   *  (`mcp_servers.sign_in_mode`, resolved at dispatch by `resolveMcpUserKey`) —
   *  a true per-assignment mode would need a schema migration, so the response
   *  reports the actual scope via `signInModeScope: 'server'`. */
  router.put('/mcp-grants', withBroadReachLock(async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const agentSlug = String(req.body?.agentSlug ?? '').trim();
      const mcpServerId = String(req.body?.mcpServerId ?? '');
      const singleRef = String(req.body?.toolName ?? '');
      const listRefs: unknown = req.body?.toolNames;
      const hasSingle = singleRef !== '';
      const hasList = Array.isArray(listRefs);
      // Exactly one mode: the historical single additive grant, or the
      // allowlist replace. Neither (or both) is a malformed request.
      if (agentSlug === '' || !isUuid(mcpServerId) || hasSingle === hasList) {
        res.status(400).json({ error: 'invalid_grant' });
        return;
      }
      if (hasList && listRefs.some((t) => typeof t !== 'string' || t === '')) {
        res.status(400).json({ error: 'invalid_grant' });
        return;
      }
      const retiredField = retiredSignInModeFieldRefusal(req.body);
      if (retiredField) {
        res.status(400).json(retiredField);
        return;
      }
      const rawSignInMode: unknown = req.body?.signInMode;
      const signInMode = rawSignInMode === undefined ? undefined : parseSignInMode(rawSignInMode);
      if (signInMode === null) {
        res.status(400).json({ error: 'invalid_sign_in_mode' });
        return;
      }
      const agent = (await l.config.listAgents()).find((a) => a.slug === agentSlug);
      if (!agent) {
        res.status(404).json({ error: 'agent_not_found', agentSlug });
        return;
      }
      assertBlueprintAllows(agent, 'tool_grant');
      const server = (await l.graph.listMcpServers()).find((s) => s.id === mcpServerId);
      if (!server) {
        res.status(404).json({ error: 'mcp_server_not_found' });
        return;
      }
      // #1933 — same rule as PUT /mcp-servers/:id/sign-in-mode: switching to a
      // shared service identity is confirmed, before anything is written.
      if (
        signInMode === 'service' &&
        server.signInMode !== 'service' &&
        req.body?.confirm !== true
      ) {
        res.status(409).json({
          error: 'sign_in_mode_confirmation_required',
          affects: ['chats', 'routines', 'workflows'],
        });
        return;
      }
      // Normalize first, gate later. `mcpToolNameFromRef` strips an optional
      // '<serverName>:' prefix — the same normalization `assertMcpToolAllowed`
      // applies — so the diff below compares names, never raw refs.
      const desiredRefs = hasSingle ? [singleRef] : (listRefs as string[]);
      const desired = desiredRefs.map((ref) => mcpToolNameFromRef(ref, server.name));
      const currentGrants = (await l.graph.listAllToolGrants()).filter(
        (g) =>
          g.toolKind === 'mcp' &&
          g.mcpServerId === mcpServerId &&
          g.agentId === agent.id &&
          g.helperId === null,
      );
      // The unique index (0014) keys on the RAW tool_ref, so two persisted
      // rows (e.g. 'search' and 'odoo-mcp:search') can normalize to the SAME
      // tool name. A revoke must delete EVERY row behind the name — the map
      // therefore holds id LISTS, not single ids.
      const grantIdsByTool = new Map<string, string[]>();
      for (const g of currentGrants) {
        const name = mcpToolNameFromRef(g.toolRef, server.name);
        const ids = grantIdsByTool.get(name);
        if (ids) ids.push(g.id);
        else grantIdsByTool.set(name, [g.id]);
      }
      const diff = diffMcpToolAllowlist([...grantIdsByTool.keys()], desired);
      // Single-grant mode stays additive (historical contract); only the
      // allowlist mode revokes what fell off the list.
      const toRevoke = hasList ? diff.toRevoke : [];
      // Gate only what would be WRITTEN (`diff.toGrant`). Already-granted
      // rows passed the gate at creation, and a re-discover can leave one of
      // them "granted but not currently callable" (stale acknowledgement) — the dispatch
      // guard in mcpGrantPolicy blocks such a tool at call time regardless,
      // and refusing an unrelated clean edit because of it would jam the
      // editor exactly when the administrator needs it. One gate rejection still
      // aborts the whole edit BEFORE any write.
      for (const toolName of diff.toGrant) {
        await assertMcpToolAllowed(l, mcpServerId, toolName);
      }
      // #1948 — two tools whose native names collide (`a.b` / `a_b`) cannot
      // both be granted: the second would be silently dropped at hydration.
      assertNoNativeNameCollision(server.name, diff.toGrant, [...diff.unchanged, ...diff.toGrant]);
      const broadReachAudit = await mcpGrantBroadReachGate(
        l,
        req,
        res,
        agent,
        diff.toGrant.map((toolName) => ({ mcpServerId, toolName })),
      );
      if (broadReachAudit === undefined) return;
      const revokeIds = toRevoke.flatMap(
        (toolName) => grantIdsByTool.get(toolName) ?? [],
      );
      const toolSurfaceChanged = diff.toGrant.length > 0 || toRevoke.length > 0;
      // ADR 0482 — one step for the whole edit: the allowlist (whose store
      // method joins this transaction instead of opening its own), its audit
      // rows, the sign-in mode with its row and the epoch bump. A partial
      // failure rolls back, so `granted`/`revoked` in the response always
      // describe what actually persisted.
      await step(async (tx) => {
        if (diff.toGrant.length > 0 || revokeIds.length > 0) {
          await l.graph.applyMcpToolAllowlist({
            agentId: agent.id,
            mcpServerId,
            grantRefs: diff.toGrant,
            revokeIds,
          }, tx);
          const remaining = [...grantIdsByTool.keys()].filter((tool) => !toRevoke.includes(tool));
          await auditMcpServerInStep(req, mcpServerId, 'mcp_server.agent_grant_change',
            { agentId: agent.id, tools: [...grantIdsByTool.keys()].sort() },
            { agentId: agent.id, tools: [...remaining, ...diff.toGrant].sort() }, tx);
          await auditInStep(broadReachAudit, tx);
        }
        if (signInMode !== undefined && signInMode !== server.signInMode) {
          await l.graph.setMcpServerSignInMode(mcpServerId, signInMode, tx);
          await recordSignInModeChange(req, server, signInMode, tx);
        }
        // Same recipe as server status/acknowledgement changes: the epoch bump
        // makes the reload below actually rebuild the agents whose MCP tool
        // surface changed.
        if (toolSurfaceChanged) await l.graph.bumpMcpGrantEpoch(mcpServerId, tx);
      });
      if (toolSurfaceChanged) await refreshMcpGrantPolicy();
      await reload(l);
      res.json({
        agentSlug,
        mcpServerId,
        ...(hasSingle
          ? { toolName: desired[0], granted: true }
          : {
              toolNames: [...diff.unchanged, ...diff.toGrant].sort(),
              granted: diff.toGrant,
              revoked: toRevoke,
            }),
        signInMode: signInMode ?? server.signInMode,
        signInModeScope: 'server',
      });
    } catch (err) {
      fail(res, err);
    }
  }));

  router.delete('/mcp-grants/:grantId', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const grantId = str(req.params.grantId);
      if (!isUuid(grantId)) {
        res.status(400).json({ error: 'invalid_grant_id' });
        return;
      }
      // Scope guard (codex W8 fold): this MCP endpoint only deletes MCP tool
      // grants — never a native grant or an unrelated row, even if the caller
      // knows its id. Verify the row exists and is toolKind='mcp' first.
      const grant = (await l.graph.listAllToolGrants()).find((g) => g.id === grantId);
      if (!grant) {
        res.status(404).json({ error: 'grant_not_found' });
        return;
      }
      if (grant.toolKind !== 'mcp') {
        res.status(400).json({ error: 'not_an_mcp_grant' });
        return;
      }
      // ADR 0482 — the delete, its audit row and the epoch bump in one step.
      await step(async (tx) => {
        await l.graph.deleteToolGrant(grantId, tx);
        await auditMcpServerInStep(req, grant.mcpServerId ?? 'unknown', 'mcp_server.agent_grant_change',
          mcpGrantAuditView(grant), null, tx);
        // A revoke changes the holder's tool surface: bump the server's grant
        // epoch so the reload rebuilds the affected agents (a bare reload can
        // miss config-only deltas).
        if (grant.mcpServerId) await l.graph.bumpMcpGrantEpoch(grant.mcpServerId, tx);
      });
      if (grant.mcpServerId) await refreshMcpGrantPolicy();
      await reload(l);
      res.status(204).end();
    } catch (err) {
      fail(res, err);
    }
  });

  // ── skill capability bindings (epic #459 W4, issue #456) ──────────────────
  router.get('/skills/:id/tool-bindings', async (req: Request, res: Response) => {
    const l = liveSkills(res);
    if (!l) return;
    try {
      const id = str(req.params.id);
      if (!isUuid(id)) {
        res.status(404).json({ error: 'skill_not_found', id });
        return;
      }
      const skill = await l.graph.getSkill(id);
      if (!skill) {
        res.status(404).json({ error: 'skill_not_found', id });
        return;
      }
      const contracts = parseRequiresTools(skill.frontmatter);
      const [bindings, servers] = await Promise.all([
        l.graph.listAllSkillToolBindings(),
        l.graph.listMcpServers(),
      ]);
      const serverById = new Map(servers.map((s) => [s.id, s]));
      const bindingByContract = new Map(
        bindings.filter((b) => b.skillId === id).map((b) => [b.contract, b]),
      );
      res.json({
        contracts: contracts.map((c) => {
          const binding = bindingByContract.get(c.contract);
          return {
            contract: c.contract,
            description: c.description ?? null,
            binding: binding
              ? {
                  mcpServerId: binding.mcpServerId,
                  serverName: serverById.get(binding.mcpServerId)?.name ?? null,
                  toolName: binding.toolName,
                  boundBy: binding.boundBy,
                  boundAt: binding.boundAt.toISOString(),
                }
              : null,
          };
        }),
      });
    } catch (err) {
      fail(res, err);
    }
  });

  /** Bind-time gate (issue #456): binding is the point where trust is
   *  applied — same fail-closed verdict rules as tool grants. The registry
   *  graph signature includes bindings, so the reload rebuilds every agent
   *  using this skill. */
  router.put(
    '/skills/:id/tool-bindings/:contract',
    async (req: Request, res: Response) => {
      const l = liveSkills(res);
      if (!l) return;
      try {
        const id = str(req.params.id);
        const contract = str(req.params.contract);
        if (!isUuid(id)) {
          res.status(404).json({ error: 'skill_not_found', id });
          return;
        }
        const skill = await l.graph.getSkill(id);
        if (!skill) {
          res.status(404).json({ error: 'skill_not_found', id });
          return;
        }
        if (!parseRequiresTools(skill.frontmatter).some((c) => c.contract === contract)) {
          res.status(404).json({ error: 'contract_not_declared', contract });
          return;
        }
        const actor = sessionOf(req)?.sub || sessionOf(req)?.email;
        if (!actor) {
          res.status(401).json({ error: 'unauthenticated' });
          return;
        }
        const mcpServerId = String(req.body?.mcpServerId ?? '');
        const toolRef = String(req.body?.toolName ?? '');
        if (!isUuid(mcpServerId) || toolRef === '') {
          res.status(400).json({ error: 'invalid_binding' });
          return;
        }
        const toolName = await assertMcpToolAllowed(l, mcpServerId, toolRef);
        // ADR 0482 — read, binding and audit row in one step.
        await step(async (tx) => {
          const previous = options.recordAudit
            ? (await l.graph.listAllSkillToolBindings(tx)).find((row) => row.skillId === id && row.contract === contract)
            : undefined;
          await l.graph.upsertSkillToolBinding({
            skillId: id,
            contract,
            mcpServerId,
            toolName,
            boundBy: actor,
          }, tx);
          await auditMcpServerInStep(req, mcpServerId, 'mcp_server.skill_binding_change',
            previous ? { skillId: id, contract, mcpServerId: previous.mcpServerId, toolName: previous.toolName } : null,
            { skillId: id, contract, mcpServerId, toolName }, tx);
        });
        await reload(l);
        res.json({ skillId: id, contract, mcpServerId, toolName, boundBy: actor });
      } catch (err) {
        fail(res, err);
      }
    },
  );

  router.delete(
    '/skills/:id/tool-bindings/:contract',
    async (req: Request, res: Response) => {
      const l = liveSkills(res);
      if (!l) return;
      try {
        const skillId = str(req.params.id);
        const contract = str(req.params.contract);
        // ADR 0482 — read, delete and audit row in one step.
        await step(async (tx) => {
          const previous = options.recordAudit
            ? (await l.graph.listAllSkillToolBindings(tx)).find((row) => row.skillId === skillId && row.contract === contract)
            : undefined;
          await l.graph.deleteSkillToolBinding(skillId, contract, tx);
          if (previous) {
            await auditMcpServerInStep(req, previous.mcpServerId, 'mcp_server.skill_binding_change',
              { skillId, contract, toolName: previous.toolName }, null, tx);
          }
        });
        await reload(l);
        res.status(204).end();
      } catch (err) {
        fail(res, err);
      }
    },
  );

  // ── mcp marketplace (epic #459 W3, issue #455) ────────────────────────────
  router.get('/mcp-sources', async (_req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const sources = await l.graph.listMcpSources();
      res.json({
        sources: await Promise.all(
          sources.map(async (r) => ({
            id: r.id,
            name: r.name,
            url: r.url,
            authKind: r.authKind,
            // presence only — the token value itself never leaves the vault
            hasToken:
              r.authKind === 'bearer' && options.mcpSourceSecrets
                ? (await options.mcpSourceSecrets.getToken(r.id)) != null
                : false,
          })),
        ),
      });
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/mcp-sources', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const b = req.body ?? {};
      const checkedName = checkMcpName(b.name, 'source');
      if (typeof checkedName !== 'string') {
        sendRefusal(res, checkedName);
        return;
      }
      const name = checkedName;
      const url = String(b.url ?? '').trim();
      if (!isHttpSourceUrl(url)) {
        res.status(400).json({
          error: 'invalid_source',
          code: 'url_invalid',
          message: 'the source URL must be an http:// or https:// URL',
        });
        return;
      }
      // Issue #1341 — the catalog fetch refuses link-local/metadata hosts
      // anyway; refusing at save time keeps such a source from being stored
      // and failing only once the administrator selects it.
      const refusal = await checkAdminOutboundUrl(url);
      if (refusal?.code === 'blocked_host') {
        res.status(400).json({
          error: 'invalid_source',
          code: 'blocked_host',
          message: refusal.message,
        });
        return;
      }
      const authKind = b.authKind === 'bearer' ? 'bearer' : 'none';
      const token =
        authKind === 'bearer' && typeof b.token === 'string' && b.token !== '' ? b.token : null;
      // ADR 0482 — the row and its audit row in one step. The bearer token
      // goes to the Vault ahead of it (never the DB row), keyed by an id
      // chosen here, so a Vault that refuses it answers an error before
      // anything is stored; a failed step removes the token again.
      const secrets = token ? options.mcpSourceSecrets : undefined;
      const stagedId = secrets ? randomUUID() : undefined;
      if (secrets && stagedId && token) await secrets.setToken(stagedId, token);
      let row: McpSourceRow;
      try {
        row = await step(async (tx) => {
          const created = await l.graph.createMcpSource(
            { name, url, authKind, ...(stagedId ? { id: stagedId } : {}) },
            tx,
          );
          await auditMutationInStep(req, {
            action: 'mcp_server.source_create',
            target: 'mcp-source:' + created.id,
            after: { name: created.name, authKind: created.authKind },
          }, tx);
          return created;
        });
      } catch (err) {
        // A commit that may stand has stored a source that reads this token.
        if (secrets && stagedId && !(err instanceof CommitOutcomeUnknownError)) {
          await secrets.deleteToken(stagedId).catch((cleanupErr: unknown) => {
            console.warn(`[mcp] could not remove the token of source ${stagedId} after a failed save: ${msg(cleanupErr)}`);
          });
        }
        throw err;
      }
      res.json({
        id: row.id,
        name: row.name,
        url: row.url,
        authKind: row.authKind,
        hasToken: token !== null,
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        res.status(409).json({
          error: 'invalid_source',
          code: 'name_taken',
          message: 'a source with this name already exists',
        });
        return;
      }
      fail(res, err);
    }
  });

  router.delete('/mcp-sources/:id', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const mcpSourceId = str(req.params.id);
      // ADR 0482 — read, delete and audit row in one step; the Vault token
      // goes after the commit.
      await step(async (tx) => {
        const previous = options.recordAudit
          ? (await l.graph.listMcpSources(tx)).find((row) => row.id === mcpSourceId)
          : undefined;
        await l.graph.deleteMcpSource(mcpSourceId, tx);
        if (previous) {
          await auditMutationInStep(req, {
            action: 'mcp_server.source_delete',
            target: 'mcp-source:' + mcpSourceId,
            before: { name: previous.name, authKind: previous.authKind },
          }, tx);
        }
      });
      await options.mcpSourceSecrets?.deleteToken(mcpSourceId);
      mcpSourceClient.invalidate(mcpSourceId);
      res.status(204).end();
    } catch (err) {
      fail(res, err);
    }
  });

  /** Server-side catalog proxy: source tokens never reach the browser. */
  router.get('/mcp-sources/:id/catalog', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const source = (await l.graph.listMcpSources()).find(
        (r) => r.id === str(req.params.id),
      );
      if (!source) {
        res.status(404).json({ error: 'mcp_source_not_found' });
        return;
      }
      const q = typeof req.query['q'] === 'string' ? req.query['q'] : '';
      // `refresh=1` is the administrator explicitly asking to re-dial: it drops both
      // the 5-minute success cache and the short "recently unreachable" note,
      // so Retry and Refresh in the UI actually hit the source instead of
      // being answered from either cache.
      if (req.query['refresh'] === '1') mcpSourceClient.invalidate(source.id);
      const { entries, scope } = await mcpSourceClient.search(
        await toMcpSourceConfig(source),
        q,
      );
      // `scope` travels to the UI: a 'cached-page' result is a substring filter
      // over the browse page, not the source's own ranking of the whole
      // catalog, and the administrator has to be told so before concluding that a
      // server they expected simply is not there.
      res.json({ entries, scope });
    } catch (err) {
      if (err instanceof McpSourceError) {
        res.status(502).json({ error: 'mcp_source_unreachable', code: err.code, message: err.message });
        return;
      }
      fail(res, err);
    }
  });

  /** Gated import (issue #455 Phase 2): resolves the catalog entry
   *  server-side and creates the row DISABLED with full provenance — the
   *  administrator then runs Discover (scan gate) and enables explicitly. */
  router.post('/mcp-servers/from-source', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const b = req.body ?? {};
      const mcpSourceId = String(b.mcpSourceId ?? '');
      const catalogEntryId = String(b.catalogEntryId ?? '');
      const source = (await l.graph.listMcpSources()).find((r) => r.id === mcpSourceId);
      if (!source) {
        res.status(404).json({ error: 'mcp_source_not_found' });
        return;
      }
      const entry = await mcpSourceClient.resolve(await toMcpSourceConfig(source), catalogEntryId);
      if (!entry.transport || !entry.endpoint) {
        res.status(422).json({ error: 'mcp_catalog_entry_not_importable', id: entry.id });
        return;
      }
      if (entry.transport === 'stdio' && !mcpStdioEnabled) {
        res.status(400).json({
          error: 'mcp_stdio_disabled',
          code: 'stdio_disabled',
          message: MCP_STDIO_DISABLED_MESSAGE,
        });
        return;
      }
      // #2532 / ADR-0402 — a stdio entry's fields become environment
      // variables: its schema passes the administrator-save check before anything
      // is stored, so a reserved name is refused here, not at the first spawn.
      let configSchema: readonly McpConfigField[] = entry.configSchema ?? [];
      if (entry.transport === 'stdio') {
        const checked = validateStdioConfigSchema(configSchema, entry.endpoint);
        if (isStdioSchemaRefusal(checked)) {
          res.status(422).json({ error: 'invalid_mcp_config_schema', ...checked });
          return;
        }
        configSchema = checked;
      }
      // ADR 0482 — the catalog entry was read above; the row and its audit
      // row commit together.
      const row = await step(async (tx) => {
        const created = await l.graph.createMcpServer({
          name: entry.name,
          transport: entry.transport!,
          endpoint: entry.endpoint,
          status: 'disabled',
          source: 'marketplace',
          mcpSourceId,
          license: entry.license,
          author: entry.author,
          sourceUrl: entry.sourceUrl,
          configSchema,
        }, tx);
        if (created.transport === 'stdio') await recordStdioServerSavedInStep(req, created, 'marketplace', tx);
        else await auditMcpServerInStep(req, created.id, 'mcp_server.create', null, mcpServerAuditView(created), tx);
        return created;
      });
      res.json(mcpNode(row));
    } catch (err) {
      if (err instanceof McpSourceError) {
        const status = err.code === 'catalog_entry_not_found' ? 404 : 502;
        res.status(status).json({ error: err.code, message: err.message });
        return;
      }
      if (isUniqueViolation(err)) {
        res.status(409).json({
          error: 'mcp_server_exists',
          code: 'name_taken',
          message: 'an MCP server with this name already exists',
        });
        return;
      }
      fail(res, err);
    }
  });

  // ── mcp control center v2 (epic #459 W6, issue #463) ──────────────────────

  /** Test-call sandbox: execute one discovered tool directly, for administrator
   *  debugging without starting an agent chat. Runs through the
   *  router's guarded + audited McpManager, so scan-policy denials apply and
   *  every sandbox call lands in the audit log (as unattributed). */
  router.post(
    '/mcp-servers/:id/tools/:toolName/test-call',
    async (req: Request, res: Response) => {
      const l = live(res);
      if (!l) return;
      try {
        const id = str(req.params.id);
        const toolName = str(req.params.toolName);
        const server = (await l.graph.listMcpServers()).find((s) => s.id === id);
        if (!server) {
          res.status(404).json({ error: 'mcp_server_not_found' });
          return;
        }
        if (server.status === 'disabled') {
          res.status(409).json({ error: 'mcp_server_disabled' });
          return;
        }
        const args =
          req.body?.args && typeof req.body.args === 'object'
            ? (req.body.args as Record<string, unknown>)
            : {};
        const startedAt = Date.now();
        // #1944 — `ok` is the call's outcome, not a reading of its text: a
        // delivered result whose text starts with "Error:" is still a result.
        const outcome = await mcp.callToolResult(toMcpConfig(server), toolName, args);
        res.json({
          serverId: id,
          toolName,
          result: outcome.text,
          ok: outcome.status === 'ok',
          status: outcome.status,
          durationMs: Date.now() - startedAt,
        });
      } catch (err) {
        fail(res, err);
      }
    },
  );

  /** Bulk re-discover + re-scan of every enabled server (#455 Phase 3). */
  router.post('/mcp-servers/rescan-all', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const config = options.mcpConfig;
      const result = await rescanAllMcpServers(
        l.graph,
        mcp,
        (m) => console.log(m),
        config ? { secretsFor: (s) => config.secretValuesFor(s) } : {},
      );
      await auditMutation(req, {
        action: 'mcp_server.rescan_all',
        target: 'mcp-server:all',
        after: {
          scannedServers: result.scannedServers,
          scannedTools: result.scannedTools,
          failedServers: result.failures.map(({ serverId }) => serverId),
        },
      });
      await reload(l);
      res.json(result);
    } catch (err) {
      fail(res, err);
    }
  });

  // ── mcp audit log + grant matrix (epic #459 W2, issues #461/#462) ─────────
  router.get('/mcp-call-log', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const limitRaw = Number(req.query['limit']);
      const serverIdRaw =
        typeof req.query['serverId'] === 'string' && req.query['serverId'] !== ''
          ? req.query['serverId']
          : undefined;
      const beforeIdRaw =
        typeof req.query['beforeId'] === 'string' && req.query['beforeId'] !== ''
          ? req.query['beforeId']
          : undefined;
      if (serverIdRaw !== undefined && !isUuid(serverIdRaw)) {
        res.status(400).json({ error: 'invalid_server_id' });
        return;
      }
      if (beforeIdRaw !== undefined && !/^\d+$/.test(beforeIdRaw)) {
        res.status(400).json({ error: 'invalid_before_id' });
        return;
      }
      const serverId = serverIdRaw;
      const beforeId = beforeIdRaw;
      const entries = await l.graph.listMcpCallLog({
        ...(Number.isFinite(limitRaw) ? { limit: limitRaw } : {}),
        ...(serverId ? { serverId } : {}),
        ...(beforeId ? { beforeId } : {}),
      });
      res.json({
        entries: entries.map((e) => ({ ...e, calledAt: e.calledAt.toISOString() })),
      });
    } catch (err) {
      fail(res, err);
    }
  });

  /** Read-only grant matrix (issue #461): every persisted MCP grant with its
   *  holder (agent or helper), server, normalized tool name, and current
   *  verdict/acknowledgement/blocked state — "granted but not callable" is visible instead
   *  of silent. */
  router.get('/mcp-grants', async (_req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const [grants, agents, helpers, servers, verdicts, acknowledgements, bindings, pluginGrants, skills] =
        await Promise.all([
          l.graph.listAllToolGrants(),
          l.config.listAgents(),
          l.graph.listAllHelpers(),
          l.graph.listMcpServers(),
          l.graph.listMcpToolVerdicts(CURRENT_VERIFIER_VERSION),
          l.graph.listMcpToolVerdictAcknowledgements(CURRENT_VERIFIER_VERSION),
          l.graph.listAllSkillToolBindings(),
          l.graph.listPluginMcpGrants(),
          l.graph.listSkills(),
        ]);
      const agentById = new Map(agents.map((a) => [a.id, a]));
      const subById = new Map(helpers.map((s) => [s.id, s]));
      const serverById = new Map(servers.map((s) => [s.id, s]));
      const vmap = new Map(verdicts.map((v) => [`${v.serverId} ${v.toolName}`, v]));
      const amap = new Map(acknowledgements.map((a) => [`${a.serverId} ${a.toolName}`, a]));
      const rows = grants
        .filter((g) => g.toolKind === 'mcp' && g.mcpServerId !== null)
        .map((g) => {
          const server = g.mcpServerId ? serverById.get(g.mcpServerId) : undefined;
          const toolName = server ? mcpToolNameFromRef(g.toolRef, server.name) : g.toolRef;
          const v = vmap.get(`${g.mcpServerId ?? ''} ${toolName}`);
          const a = amap.get(`${g.mcpServerId ?? ''} ${toolName}`);
          const acknowledgementValid = v !== undefined && a !== undefined && a.contentHash === v.contentHash;
          const sub = g.helperId ? subById.get(g.helperId) : undefined;
          const holderAgent = g.agentId
            ? agentById.get(g.agentId)
            : sub
              ? agentById.get(sub.parentAgentId)
              : undefined;
          return {
            grantId: g.id,
            holderKind: g.helperId ? 'helper' : 'agent',
            agentSlug: holderAgent?.slug ?? null,
            agentName: holderAgent?.name ?? null,
            helperId: g.helperId,
            helperName: sub?.name ?? null,
            serverId: g.mcpServerId,
            serverName: server?.name ?? null,
            // The sign-in mode is a per-SERVER mode (issue #862): every assignment of
            // this server acts under the same identity resolution
            // (`resolveMcpUserKey`), so the row surfaces the server's mode.
            signInMode: server?.signInMode ?? null,
            // Last verdict-epoch bump of this grant (set by bumpMcpGrantEpoch);
            // null until the first bump touches the row.
            grantEpoch:
              typeof g.config['verdictEpoch'] === 'string' ? g.config['verdictEpoch'] : null,
            toolName,
            severity: v?.severity ?? null,
            notYetScanned: v === undefined,
            acknowledged: acknowledgementValid,
            blocked: v !== undefined && MCP_SEVERITIES_NEEDING_ACKNOWLEDGEMENT.has(v.severity) && !acknowledgementValid,
          };
        });
      // Matrix extension (W6, issue #463): skill bindings (#456) and plugin
      // grants (#458) as additional holder rows, so all four caller surfaces
      // render from one response.
      const skillById = new Map(skills.map((s) => [s.id, s]));
      const bindingRows = bindings.map((b) => {
        const server = serverById.get(b.mcpServerId);
        const v = vmap.get(`${b.mcpServerId} ${b.toolName}`);
        const a = amap.get(`${b.mcpServerId} ${b.toolName}`);
        const acknowledgementValid = v !== undefined && a !== undefined && a.contentHash === v.contentHash;
        return {
          grantId: `binding:${b.skillId}:${b.contract}`,
          holderKind: 'skill' as const,
          agentSlug: null,
          agentName: skillById.get(b.skillId)?.name ?? b.skillId,
          helperId: null,
          helperName: b.contract,
          serverId: b.mcpServerId,
          serverName: server?.name ?? null,
          signInMode: server?.signInMode ?? null,
          grantEpoch: null,
          toolName: b.toolName,
          severity: v?.severity ?? null,
          notYetScanned: v === undefined,
          acknowledged: acknowledgementValid,
          blocked: v !== undefined && MCP_SEVERITIES_NEEDING_ACKNOWLEDGEMENT.has(v.severity) && !acknowledgementValid,
        };
      });
      const pluginRows = pluginGrants.map((g) => ({
        grantId: `plugin:${g.pluginId}:${g.mcpServerId}`,
        holderKind: 'plugin' as const,
        agentSlug: null,
        agentName: g.pluginId,
        helperId: null,
        helperName: null,
        serverId: g.mcpServerId,
        serverName: serverById.get(g.mcpServerId)?.name ?? null,
        signInMode: serverById.get(g.mcpServerId)?.signInMode ?? null,
        grantEpoch: null,
        toolName: '*',
        severity: null,
        notYetScanned: false,
        acknowledged: false,
        blocked: false,
      }));
      res.json({ grants: [...rows, ...bindingRows, ...pluginRows] });
    } catch (err) {
      fail(res, err);
    }
  });

  // ── schedules ─────────────────────────────────────────────────────────────
  router.get('/agents/:slug/schedules', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const agent = await agentOr404(l, str(req.params.slug), res);
      if (!agent) return;
      const schedules = (await l.graph.listSchedulesForAgent(agent.id)).map(
        scheduleNode,
      );
      res.json({ schedules });
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/agents/:slug/schedules', async (req: Request, res: Response) => {
    const l = live(res);
    if (!l) return;
    try {
      const agent = await agentOr404(l, str(req.params.slug), res);
      if (!agent) return;
      // A scheduled turn is the agent working on someone's standing order.
      assertBlueprintAllows(agent, 'assistance');
      const b = req.body ?? {};
      const row = await l.graph.createSchedule({
        agentId: agent.id,
        cron: String(b.cron ?? '').trim(),
        timezone: b.timezone ?? 'UTC',
        payload: b.payload ?? {},
        status: b.status ?? 'enabled',
      });
      options.onSchedulesChanged?.();
      res.json(scheduleNode(row));
    } catch (err) {
      fail(res, err);
    }
  });

  // #2082 — a schedule runs to a deadline; when it passed, the schedule is
  // disabled until an administrator renews it here (another full period).
  router.post('/agents/:slug/schedules/:id/renew', async (req: Request, res: Response) => {
    const admin = signedInSub(req);
    const l = live(res);
    if (!l) return;
    try {
      const agent = await agentOr404(l, str(req.params.slug), res);
      if (!agent) return;
      const id = str(req.params.id);
      const own = (await l.graph.listSchedulesForAgent(agent.id)).some((s) => s.id === id);
      if (!own || !options.renewSchedule) {
        res.status(404).json({ code: 'schedule.not_found', message: 'no such schedule' });
        return;
      }
      const row = await options.renewSchedule(id, admin);
      if (!row) {
        res.status(404).json({ code: 'schedule.not_found', message: 'no such schedule' });
        return;
      }
      res.json(scheduleNode(row));
    } catch (err) {
      fail(res, err);
    }
  });

  router.delete(
    '/agents/:slug/schedules/:id',
    async (req: Request, res: Response) => {
      const l = live(res);
      if (!l) return;
      try {
        await l.graph.deleteSchedule(str(req.params.id));
        options.onSchedulesChanged?.();
        res.status(204).end();
      } catch (err) {
        fail(res, err);
      }
    },
  );

  return router;
}

/**
 * Fail-closed MCP tool gate (issues #454/#456): the tool must have a CURRENT
 * scan verdict (an unknown ref or a pre-scan-gate discovery must be
 * re-discovered first — "never scanned" is not a bypass), and every
 * not-scanned-clean severity needs a content-hash-matching administrator acknowledgement.
 * Returns the normalized bare tool name. Shared by the grant edge dispatcher
 * and the skill capability bind route.
 */
/** #1948 — refuse a grant whose native tool name another granted tool of the
 *  same holder already has. */
/** ADR 0482 — the import's store, bound to the step's transaction. */
function skillImportStoreIn(graph: AgentGraphStore, tx: Transaction | undefined): SkillImportStore {
  return {
    getSkillByContentHash: (contentHash, source) => graph.getSkillByContentHash(contentHash, source, tx),
    getSkillBySlug: (slug) => graph.getSkillBySlug(slug, tx),
    insertSkill: (input) => graph.insertSkill(input, tx),
    upsertSkill: (input) => graph.upsertSkill(input, tx),
    replaceSkillResources: (skillId, resources) => graph.replaceSkillResources(skillId, resources, tx),
  };
}

function assertNoNativeNameCollision(
  serverName: string,
  toGrant: readonly string[],
  granted: readonly string[],
): void {
  for (const toolName of toGrant) {
    const other = mcpNativeToolNameCollision(serverName, toolName, granted);
    if (other !== undefined) {
      throw new ConfigValidationError(
        `mcp_tool_name_collision: tools "${other}" and "${toolName}" on "${serverName}" get the same tool name "${mcpNativeToolName(serverName, toolName)}"; grant only one of them`,
      );
    }
  }
}

async function assertMcpToolAllowed(
  l: Pick<Live, 'graph'>,
  mcpServerId: string,
  toolRef: string,
  tx?: Transaction,
): Promise<string> {
  const server = (await l.graph.listMcpServers(tx)).find((s) => s.id === mcpServerId);
  if (!server) {
    throw new ConfigValidationError(`mcp server ${mcpServerId} not found`);
  }
  // ADR-0418 — a server reserved for plugins takes no agent, helper or skill
  // grant. One gate for the toolbox edge, `PUT /mcp-grants` and the skill
  // binding; revoking an old grant does not pass here and stays possible.
  if (server.pluginOnly === true) {
    throw new ConfigValidationError(
      `mcp_server_plugin_only: server "${server.name}" is reserved for plugins with a granted tool list; agents cannot hold its tools`,
      'config.mcp_server_plugin_only',
      { mcpServerId },
    );
  }
  const toolName = mcpToolNameFromRef(toolRef, server.name);
  const verdict = await l.graph.getMcpToolVerdict(
    mcpServerId,
    toolName,
    CURRENT_VERIFIER_VERSION,
    tx,
  );
  if (!verdict) {
    throw new ConfigValidationError(
      `mcp_tool_not_scanned: tool "${toolName}" has no current scan verdict; run Discover on server "${server.name}" first`,
    );
  }
  if (MCP_SEVERITIES_NEEDING_ACKNOWLEDGEMENT.has(verdict.severity)) {
    const acknowledgement = await l.graph.getMcpToolVerdictAcknowledgement(
      mcpServerId,
      toolName,
      CURRENT_VERIFIER_VERSION,
      tx,
    );
    if (!acknowledgement || acknowledgement.contentHash !== verdict.contentHash) {
      throw new ConfigValidationError(
        `mcp_tool_unacknowledged_risk: tool "${toolName}" carries a "${verdict.severity}" scan verdict; acknowledge it in the server's tool list first`,
      );
    }
  }
  return toolName;
}

// ── helpers (#2050) ─────────────────────────────────────────────────

/** The built agent runtime of `agent`, when the registry holds it (an enabled,
 *  activated agent). The capability and tool-name checks need it. */
function builtAgentRuntimeOf(l: Live, agent: AgentRow) {
  return l.registry?.get(agent.slug)?.built.agentRuntime;
}

/**
 * The tool names a helper of `agent` must not take: its plugin domain tools and
 * every native tool. Its own helpers are excluded here; the sibling check
 * covers them from the database. Empty when the agent is not built (disabled),
 * in which case the runtime check refuses a collision when it is.
 */
function reservedToolNamesFor(l: Live, agent: AgentRow): ReadonlySet<string> {
  const orch = builtAgentRuntimeOf(l, agent);
  if (!orch) return new Set();
  return new Set([
    ...orch
      .listDomainTools()
      .filter((t) => t.helper === undefined)
      .map((t) => t.name),
    ...orch.listNativeToolNames(),
  ]);
}

/**
 * Save-time checks of a helper write (spec 2042 §5.6, #2050): its `ask_<name>`
 * is unique within the agent and not one of the agent's other tools, and its
 * model is one the agent's model policy allows. Throws `HelperRefusalError`.
 */
async function assertHelperWriteAllowed(
  l: Live,
  agent: AgentRow,
  write: { readonly selfId?: string; readonly name?: string; readonly model?: string | null },
  activeProvider: string | undefined,
): Promise<void> {
  if (write.name !== undefined) {
    const siblings = (await l.graph.listAllHelpers()).filter(
      (s) => s.parentAgentId === agent.id,
    );
    assertHelperNameFree({
      name: write.name,
      ...(write.selfId !== undefined ? { selfId: write.selfId } : {}),
      siblings,
      reservedToolNames: reservedToolNamesFor(l, agent),
    });
  }
  if (write.model !== undefined) {
    assertHelperModelAllowed(write.model, agent.modelPolicy ?? DEFAULT_MODEL_POLICY, activeProvider);
  }
}

/**
 * Save-time subset rule of a helper grant (#2050): the helper belongs to this
 * agent, and the agent holds the capability itself — an agent-level MCP grant
 * for the same server and tool, or the native tool (checked against the built
 * agent; a disabled agent is checked at runtime instead).
 */
async function assertHelperGrantHeldByAgent(
  l: Live,
  agent: AgentRow,
  helperId: string,
  grant: { readonly toolKind: 'native' | 'mcp'; readonly toolRef: string; readonly mcpServerId: string | null },
  tx?: Transaction,
): Promise<void> {
  const helper = (await l.graph.listAllHelpers(tx)).find(
    (s) => s.id === helperId && s.parentAgentId === agent.id,
  );
  if (!helper) {
    throw new ConfigValidationError(`Helper ${helperId} does not belong to agent "${agent.slug}"`);
  }
  if (grant.toolKind === 'mcp') {
    const agentGrants = (await l.graph.listAllToolGrants(tx)).filter((g) => g.agentId === agent.id);
    const serverName = (await l.graph.listMcpServers(tx)).find((s) => s.id === grant.mcpServerId)?.name;
    if (!grant.mcpServerId || !mcpGrantHeldBy(agentGrants, grant.mcpServerId, grant.toolRef, serverName)) {
      throw new HelperRefusalError(
        'helper_grant_not_held_by_agent',
        `the agent "${agent.slug}" does not hold the MCP tool "${grant.toolRef}" itself; grant it to the agent first — a helper only uses tools its agent has`,
      );
    }
    return;
  }
  const orch = builtAgentRuntimeOf(l, agent);
  if (orch && !orch.holdsNativeTool(grant.toolRef)) {
    throw new HelperRefusalError(
      'helper_grant_not_held_by_agent',
      `the agent "${agent.slug}" does not hold the tool "${grant.toolRef}" itself; a helper only uses tools its agent has`,
    );
  }
}

// ── edge dispatchers ─────────────────────────────────────────────────────────

/** #2054 — the MCP tool a `tool_grant` edge would grant, for the reach check. */
async function mcpGrantOfEdge(
  l: Live,
  body: Record<string, unknown>,
): Promise<Array<{ mcpServerId: string; toolName: string }>> {
  if (body['kind'] !== 'tool_grant') return [];
  // #2050 — a helper may only be granted what its agent already holds
  // (`assertHelperGrantHeldByAgent`), so a helper grant never widens the
  // agent's reach: nothing for the broad-reach gate.
  if (String(body['source'] ?? '').startsWith('helper:')) return [];
  const config = (body['config'] as Record<string, unknown> | undefined) ?? {};
  const mcpServerId = config['mcpServerId'];
  if (config['toolKind'] !== 'mcp' || typeof mcpServerId !== 'string') return [];
  const server = (await l.graph.listMcpServers()).find((s) => s.id === mcpServerId);
  const rawRef = String(config['toolRef'] ?? idAfter(String(body['target'] ?? ''), 'tool'));
  if (!server || !rawRef) return [];
  return [{ mcpServerId, toolName: mcpToolNameFromRef(rawRef, server.name) }];
}

async function createEdge(
  l: Live,
  agent: AgentRow,
  body: Record<string, unknown>,
  audit: (entry: Omit<AuditEntryInput, 'actor'>) => Promise<void>,
  tx: Transaction | undefined,
): Promise<{ id: string; kind: string; source: string; target: string }> {
  const kind = String(body['kind'] ?? '');
  const source = String(body['source'] ?? '');
  const target = String(body['target'] ?? '');
  const config = (body['config'] as Record<string, unknown> | undefined) ?? {};

  switch (kind) {
    case 'channel_bind': {
      assertBlueprintAllows(agent, 'channel_binding');
      const { channelType, channelKey } = parseChannel(source);
      await l.config.createChannelBinding(agent.id, { channelType, channelKey }, tx);
      await audit({
        action: 'channel.binding_change',
        target: channelType + ':' + channelKey,
        before: null,
        after: { agentId: agent.id, slug: agent.slug },
      });
      return { id: `channel_bind:${channelType}:${channelKey}`, kind, source, target };
    }
    case 'skill': {
      const subId = idAfter(source, 'helper');
      const skillId = idAfter(target, 'skill');
      await l.graph.setHelperSkill(subId, skillId, tx);
      return { id: `skill:${subId}`, kind, source: `helper:${subId}`, target };
    }
    case 'tool_grant': {
      assertBlueprintAllows(agent, 'tool_grant');
      if (target.startsWith('mcp:') ||
          (target.startsWith('tool:mcp:') && config['toolKind'] !== 'mcp')) {
        throw new ConfigValidationError('Grant an individual MCP tool from the toolbox.', 'config.mcp_tool_required');
      }
      const onAgent = source.startsWith('agent:');
      const helperId = onAgent ? null : idAfter(source, 'helper');
      const toolKind = (config['toolKind'] as 'native' | 'mcp') ?? 'native';
      let toolRef = String(config['toolRef'] ?? idAfter(target, 'tool'));
      const mcpServerId = (config['mcpServerId'] as string | null) ?? null;
      if (!toolRef) {
        throw new ConfigValidationError('tool_grant requires a toolRef');
      }
      // Grant gate (issue #454, fail-closed after codex review) — shared with
      // the skill-binding route (#456), see `assertMcpToolAllowed`.
      if (toolKind === 'mcp') {
        if (!mcpServerId) {
          throw new ConfigValidationError('mcp tool_grant requires an mcpServerId');
        }
        // Persist the NORMALIZED name the gate returns, not the caller's raw
        // ref: a '<serverName>:'-prefixed ref would land as its own row beside
        // the bare-name grant (the 0014 unique index keys on the raw ref),
        // splitting one tool across two rows (W0c review).
        toolRef = await assertMcpToolAllowed(l, mcpServerId, toolRef, tx);
        const server = (await l.graph.listMcpServers(tx)).find((s) => s.id === mcpServerId);
        if (server) {
          const holderGrants = (await l.graph.listAllToolGrants(tx)).filter(
            (g) =>
              g.toolKind === 'mcp' &&
              g.mcpServerId === mcpServerId &&
              (helperId !== null ? g.helperId === helperId : g.agentId === agent.id && g.helperId === null),
          );
          assertNoNativeNameCollision(server.name, [toolRef], [
            ...holderGrants.map((g) => mcpToolNameFromRef(g.toolRef, server.name)),
            toolRef,
          ]);
        }
      }
      // #2050 — a helper's grant is a subset of its agent's: refused unless the
      // helper belongs to this agent and the agent holds the tool itself.
      if (helperId !== null) {
        await assertHelperGrantHeldByAgent(l, agent, helperId, { toolKind, toolRef, mcpServerId }, tx);
      }
      const grant = await l.graph.createToolGrant({
        agentId: onAgent ? agent.id : null,
        helperId,
        toolKind,
        toolRef,
        mcpServerId,
      }, tx);
      if (grant.toolKind === 'mcp' && grant.mcpServerId) {
        await audit({
          action: 'mcp_server.agent_grant_change',
          target: 'mcp-server:' + grant.mcpServerId,
          before: null,
          after: mcpGrantAuditView(grant),
        });
      }
      return { id: `tool_grant:${grant.id}`, kind, source, target };
    }
    case 'helper':
    case 'schedule':
      // Helpers and schedules are created via their own POST endpoints; the
      // ownership edge is implicit. Return it idempotently for the canvas.
      return { id: `${kind}:${idAfter(target, target.split(':', 1)[0] ?? '')}`, kind, source, target };
    default:
      throw new ConfigValidationError(`unknown edge kind "${kind}"`);
  }
}

async function deleteEdge(
  l: Live,
  agent: AgentRow,
  id: string,
  kind: string,
  audit: ((entry: Omit<AuditEntryInput, 'actor'>) => Promise<void>) | undefined,
  tx: Transaction | undefined,
  /** Told the binding a `channel_bind` delete removed, inside the step. */
  onUnbound?: (removed: { channelType: string; channelKey: string; agentId: string }) => Promise<void>,
): Promise<void> {
  switch (kind) {
    case 'channel_bind': {
      const rest = id.slice('channel_bind:'.length);
      const sep = rest.indexOf(':');
      const channelType = sep >= 0 ? rest.slice(0, sep) : rest;
      const channelKey = sep >= 0 ? rest.slice(sep + 1) : '';
      // Only while the key still names this agent: a line left on an open
      // canvas after the room moved to another agent removes nothing, and
      // then there is nothing to audit and no access to end.
      const removed = await l.config.removeChannelBinding(channelType, channelKey, tx, { ofAgent: agent.id });
      if (removed) {
        await audit?.({
          action: 'channel.binding_change',
          target: channelType + ':' + channelKey,
          before: { agentId: removed.agentId },
          after: null,
        });
        await onUnbound?.({ channelType, channelKey, agentId: removed.agentId });
      }
      return;
    }
    case 'helper': {
      const helperId = id.slice('helper:'.length);
      const previous = audit ? (await l.graph.listAllHelpers(tx)).find((row) => row.id === helperId) : undefined;
      await l.graph.deleteHelper(helperId, tx);
      if (previous) {
        await audit?.({
          action: 'agent.helper_change',
          target: 'agent:' + previous.parentAgentId,
          before: helperAuditView(previous),
          after: null,
        });
      }
      return;
    }
    case 'skill':
      await l.graph.setHelperSkill(id.slice('skill:'.length), null, tx);
      return;
    case 'tool_grant': {
      const grantId = id.slice('tool_grant:'.length);
      const previous = audit ? (await l.graph.listAllToolGrants(tx)).find((row) => row.id === grantId) : undefined;
      await l.graph.deleteToolGrant(grantId, tx);
      if (previous?.toolKind === 'mcp' && previous.mcpServerId) {
        await audit?.({
          action: 'mcp_server.agent_grant_change',
          target: 'mcp-server:' + previous.mcpServerId,
          before: mcpGrantAuditView(previous),
          after: null,
        });
      }
      return;
    }
    case 'schedule':
      await l.graph.deleteSchedule(id.slice('schedule:'.length), tx);
      return;
    case 'working_mode': {
      const prefix = `working_mode:${agent.id}:`;
      const skillId = id.slice(prefix.length);
      if (!id.startsWith(prefix) || !isUuid(skillId)) {
        throw new ConfigValidationError('The working mode is not attached to this agent.');
      }
      await l.graph.removeWorkingMode(agent.id, skillId, tx);
      return;
    }
    default:
      throw new ConfigValidationError(`unknown edge kind "${kind}"`);
  }
}

// ── graph assembly ─────────────────────────────────────────────────────────

function assembleGraph(
  agent: AgentRow,
  bindings: readonly { channelType: string; channelKey: string }[],
  helpers: readonly HelperRow[],
  skills: readonly SkillRow[],
  grants: readonly ToolGrantRow[],
  servers: readonly McpServerRow[],
  schedules: readonly ScheduleRow[],
  registry: AgentRuntimeRegistry | undefined,
  workingModeLinks: readonly WorkingModeLinkRow[] = [],
  outOfService: ReadonlyMap<string, HelperOutOfService> = new Map(),
) {
  const mySubs = helpers.filter((s) => s.parentAgentId === agent.id);
  const myModeLinks = workingModeLinks.filter(
    (l) => l.agentId === agent.id,
  );
  const subIds = new Set(mySubs.map((s) => s.id));
  const myGrants = grants.filter(
    (g) =>
      (g.agentId && g.agentId === agent.id) ||
      (g.helperId && subIds.has(g.helperId)),
  );

  const edges: { id: string; kind: string; source: string; target: string }[] = [];
  for (const b of bindings) {
    edges.push({
      id: `channel_bind:${b.channelType}:${b.channelKey}`,
      kind: 'channel_bind',
      source: `channel:${b.channelType}:${b.channelKey}`,
      target: `agent:${agent.id}`,
    });
  }
  for (const s of mySubs) {
    edges.push({
      id: `helper:${s.id}`,
      kind: 'helper',
      source: `agent:${agent.id}`,
      target: `helper:${s.id}`,
    });
    if (s.skillId) {
      edges.push({
        id: `skill:${s.id}`,
        kind: 'skill',
        source: `helper:${s.id}`,
        target: `skill:${s.skillId}`,
      });
    }
  }
  for (const g of myGrants) {
    edges.push({
      id: `tool_grant:${g.id}`,
      kind: 'tool_grant',
      source: g.agentId ? `agent:${agent.id}` : `helper:${g.helperId}`,
      target: `tool:${g.toolRef}`,
    });
  }
  for (const sc of schedules) {
    edges.push({
      id: `schedule:${sc.id}`,
      kind: 'schedule',
      source: `schedule:${sc.id}`,
      target: `agent:${agent.id}`,
    });
  }
  // Wave 8 — working modes, attached straight to the Agent
  // (no helper in between).
  for (const l of myModeLinks) {
    edges.push({
      id: `working_mode:${agent.id}:${l.skillId}`,
      kind: 'working_mode',
      source: `agent:${agent.id}`,
      target: `skill:${l.skillId}`,
    });
  }

  return {
    agent: {
      ...agentNode(agent, registry),
      workingModeIds: myModeLinks.map((l) => l.skillId),
    },
    channels: bindings.map((b) => ({
      channelType: b.channelType,
      channelKey: b.channelKey,
      position: null,
    })),
    helpers: mySubs.map((s) => ({ ...helperNode(s), outOfService: outOfService.get(s.id) ?? null })),
    skills: skills.map(skillNode),
    tools: myGrants.map(toolGrantNode),
    mcpServers: servers.map(mcpNode),
    schedules: schedules.map(scheduleNode),
    edges,
  };
}

// ── node mappers ─────────────────────────────────────────────────────────────

/**
 * Map an `AgentRow` to the canvas `agent` node payload. Exported for unit
 * tests so the `effectiveModel` surface stays covered without spinning up
 * the express app.
 */
export function agentNode(a: AgentRow, registry: AgentRuntimeRegistry | undefined) {
  // Issue #296 acceptance #4 — surface the agent runtime model the registry
  // actually resolved for this Agent (per-Agent overlay applied to the
  // platform default). Absent when the registry has not yet built the Agent
  // (in-memory bootstrap / Agent disabled); UI then shows just the persisted
  // `modelRouting.main` as a hint.
  const built = registry?.get(a.slug)?.built;
  return {
    id: a.id,
    slug: a.slug,
    name: a.name,
    description: a.description,
    privacyProfile: a.privacyProfile,
    status: a.status,
    modelRouting: (a.modelRouting as Record<string, unknown> | null) ?? null,
    effectiveModel: built?.effectiveModel ?? null,
    // #1033 — the policy and what its fallback resolves to: an explicit ref
    // as `provider:model`, `auto` as the effective model, `none` as null.
    modelPolicy: a.modelPolicy ?? DEFAULT_MODEL_POLICY,
    effectiveFallback: effectiveFallbackOf(a.modelPolicy, built?.effectiveModel ?? null),
    position: a.canvasPosition ?? null,
    // ADR-0377 — grouping only; `null` = no area.
    area: a.area ?? null,
  };
}

function effectiveFallbackOf(
  policy: AgentRow['modelPolicy'],
  effectiveModel: string | null,
): string | null {
  const fallback = (policy ?? DEFAULT_MODEL_POLICY).fallback;
  if (fallback === 'none') return null;
  if (fallback === 'auto') return effectiveModel;
  return `${fallback.provider}:${fallback.model}`;
}

function mcpGrantAuditView(grant: ToolGrantRow) {
  return {
    agentId: grant.agentId,
    helperId: grant.helperId,
    toolName: grant.toolRef,
  };
}

function mcpServerAuditView(row: McpServerRow) {
  return {
    name: row.name,
    transport: row.transport,
    status: row.status,
    source: row.source,
    mcpSourceId: row.mcpSourceId,
    privacyBypass: row.privacyBypass,
    kgIngest: row.kgIngest,
    signInMode: row.signInMode,
  };
}

function helperAuditView(row: HelperRow) {
  return {
    id: row.id,
    skillId: row.skillId,
    model: row.model,
    status: row.status,
    maxTokens: row.maxTokens,
    maxIterations: row.maxIterations,
    instructionsSet: Boolean(row.systemPromptOverride),
  };
}

function helperNode(s: HelperRow) {
  return {
    id: s.id,
    parentAgentId: s.parentAgentId,
    name: s.name,
    skillId: s.skillId,
    model: s.model,
    maxTokens: s.maxTokens,
    maxIterations: s.maxIterations,
    systemPromptOverride: s.systemPromptOverride,
    status: s.status,
    position: s.position,
  };
}

function skillNode(s: SkillRow) {
  return {
    id: s.id,
    slug: s.slug,
    name: s.name,
    description: s.description,
    body: s.body,
    frontmatter: s.frontmatter,
    source: s.source,
    sourcePath: s.sourcePath,
    contentHash: s.contentHash,
    forkedFrom: s.forkedFrom,
  };
}

function toolGrantNode(g: ToolGrantRow) {
  return {
    id: g.id,
    agentId: g.agentId,
    helperId: g.helperId,
    toolKind: g.toolKind,
    toolRef: g.toolRef,
    mcpServerId: g.mcpServerId,
  };
}

interface McpToolVerdictField {
  readonly severity: Severity | null;
  readonly riskCodes: readonly string[];
  readonly notYetScanned: boolean;
  readonly acknowledged: boolean;
  readonly acknowledgementStale: boolean;
}

/** Decorates each server's `discoveredTools` entries with a `verdict` field
 *  (severity, flattened risk codes, acknowledgement state). Two bulk queries total, so
 *  list/graph renders stay O(1) in query count regardless of server count. */
async function withToolVerdicts(
  l: Live,
  servers: readonly McpServerRow[],
): Promise<readonly McpServerRow[]> {
  const hasTools = servers.some(
    (s) => Array.isArray(s.discoveredTools) && s.discoveredTools.length > 0,
  );
  if (!hasTools) return servers;
  const [verdicts, acknowledgements] = await Promise.all([
    l.graph.listMcpToolVerdicts(CURRENT_VERIFIER_VERSION),
    l.graph.listMcpToolVerdictAcknowledgements(CURRENT_VERIFIER_VERSION),
  ]);
  const vmap = new Map(verdicts.map((v) => [`${v.serverId}\0${v.toolName}`, v]));
  const amap = new Map(acknowledgements.map((a) => [`${a.serverId}\0${a.toolName}`, a]));
  return servers.map((s) => ({
    ...s,
    discoveredTools: (s.discoveredTools as ReadonlyArray<Record<string, unknown>>).map(
      (tool) => {
        const name = typeof tool['name'] === 'string' ? (tool['name'] as string) : '';
        const v = vmap.get(`${s.id}\0${name}`);
        const a = amap.get(`${s.id}\0${name}`);
        const acknowledgementValid = v !== undefined && a !== undefined && a.contentHash === v.contentHash;
        const verdict: McpToolVerdictField = v
          ? {
              severity: v.severity,
              riskCodes: flattenRiskCodes(v.riskCodes),
              notYetScanned: false,
              acknowledged: acknowledgementValid,
              acknowledgementStale: a !== undefined && !acknowledgementValid,
            }
          : { severity: null, riskCodes: [], notYetScanned: true, acknowledged: false, acknowledgementStale: false };
        return { ...tool, verdict };
      },
    ),
  }));
}

/**
 * Row → API node for an MCP server. Exported for unit tests (issue #541).
 *
 * `transportDeprecated` is derived from `DEPRECATED_MCP_TRANSPORTS`, never
 * hard-coded: the web-ui uses it to badge legacy rows without duplicating the
 * spec's deprecation list. Purely additive — the row's transport is returned
 * unchanged and no DB constraint moved.
 */
export function mcpNode(s: McpServerRow) {
  return {
    id: s.id,
    name: s.name,
    transport: s.transport,
    /** MCP 2026-07-28 deprecated this transport (see DEPRECATED_MCP_TRANSPORTS). */
    transportDeprecated: isDeprecatedMcpTransport(s.transport),
    endpoint: s.endpoint,
    status: s.status,
    lastDiscoveredAt: s.lastDiscoveredAt ? s.lastDiscoveredAt.toISOString() : null,
    discoveredTools: s.discoveredTools,
    /** #1916 — outcome of the last security re-scan (button or periodic). */
    lastScanAt: s.lastScanAt ? s.lastScanAt.toISOString() : null,
    lastScanError: s.lastScanError ?? null,
    /** Per-server identity sign-in mode (W0-1, D2) — the mode every assignment
     *  of this server acts under, resolved at dispatch by `resolveMcpUserKey`. */
    signInMode: s.signInMode,
    source: s.source,
    mcpSourceId: s.mcpSourceId,
    license: s.license,
    author: s.author,
    sourceUrl: s.sourceUrl,
    privacyBypass: s.privacyBypass,
    kgIngest: s.kgIngest,
    /** ADR-0418 — the curated catalog entry the server was created from. */
    catalogId: s.catalogId ?? null,
    /** ADR-0418 — reserved for plugins with a granted tool list. */
    pluginOnly: s.pluginOnly === true,
    // Declared config fields, derived from endpoint/header placeholders when the
    // administrator hasn't saved a schema yet (epic #459).
    configSchema:
      s.transport !== 'stdio'
        ? reconcileConfigSchema(s.endpoint, s.headers, s.configSchema).schema
        : s.configSchema.length > 0
          ? s.configSchema
          : deriveMcpConfigSchema(s.endpoint, s.headers),
    /** #2529 / ADR-0402 — stored stdio config keys the spawn check refuses
     *  (saved before the check, or imported). Once such a key has a value the
     *  server does not start, and the config form cannot be saved until the
     *  administrator removes the field. Always empty for http/sse. */
    refusedEnvKeys: stdioRefusedEnvKeys(s),
  };
}

/** #2529 / #2906 — the stored stdio config keys the spawn check refuses, with why. */
export function stdioRefusedEnvKeys(
  s: Pick<McpServerRow, 'transport' | 'configSchema' | 'endpoint'>,
): Array<{ key: string; reason: 'reserved' | 'invalid' }> {
  if (s.transport !== 'stdio') return [];
  return s.configSchema.flatMap((f) => {
    const reason = storedStdioEnvKeyRefusal(f.key, s.endpoint);
    return reason ? [{ key: f.key, reason }] : [];
  });
}

function scheduleNode(s: ScheduleRow) {
  return {
    id: s.id,
    agentId: s.agentId,
    cron: s.cron,
    timezone: s.timezone,
    payload: s.payload,
    status: s.status,
    lastRunAt: s.lastRunAt ? s.lastRunAt.toISOString() : null,
    until: s.until ? s.until.toISOString() : null,
  };
}

// Single source of truth for row → connect config (substitutes non-secret
// `{key}` placeholders from row.config); epic #459.
const toMcpConfig = mcpRowToConfig;

// ── helpers ─────────────────────────────────────────────────────────────────

/** `channel:<type>:<key>` where key may itself contain ':'. */
function parseChannel(source: string): { channelType: string; channelKey: string } {
  const rest = source.startsWith('channel:') ? source.slice('channel:'.length) : source;
  const sep = rest.indexOf(':');
  if (sep < 0) throw new ConfigValidationError(`malformed channel node id "${source}"`);
  return { channelType: rest.slice(0, sep), channelKey: rest.slice(sep + 1) };
}

function idAfter(nodeIdStr: string, prefix: string): string {
  const p = `${prefix}:`;
  return nodeIdStr.startsWith(p) ? nodeIdStr.slice(p.length) : nodeIdStr;
}

async function reload(l: Pick<Live, 'registry'>): Promise<unknown> {
  if (!l.registry) return undefined;
  try {
    return await l.registry.reload();
  } catch {
    return undefined;
  }
}

function fail(res: Response, err: unknown): void {
  // #2060 — a moderator is refused helpers, tool grants, working modes
  // and schedules; one mapping for all of them.
  if (respondModeratorRefusal(res, err)) return;
  // #2050 — a refused helper write carries a stable code the UI explains.
  if (err instanceof HelperRefusalError) {
    res.status(409).json({ error: 'helper_refused', code: err.code, message: err.message });
    return;
  }
  if (err instanceof ConfigValidationError) {
    res.status(409).json({
      error: 'config_validation',
      code: err.reason ?? 'config_validation',
      message: err.message,
      ...(err.params ? { params: err.params } : {}),
    });
    return;
  }
  answerInternalError(res, { code: 'internal', text: failedText(res), extra: { error: 'internal' } }, err, 'agent-builder');
}

function sendRefusal(res: Response, refusal: McpInputRefusal): void {
  res.status(refusal.status).json({
    error: refusal.error,
    code: refusal.code,
    message: refusal.message,
  });
}

/** A registry URL: parses, http(s), has a host. No placeholders here. */
function isHttpSourceUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '';
  } catch {
    return false;
  }
}

function msg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Express 5 types `req.params[x]` / `req.query[x]` as `string | string[]`.
 * Coerce to a single string (first element of an array, else empty) so route
 * handlers can pass them to string-typed store methods.
 */
function str(v: unknown): string {
  if (typeof v === 'string') return v;
  if (Array.isArray(v) && typeof v[0] === 'string') return v[0];
  return '';
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for a canonical UUID string — guards `:id` routes against non-UUID input. */
/** The server of a config or header save was deleted before the save's step. */
class McpServerGoneError extends Error {
  constructor() {
    super('the MCP server no longer exists');
    this.name = 'McpServerGoneError';
  }
}

function isUuid(v: string): boolean {
  return UUID_RE.test(v);
}

/**
 * Reject empty / path-like resource names at the boundary. Resources are DB
 * blobs today, but a stored `../x` name would become a path-traversal write if
 * the future runtime materializes them as files — cheaper to guard now.
 */
function isSafeResourceName(name: string): boolean {
  const n = name.trim();
  return n.length > 0 && !n.includes('/') && !n.includes('\\') && !n.includes('..');
}
