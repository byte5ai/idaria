import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { ChatSession, ChatSessionStore } from '@idaria/orchestrator';
import {
  ChatSessionDeletedError,
  ChatSessionNotOwnedError,
  InvalidSessionIdError,
  NonCanonicalSessionIdError,
  ServerMirroredSessionError,
  chatSessionOwnedBy,
  isValidSessionId,
  isWebChatSessionId,
  scrubMcpInputEnvelopes as scrubStoredEnvelopes,
} from '@idaria/orchestrator';

import { recordAdminAudit, type AdminAuditLog } from '../auth/adminAuditLog.js';
import { LLM_SETUP_HINT } from '../llmSetupHint.js';
import type { InstanceIdentity } from '../platform/instanceIdentity.js';
import { chatDeletedAnswer, chatViewer, type LegacyChatOwner } from './chatSessionAccess.js';
import { openChatDeliveryStream, type ChatDeliveryStreamDeps } from './chatDeliveryEvents.js';
import { answerInternalError, failedText } from './internalErrorAnswer.js';
import { sessionOf } from '../auth/requestIdentity.js';

/**
 * CRUD for persisted chat-tab sessions. Mounted at `/api/chat`, so the full
 * routes are:
 *
 *   GET    /api/chat/sessions            list summaries (newest first)
 *   GET    /api/chat/sessions/:id        full session document (incl. the
 *                                        server-owned `resetAt`, #1071)
 *   PUT    /api/chat/sessions/:id        upsert — body must match id. MERGES
 *                                        (#1071): keeps server-written
 *                                        proactive messages the body lacks and
 *                                        answers `{ ok, session }` with the
 *                                        stored document. An empty `messages`
 *                                        array is NOT a clear.
 *   GET    /api/chat/sessions/:id/events  SSE: a signal per routine delivery
 *                                        into this chat (#2354, ADR-0321)
 *   DELETE /api/chat/sessions/:id        drop the file; a stored chat leaves a
 *                                        marker, and a later PUT or turn for
 *                                        the id answers `410 chat_deleted`
 *   POST   /api/chat/sessions/:id/reset  the explicit clear: drops turns AND
 *                                        routine deliveries, stamps `resetAt`
 *                                        (the agent's recall of this chat
 *                                        starts there, CHN-45)
 *   POST   /api/chat/sessions/:id/re-snapshot  drop the pinned Agent snapshot
 *
 * Gated by `requireAuth` at mount time (see kernel/src/index.ts) —
 * Sessions können PII / Tool-Outputs / Code-Snippets enthalten.
 *
 * #1762 (ADR-0180): a chat belongs to the account that created it. Every
 * route lists or touches only the caller's own chats; another account's chat
 * answers 404 like a missing one. The owner is stamped by the server.
 *
 * #2461 (ADR-0397): the list names the installation (`instanceId`) and the
 * caller (`accountId`), which key the browser's chat cache. A PUT that names
 * another installation in {@link CHAT_INSTANCE_HEADER} is refused with 409
 * `instance_mismatch`, so a cache written for another installation at the
 * same address is never stored here. A PUT without the header is unchanged.
 */

/** #2461 (ADR-0397) — the installation a chat write is meant for. */
export const CHAT_INSTANCE_HEADER = 'x-idaria-instance';

const IdParam = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);

const HelperEventSchema = z.object({
  kind: z.enum(['iteration', 'tool_use', 'tool_result']),
  at: z.number(),
  id: z.string().optional(),
  name: z.string().optional(),
  input: z.unknown().optional(),
  output: z.string().optional(),
  durationMs: z.number().nonnegative().optional(),
  isError: z.boolean().optional(),
  iteration: z.number().int().nonnegative().optional(),
});

const ToolEventSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  input: z.unknown(),
  output: z.string().optional(),
  durationMs: z.number().nonnegative().optional(),
  isError: z.boolean().optional(),
  startedAt: z.number().optional(),
  liveElapsedMs: z.number().nonnegative().optional(),
  subEvents: z.array(HelperEventSchema).optional(),
});

// The fact check's summary of a turn (`FactCheckResultSummary`). Mirrored
// so a session resumed from the server shows the verdict and the withheld-
// answer marker, not only after a local reload. A summary that does not fit is
// dropped on its own (`.catch`) instead of failing the whole session write —
// it is client-held state, and the web chat re-checks every summary it renders.
const count = z.number().int().nonnegative();
const FactCheckSummarySchema = z.object({
  badge: z.enum(['verified', 'partial', 'corrected', 'failed', 'unverified', 'unavailable']),
  status: z.enum(['approved', 'approved_with_disclaimer', 'blocked', 'skipped', 'unavailable']),
  reason: z
    .enum([
      'no_trigger',
      'no_claims',
      'no_checkable_claims',
      'incomplete_coverage',
      'system_data',
      'extractor_error',
      'pipeline_error',
      'privacy_shield',
    ])
    .optional(),
  claimCount: count,
  contradictionCount: count,
  unverifiedCount: count,
  uncheckedCount: count.optional(),
  uncoveredCount: count.optional(),
  retryCount: count,
  latencyMs: z.number().nonnegative(),
  mode: z.enum(['shadow', 'enforce']),
});

const AgentSpeakerSchema = z.object({
  kind: z.literal('agent'),
  agentId: z.string().min(1).max(100),
  slug: z.string().min(1).max(100),
  displayName: z.string().min(1).max(200),
  // Only the kernel's own same-origin avatar path: the client stores
  // this, so it must not become a way to show any URL as an avatar.
  avatarUrl: z
    .string()
    .max(500)
    .regex(/^\/api\/v1\/admin\/agents\/[A-Za-z0-9_-]+\/identity\/avatar(?:\?v=[A-Za-z0-9._~%-]*)?$/)
    .optional(),
});

const MessageSchema = z.object({
  id: z.string().min(1),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  tools: z.array(ToolEventSchema).optional(),
  telemetry: z
    .object({
      tool_calls: z.number().int().nonnegative(),
      iterations: z.number().int().nonnegative(),
    })
    .optional(),
  error: z.boolean().optional(),
  // #2336 (ADR-0310) — the files a user message carried, for display only:
  // name, type and size, never the storage key. Malformed ⇒ dropped.
  uploads: z
    .array(
      z.object({
        fileName: z.string().min(1).max(200),
        contentType: z.string().min(1).max(200),
        sizeBytes: z.number().int().nonnegative(),
      }),
    )
    .max(10)
    .optional()
    .catch(undefined),
  // #1896 — a deliberate NO_REPLY turn; the chat shows no bubble for it.
  silent: z.literal(true).optional(),
  // The person stopped this turn; the content is what was shown until then.
  stopped: z.literal(true).optional().catch(undefined),
  startedAt: z.number(),
  finishedAt: z.number().optional(),
  // #1071 — marker of a server-written routine delivery. Accepted so a
  // client round-trip does not strip it (zod strips unknown keys); the store
  // trusts it only when the server's own copy carries it.
  proactive: z
    .object({
      deliveredAt: z.number(),
      routineId: z.string().optional(),
      routineName: z.string().max(200).optional(),
      droppedAttachments: z.number().int().nonnegative().optional(),
      droppedInteractive: z.string().max(100).optional(),
      accessScoped: z.literal(true).optional(),
    })
    .optional(),

  // #2045 — who the message is from (agent or `system`), stamped by the
  // harness; kept so a reloaded chat still shows the speaker per message. A
  // malformed value is dropped, never trusted for anything but display.
  speaker: z
    .discriminatedUnion('kind', [
      AgentSpeakerSchema,
      z.object({ kind: z.literal('system') }),
    ])
    .optional()
    .catch(undefined),
  // ADR-0379 — what consulted colleagues answered in this turn; the chat shows
  // each as that agent's own message. Malformed ⇒ dropped, display only.
  contributions: z
    .array(
      z.object({
        id: z.string().min(1).max(32),
        speaker: AgentSpeakerSchema,
        text: z.string().max(100_000),
        status: z.enum(['delivered', 'failed']),
      }),
    )
    .max(20)
    .optional()
    .catch(undefined),
  systemNotice: z
    .object({ code: z.string().min(1).max(64), text: z.string().max(2000) })
    .optional()
    .catch(undefined),
  // The model the turn ran on and the suggestion cards (nudges) it raised,
  // kept so every device that opens the chat shows them, not only the
  // browser that ran the turn. Display only; malformed ⇒ dropped. A card's
  // action (`cta`) is not kept: the chat offers none.
  model: z.string().min(1).max(200).optional().catch(undefined),
  nudges: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        nudgeId: z.string().min(1).max(200),
        text: z.string().max(4000),
      }),
    )
    .max(20)
    .optional()
    .catch(undefined),
  factCheck: FactCheckSummarySchema.optional().catch(undefined),
  // The fact check withheld this turn's answer (`enforce` mode); the
  // content is the notice saying so.
  factCheckBlocked: z.literal(true).optional().catch(undefined),
  // Privacy Shield v4 rendered the answer from the source system's data.
  systemData: z.literal(true).optional().catch(undefined),
  // The decision model's verdict (fast lane, e.g. TypeSafe Jev) — kept so
  // the chat badge survives a reload; a malformed value is dropped.
  fastLaneDecision: z
    .object({
      provider: z.string().min(1).max(80),
      model: z.string().max(80).optional(),
      verdict: z.enum(['data', 'model']),
      route: z.enum(['simple', 'complex']).optional(),
      tool: z.string().max(80).optional(),
      confidence: z.number().min(0).max(1),
      ms: z.number().nonnegative(),
      direct: z.literal(true).optional(),
      answered: z.literal(true).optional(),
      fallback: z.literal(true).optional(),
      steps: z
        .array(
          z.object({
            task: z.string().min(1).max(80),
            choice: z.string().min(1).max(120),
            confidence: z.number().min(0).max(1),
            ms: z.number().nonnegative(),
          }),
        )
        .max(8)
        .optional(),
      ui: z
        .object({
          skeleton: z.enum(['plan', 'cache', 'simple', 'composer']),
          layout: z.enum(['table', 'bar', 'line', 'pie']).optional(),
        })
        .optional(),
    })
    .optional()
    .catch(undefined),
});

const SessionSchema = z.object({
  id: IdParam,
  // A client that cuts a title inside an emoji leaves a lone surrogate, and
  // a strict JSON parser then rejects the whole session list. Stored as
  // well-formed text: with the `u` flag the class matches only lone
  // surrogates, each becomes U+FFFD (same length).
  title: z
    .string()
    .min(1)
    .max(200)
    .transform((title) => title.replace(/[\uD800-\uDFFF]/gu, '\uFFFD')),
  createdAt: z.number(),
  updatedAt: z.number(),
  messages: z.array(MessageSchema),
});

type ClientSession = z.infer<typeof SessionSchema>;

/** #1953 — shared with the store's one-time sweep (#2311). */
export function scrubMcpInputEnvelopes(session: ClientSession): ClientSession {
  return scrubStoredEnvelopes(session);
}

interface ChatSessionDeps {
  /** Live resolver for the chat session store. Returns `undefined` while the
   *  agent runtime plugin has not published it yet (no ANTHROPIC_API_KEY) — the
   *  handlers then 503 instead of the kernel hard-failing at boot. Set via the
   *  key save on the LLM access page reactivates the plugin and makes this
   *  resolve non-null. */
  getStore: () => ChatSessionStore | undefined;
  /** #1762 — owner of chats written before owners existed; see `chatSessionAccess.ts`. */
  legacyOwner?: LegacyChatOwner;
  /**
   * ADR-0187 (#1986) — drop the caller's records of generated files made in
   * this chat; files no other chat or person references are deleted. Runs
   * after the transcript is gone; a failure is logged, never fails the delete.
   * `pending` counts files that could not be deleted yet; the kernel retries
   * them and the answer warns with `generated_files_pending`.
   */
  releaseGenerated?: (
    scope: string,
    ownerIdariaUserId: string | undefined,
  ) => Promise<{ readonly pending: number } | undefined>;
  /** #1753 — remove the markdown transcripts of the chat's scope when it is deleted. */
  purgeTranscripts?: (sessionScope: string, ownerIdariaUserId: string | undefined) => Promise<void>;
  /**
   * Stops the chat's running streamed turn (`RunningChatTurns.stop`) and
   * waits a bounded time for it to end. The reset calls it before it clears
   * the chat, so the stopped turn's record lands before the reset. Absent = a
   * running turn keeps running.
   */
  stopRunningTurn?: (sessionId: string) => Promise<unknown>;
  /** #1757 — the routines that deliver into a chat; absent = no routines feature. */
  routines?: () => ChatRoutinesPort | undefined;
  /**
   * #2318 (ADR-0100) — the admin audit trail. Deleting an existing chat writes
   * a `chat.delete` row after the fact (best-effort and loud: a failed write is
   * logged, the delete stands). Absent = no row.
   */
  audit?: () => Pick<AdminAuditLog, 'record'> | undefined;
  /**
   * #2354 (ADR-0321) — live delivery signals for an open chat. Absent = the
   * events route answers 404 and the web UI keeps its poll.
   */
  deliveries?: ChatDeliveryStreamDeps;
  /**
   * #2461 (ADR-0397) — the installation id. Absent = the list carries no
   * `instanceId` and PUT ignores {@link CHAT_INSTANCE_HEADER}.
   */
  instance?: InstanceIdentity;
}

/** #1757 — what the chat routes need of the routines feature. */
export interface ChatRoutinesPort {
  listForChat(sessionId: string): Promise<ReadonlyArray<{ id: string; name: string }>>;
  /** Pauses the chat's active routines; resolves to the ids it paused. */
  pauseForChat(sessionId: string): Promise<ReadonlyArray<string>>;
}

export function createChatSessionsRouter(deps: ChatSessionDeps): Router {
  const router = Router();
  const { getStore } = deps;
  const legacyOwner = async (): Promise<string | undefined> => deps.legacyOwner?.();

  /** The caller's own chat `id`, or `null` when it is missing or another account's. */
  const ownSession = async (
    store: ChatSessionStore,
    req: Request,
    id: string,
  ): Promise<ChatSession | null> => {
    let session: ChatSession | null;
    try {
      session = await store.get(id);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      // An unreadable chat has no readable owner: it is a legacy chat, and
      // only its resolved owner may delete or reset it.
      const owned = chatSessionOwnedBy({}, chatViewer(req), await legacyOwner());
      return owned ? ({ id, title: id, createdAt: 0, updatedAt: 0, messages: [] } satisfies ChatSession) : null;
    }
    if (!session) return null;
    return chatSessionOwnedBy(session, chatViewer(req), await legacyOwner()) ? session : null;
  };

  /** Resolve the store or emit a 503; handlers `return` when it's undefined. */
  const resolveStore = (res: Response): ChatSessionStore | undefined => {
    const store = getStore();
    if (!store) {
      res.status(503).json({
        error: 'chat_unavailable',
        message:
          `chat is not configured — ${LLM_SETUP_HINT}`,
      });
      return undefined;
    }
    return store;
  };

  /**
   * #2318 (ADR-0100) — one `chat.delete` row per deleted chat, with what the
   * delete took along. Ids and counts only, never chat content.
   */
  const auditChatDelete = (
    req: Request,
    id: string,
    after: { kind: 'web' | 'other'; routinesPaused: ReadonlyArray<string>; transcriptsPurged: boolean },
  ): Promise<void> =>
    recordAdminAudit(deps.audit?.(), req, {
      action: 'chat.delete',
      target: `chat:${id}`,
      after: {
        kind: after.kind,
        transcriptsPurged: after.transcriptsPurged,
        routinesPaused: after.routinesPaused.map((routineId) => `routine:${routineId}`),
      },
    });

  router.get('/sessions', async (req: Request, res: Response) => {
    const store = resolveStore(res);
    if (!store) return;
    try {
      const viewer = chatViewer(req);
      const sessions = await store.list({ viewer, legacyOwner: await legacyOwner() });
      const instanceId = deps.instance ? await deps.instance.get() : undefined;
      res.json({
        sessions,
        ...(instanceId ? { instanceId } : {}),
        ...(viewer ? { accountId: viewer } : {}),
      });
    } catch (err) {
      failure(res, err, 'chat-sessions list');
    }
  });

  router.get('/sessions/:id', async (req: Request, res: Response) => {
    const id = req.params['id'];
    if (typeof id !== 'string' || !isValidSessionId(id)) {
      res.status(400).json({ error: 'invalid_id' });
      return;
    }
    const store = resolveStore(res);
    if (!store) return;
    try {
      const session = await ownSession(store, req, id);
      if (!session) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      // The owner id is not the caller's business beyond "it is yours".
      const { ownerUserId: _owner, ...body } = session;
      res.json(body);
    } catch (err) {
      failure(res, err, 'chat-sessions get');
    }
  });

  router.get('/sessions/:id/events', async (req: Request, res: Response) => {
    const id = req.params['id'];
    if (typeof id !== 'string' || !isValidSessionId(id)) {
      res.status(400).json({ error: 'invalid_id' });
      return;
    }
    if (!deps.deliveries) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const store = resolveStore(res);
    if (!store) return;
    try {
      // Only the chat's owner learns when something lands in it.
      if (!(await ownSession(store, req, id))) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
    } catch (err) {
      failure(res, err, 'chat-sessions events');
      return;
    }
    openChatDeliveryStream(req, res, id, deps.deliveries);
  });

  router.put('/sessions/:id', async (req: Request, res: Response) => {
    const id = req.params['id'];
    if (typeof id !== 'string' || !isValidSessionId(id)) {
      res.status(400).json({ error: 'invalid_id' });
      return;
    }
    const parsed = SessionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_body', issues: parsed.error.issues });
      return;
    }
    if (parsed.data.id !== id) {
      res.status(400).json({ error: 'id_mismatch' });
      return;
    }
    const store = resolveStore(res);
    if (!store) return;
    const viewer = chatViewer(req);
    if (!viewer) {
      res.status(401).json({ error: 'no_account', message: 'a chat is saved under the signed-in account' });
      return;
    }
    try {
      const instanceId = deps.instance ? await deps.instance.get() : undefined;
      const meantFor = req.get(CHAT_INSTANCE_HEADER);
      if (instanceId && meantFor !== undefined && meantFor !== instanceId) {
        res.status(409).json({
          error: 'instance_mismatch',
          message: 'this chat was cached for another installation',
        });
        return;
      }
      // #1071 — merge, not overwrite: the client PUTs the whole document from
      // a copy hydrated at page load, which would otherwise delete a routine
      // delivery the server appended since.
      const stored = await store.saveFromClient(scrubMcpInputEnvelopes(parsed.data), {
        viewer,
        legacyOwner: await legacyOwner(),
      });
      const { ownerUserId: _owner, ...session } = stored;
      res.json({ ok: true, session, ...(instanceId ? { instanceId } : {}), accountId: viewer });
    } catch (err) {
      if (err instanceof InvalidSessionIdError) {
        res.status(400).json({ error: 'invalid_id' });
        return;
      }
      if (err instanceof NonCanonicalSessionIdError) {
        res.status(400).json({ error: 'non_canonical_id', message: 'a new chat session id must be lower case' });
        return;
      }
      if (err instanceof ChatSessionNotOwnedError) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      // A tab that still shows a chat deleted elsewhere: not created again.
      if (err instanceof ChatSessionDeletedError) {
        res.status(410).json(chatDeletedAnswer(id));
        return;
      }
      // A browser pushing back a purged server-mirrored transcript (canvas /
      // routine turns that were never a web chat) — refused, not re-created.
      if (err instanceof ServerMirroredSessionError) {
        res.status(409).json({ error: 'server_mirrored_session' });
        return;
      }
      failure(res, err, 'chat-sessions save');
    }
  });

  router.delete('/sessions/:id', async (req: Request, res: Response) => {
    const id = req.params['id'];
    if (typeof id !== 'string' || !isValidSessionId(id)) {
      res.status(400).json({ error: 'invalid_id' });
      return;
    }
    const store = resolveStore(res);
    if (!store) return;
    try {
      // Read before the first change: every step below is for this person.
      const userId = sessionOf(req)?.idaria_user_id;
      // Idempotent for a missing chat; another account's answers 404.
      const exists = await store.fileExistsFor(id);
      if (exists && !(await ownSession(store, req, id))) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      // #1753 / #1757 — only a saved web chat takes its transcripts and
      // routines with it: an unsaved id, or one of another scope (a routine,
      // a Teams chat, a shared bucket), may name someone else's.
      const existed = exists && isWebChatSessionId(id);
      // A stored chat leaves a marker: a tab that still shows it can neither
      // run a turn in it nor save it back.
      await store.delete(id, { deletedBy: chatViewer(req) });
      // ADR-0187 (#1986) — the caller's records of generated files made in this
      // chat; only their own rows, so it is safe for a chat that never existed.
      // A failure is logged and never fails the delete; files that could not
      // be deleted yet are retried by the kernel and named in a warning.
      const released = await deps.releaseGenerated?.(id, userId).catch((err: unknown) => {
        console.error('[chat-sessions] generated files not released:', err instanceof Error ? err.message : err);
        return undefined;
      });
      const pendingFiles = released?.pending ?? 0;
      const warnings =
        pendingFiles > 0
          ? { warnings: [{ code: 'generated_files_pending', params: { count: String(pendingFiles) } }] }
          : {};
      if (!existed) {
        // #2318 — a stored chat of another shape (no transcripts, no routines)
        // is still a deletion of the caller's data; a missing id deleted nothing.
        if (exists) await auditChatDelete(req, id, { kind: 'other', routinesPaused: [], transcriptsPurged: false });
        res.json({ ok: true, routinesPaused: 0, ...warnings });
        return;
      }
      // #1753 — the chat's transcripts (`/memories/sessions/<id>/`) go with it:
      // the agent runtime is told to look there for earlier chats.
      let transcriptsPurged = false;
      if (deps.purgeTranscripts) {
        // ADR-0323 — the graph side keeps to the deleting person's turns: the
        // id was chosen by a client and may share a key with another chat.
        await deps.purgeTranscripts(id, userId).then(
          () => {
            transcriptsPurged = true;
          },
          (err: unknown) => {
            console.error(`[chat-sessions] removing the transcripts of chat ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
          },
        );
      }
      // #1757 — routines that delivered into this chat are paused now, with
      // the reason, instead of each failing its next run first.
      let pausedIds: ReadonlyArray<string> = [];
      try {
        pausedIds = (await deps.routines?.()?.pauseForChat(id)) ?? [];
      } catch (err) {
        console.error(`[chat-sessions] pausing the routines of chat ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      await auditChatDelete(req, id, { kind: 'web', routinesPaused: pausedIds, transcriptsPurged });
      const routinesPaused = pausedIds.length;
      res.json({ ok: true, routinesPaused, ...warnings });
    } catch (err) {
      failure(res, err, 'chat-sessions delete');
    }
  });

  /** #1757 — the active routines that deliver into a chat, named in the close confirmation. */
  router.get('/sessions/:id/routines', async (req: Request, res: Response) => {
    const id = req.params['id'];
    if (typeof id !== 'string' || !isValidSessionId(id)) {
      res.status(400).json({ error: 'invalid_id' });
      return;
    }
    const store = resolveStore(res);
    if (!store) return;
    try {
      // Only the chat's owner learns which routines deliver into it.
      if (!(await store.fileExistsFor(id))) {
        res.json({ routines: [] });
        return;
      }
      if (!(await ownSession(store, req, id))) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      const routines = (await deps.routines?.()?.listForChat(id)) ?? [];
      res.json({ routines: routines.map((r) => ({ id: r.id, name: r.name })) });
    } catch (err) {
      failure(res, err, 'chat-sessions routines');
    }
  });

  /**
   * Reset a session: drop messages, keep id/title, return a fresh
   * chat-id so the client (and a future audit log) can correlate
   * the boundary. Memory and Knowledge-Graph entries are NOT touched —
   * a reset only wipes the agent's working context window.
   */
  router.post('/sessions/:id/reset', async (req: Request, res: Response) => {
    const id = req.params['id'];
    if (typeof id !== 'string' || !isValidSessionId(id)) {
      res.status(400).json({ error: 'invalid_id' });
      return;
    }
    const store = resolveStore(res);
    if (!store) return;
    try {
      if (!(await ownSession(store, req, id))) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      // A turn still running in this chat is stopped first: it makes no
      // further model or tool call, and its record lands before the clear.
      await deps.stopRunningTurn?.(id).catch((err: unknown) => {
        console.error(`[chat-sessions] stopping the running turn of chat ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
      });
      const updated = await store.resetMessages(id);
      if (!updated) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      res.json({
        sessionId: updated.id,
        newChatId: `${updated.id}:${String(updated.updatedAt)}`,
        resetAt: updated.updatedAt,
      });
    } catch (err) {
      if (err instanceof InvalidSessionIdError) {
        res.status(400).json({ error: 'invalid_id' });
        return;
      }
      failure(res, err, 'chat-sessions reset');
    }
  });

  /**
   * Phase A / TA08 — clear the session's pinned Agent snapshot. Next
   * turn re-captures from the current registry state (typically the
   * fallback). Idempotent; no-op when the session has no snapshot.
   */
  router.post(
    '/sessions/:id/re-snapshot',
    async (req: Request, res: Response) => {
      const id = req.params['id'];
      if (typeof id !== 'string' || !isValidSessionId(id)) {
        res.status(400).json({ error: 'invalid_id' });
        return;
      }
      const store = resolveStore(res);
      if (!store) return;
      try {
        const existing = await ownSession(store, req, id);
        if (!existing) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        await store.clearSnapshot(id);
        res.json({ ok: true, sessionId: id });
      } catch (err) {
        if (err instanceof InvalidSessionIdError) {
          res.status(400).json({ error: 'invalid_id' });
          return;
        }
        failure(res, err, 'chat-sessions re-snapshot');
      }
    },
  );

  return router;
}

function failure(res: Response, err: unknown, logTag: string): void {
  answerInternalError(res, { code: 'internal_error', text: failedText(res), extra: { error: 'internal_error' } }, err, logTag);
}
