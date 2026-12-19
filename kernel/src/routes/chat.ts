import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  ANSWER_VERBOSITY_LEVELS,
  CHAT_TURN_ERROR_STAGES,
  ChatTurnError,
  formatPrincipal,
  isNoReply,
  isChatTurnError,
  logNoReplyDrop,
  makePrincipal,
  parseAgentCommand,
  suppressNoReplyStream,
  type AgentCommand,
  type ChatTurnErrorStage,
  type StoredTurnAttachment,
} from '@idaria/channel-sdk';
import { SYSTEM_SPEAKER, type AgentSpeaker, type SystemNotice } from '@idaria/plugin-api';
import {
  ChatMirrorTrace,
  MAX_STEER_LENGTH,
  degradedTurnStatus,
  isTurnTimeZone,
  mcpInputReplyLabel,
  parseMcpInputReply,
  recordTurnFailure,
  recordTurnSuccess,
  runGeneratorWithChatMirrorTrace,
  runWithChatMirrorTrace,
  steeringBus,
  today,
  turnContext,
  turnFailureCauseOf,
  webAccountOrigin,
} from '@idaria/orchestrator';
import type {
  AskObserver,
  AttachmentBindingStore,
  ChatAgent,
  ChatSessionStore,
  TurnContextValue,
  WebSessionAccount,
} from '@idaria/orchestrator';

import type { AgentResolver } from '../agents/resolveAgentForTool.js';
import { sessionAccountIdOf } from '../auth/sessionAccount.js';
import {
  chatSessionRefusal,
  chatSessionUse,
  chatViewer,
  type ChatSessionUse,
  type LegacyChatOwner,
} from './chatSessionAccess.js';
import { resolveTurnUploads, WEB_CHAT_UPLOADS_PER_TURN, type ChatUploadKeys } from './chatUploads.js';
import { sessionIdentity } from '../auth/sessionIdentity.js';
import { recordForeignToolCall } from '../platform/foreignToolMetrics.js';
import type { ManageRoutineContext } from '../plugins/routines/manageRoutineTool.js';
import { routineTurnContext } from '../plugins/routines/routineTurnContext.js';
import { routineDeliveriesHint } from '../plugins/routines/routineDeliveryContext.js';
import {
  WEB_ROUTINE_CHANNEL,
  webChatRef,
} from '../plugins/routines/webChatProactiveSender.js';

import { installWebSessionAccounts } from '@idaria/orchestrator/dist/toolAccessScope.js';
import type { KernelBuiltMarker } from '@idaria/orchestrator/dist/kernelBuilt.js';
import { sessionOf } from '../auth/requestIdentity.js';
import { CHAT_STOP_WAIT_MS, RunningChatTurns } from './chatTurnStop.js';

/** #2716 / ADR 0442 — the web chat routes' slot of the session-account opener, taken when this module loads. */
const webSessionAccountsFor = installWebSessionAccounts('chatRoutes');

const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const AGENT_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/**
 * Heartbeat cadence for `/chat/stream`. Mirrors the builder route's 2s pulse
 * (see BUILDER_HEARTBEAT_INTERVAL_MS in builderAgent.ts) so the front-ends
 * can share the liveness-rendering thresholds.
 */
const CHAT_HEARTBEAT_INTERVAL_MS = 2000;

const ChatRequestSchema = z.object({
  // #2336 — may be empty when the message carries uploads (checked below).
  message: z.string(),
  /** Optional free-form scope for transcript bucketing — e.g. 'cli-john'. */
  scope: z.string().min(1).max(120).optional(),
  /**
   * Optional persisted chat-tab id. When present it becomes the agent runtime's
   * sessionScope directly (no `http-` prefix), so the knowledge graph maps each
   * tab to exactly one Session node. Explicit `scope` still wins if both are
   * set — the caller is overriding session correlation for debug reasons.
   */
  sessionId: z
    .string()
    .regex(SESSION_ID_RE, 'sessionId must match [A-Za-z0-9_-]{1,80}')
    .optional(),
  /**
   * Phase A — optional Agent slug. Only the FIRST turn of a session
   * uses this; subsequent turns reuse the snapshotted slug. Sending a
   * different slug than the pinned one ⇒ 409 agent_mismatch.
   */
  agentSlug: z
    .string()
    .regex(AGENT_SLUG_RE, 'agentSlug must be lowercase-kebab')
    .optional(),
  /**
   * Phase 3 — answer-size pick for THIS turn only ("Kürzer" / "Mehr Details"
   * re-asking the same question). Validated against the closed scale here
   * and parsed again by the kernel; `null`/absent = the configured level.
   */
  answerVerbosity: z.enum(ANSWER_VERBOSITY_LEVELS).optional(),
  /**
   * #2336 (ADR-0310) — files uploaded to this chat through
   * `POST /api/chat/uploads` that this message carries. Only references:
   * the kernel checks each key against its chat binding and states name and
   * type itself (`resolveTurnUploads`). Requires `sessionId`.
   */
  attachments: z
    .array(
      // Only the key: name, type and size are the kernel's, not the request's.
      z.object({ storageKey: z.string().min(1).max(512) }),
    )
    .max(WEB_CHAT_UPLOADS_PER_TURN)
    .optional(),
}).refine(
  (body) => body.message.trim().length > 0 || (body.attachments?.length ?? 0) > 0,
  { message: 'message must be a non-empty string', path: ['message'] },
);

/**
 * The agent runtime `sessionScope` for an HTTP turn.
 *
 * W5 memory-ACL (#860), coordinator decision 1 — the scope is never a memory
 * partition. Since #1774 (ADR-0182) the turn's origin comes from the signed-in
 * account instead (`webTurnOrigin`), never from what this function returns.
 *
 * The scopes this function returns (`http-<scope>`, a client-chosen
 * `sessionId`, or the shared literal `'http-default'`) are transcript-bucketing
 * labels supplied by the CALLER. Deriving a memory partition from them would
 * hand any API client the ability to name — and therefore to read — another
 * caller's memory tier by sending its scope string, and `'http-default'` would
 * make one shared tier out of every unlabelled turn. An API caller gets no
 * implicit team or channel memory; when a genuine tenant identity exists on
 * this surface it has to be resolved from the authenticated principal and
 * passed as an explicit `origin`, which is a change to make deliberately, not
 * to inherit from a debug label.
 */
function resolveScope(
  parsed: { readonly scope?: string | undefined; readonly sessionId?: string | undefined },
  req: Request,
): string {
  // #2291 (ADR-0180 residual) — a debug `scope` and the unlabelled bucket are bound to
  // the signed-in account like a chat is: another account sending the same
  // label lands in its own bucket, so it neither steers this account's turn
  // nor shares its transcript or attachment bindings. A `sessionId` is a
  // stored chat, checked by `chatSessionUse` instead. Without an account
  // (an API caller without a session) the labels stay as they were. The
  // account comes FIRST: `sanitizeScope` cuts transcript and graph keys at 80
  // characters, and a long label must not cut the account off.
  const account = accountBucketPrefix(req);
  if (parsed.scope) return `http-${account}${parsed.scope}`;
  if (parsed.sessionId) return parsed.sessionId;
  return account ? `http-${account}default` : 'http-default';
}

/**
 * `<account>~` for a signed-in session, `''` otherwise. The account is the
 * session's `sub` (`users.id`), the same key that owns a chat (`chatViewer`,
 * ADR-0180), so a label binds exactly like a chat does.
 */
function accountBucketPrefix(req: Request): string {
  const account = chatViewer(req);
  return account && USER_ID_RE.test(account) ? `${account}${ACCOUNT_BUCKET_SEPARATOR}` : '';
}

/** Separates a caller label from the owning account in an HTTP turn bucket. */
const ACCOUNT_BUCKET_SEPARATOR = '~';

/**
 * Mid-turn steering request. Same `scope`/`sessionId` correlation fields as a
 * chat turn (so it resolves to the identical session scope via `resolveScope`),
 * plus the message to inject into the live turn.
 */
const SteerRequestSchema = z.object({
  message: z.string().min(1, 'message must be a non-empty string').max(MAX_STEER_LENGTH),
  scope: z.string().min(1).max(120).optional(),
  sessionId: z
    .string()
    .regex(SESSION_ID_RE, 'sessionId must match [A-Za-z0-9_-]{1,80}')
    .optional(),
});

/** Stop request: the same correlation fields as a turn, so it names the same session scope. */
const StopRequestSchema = z.object({
  scope: z.string().min(1).max(120).optional(),
  sessionId: z
    .string()
    .regex(SESSION_ID_RE, 'sessionId must match [A-Za-z0-9_-]{1,80}')
    .optional(),
});

const USER_ID_RE = /^[A-Za-z0-9_.:@-]{1,128}$/;

/**
 * The turn's user: the session's canonical idaria user id, the cluster-root id
 * `ingestRun` expects. Nothing the caller sends names a user (ADR 0449). Absent
 * when the session carries no such id: the turn then has no user.
 */
function sessionUserId(req: Request): string | undefined {
  const id = sessionOf(req)?.idaria_user_id;
  return id && USER_ID_RE.test(id) ? id : undefined;
}

/**
 * #2379 / ADR-0350 — the cookie the web UI mirrors the browser's IANA zone
 * into (`web-ui/app/_lib/timeZone.ts`, `TIME_ZONE_COOKIE`). The same-origin
 * `/bot-api` proxy forwards it with every request.
 */
export const WEB_TIME_ZONE_COOKIE = 'idaria-tz';

/**
 * #2379 / ADR-0350 — the speaker's zone for a web chat turn: the browser's
 * zone from {@link WEB_TIME_ZONE_COOKIE} when it is a valid IANA zone, else
 * nothing (the turn then runs in the instance zone, `PROACTIVE_TIMEZONE`). Only the sender's own
 * clock; it grants nothing.
 */
export function webTurnTimeZone(req: Request): { userTimeZone?: string } {
  const raw: unknown = (req.cookies as Record<string, unknown> | undefined)?.[WEB_TIME_ZONE_COOKIE];
  return isTurnTimeZone(raw) ? { userTimeZone: raw } : {};
}

/**
 * #1774 (ADR-0182) — the turn's origin: the signed-in account's one-person
 * room, from the session's canonical idaria user id only (never the scope or
 * the `sessionId`, which the caller picks).
 * Absent without such a session: the turn stays context-free.
 */
export function webTurnOrigin(req: Request): { origin?: ReturnType<typeof webAccountOrigin> } {
  const id = sessionUserId(req);
  if (!id) return {};
  // #2593 — who spoke, for `NativeToolCallContext.callerUserRef`: the signed-in account
  // (the same id the turn's `userId` and principal already carry) with its display name,
  // so a plugin can name the person it acts for (ADR-0032). Never the e-mail or an id
  // as the name: a profile name that is one is left out, and the plugin falls back to
  // a neutral phrase.
  const displayName = webDisplayName(req);
  return {
    origin: {
      ...webAccountOrigin(id),
      speaker: { kind: WEB_SPEAKER_KIND, id, ...(displayName ? { displayName } : {}) },
    },
  };
}

/** #2593 — the user kind a web-chat speaker carries in `callerUserRef`. */
const WEB_SPEAKER_KIND = 'idaria-user';

/** #2593 — the session's display name, unless it is empty or an address/id in disguise. */
function webDisplayName(req: Request): string | undefined {
  const session = sessionOf(req);
  const name = typeof session?.display_name === 'string' ? session.display_name.trim() : '';
  if (name === '' || name.includes('@')) return undefined;
  const lower = name.toLowerCase();
  if (lower === session?.sub?.toLowerCase() || lower === session?.idaria_user_id?.toLowerCase()) return undefined;
  return name.slice(0, 256);
}

/**
 * ADR 0424 §4 — the session's account (`users.id`, claim `uid`) bound to its
 * User-Cluster id, the one `webTurnOrigin` names the turn's room by. The
 * turn's reader for access scopes: an administrator when it is active and
 * stands. Absent when the session names no account or no cluster: then no
 * administrator.
 */
function webSessionAccountOf(req: Request): WebSessionAccount | undefined {
  const accountId = sessionAccountIdOf(req);
  const clusterId = sessionUserId(req);
  if (!accountId || !clusterId) return undefined;
  return { accountId, clusterId };
}

/**
 * W4-1 — the missing `mcpUserKey` PRODUCER for the HTTP chat paths.
 *
 * Migration 0031 made MCP sign-in mode explicit per server. A `per_user` server
 * resolves its OAuth token under the CALLER's identity, which the auth provider
 * in `src/index.ts` reads as `turnContext.current()?.mcpUserKey`. The MCP
 * discover route set that; the chat routes never did, so every `per_user`
 * server was unreachable from chat: no token was sent, the audit row recorded
 * the literal `unresolved`, and the turn failed closed with
 * `signInBlockedMessage`. New servers default to `per_user`, so every
 * newly-created server was broken out of the box.
 *
 * The scope established here is the OUTER one; the agent runtime opens its own
 * turn scope and carries `mcpUserKey` over from this parent.
 *
 * Two deliberate non-decisions:
 *
 *  - The value is `sessionIdentity(req)`, NOT `sessionUserId(req)`: the latter
 *    is the knowledge-graph cluster id, and `mcpUserKey` is the OAuth-shaped
 *    identity the token table is actually keyed on.
 *  - When no identity resolves, `mcpUserKey` is left UNSET. There is no
 *    fallback. A `per_user` server then fails closed exactly as W0-1 intends;
 *    inventing a substitute is the confused deputy that fix closed.
 */
/**
 * #1756 — the labelled block of the chat's recent routine deliveries, or
 * undefined (no saved chat, no store, none delivered). A store failure only
 * loses the block, never the turn.
 */
async function routineDeliveriesFor(
  options: Pick<CreateChatRouterOptions, 'getChatSessionStore' | 'chatSessionStore' | 'timeZone'>,
  sessionId: string | undefined,
): Promise<string | undefined> {
  const store = options.getChatSessionStore?.() ?? options.chatSessionStore;
  if (!sessionId || !store) return undefined;
  const session = await store.get(sessionId).catch(() => null);
  return session ? routineDeliveriesHint(session.messages, options.timeZone) : undefined;
}

function chatTurnContext(
  req: Request,
  sessionScope: string,
  uploads: readonly StoredTurnAttachment[] = [],
  abortSignal?: AbortSignal,
  steeringTicket?: string,
): TurnContextValue {
  const identity = sessionIdentity(req);
  return {
    // The person's stop (`POST /chat/stop`, a chat reset); both runtimes
    // carry it into their own turn scope.
    ...(abortSignal ? { abortSignal } : {}),
    ...(steeringTicket !== undefined ? { steeringTicket } : {}),
    // #2336 — the turn's own uploads, so `read_attachment` and
    // `transcribe_recording` are offered on this web turn (both runtimes read
    // it from here; the agent runtime also sets it on its inner scope).
    ...(uploads.length > 0 ? { turnUploadKeys: new Set(uploads.map((u) => u.storageKey)) } : {}),
    // Placeholder ids: the agent runtime overwrites both in its own inner turn
    // scope and carries only `mcpUserKey` across. Kept descriptive so a stray
    // log line from this scope is still attributable.
    turnId: `http-chat-${sessionScope}`,
    // #1921 — a tool that runs in this scope (subscription CLI, fast lane)
    // is not audited under the placeholder.
    turnIdIsPlaceholder: true,
    turnDate: today(),
    ...(identity ? { mcpUserKey: identity } : {}),
  };
}

/**
 * #2336 (ADR-0310) — the uploads this turn carries, checked against their chat
 * binding, or `undefined` after answering 400. Only a turn in a stored chat
 * (`sessionId` without a debug `scope`) carries uploads: the binding is to
 * the chat, and a turn bucketed elsewhere could not read them.
 */
async function turnUploadsFor(
  res: Response,
  body: z.infer<typeof ChatRequestSchema>,
  options: CreateChatRouterOptions,
): Promise<{ stored: StoredTurnAttachment[]; userMessage: string } | undefined> {
  const result = await resolveTurnUploads(
    body.attachments,
    body.scope ? undefined : body.sessionId,
    options.attachmentBindings,
    options.chatUploadKeys,
  );
  if (!result.ok) {
    res.status(result.refusal.status).json({ code: result.refusal.code, message: result.refusal.message });
    return undefined;
  }
  return { stored: result.stored, userMessage: `${body.message}${result.modelBlock}` };
}

/** The turn-input fields of a turn's uploads. */
function uploadTurnFields(stored: readonly StoredTurnAttachment[]): { storedAttachments?: StoredTurnAttachment[] } {
  return stored.length > 0 ? { storedAttachments: [...stored] } : {};
}

/**
 * OM-82 (#993, #1016) — the missing PRODUCER of the routines principal.
 *
 * `#993` taught the loopback dispatch to restore the caller's async context
 * across the CLI process boundary and `#1016` taught it to refuse a stale one.
 * Both hardened the transport of a value the HTTP chat route never installed:
 * at the time, the only writer of `routineTurnContext` in the whole tree was
 * `RoutinesIntegration.captureRoutineTurn`, which only the out-of-tree Teams
 * adapter calls. So on the web chat `routineTurnContext.current()` was
 * `undefined` for the entire turn and `manage_routine` refused every action.
 *
 * #1086 closed the same gap for channel plugins, in `CoreApi.handleTurnStream`.
 * This producer stays: the web chat is an HTTP route, not a channel plugin, and
 * it does not go through that method. It also resolves a principal the core
 * cannot — the server-side session, see below.
 *
 * Returns `undefined` when no principal resolved. That is deliberate: the
 * `#1016` owner guard REFUSES a dispatch whose restored context has a userId
 * the turn does not, so installing an anonymous context would turn a graceful
 * "no user context" into a hard guard failure.
 *
 * The identity is the SESSION's: `manage_routine` scopes `pause` / `resume` /
 * `delete` to the context's `(tenant, userId)` (#1025), so nothing the caller
 * sends may name it.
 *
 * #1071 — the channel is `'web'`, which the kernel backs with the web chat's
 * own proactive sender (`webChatProactiveSender.ts`, registered with the
 * routines feature when Postgres is configured): a routine created here
 * delivers its output into the chat it was created in. Without Postgres the
 * routines feature — and so `manage_routine` — is not wired at all.
 *
 * #1598 — `agentSlug` is the agent runtime the turn resolved to (pinned
 * snapshot, request slug or platform fallback). `manage_routine` refuses
 * `create` without it whenever an agent runtime registry is wired, which is
 * every real deployment — so omitting it made web-chat routines impossible.
 */
function httpRoutineContext(
  req: Request,
  body: z.infer<typeof ChatRequestSchema>,
  agentSlug: string,
): ManageRoutineContext | undefined {
  const userId = sessionOf(req)?.idaria_user_id;
  if (!userId || !USER_ID_RE.test(userId)) return undefined;
  return {
    tenant: process.env['GRAPH_TENANT_ID'] ?? 'default',
    userId,
    channel: WEB_ROUTINE_CHANNEL,
    // #1071 — the delivery handle names the persisted chat the web sender
    // appends the routine's output to. The sessionId is captured only when it
    // IS the turn's scope: under a debug `scope` the turn is bucketed
    // elsewhere, and without a sessionId there is no chat to deliver into —
    // the web sender then refuses `create` with a message saying so.
    chatRef: webChatRef(
      resolveScope(body, req),
      body.scope ? undefined : body.sessionId,
    ),
    // Cold-start outreach to OTHER people is a channel-governance decision; the
    // web chat has no such governance source, so it stays closed.
    canTargetOthers: false,
    agentSlug,
  };
}

/** Run `fn` under the routines principal when one resolved, unchanged otherwise. */
function withRoutinePrincipal<T>(
  ctx: ManageRoutineContext | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  return ctx ? routineTurnContext.run(ctx, fn) : fn();
}

/**
 * NDJSON framing: one JSON event per line. Easier to parse than SSE, works
 * with a plain fetch+ReadableStream on the browser side, and survives any
 * reverse proxy that handles chunked responses correctly.
 */
/**
 * #1008 — is this `tool_use` event flagged foreign?
 *
 * Read structurally rather than off the `ChatStreamEvent` union on purpose.
 * The flag is set by `cliChatAgent` and declared on the channel-sdk event
 * type, but this route resolves that type through the built package: a tree
 * whose `dist/` predates the declaration would fail to compile against a
 * direct `event.foreign`, which is a build-order accident, not a contract
 * change. The wire contract is "the property is present and true", and that
 * is exactly what this asks.
 */
function isForeignToolUse(event: object): boolean {
  return (event as { foreign?: unknown }).foreign === true;
}

function writeEvent(res: Response, event: unknown): void {
  res.write(`${JSON.stringify(event)}\n`);
}

export interface CreateChatRouterOptions {
  /** ADR 0447 rule 2 — the kernel's marker; without it the routes state no web session account and refuse the turn (rule 4). */
  readonly markKernelBuilt?: KernelBuiltMarker;
  /** #1756 — the zone routine delivery times are named in (`PROACTIVE_TIMEZONE`). */
  timeZone?: string;
  /**
   * The running streamed turns `POST /chat/stop` and the chat reset stop.
   * Absent: the router keeps its own list (tests), and only its stop route
   * reaches the turns.
   */
  runningTurns?: RunningChatTurns;
  /** Resolves tool names to installed-agent metadata so `tool_use` events
   *  carry agent pills for the UI. Optional — when absent (e.g. in tests),
   *  events are forwarded unchanged. */
  agentResolver?: AgentResolver;
  /**
   * #2055 — the management layer's decision for one web chat turn: the
   * agent that answers (explicitly chosen, else the sender's default agent
   * for the web channel), or the `system` notice the sender gets instead.
   * Never another agent.
   */
  routeTurn: (request: WebRouteRequest) => WebRouteResult;
  /**
   * #2055 — carries out `/agent <name>`, `/agent`, `/agents` typed in the web
   * chat: stores the sender's selection for this chat and returns
   * the `system` notice. Absent: the command is ordinary text.
   */
  handleAgentCommand?: (command: AgentCommand, request: Omit<WebRouteRequest, 'explicitSlug'>) => Promise<SystemNotice>;
  /** OM-76 (#996) — is ANY Agent active right now? When this answers `false`
   *  the 503 carries `no_agents_active` instead of `agent_unavailable`: the
   *  requested slug is not "deleted or disabled", there simply is no
   *  agent running (none exists or is enabled, or no LLM provider). The UI
   *  must not offer "re-bind to default" in that state — the default is the
   *  very thing that is missing. Optional so older mounts keep the old code. */
  hasActiveAgents?: () => boolean;
  /** #2314 — the id of the live agent holding `slug`, or undefined. A
   *  session pinned to another id was opened with a deleted agent whose slug
   *  was reused; its turns are refused (503 `agent_unavailable`). */
  agentIdForSlug?: (slug: string) => string | undefined;
  /** #2336 (ADR-0310) — the attachment binding store the uploads a turn
   *  names are checked against. Absent: a turn with uploads is refused. */
  attachmentBindings?: AttachmentBindingStore;
  /** The storage keys of the uploads a chat still keeps. A deleted chat or
   *  upload keeps none. Absent: a turn with uploads is refused. */
  chatUploadKeys?: ChatUploadKeys;
  /** Phase A — chat session store, for snapshot capture on the first
   *  turn of a session. */
  chatSessionStore?: ChatSessionStore;
  /** Live resolver for the chat session store. Preferred over the static
   *  `chatSessionStore` so the store is picked up when the agent runtime
   *  plugin publishes it post-boot (LLM-access-page key entry) without a
   *  restart. Falls back to `chatSessionStore` when absent. */
  getChatSessionStore?: () => ChatSessionStore | undefined;
  /** #1762 — owner of chats written before owners existed (`chatSessionAccess.ts`). */
  legacyChatOwner?: LegacyChatOwner;
  /** Phase A — builds a SessionConfigSnapshot for a given Agent slug.
   *  Same shape as `AgentRuntimeRegistry.snapshotForAgent`. */
  snapshotForAgent?: (slug: string) =>
    | {
        agentSlug: string;
        agentId?: string;
        pluginIds: string[];
        toolIds: string[];
        memoryScope: string[];
        capturedAt: number;
      }
    | undefined;
}

/** #2055 — what the chat route asks the management layer. */
export interface WebRouteRequest {
  /** The agent the chat is pinned to or the sender chose. */
  readonly explicitSlug?: string;
  /** The sender, `user:<id>`. */
  readonly principal?: string;
  /** The chat: `session:<id>`, or the shared HTTP scope. */
  readonly chatKey: string;
  readonly locale?: string;
}

export type WebRouteResult =
  | {
      readonly kind: 'agent';
      readonly chatAgent: ChatAgent;
      readonly slug: string;
      readonly speaker: AgentSpeaker;
    }
  | { readonly kind: 'notice'; readonly notice: SystemNotice };

type ResolvedTurn =
  | { readonly kind: 'agent'; readonly chatAgent: ChatAgent; readonly effectiveSlug: string; readonly speaker: AgentSpeaker }
  | { readonly kind: 'notice'; readonly notice: SystemNotice };

/**
 * #2055 — `/agent …` typed in the web chat is the management layer's, never
 * an agent turn, and never pins the session. Choosing or clearing an agent
 * also releases the session's pin, so the next message routes by the new
 * selection (explicit addressing would otherwise keep the old agent).
 */
async function handleWebAgentCommand(
  req: Request,
  message: string,
  sessionId: string | undefined,
  options: CreateChatRouterOptions,
): Promise<SystemNotice | undefined> {
  const command = options.handleAgentCommand ? parseAgentCommand(message) : undefined;
  if (!command || !options.handleAgentCommand) return undefined;
  const principal = webPrincipal(req);
  const notice = await options.handleAgentCommand(command, {
    ...(principal ? { principal } : {}),
    chatKey: sessionId ? `session:${sessionId}` : 'http-default',
    locale: webLocale(req),
  });
  const sessionStore = options.getChatSessionStore?.() ?? options.chatSessionStore;
  const changed = notice.code === 'agent_selected' || notice.code === 'agent_selection_cleared';
  if (changed && sessionId && sessionStore) {
    try {
      await sessionStore.clearSnapshot(sessionId);
    } catch (err) {
      // #2875 — the selection has already changed; an unreadable stored chat
      // has no readable pin to release, so the confirmation still stands.
      // The client's next PUT rewrites the document without one.
      if (!(err instanceof SyntaxError)) throw err;
    }
  }
  return notice;
}

/** The web channel's type in the routing tables (default-agent entries, availability). */
export const WEB_CHANNEL_TYPE = 'web';

/**
 * #2055 — the sender as a principal. The e-mail first, the way channel
 * plugins name a person, so a default-agent entry for `user:anna@co.com`
 * matches Anna in the web chat and in Teams alike.
 */
function webPrincipal(req: Request): string | undefined {
  const ref = sessionOf(req)?.email || sessionOf(req)?.sub;
  const principal = ref ? makePrincipal('user', ref) : undefined;
  return principal ? formatPrincipal(principal) : undefined;
}

function webLocale(req: Request): string {
  return req.acceptsLanguages('de', 'en') || 'de';
}

/**
 * OM-76 — the registry holds no running agent. Two causes look the same from
 * here: no agent exists or is enabled, or no LLM provider is assigned to it.
 * The message names both, never only one of them.
 */
export const NO_AGENTS_ACTIVE_MESSAGE =
  'no agent is active: create or enable an agent under Agents, and make sure an LLM provider (API key or subscription CLI) is assigned under LLM access.';

/**
 * Phase A / #2055 — per-request agent resolution. Returns the agent that
 * answers, the `system` notice the sender gets instead, or sends an HTTP
 * error and returns `undefined`. The caller uses the returned slug to capture
 * a snapshot on the first turn.
 */
async function resolveAgentForRequest(
  req: Request,
  res: Response,
  requestSlug: string | undefined,
  sessionId: string | undefined,
  options: CreateChatRouterOptions,
  message: string,
  /** Runs once the caller may use the chat, before any other work. */
  onOwned?: () => void,
): Promise<ResolvedTurn | undefined> {
  // #1762 — a turn in another account's chat would read its tail, pin its
  // agent and append to it. It answers like a missing chat.
  if (sessionId && refuseChatUse(res, await ownChatUse(req, sessionId, options), sessionId)) {
    return undefined;
  }
  onOwned?.();
  const commandNotice = await handleWebAgentCommand(req, message, sessionId, options);
  if (commandNotice) return { kind: 'notice', notice: commandNotice };

  // 1. If session has a pinned snapshot, use it (and reject mismatches).
  let pinnedSlug: string | undefined;
  const sessionStore = options.getChatSessionStore?.() ?? options.chatSessionStore;
  if (sessionId && sessionStore) {
    const session = await sessionStore.get(sessionId);
    pinnedSlug = session?.snapshot?.agentSlug;
    if (pinnedSlug && requestSlug && requestSlug !== pinnedSlug) {
      res.status(409).json({
        error: 'agent_mismatch',
        message: `session ${sessionId} is pinned to "${pinnedSlug}" — request slug "${requestSlug}" rejected`,
        pinned_slug: pinnedSlug,
      });
      return undefined;
    }
    // #2314 (ADR-0218) — the pinned agent was deleted and a new agent took
    // its slug: the old tab must not talk to the new agent with the old
    // transcript. The web chat shows its recovery banner for this answer.
    const pinnedId = session?.snapshot?.agentId;
    if (pinnedSlug && pinnedId && options.agentIdForSlug) {
      const liveId = options.agentIdForSlug(pinnedSlug);
      if (liveId !== undefined && liveId !== pinnedId) {
        res.status(503).json({
          error: 'agent_unavailable',
          reason: 'agent_deleted',
          message: `the agent this chat was opened with was deleted; "${pinnedSlug}" is now another agent`,
          slug: pinnedSlug,
        });
        return undefined;
      }
    }
  }

  if (options.hasActiveAgents?.() === false) {
    res.status(503).json({
      error: 'no_agents_active',
      message: NO_AGENTS_ACTIVE_MESSAGE,
    });
    return undefined;
  }

  const explicitSlug = pinnedSlug ?? requestSlug;
  const principal = webPrincipal(req);
  const routed = options.routeTurn({
    ...(explicitSlug ? { explicitSlug } : {}),
    ...(principal ? { principal } : {}),
    chatKey: sessionId ? `session:${sessionId}` : 'http-default',
    locale: webLocale(req),
  });
  if (routed.kind === 'notice') return routed;
  return { kind: 'agent', chatAgent: routed.chatAgent, effectiveSlug: routed.slug, speaker: routed.speaker };
}

function ownChatUse(req: Request, sessionId: string, options: CreateChatRouterOptions): Promise<ChatSessionUse> {
  const store = options.getChatSessionStore?.() ?? options.chatSessionStore;
  return chatSessionUse(req, store, sessionId, options.legacyChatOwner);
}

/** Answers the refusal for `use` and returns true, or returns false when the chat may be used. */
function refuseChatUse(res: Response, use: ChatSessionUse, sessionId: string): boolean {
  if (use === 'ok') return false;
  const { status, error, message } = chatSessionRefusal(use, sessionId);
  res.status(status).json({ error, message });
  return true;
}

/** How long the title of a chat created for its first turn may be. */
const TURN_CHAT_TITLE_MAX = 60;

/**
 * The title of a chat the kernel creates for its first turn: the start of the
 * message's first line. An MCP input reply names its fields only, never the
 * values typed into the card; a message without text gets the id.
 */
function titleForTurnChat(message: string, sessionId: string): string {
  const reply = parseMcpInputReply(message);
  const text = reply === undefined ? message : mcpInputReplyLabel(reply);
  const line = text.split('\n').map((part) => part.trim().replace(/\s+/g, ' ')).find((part) => part.length > 0);
  if (line === undefined) return sessionId;
  // By code point: a cut inside an emoji would leave a lone surrogate.
  const points = Array.from(line);
  return points.length > TURN_CHAT_TITLE_MAX ? `${points.slice(0, TURN_CHAT_TITLE_MAX - 1).join('')}…` : line;
}

/**
 * Stores what a turn in a chat relies on, before the agent runs: the chat
 * document with the caller as its owner, and the pin to the agent that
 * answers. A chat that is not stored yet is created here, so a chat started
 * through the chat API alone has an owner and a pin from its first turn; a
 * stored one only gets a missing pin. Returns false after answering a refusal:
 * the chat was deleted, or became another account's, since the access check.
 *
 * A storage failure is logged and does not stop the turn, as a failed pin
 * never did.
 */
async function openChatForTurn(
  req: Request,
  res: Response,
  turn: { readonly sessionId?: string | undefined; readonly message: string },
  effectiveSlug: string,
  options: CreateChatRouterOptions,
): Promise<boolean> {
  const { sessionId } = turn;
  const store = options.getChatSessionStore?.() ?? options.chatSessionStore;
  if (!sessionId || !store) return true;
  try {
    const opening = await store.openForTurn(
      sessionId,
      { viewer: chatViewer(req), legacyOwner: await options.legacyChatOwner?.() },
      {
        title: titleForTurnChat(turn.message, sessionId),
        snapshot: () =>
          Promise.resolve(
            options.snapshotForAgent?.(effectiveSlug) ?? {
              agentSlug: effectiveSlug,
              pluginIds: [],
              toolIds: [],
              memoryScope: [],
              capturedAt: Date.now(),
            },
          ),
      },
    );
    if (opening.kind === 'deleted') return !refuseChatUse(res, 'deleted', sessionId);
    if (opening.kind === 'not_owned') return !refuseChatUse(res, 'not_found', sessionId);
    return true;
  } catch (err) {
    console.warn(
      `[chat] could not store the owner and agent pin of session ${sessionId}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return true;
  }
}

export function createChatRouter(
  options: CreateChatRouterOptions,
): Router {
  const router = Router();
  const { agentResolver } = options;
  const runningTurns = options.runningTurns ?? new RunningChatTurns();
  // ADR 0447 rules 2–3 — the session account is stated only for a router the
  // kernel built (`options.markKernelBuilt`, handed by `src/index.ts`).
  options.markKernelBuilt?.(router);

  router.post('/chat', async (req: Request, res: Response) => {
    const parsed = ChatRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'invalid_request',
        issues: parsed.error.issues,
      });
      return;
    }

    const resolved = await resolveAgentForRequest(
      req,
      res,
      parsed.data.agentSlug,
      parsed.data.sessionId,
      options,
      parsed.data.message,
    );
    if (!resolved) return;
    if (resolved.kind === 'notice') {
      // INV-6/7 — the management layer speaks, as `system`, never an agent.
      res.json({
        answer: resolved.notice.text,
        speaker: SYSTEM_SPEAKER,
        systemNotice: resolved.notice,
      });
      return;
    }
    const { chatAgent: chat, effectiveSlug, speaker } = resolved;
    const uploads = await turnUploadsFor(res, parsed.data, options);
    if (!uploads) return;
    if (!(await openChatForTurn(req, res, parsed.data, effectiveSlug, options))) return;

    try {
      const userId = sessionUserId(req);
      const sessionScope = resolveScope(parsed.data, req);
      // #1756 — routine output delivered into this chat is part of it.
      const deliveriesHint = await routineDeliveriesFor(options, parsed.data.sessionId);
      // W4-1: the whole turn runs inside the identity scope. `run` (not
      // `enter`) because a plain async call's own async chain bounds it.
      // OM-82: the routines principal wraps it on the OUTSIDE, so the CLI
      // bridge's `AsyncLocalStorage.snapshot()` captures both.
      // The speaker the stored chat shows for a turn the server writes into it.
      const mirrorTrace = new ChatMirrorTrace(speaker);
      const result = await withRoutinePrincipal(
        httpRoutineContext(req, parsed.data, effectiveSlug),
        () =>
          turnContext.run(chatTurnContext(req, sessionScope, uploads.stored), () =>
            webSessionAccountsFor(router).run(webSessionAccountOf(req), () => runWithChatMirrorTrace(mirrorTrace, () => chat.chat({
              userMessage: uploads.userMessage,
              ...uploadTurnFields(uploads.stored),
              sessionScope,
              ...(userId ? { userId } : {}),
              ...webTurnOrigin(req),
              ...webTurnTimeZone(req),
              ...(deliveriesHint ? { chatContextHint: deliveriesHint } : {}),
              ...(parsed.data.answerVerbosity
                ? { answerVerbosity: parsed.data.answerVerbosity }
                : {}),
            }))),
          ),
      );
      if (result.speaker !== undefined) mirrorTrace.speaker = result.speaker;
      await settleMirrorTrace(mirrorTrace, sessionScope);
      // OM-100b: a turn that came back is the only proof the runtime works.
      // ADR-0404 — except a degraded one, which threw after a tool committed:
      // the same rule as the stream's degraded `done` below.
      if (result.degraded === true) {
        recordTurnFailure(new Error(degradedTurnStatus(result)));
      } else {
        recordTurnSuccess();
      }
      if (isNoReply(result)) {
        logNoReplyDrop('http', { sessionScope, userId });
        res.json({ answer: '', ...(result.contributions ? { contributions: result.contributions } : {}) });
        return;
      }
      // `answer` preserved for legacy dev-UI compat; telemetry counts moved
      // to the run-trace side-channel (ChatAgent.chat returns the channel-
      // agnostic SemanticAnswer shape now, no toolCalls/iterations exposed).
      res.json({
        answer: result.text,
        agent_slug: effectiveSlug,
        speaker: result.speaker ?? speaker,
        ...(result.systemNotice ? { systemNotice: result.systemNotice } : {}),
        // ADR-0379 — consulted colleagues' own messages, as on the stream's `done`.
        ...(result.contributions ? { contributions: result.contributions } : {}),
        ...(result.privacyReceipt
          ? { privacyReceipt: result.privacyReceipt }
          : {}),
        // ADR-0404 — a degraded turn answers 200 with the notice and the
        // fields the NDJSON `done` carries; a client must not repeat it.
        ...(result.degraded === true
          ? {
              degraded: true,
              committedTools: result.committedTools ?? [],
              ...(result.correlationId ? { correlationId: result.correlationId } : {}),
            }
          : {}),
      });
    } catch (err) {
      // ADR-0404 — the fixed sentence with the reference, also for a failure
      // outside the turn; the original stays in the server log.
      const failure = publicFailure(err);
      console.error(
        `[chat] agent runtime failure (correlationId=${failure.correlationId}):`,
        err,
      );
      // OM-100b: classify before responding so the status card can name the
      // remedy (e.g. `cli_incompatible` → update the CLI) instead of echoing.
      const outcome = recordTurnFailure(err);
      res.status(500).json({
        error: 'agent_runtime_failure',
        code: outcome.errorCode,
        message: failure.message,
        stage: failure.stage,
        correlationId: failure.correlationId,
      });
    }
  });

  /**
   * The body of `POST /chat/stream`. `openSteering` opens the turn's steering
   * registration; the route closes it when this returns.
   */
  const streamChatTurn = async (
    req: Request,
    res: Response,
    openSteering: (sessionScope: string) => string,
  ): Promise<void> => {
    const parsed = ChatRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'invalid_request',
        issues: parsed.error.issues,
      });
      return;
    }

    const sessionScope = resolveScope(parsed.data, req);
    // Listed for `POST /chat/stop` and the chat reset until the turn ends,
    // from the start: a stop sent while the agent is still being resolved
    // reaches the turn too.
    const running = runningTurns.begin(sessionScope);

    // Resolve BEFORE setting NDJSON headers — error responses on the
    // routing path want JSON status codes, not a streamed event.
    let steeringTicket: string | undefined;
    const resolved = await resolveAgentForRequest(
      req,
      res,
      parsed.data.agentSlug,
      parsed.data.sessionId,
      options,
      parsed.data.message,
      // Steers sent from here on wait for this turn, not for an older one of
      // the same chat that still runs.
      () => {
        steeringTicket = openSteering(sessionScope);
      },
    ).catch((err: unknown) => {
      running.end();
      throw err;
    });
    if (!resolved) {
      running.end();
      return;
    }
    // #2336 — refused uploads answer 400 before the stream starts.
    const uploads = await turnUploadsFor(res, parsed.data, options).catch((err: unknown) => {
      running.end();
      throw err;
    });
    if (!uploads) {
      running.end();
      return;
    }
    // Before the headers: a chat that was deleted or taken meanwhile answers
    // a JSON status, not a streamed event.
    if (resolved.kind === 'agent') {
      const opened = await openChatForTurn(req, res, parsed.data, resolved.effectiveSlug, options).catch(
        (err: unknown) => {
          running.end();
          throw err;
        },
      );
      if (!opened) {
        running.end();
        return;
      }
    }

    // NDJSON streaming. `X-Accel-Buffering: no` disables nginx response
    // buffering if the kernel ever sits behind one; harmless locally.
    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    if (resolved.kind === 'notice') {
      // INV-6/7 — no agent answers: the turn is the management layer's
      // notice, with speaker `system`. No model runs.
      writeEvent(res, {
        type: 'done',
        answer: resolved.notice.text,
        toolCalls: 0,
        iterations: 0,
        speaker: SYSTEM_SPEAKER,
        systemNotice: resolved.notice,
      });
      running.end();
      res.end();
      return;
    }
    const { chatAgent: chat, effectiveSlug, speaker } = resolved;
    // A turn whose text a fact check holds until its verdict keeps none of
    // it when stopped: none of it was shown or checked.
    if (chat.holdsContentUntilVerdict === true) running.holdText();

    // Detect premature client disconnect via the response's 'close' event.
    // We intentionally *don't* listen on req.on('close') — on Node 22 / Express 5
    // that fires when the request body is fully read, which is immediately
    // after body parsing for POSTs, and would cause us to bail before writing
    // the first event. `res.on('close')` fires only when the socket actually
    // closes, and we distinguish "we ended it" from "client hung up" via
    // `res.writableEnded`.
    let clientGone = false;
    res.on('close', () => {
      if (!res.writableEnded) clientGone = true;
    });

    // Theme E0 + E1 liveness state. The heartbeat timer reads these to
    // compose its event; observer hooks + tool yields update them. All
    // counters reset on each `iteration_start` so the `tokensThisIter`
    // figure reflects the current iteration only.
    let lastActivityAt = Date.now();
    let currentIteration = 0;
    let toolCallsThisIter = 0;
    let phase: 'thinking' | 'streaming' | 'tool_running' | 'idle' = 'idle';
    let tokensStreamedThisIter = 0;
    /**
     * #1008 — tool_use ids the CLI agent flagged `foreign`, so the matching
     * `tool_result` can be stamped too. Without this the pair is
     * inconsistent: the call is marked and its result looks like any other,
     * which is exactly the ambiguity OM-81 set out to remove. Bounded by the
     * tool calls of ONE turn, and the whole handler scope dies with the
     * response, so there is nothing to evict.
     */
    const foreignToolUseIds = new Set<string>();
    const safeWrite = (event: unknown): void => {
      if (!clientGone) writeEvent(res, event);
    };

    const observer: AskObserver = {
      onIteration({ iteration }) {
        currentIteration = iteration;
        toolCallsThisIter = 0;
        tokensStreamedThisIter = 0;
        lastActivityAt = Date.now();
      },
      onIterationPhase({ phase: nextPhase }) {
        phase = nextPhase;
        lastActivityAt = Date.now();
      },
      onTokenChunk({
        iteration,
        deltaTokens,
        cumulativeOutputTokens,
        tokensPerSec,
      }) {
        tokensStreamedThisIter = cumulativeOutputTokens;
        lastActivityAt = Date.now();
        safeWrite({
          type: 'stream_token_chunk',
          iteration,
          deltaTokens,
          cumulativeOutputTokens,
          tokensPerSec,
        });
      },
      onIterationUsage({
        iteration,
        inputTokens,
        outputTokens,
        cacheReadInputTokens,
        cacheCreationInputTokens,
      }) {
        lastActivityAt = Date.now();
        safeWrite({
          type: 'iteration_usage',
          iteration,
          inputTokens,
          outputTokens,
          cacheReadInputTokens,
          cacheCreationInputTokens,
        });
      },
    };

    const heartbeatTimer = setInterval(() => {
      safeWrite({
        type: 'heartbeat',
        sinceLastActivityMs: Date.now() - lastActivityAt,
        currentIteration,
        toolCallsThisIter,
        phase,
        tokensStreamedThisIter,
      });
    }, CHAT_HEARTBEAT_INTERVAL_MS);
    // Don't keep the event loop alive just for the heartbeat — when the
    // turn is done we clear the interval explicitly in finally{}.
    heartbeatTimer.unref?.();

    try {
      const userId = sessionUserId(req);
      // Emit a header event so the UI can render the bound Agent slug
      // before the first token lands.
      safeWrite({ type: 'agent_bound', slug: effectiveSlug, speaker });

      // OM-82: `run`, not `enter`. `turnContext` needs `runGenerator` because
      // ITS generator is created inside the agent runtime and resumed by
      // whoever calls `.next()`; this one is created AND drained right here,
      // inside the scope below, so a plain `run` covers every `.next()` and
      // still exits cleanly. `enterWith` would leave the principal on this
      // request's async chain with no scope exit — a leak the in-process
      // runtime has no owner guard to catch (#1016 guards the CLI agent only).
      const routinePrincipal = httpRoutineContext(req, parsed.data, effectiveSlug);
      // OM-100b: an error EVENT ends the stream normally — neither runtime
      // throws for a failed turn — so the outcome has to be read off the wire.
      // The original failure (server-side only: the event's `message` is the
      // public sentence, ADR-0404), else the public message as a last resort.
      let streamFailure: unknown;
      let stoppedByPerson = false;
      // What the turn shows beside its text, for the copy the server writes
      // into the stored chat: noted from the events as they leave here,
      // whether or not the browser still reads them.
      const mirrorTrace = new ChatMirrorTrace(speaker);
      // #1756 — routine output delivered into this chat is part of it.
      const deliveriesHint = await routineDeliveriesFor(options, parsed.data.sessionId);
      await withRoutinePrincipal(routinePrincipal, async () => {
      // W4-1: `runGenerator`, NOT `run`/`enter`. `enterWith` binds the store to
      // the async resource executing at that instant, and an async generator is
      // resumed in the async context of whoever called `.next()` — so the
      // identity would be gone the moment the agent runtime yielded its first
      // event, which is before any tool (and therefore any MCP call) runs. See
      // the warning on `turnContext.enter`.
      const iterator = turnContext.runGenerator(
        chatTurnContext(req, sessionScope, uploads.stored, running.signal, steeringTicket),
        () =>
          webSessionAccountsFor(router).runGenerator(webSessionAccountOf(req), () => runGeneratorWithChatMirrorTrace(mirrorTrace, () => chat.chatStream(
            {
              userMessage: uploads.userMessage,
              ...uploadTurnFields(uploads.stored),
              sessionScope,
              ...(userId ? { userId } : {}),
              ...webTurnOrigin(req),
              ...webTurnTimeZone(req),
              ...(deliveriesHint ? { chatContextHint: deliveriesHint } : {}),
              ...(parsed.data.answerVerbosity
                ? { answerVerbosity: parsed.data.answerVerbosity }
                : {}),
            },
            observer,
          ))),
      );
      try {
      // Keep draining the generator even after the client disconnects so the
      // agent runtime's 'done' path fires — that's where sessionLogger.log()
      // persists the turn. Otherwise a reload mid-stream loses the answer.
      // Only `POST /chat/stop` (or a reset) ends the turn early.
      // #1896 — a bare NO_REPLY ends as a silent `done`, never as text.
      for await (const event of suppressNoReplyStream(iterator)) {
        mirrorTrace.note(event);
        // Track activity + counters from the events the agent runtime yields
        // directly. The observer covers the streamed-from-Anthropic side;
        // these cover the tool-loop side.
        if (event.type === 'iteration_start') {
          currentIteration = event.iteration;
          toolCallsThisIter = 0;
          tokensStreamedThisIter = 0;
          lastActivityAt = Date.now();
        } else if (event.type === 'tool_use') {
          toolCallsThisIter += 1;
          phase = 'tool_running';
          lastActivityAt = Date.now();
          // #1017 item 4 — the `foreign` flag was dead: set by the CLI agent,
          // read by nobody. A foreign call means one of the CLI's own
          // built-ins ran despite the spawn gate, so it gets an error-level
          // log and a counter, not just a field on the wire.
          if (isForeignToolUse(event)) {
            foreignToolUseIds.add(event.id);
            recordForeignToolCall(event.name, effectiveSlug);
          }
          if (agentResolver) {
            const agent = agentResolver(event.name);
            if (agent) {
              safeWrite({ ...event, agent });
              continue;
            }
          }
        } else if (event.type === 'tool_result') {
          lastActivityAt = Date.now();
          if (foreignToolUseIds.has(event.id)) {
            safeWrite({ ...event, foreign: true });
            continue;
          }
        } else if (event.type === 'text_delta') {
          lastActivityAt = Date.now();
        }
        if (event.type === 'error') {
          streamFailure = turnFailureCauseOf(event) ?? new Error(event.message);
        }
        // #1094 — a DEGRADED `done` is a turn that threw; it is reported as
        // `done` only so the tool call it already committed is not written off
        // as failed (#506). Recording it as the administrator's "last turn ok"
        // signal would be the same false green OM-100b removed below.
        if (event.type === 'done' && event.degraded === true) {
          // The cause rides the run trace; without it the status card shows a
          // bare "turn incomplete" where an error turn shows the provider text.
          streamFailure = new Error(degradedTurnStatus(event, turnFailureCauseOf(event)));
        }
        if (event.type === 'done' && event.stopped === true) stoppedByPerson = true;
        safeWrite(event);
      }
      } finally {
        // Also for a turn that failed after it was mirrored.
        await settleMirrorTrace(mirrorTrace, sessionScope);
      }
      });
      // OM-100b: "the generator drained" is not the same as "the turn worked".
      // Both runtimes report a failed turn by yielding an `error` event and
      // then completing, so a bare drain would have recorded every dead turn
      // in the round-5 beta as a success — the exact false green this signal
      // exists to remove.
      // A turn the person stopped says nothing about the runtime's health.
      if (stoppedByPerson) {
        // Neither a success nor a failure.
      } else if (streamFailure === undefined) {
        recordTurnSuccess();
      } else {
        recordTurnFailure(streamFailure);
      }
    } catch (err) {
      const failure = publicFailure(err);
      console.error(
        `[chat/stream] agent runtime failure (correlationId=${failure.correlationId}):`,
        err,
      );
      const outcome = recordTurnFailure(err);
      if (!clientGone) {
        writeEvent(res, {
          type: 'error',
          code: outcome.errorCode,
          message: failure.message,
          stage: failure.stage,
          correlationId: failure.correlationId,
        });
      }
    } finally {
      clearInterval(heartbeatTimer);
      running.end();
      res.end();
    }
  };

  router.post('/chat/stream', async (req: Request, res: Response) => {
    let steeringTicket: string | undefined;
    try {
      await streamChatTurn(req, res, (sessionScope) => {
        steeringTicket = steeringBus.open(sessionScope, { reserve: true });
        return steeringTicket;
      });
    } finally {
      // A steer the turn did not apply is answered 409 now: the turn ended
      // with a card, an error or an abort, or never started.
      if (steeringTicket !== undefined) steeringBus.close(steeringTicket);
    }
  });

  /**
   * Stop the session's running streamed turn: it makes no further model or
   * tool call and ends with a `done` marked `stopped` that carries the text
   * written so far (on the turn's own stream, when the client still reads
   * it). Waits up to {@link CHAT_STOP_WAIT_MS} for the turn to end. 200
   * `{ status: 'stopped' | 'stopping' | 'not_running' }`. A closed
   * connection never stops a turn; only this route and the chat reset do.
   */
  router.post('/chat/stop', async (req: Request, res: Response) => {
    const parsed = StopRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'invalid_request',
        issues: parsed.error.issues,
      });
      return;
    }
    // As for steering: no stopping a turn in another account's chat.
    if (
      !parsed.data.scope &&
      parsed.data.sessionId &&
      refuseChatUse(res, await ownChatUse(req, parsed.data.sessionId, options), parsed.data.sessionId)
    ) {
      return;
    }
    const sessionScope = resolveScope(parsed.data, req);
    const status = await runningTurns.stop(sessionScope, CHAT_STOP_WAIT_MS);
    if (status !== 'not_running') console.log(`[chat/stop] ${status} session=${sessionScope}`);
    res.json({ status });
  });

  /**
   * Mid-turn steering — inject a user message into a turn that is currently
   * streaming. The agent runtime's iteration loop drains it at the next
   * iteration boundary and folds it into the chat (see
   * `steeringBus`). The answer waits until the turn applied the message:
   * 202 then. 409 when no turn of the session takes steers (none is in
   * flight, or it is already answering for good) and when the turn ended
   * without applying the message (a card, an error, an abort); the caller
   * should then send it as a normal new turn via `/chat/stream`. A caller that
   * leaves before the answer withdraws a message the turn has not taken yet.
   */
  router.post('/chat/steer', async (req: Request, res: Response) => {
    const parsed = SteerRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'invalid_request',
        issues: parsed.error.issues,
      });
      return;
    }
    // #1762 — no steering of a turn in another account's chat.
    if (
      !parsed.data.scope &&
      parsed.data.sessionId &&
      refuseChatUse(res, await ownChatUse(req, parsed.data.sessionId, options), parsed.data.sessionId)
    ) {
      return;
    }
    const sessionScope = resolveScope(parsed.data, req);
    const result = steeringBus.enqueue(sessionScope, parsed.data.message);
    const notApplied = (): void => {
      res.status(409).json({
        error: 'no_active_turn',
        message:
          'no in-flight turn for this session — send the message as a new turn instead',
      });
    };
    if (!result.live || !result.outcome) {
      notApplied();
      return;
    }
    const withdraw = result.withdraw;
    res.on('close', () => {
      if (!res.writableEnded) withdraw?.();
    });
    const outcome = await result.outcome;
    if (res.destroyed) return;
    if (outcome !== 'applied') {
      notApplied();
      return;
    }
    res.status(202).json({ accepted: true, queued: result.queued });
  });

  return router;
}

/**
 * Write what the stream showed after the turn was mirrored into the stored
 * chat (`ChatMirrorTrace.settle`). A failure costs the trace, never the turn.
 */
async function settleMirrorTrace(trace: ChatMirrorTrace, sessionScope: string): Promise<void> {
  try {
    await trace.settle();
  } catch (err) {
    console.warn(
      `[chat] completing the mirrored turn of session ${sessionScope} failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * ADR-0404 — what a person may read of a failure that left the route: the
 * fixed sentence of a `ChatTurnError`, rebuilt here from stage and reference
 * only (a value that merely carries the brand never brings its own text). A
 * branded failure keeps its reference; anything else (a failure outside the
 * turn) gets one minted here and logged with the original.
 */
function publicFailure(err: unknown): {
  readonly message: string;
  readonly stage: ChatTurnErrorStage;
  readonly correlationId: string;
} {
  const branded = isChatTurnError(err) ? err : undefined;
  const stage: ChatTurnErrorStage =
    branded !== undefined && CHAT_TURN_ERROR_STAGES.includes(branded.stage) ? branded.stage : 'internal';
  const correlationId = branded?.correlationId ?? randomUUID();
  return { message: new ChatTurnError({ correlationId, stage }).message, stage, correlationId };
}
