import type { CallAudience } from './callAudience.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { consumerHandles } from './bootHandles.js';
import type { NativeToolCallContext } from '@idaria/plugin-api';
import type { TurnOrigin } from '@idaria/channel-sdk';
import { chatOriginOf } from './chatOrigin.js';
import type { LlmProvider } from '@idaria/llm-provider';
import type { AudienceFloorProvider } from './audienceFloorGuard.js';
import type { CommandPolicyProvider } from './commandPolicyGuard.js';
import type { ChatParticipantsProvider } from './chatParticipants.js';
import type { McpInputSentinelMint } from './mcp/pendingMcpInput.js';
import type { PrivacyTurnHandle } from './privacyHandle.js';
import type { ToolReplayLedger } from './toolReplayLedger.js';
import type { TurnDataCollector } from './turnDataCollector.js';
import type { DiscretionTurnState } from './discretion/turnLabels.js';
import type { ConsultationTurnState } from './consultation/consultTool.js';

/**
 * Per-turn context that propagates implicitly through every `await` triggered
 * during a single agent runtime turn — via Node's AsyncLocalStorage.
 *
 * Carries:
 *   - `turnId`   — stable identifier for EntityRefBus / session-logger
 *                  correlation across concurrent Teams chats.
 *   - `turnDate` — the frozen "today" for this turn, as `YYYY-MM-DD` in
 *                  Europe/Berlin. Set once at turn start and read by every
 *                  `messages.create` site (agent runtime + helpers) so a
 *                  turn that rolls past midnight keeps a single, consistent
 *                  date throughout. Without this the Claude models guess
 *                  from training-data era (usually 2025) and silently
 *                  corrupt "letzte 3 Monate"-style Odoo queries.
 *   - `turnStartedAt` — #2376 / ADR-0340: the instant the turn started (ISO
 *                  8601, UTC), frozen together with `turnDate` (`turnClock`).
 *                  The date header names its clock time and zone, so every
 *                  model call of the turn sees the same "now".
 *   - `turnTimeZone` — #2379 / ADR-0350: the zone `turnDate` and the clock
 *                  time are read in (the speaker's, else the instance zone),
 *                  frozen by the same `turnClock` reading.
 *   - `chatParticipants` (optional) — lazy accessor for the active chat's
 *                  roster. Set by the Teams adapter (via TeamsRosterProvider)
 *                  in an outer ALS scope; the agent runtime re-threads it into
 *                  its own child scope so the `get_chat_participants` tool
 *                  can resolve the roster without the agent runtime knowing
 *                  anything about Teams. Undefined for non-channel turns
 *                  (HTTP /api/chat, tests) — callers must degrade gracefully.
 *
 * Usage:
 * - Entry points (agentRuntime.chat / agentRuntime.chatStream) compute
 *   both fields and establish context with `run(value, fn)` or `enter(value)`.
 * - Downstream code reads `currentTurnId()` / `currentTurnDate()`. The date
 *   helper falls back to a fresh value when called outside any turn context
 *   (unit tests, ad-hoc invocations) so callers never need a guard.
 */
/**
 * The graph read boundary of a turn (see
 * `TurnContextValue.graphReadScope`):
 *  - `chat` (`enforce-strict`): turns of this graph scope only;
 *    `scope: null` = none.
 *  - `members`: this agent's turns everyone present owns; `audience: null` =
 *    the room is not known, so none.
 *  - `user` (`off`, `enforce`, #2204): this agent's turns the turn's user sent,
 *    plus the turn's own chat (`ownScope`) in full; `userId: null` =
 *    none.
 *  - `nothing`: a turn the restriction cannot reach (context-free) — none.
 */
export type GraphReadScope =
  | { readonly kind: 'chat'; readonly scope: string | null }
  | {
      readonly kind: 'members';
      readonly audience: readonly string[] | null;
      readonly agentScopePrefix: string;
    }
  | {
      readonly kind: 'user';
      readonly userId: string | null;
      readonly agentScopePrefix: string;
      readonly ownScope: string | null;
    }
  | { readonly kind: 'nothing' };

export interface TurnContextValue {
  turnId: string;
  turnDate: string;
  /**
   * #2376 / ADR-0340 — the turn's frozen start instant (ISO 8601, UTC). Set
   * with `turnDate` from one `turnClock()` reading at turn start and carried
   * into every sub-scope, so the date header shows the same clock time on
   * every model call of the turn. Absent ⇒ readers fall back to "now".
   */
  turnStartedAt?: string;
  /**
   * #2379 / ADR-0350 — the IANA zone the turn's date and clock time are read
   * in: the speaker's zone when the channel reported a valid one
   * (`ChatTurnInput.userTimeZone`), else {@link instanceTimeZone}. Frozen with
   * `turnDate` / `turnStartedAt` by `turnClock()` and carried into every
   * sub-scope, so every model call of the turn names the same zone. Absent ⇒
   * {@link instanceTimeZone}.
   */
  turnTimeZone?: string;
  /**
   * #2312 / ADR-0301 — the servers this turn's kernel-minted connect prompts
   * named, by server id. Created per turn (shared by reference with the
   * turn's sub-scopes) so concurrent turns of one agent never mix.
   */
  mcpConnectRequests?: Map<string, { readonly serverId: string; readonly serverName: string }>;
  /**
   * #2043 — where a tool call of this turn comes from, handed to a plugin's
   * tool handler as its second argument. Built once at turn start from the
   * turn input (see `toolCallContext.ts`); kernel-stated, never model-supplied.
   */
  toolCall?: NativeToolCallContext;
  /**
   * Per-agent isolation — slug of the Agent (agent runtime) handling
   * this turn. Set by the agent runtime at turn start (= `this.agentId`).
   * Read by the per-call MemoryAccessor so a plugin's notes land under the
   * active agent runtime's namespace, and available to any other turn-scoped
   * consumer that needs the Agent identity. Undefined outside a turn (ad-hoc
   * invocations, activate-time plugin writes) → callers fall back to
   * `'default'`.
   */
  agentSlug?: string;
  /**
   * idaria user id of the human driving this turn (= turn input `userId`).
   * Set by the agent runtime at turn start. Used by dispatch-time consumers
   * that must attribute per-user data — e.g. MCP→KG ingestion writes the
   * observation with `aclOwners: [userId]` so it is recallable only by its
   * owner. Undefined for system/ad-hoc turns.
   */
  userId?: string;
  /**
   * #430 fixup (reviewer round 5) — the turn caller's CANONICAL `idariaUserId`
   * uuid, resolved ONCE by `resolveTurnOwnerIdentity` at turn start (see
   * `agentRuntime.ts`'s `runTurn`/`chatStream`) and reused by every
   * turn-scoped consumer that needs it for a KnowledgeGraph dataset ACL
   * check — currently `QueryDatasetTool` (viewer/owner filtering) and
   * `ingestAttachments` (dataset ownership on CSV import).
   *
   * Unlike `userId` above (which is the RAW turn input — a Teams AAD oid for
   * a channel turn, already-canonical for HTTP/CLI turns), this field is
   * ALWAYS the canonical uuid when set. Undefined when resolution wasn't
   * possible (no `KnowledgeGraph` wired up for a channel turn, or resolution
   * failed) — callers must treat that as "no identity available", never fall
   * back to the raw `userId` for an ACL decision.
   */
  resolvedIdariaUserId?: string;
  /**
   * ADR-0290 / ADR-0355 — the idaria account this turn speaks for
   * (`turnAccountUserId`): the session's account on a web turn, the linked
   * account on a channel turn (ADR-0225). Absent for every other turn. The
   * credential broker tools run as `user:<accountUserId>` and refuse without
   * it; never fall back to `userId` or `resolvedIdariaUserId`.
   */
  accountUserId?: string;
  /**
   * The User-Cluster the turn's run trace is filed under, resolved at the
   * start of the turn (`resolveRunTraceOwner`). A holder rather than a plain
   * id so "resolved to nobody" (`{}` — trace without a user link) is told
   * apart from "not resolved here" (absent — derive it as before).
   */
  runTraceOwner?: { readonly userId?: string };
  /**
   * W2-1 (#544) — the turn's session scope (`input.sessionScope`, falling back
   * to the turn id when the caller supplied none), as computed once by the
   * agent runtime entry point.
   *
   * Exists so the MCP manager can key a parked `input_required` record on
   * `{userId, sessionId, correlationId}` without a call-site parameter sweep.
   * NOT safe as a key on its own: `resolveScope` returns the literal
   * `'http-default'` for unscoped HTTP turns, so every such caller shares this
   * value — that was the live cross-user hole in #445. It is one component of
   * the triple, never the whole key.
   */
  sessionScope?: string;
  chatParticipants?: ChatParticipantsProvider;
  /**
   * #575 — resolves the audience floor for this turn: what everyone currently
   * present is jointly permitted to do. Invoked PER tool dispatch rather than
   * once per turn, because a turn-start snapshot is a TOCTOU hole (spec §5.2) —
   * somebody can join between the model deciding to call a tool and the call
   * firing.
   *
   * `undefined` when no audience source is installed, and that means the floor
   * is **not enforced** — not that it is closed. The distinction matters
   * enormously: a closed floor denies everything, so reading "nobody configured
   * this" as "closed" would silently disable every tool in every deployment.
   * Same shape and same reasoning as `privacyHandle` below.
   */
  audienceFloor?: AudienceFloorProvider;
  /**
   * #580 — resolves the shell-normalizing command policy in force for this turn.
   * Read PER tool dispatch by `commandPolicyGuard.guardToolCommands`, which
   * normalizes any command-shaped argument and applies the org floor + cascade.
   *
   * `undefined` when no policy provider is installed, and — exactly like
   * `audienceFloor` above — that means the policy is **not enforced**, not that
   * every command is denied. No shell-execute tool ships yet, so this is inert in
   * every current deployment; the seam exists so the primitive plugs straight in
   * when an execute (or command-carrying connector) tool lands.
   */
  commandPolicy?: CommandPolicyProvider;
  /**
   * Privacy-Proxy Slice 2.1: per-turn privacy handle threaded through the
   * call tree so every tool-dispatch site can intern raw tool results
   * behind the Privacy Shield v4 Data-Plane Boundary without an explicit
   * parameter sweep. Set by the agent runtime at the start of the turn
   * when a `privacy.redact@1` provider is registered; undefined when no
   * provider is installed (then tool results flow through unmodified).
   */
  privacyHandle?: PrivacyTurnHandle;
  /**
   * Phase C.2 — Raw tool-result capture hook. When set by an outer scope
   * (currently: the routine runner), every tool dispatch site (main agent
   * + helpers) invokes this callback with the RAW handler-returned
   * result BEFORE `privacy.internToolResultV4` interns it. The callback
   * is responsible for stashing the value somewhere it can be consumed
   * later (typically `routineTurnContext.currentRawToolResults()` from
   * the routines plugin). Repeat calls for the same tool name overwrite
   * the previous entry — last-write-wins.
   *
   * Undefined for chat turns and non-templated routine turns; tool
   * dispatch then skips the capture and behaves byte-identically to
   * pre-C.2.
   */
  captureRawToolResult?: (toolName: string, rawResult: string) => void;
  /**
   * #1747 — cancels the turn from outside: a routine run that timed out or
   * whose routine was paused or deleted while it ran. Installed by the caller
   * in an OUTER scope; the turn scope copies it, and both tool loops stop at
   * the next iteration (throwing the signal's reason) instead of running to
   * the end and paying for an answer nobody will receive. The web chat's
   * stream route sets it too: aborted with a `TurnStoppedError`
   * (`turnStop.ts`), the turn ends with its partial answer, marked as stopped.
   */
  abortSignal?: AbortSignal;
  /**
   * #1743 — the calling user's IANA zone, when the channel reported one
   * (`ChatTurnInput.userTimeZone`). Read by `manage_routine` so a routine is
   * evaluated in its creator's zone (ADR 0240). Never reaches the model.
   */
  userTimeZone?: string;
  /**
   * Canvas sentinel tap (idaria UI). Set by the @idaria/ui-orchestrator around a
   * canvas turn: every dispatch site hands a sentinel-bearing RAW tool
   * result (`_pending*` canvas directives) here BEFORE the privacy shield
   * interns it. The surface synthesis then composes patches from ground
   * truth — including server-side resolved dataset rows the LLM must never
   * see — while the LLM keeps receiving only the interned digest.
   * Undefined outside canvas turns (and on guard-less servers the streamed
   * result still carries the sentinel anyway); dispatch then behaves
   * byte-identically to before.
   */
  canvasSentinelSink?: (toolName: string, rawResult: string) => void;
  /**
   * Privacy Shield v4 — helper data-plane bridge. Set by the
   * agent runtime in a nested scope around a single domain-tool dispatch
   * (one per call, so concurrent helpers each get their own array via
   * AsyncLocalStorage). Every `internToolResultV4` a helper runs inside
   * that scope pushes its `datasetId` here; the agent runtime then hands the
   * parent agent the digests of those REAL datasets instead of re-interning
   * the helper's `[masked]`-baked prose. Undefined outside a domain-tool
   * dispatch — helper interning then behaves byte-identically to before.
   */
  helperDatasetSink?: string[];
  /**
   * Slice 2.5 — helper bypass flag. Set by the agent runtime in a
   * nested scope around a single domain-tool dispatch (alongside
   * `helperDatasetSink`). Flipped to `true` by `dispatchTool` whenever
   * a tool call inside that scope honors the administrator's per-plugin
   * `bypass` setting and returns raw. The parent dispatch reads this at
   * the end of the helper run: if set AND `helperDatasetSink` is
   * empty, it passes the helper's narration through raw (instead of
   * interning it) — because the helper already saw real values for
   * the bypassed tools, its narration already carries real content and
   * re-interning would mask the synthesis the user is asking for.
   *
   * Mutable holder so the inner scope's writes are visible to the outer
   * scope's reader after `turnContext.run(...)` returns. Undefined
   * outside a domain-tool dispatch.
   */
  helperBypassFlag?: { value: boolean };
  /**
   * Slice 2.5 — agent plugin id (manifest `identity.id`) of the
   * currently-executing helper's owning agent. Set by the
   * agent runtime in the nested scope around a domain-tool dispatch
   * (alongside `helperDatasetSink` and `helperBypassFlag`) BEFORE
   * the helper's tool loop runs. Read by the privacy bypass resolver
   * inside `LocalHelper.dispatchToolToTool` to look up the administrator's
   * `_privacy_mode` on the OWNING agent — so a single bypass setting
   * on (e.g.) `@idaria/agent-confluence` applies to every
   * `confluence_search` / `confluence_get_page` call the helper
   * makes, regardless of which integration plugin contributed the
   * underlying tool. Undefined outside a domain-tool dispatch.
   */
  helperOwnerPluginId?: string;
  /**
   * MCP call attribution overrides (epic #459 W2, issue #462). The audit
   * observer in `McpManager.callTool` derives the caller taxonomy
   * (agent | helper | skill | plugin | unattributed) from the turn context;
   * these two fields let a non-agent dispatch surface identify itself: the
   * skill-binding path (#456) sets `mcpCallerKind: 'skill'` +
   * `mcpCallerId: <skill slug>`, the plugin accessor (#458) sets
   * `'plugin'` + the plugin id. Unset for plain agent/helper turns.
   */
  mcpCallerKind?: 'skill' | 'plugin';
  mcpCallerId?: string;
  /**
   * Epic #459 W9 (codex fold) — the identity MCP OAuth tokens are keyed to for
   * this turn. Set by the turn's entry point to the authenticated user so the
   * manager resolves that user's token. Unset outside a user turn; the auth
   * provider then falls back to the administrator scope.
   */
  mcpUserKey?: string;
  /**
   * ADR-0206 — set by an entry point that runs with no human to answer: a
   * routine, a trigger firing, a Conductor step. `McpManager.callTool` then
   * starts no OAuth flow and parks no input request; it returns a typed
   * `auth_required` / `input_required` failure instead. Carried into the
   * agent runtime's own turn scope like `mcpUserKey`.
   */
  mcpUnattended?: boolean;
  /**
   * #1921 — the helper whose inner tool loop is running. Set by
   * `LocalHelper` around each inner tool call so the MCP call audit names
   * the helper instead of the agent runtime that consulted it.
   */
  mcpHelperName?: string;
  /**
   * #1921 — `turnId` is an entry point's placeholder, not a turn. The web
   * chat route's outer scope sets one that the agent runtime replaces in its
   * own scope; a tool that runs in the outer scope (subscription CLI, fast
   * path) must not be audited under it.
   */
  turnIdIsPlaceholder?: boolean;
  /**
   * The steering registration the HTTP chat route opened for this turn
   * (`steeringBus.open`). The agent runtime attaches to it instead of opening
   * its own, so steers sent before the runtime starts already wait for this
   * turn. Only on the route's outer scope; never carried into a sub-scope.
   */
  steeringTicket?: string;
  /**
   * Epic #459 W4/W5 (codex fold), #2051 — the working mode (skill) the
   * per-turn selector chose for this turn, or undefined when the turn runs
   * without one. Skill-bound MCP DomainTools check it at dispatch: a tool
   * bound to skill X must not be callable on a turn where X is not the active
   * working mode (that would exceed the bind-time consent). Set by the
   * agent runtime right after mode selection, mutated on the live store so
   * nested scopes see it.
   */
  activeWorkingModeSkillId?: string;
  /**
   * W2-1 (#544) — outcome of an MCP `input_required` REPLAY performed at turn
   * start, as a note to append to the user's wire message so the model can
   * narrate the result in this same turn.
   *
   * Rides the turn context rather than a parameter for the same reason
   * `privacyHandle` does: it would otherwise need threading through
   * `runTurn → chatInContext → chatInContextInner` and the streaming mirror of
   * all three, on both of which every call site already passes `input`. Written
   * onto the LIVE store inside the turn scope (same technique as
   * `activeWorkingModeSkillId`), read once when the wire messages are assembled.
   *
   * Carries no collected values — those may be secrets the user typed for the
   * server, and this string reaches the LLM and the session log.
   */
  mcpInputReplayNote?: string;
  /**
   * #570 — per-dispatch provenance receipt for the MRTR sentinel.
   *
   * Installed by `dispatchTool` in a nested scope around a SINGLE tool dispatch
   * (one box per call, so concurrent calls in one `allSettled` batch cannot see
   * each other's), and written only by `McpManager.parkInputRequired` when it
   * mints a `[mcp_input_required:<id>]` sentinel. The Privacy Shield reads it
   * back to decide whether a result may skip interning: without this the
   * sentinel is interned like any other tool result and the whole #544 card
   * flow is dead whenever a privacy shield is installed — which is the default.
   *
   * Undefined when no privacy handle is active (nothing interns, so nothing
   * needs exempting) — dispatch then behaves byte-identically to before.
   * See {@link McpInputSentinelMint} for why this is not a string-shape check.
   */
  mcpInputSentinelMint?: McpInputSentinelMint;
  /**
   * Set to `true` once this turn READ a memory file (`memory` tool, `view` on a
   * concrete file — not the `/memories` directory listing the read-convention
   * performs on every turn, and not a write). Drives the Fresh-Check affordance:
   * a re-run without memory can only differ when memory actually fed the answer.
   *
   * Rides the turn context because the run trace deliberately records only
   * `{callId, toolName, durationMs, isError}` — the tool INPUT never reaches it,
   * so the command + path are observable at dispatch time and nowhere after.
   *
   * Mutable holder, NOT a bare boolean, for the same reason as
   * {@link helperBypassFlag}: with a privacy shield installed, `dispatchTool`
   * re-enters a nested scope holding a SHALLOW COPY of this store, so a write to
   * a plain field would land on the copy and be discarded when that scope
   * returns — i.e. the flag would work only on guard-less hosts. The box is
   * copied by reference, so the write survives.
   *
   * Installed once per turn, which deliberately makes a HELPER's memory read
   * count for the parent turn too: the helper's answer feeds the agent runtime's,
   * so memory did reach the user either way.
   */
  memoryFileRead?: { value: boolean };
  /**
   * Which turns of the knowledge graph this turn may read ({@link
   * GraphReadScope}), set in every context-memory mode once the kernel has
   * bound the turn's memory. Read by graph and process reads outside the
   * kernel's own recall (the plugin `KnowledgeGraphAccessor`, the bounded
   * plugin services, the process tools), so a domain tool cannot search past
   * the boundary the recall legs keep. An empty box is not a grant: plugin
   * turn reads throw `GraphServiceRefusedError` (`no-boundary`, ADR-0044) and
   * the process tools see none. Mutable holder for the same shallow-copy
   * reason as {@link memoryFileRead}.
   */
  graphReadScope?: { value?: GraphReadScope };
  /**
   * The turn's wire view: its user message exactly as the model received it
   * (normalised — an MCP input-card reply is its label by then — and masked
   * under the turn's policy) and its final answer exactly as the model wrote
   * it, BEFORE surrogate restore. Written by the answer loops, read once when
   * a fact-check-wrapped turn hands its privacy state over: the fact check
   * may see only this view — never the caller's raw text, never restored
   * values. Mutable holder for the same shallow-copy reason as
   * {@link memoryFileRead}.
   */
  wireView?: {
    userMessage?: string;
    answer?: string;
    /**
     * ADR-0387 item 13 — set in a consultation run only: true when the answer
     * as the model wrote it holds no surrogate of this turn's shield. Absent
     * or false: unknown, or it does.
     */
    answerSurrogateFree?: boolean;
    /**
     * #2598 — set in a consultation run only, when the shield rendered the
     * answer (`v4_render_answer`): the render as the model may see it
     * (`PrivacyRenderedAnswer.modelText`) and whether it holds no surrogate
     * of this turn's shield. The person gets the rendered answer, not the
     * model's closing text, so a lead reads this instead of `answer`.
     */
    renderedAnswer?: { readonly text: string; readonly surrogateFree: boolean };
  };
  /**
   * ADR-0198 — storage keys of the files the user uploaded in THIS turn (the
   * adapter-stated `storedAttachments`, ADR-0178). A tool that reads one of them returns
   * the user's own upload, so its text may be prompt-masked instead of
   * interned (`isPromptMaskedUploadCall`). Absent ⇒ no upload counts as own.
   */
  turnUploadKeys?: ReadonlySet<string>;
  /**
   * `true` when the turn's chat already held a readable upload when the turn
   * started (`AttachmentReader.chatHasReadableUpload`). With
   * {@link turnUploadKeys} it decides whether `read_attachment` and
   * `transcribe_recording` are offered. Absent ⇒ no.
   */
  chatHasStoredUpload?: boolean;
  /**
   * #1543 — the provenance notes of this turn's Privacy Shield renders
   * (`PrivacyV4ToolResult.renderProvenance`): source tool, verb chain, row
   * counts, column labels — never a value. Appended to the persisted answer
   * so the next turn knows which query produced the table the user sees (its
   * rows are turn-scoped and gone by then). Mutable holder for the same
   * shallow-copy reason as {@link memoryFileRead}.
   */
  renderProvenance?: { notes: string[] };
  /**
   * #2085 — this turn's side-channel data (spec 2042 §5.13): what the kernel
   * tool `deliver_data` collected for the answer, never shown to a model. Set
   * by the agent runtime at turn start and shared by reference with every
   * nested scope; `undefined` outside an agent runtime turn, where
   * `deliver_data` refuses.
   */
  dataSideChannel?: TurnDataCollector;
  /**
   * Where the agent runtime's own model calls run this turn — its provider and
   * model after `resolveTurnExecution`, and after a fallback hop the fallback.
   * Read by `LocalHelper` as ITS fallback: a helper whose configured model
   * the provider does not serve (a stale manifest/`HELPER_MODEL` id after a
   * provider switch) hops onto the model the turn demonstrably runs on instead
   * of failing the delegation. Empty box = no agent runtime turn (builder,
   * tests), so no helper fallback. Mutable holder for the same
   * shallow-copy reason as {@link memoryFileRead}.
   */
  agentRuntimeExecution?: { value?: AgentRuntimeExecution };
  /**
   * #904 — the memory-tool handler bound to the turn that is currently
   * delegating to a helper.
   *
   * Installed by `dispatchToolInner` in a nested scope around a SINGLE
   * domain-tool dispatch, and read by the `memory` tool an administrator granted to
   * that helper. It carries the very handler the parent's own dispatch uses
   * for this turn — the turn-bound stack `MemoryBinder.forOrigin` produced, or
   * the build-time agent-scoped one when context memory is off — so the
   * helper writes inside the same scope as its parent instead of into the
   * undecorated root store the memory provider plugin registered.
   *
   * Undefined outside a domain-tool dispatch, and that means the helper's
   * memory tool REFUSES the call. Deny, never widen: this is the whole reason
   * an ambient field is acceptable for a security boundary that #903
   * deliberately threaded as an explicit parameter elsewhere — losing this
   * scope closes the tool, whereas losing `turnMemory` in the agent runtime
   * would have silently reopened a wider store.
   */
  helperMemoryHandler?: HelperMemoryHandler;
  /**
   * The request's tool replay ledger (`toolReplayLedger.ts`). Set by the
   * agent runtime's turn entry point (`runTurnCore`, `chatStream`): the ledger a
   * fact check bound to the input for this request, or a turn-local one that
   * keeps no results. Every seam that runs a tool handler consults it before
   * the handler runs — `AgentRuntime.dispatchToolDeadlined`,
   * `LocalHelper.dispatch`, `ToolDispatchService.invoke` — so a re-entry
   * replays the first run's results and nothing repeats a call whose outcome
   * is unknown. Carried into every nested scope by the `{ ...ctx }` spread —
   * but not into work that outlives the turn (a long-running task's runner),
   * which gets a ledger of its own (`runDetachedFromRequestLedger`);
   * undefined outside a turn (the public MCP endpoint), where every dispatch
   * executes as before. Holds raw handler results: never log or persist it.
   */
  toolReplayLedger?: ToolReplayLedger;
  /**
   * Spec 2042 §5.11 — the turn's discretion state: the union of the labels of
   * everything read this turn, the turn's own chat and its readers.
   * Installed once per turn; a mutable box for the same shallow-copy reason
   * as {@link memoryFileRead}. Undefined outside a turn: nothing is labelled
   * and no egress is checked (see `discretion/turnLabels.ts`).
   */
  discretion?: DiscretionTurnState;
  /**
   * Spec 2042 §5.4 — the turn's consultations: the origin and user a
   * consulted colleague runs with, and the contributions the harness delivers
   * with the answer. Mutable box, installed once per turn.
   */
  consultation?: ConsultationTurnState;
}

/** See `TurnContextValue.agentRuntimeExecution`. */
export interface AgentRuntimeExecution {
  readonly provider: LlmProvider;
  readonly model: string;
}

/**
 * Structural view of `MemoryToolHandler` (`@idaria/memory`). Declared here
 * rather than imported so `turnContext` — which every layer imports — keeps its
 * dependency-free shape.
 */
export interface HelperMemoryHandler {
  handle(input: unknown): Promise<string>;
}

const storage = new AsyncLocalStorage<TurnContextValue>();

/**
 * The grant check of the agent a turn belongs to (`AgentRuntime.isToolGranted`,
 * `AgentRuntime.holdsPlugin`).
 */
export interface AgentTurnGrants {
  isToolGranted(name: string, pluginId: string | undefined, agentScope?: string): boolean;
  /** Whether the agent holds the plugin: its tools are part of the agent's envelope. */
  holdsPlugin(pluginId: string): boolean;
}

/**
 * ADR-0393 — whose turn the current call runs in, as the KERNEL established
 * it. Kept in a store of its own, private to this module, and deliberately
 * not in {@link TurnContextValue}: that object is shared with plugins (the
 * `turnContext` service) and is no authority for whose turn it is.
 *
 * `null` marks a stretch that is outside every agent turn although one is on
 * the stack: one agent's turn asking another agent ({@link outsideAgentTurn}).
 */
interface AgentTurnState {
  readonly grants: AgentTurnGrants;
  /** #2507 — who the turn is for, as the kernel established it at turn start. */
  readonly identity: AgentTurnIdentity | undefined;
  /** False once the turn ended: work that outlives the turn is not the agent's. */
  active: boolean;
  /**
   * #2551 — the turn's graph read boundary and shield, as the kernel's memory
   * binding set them ({@link publishAgentTurnGraphRead}). Unset until then.
   */
  graphRead?: AgentTurnGraphRead;
  /**
   * ADR 0424 — whom the turn's tool calls are for (`callAudience.ts`). Set at
   * turn open, or once by {@link publishAgentTurnAccess}; never replaced.
   */
  access?: CallAudience;
  /** #2578 — the turn's id and tool call context, as the kernel stated them at turn start. */
  readonly record: AgentTurnRecord | undefined;
}

/**
 * #2578 / ADR-0427 — what the kernel stated about an agent turn when it opened
 * it: the id it generated for the turn and the tool call context it built
 * from the turn input. Frozen. `TurnContextValue.turnId` and `.toolCall` are
 * the turn scope's copies, which plugins can read and run code under; the
 * `turnContext@1` facade answers from this record.
 */
export interface AgentTurnRecord {
  /** The id the kernel generated for this turn. Never an entry point's placeholder. */
  readonly turnId?: string;
  /** Where a tool call of this turn comes from (`buildToolCallContext`). */
  readonly toolCall?: NativeToolCallContext;
}

const TOOL_CALL_TEXT_FIELDS = [
  'agentSlug',
  'channelType',
  'chatId',
  'inboundEventId',
  'callerPrincipalId',
  'replyToMessageId',
] as const satisfies ReadonlyArray<keyof NativeToolCallContext>;

const nonEmptyText = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** A frozen copy of a tool call context: its text fields only, read once. */
function freezeToolCall(call: NativeToolCallContext): NativeToolCallContext {
  const copy: Record<string, unknown> = {};
  for (const field of TOOL_CALL_TEXT_FIELDS) {
    const value = nonEmptyText(call[field]);
    if (value !== undefined) copy[field] = value;
  }
  const ref = call.callerUserRef;
  const kind = nonEmptyText(ref?.kind);
  const id = nonEmptyText(ref?.id);
  if (kind !== undefined && id !== undefined) {
    const displayName = nonEmptyText(ref?.displayName);
    copy.callerUserRef = Object.freeze({ kind, id, ...(displayName !== undefined ? { displayName } : {}) });
  }
  return Object.freeze(copy) as NativeToolCallContext;
}

function freezeAgentTurnRecord(record: AgentTurnRecord): AgentTurnRecord {
  const turnId = nonEmptyText(record.turnId);
  return Object.freeze({
    ...(turnId !== undefined ? { turnId } : {}),
    ...(record.toolCall !== undefined ? { toolCall: freezeToolCall(record.toolCall) } : {}),
  });
}

/**
 * #2551 / ADR-0409 — what a graph read inside an agent turn may see, as the
 * kernel decided it: the boundary the memory binding computed (ADR-0044) and
 * whether the turn runs under a privacy shield. The scope's
 * `graphReadScope` and `privacyHandle` are the copies plugins can read and run
 * code under; readers that bound a read ask this record.
 */
export interface AgentTurnGraphRead {
  readonly boundary: GraphReadScope;
  /** The turn runs under a privacy shield. */
  readonly shielded: boolean;
  /** The turn's privacy handle, when the kernel knows it (`isCurrentTurnUnprotected`). */
  readonly privacyHandle?: PrivacyTurnHandle;
  /** The turn's id. */
  readonly turnId?: string;
  /** The turn's own chat (raw session scope). */
  readonly sessionScope?: string;
}

/**
 * #2507 / ADR-0409 — the identity the kernel established for an agent turn:
 * the agent and the person it runs for. Taken where the kernel opens the turn,
 * from values the kernel computed, and frozen. The fields of the same names on
 * {@link TurnContextValue} are the turn scope's copy, which plugins can read
 * and run code under (the `turnContext` service); a reader that decides reach
 * or ownership asks this record ({@link currentAgentTurn}, `kernelTurnIdentity`).
 */
export interface AgentTurnIdentity {
  /** The agent's slug (`TurnContextValue.agentSlug`). */
  readonly agentSlug: string;
  /** The turn's user id as the kernel accepted it (`ChatTurnInput.userId`). */
  readonly userId?: string;
  /** The canonical idaria user id resolved at turn start. */
  readonly resolvedIdariaUserId?: string;
  /** The account the turn speaks for (ADR-0290 / ADR-0355). */
  readonly accountUserId?: string;
  /** The identity MCP OAuth tokens are keyed to. */
  readonly mcpUserKey?: string;
  /** An entry point with nobody to answer (ADR-0206). */
  readonly mcpUnattended?: boolean;
  /**
   * ADR-0416 — the person key (`directory_people.external_id`, the AAD object
   * id) of the ACTIVE directory person the turn answers, as
   * `resolveTurnOwnerIdentity` found it. Kernel record only: not a field of
   * the turn scope, so a plugin's scope can neither state nor read it;
   * `directoryPeople@1.currentTurnPerson()` answers from it.
   */
  readonly directoryPersonKey?: string;
  /**
   * ADR-0415 — set only for a turn that answers a message a person sent in a
   * channel ({@link UploadTurnFacts}). Kernel record only, like
   * {@link directoryPersonKey}: `turnUploads@1` and the binding of the turn's
   * uploads read it, never the plugin-visible scope.
   */
  readonly uploadTurn?: UploadTurnFacts;
  /**
   * The chat a person's turn came from: the chat part of the origin the
   * channel stated (`turnChatOrigin.ts`). Kernel record only. A routine
   * created in the turn stores it and runs as the same person in that room.
   */
  readonly chatOrigin?: TurnOrigin;
}

/**
 * ADR-0415 — what the kernel knows about a turn that answers a person in a
 * channel: the chat, who wrote, and the message. The binding of an
 * upload records the sender and the turn from here, and `turnUploads@1`
 * compares them with the turn a plugin's call runs in.
 */
export interface UploadTurnFacts {
  /** The turn's raw session scope (its chat, ADR-0178). */
  readonly sessionScope: string;
  /** Chat principal of the person the turn answers (ADR-0032). */
  readonly senderPrincipal: string;
  /** Opaque per-turn key: an upload bound with it came with this turn's message. */
  readonly turnKey: string;
  /** Platform id of the message the turn answers, when the channel stated it. */
  readonly messageId?: string;
  /** Platform id the turn's message replied to, when the channel stated it. */
  readonly replyToMessageId?: string;
  /**
   * The channel-native chat id (`TurnOrigin.channelChatId`).
   * Message ids are unique per chat only, so a reply is bound to a
   * sent message by both.
   */
  readonly channelChatId?: string;
}

/** The identity fields of a turn scope, the ones {@link AgentTurnIdentity} answers. */
export const TURN_IDENTITY_FIELDS = [
  'agentSlug',
  'userId',
  'resolvedIdariaUserId',
  'accountUserId',
  'mcpUserKey',
  'mcpUnattended',
] as const satisfies ReadonlyArray<keyof AgentTurnIdentity & keyof TurnContextValue>;

/** A frozen copy of `identity` with only its own, set fields. */
export function freezeAgentTurnIdentity(identity: AgentTurnIdentity): AgentTurnIdentity {
  const copy: Record<string, unknown> = { agentSlug: String(identity.agentSlug) };
  for (const field of TURN_IDENTITY_FIELDS) {
    if (field === 'agentSlug') continue;
    const value = identity[field];
    if (field === 'mcpUnattended') {
      if (value === true) copy[field] = true;
    } else if (typeof value === 'string' && value !== '') {
      copy[field] = value;
    }
  }
  // ADR-0416 — kept on the record, never copied into a scope (not in TURN_IDENTITY_FIELDS).
  if (typeof identity.directoryPersonKey === 'string' && identity.directoryPersonKey !== '') {
    copy.directoryPersonKey = identity.directoryPersonKey;
  }
  // ADR-0415 — likewise kernel record only; copied field by field and frozen.
  const upload = identity.uploadTurn;
  if (
    upload !== undefined &&
    typeof upload.sessionScope === 'string' && upload.sessionScope !== '' &&
    typeof upload.senderPrincipal === 'string' && upload.senderPrincipal !== '' &&
    typeof upload.turnKey === 'string' && upload.turnKey !== ''
  ) {
    copy.uploadTurn = Object.freeze({
      sessionScope: upload.sessionScope,
      senderPrincipal: upload.senderPrincipal,
      turnKey: upload.turnKey,
      ...(typeof upload.messageId === 'string' && upload.messageId !== '' ? { messageId: upload.messageId } : {}),
      ...(typeof upload.replyToMessageId === 'string' && upload.replyToMessageId !== ''
        ? { replyToMessageId: upload.replyToMessageId }
        : {}),
      ...(typeof upload.channelChatId === 'string' && upload.channelChatId !== ''
        ? { channelChatId: upload.channelChatId }
        : {}),
    });
  }
  // Likewise kernel record only; rebuilt field by field and frozen.
  const chatOrigin = chatOriginOf(identity.chatOrigin);
  if (chatOrigin !== undefined) copy.chatOrigin = chatOrigin;
  return Object.freeze(copy) as unknown as AgentTurnIdentity;
}

const agentTurnStorage = new AsyncLocalStorage<AgentTurnState | null>();

/** One agent turn the kernel opened ({@link openAgentTurn}). */
export interface AgentTurn {
  /** Runs `fn` inside the turn. */
  run<T>(fn: () => T): T;
  /** Ends the turn. Whatever was started inside it stops counting as the agent's. */
  end(): void;
}

/**
 * Opens a turn of the agent whose grant check is `grants`, for `identity`
 * (#2507). Reached only through {@link installAgentTurns}.
 */
function openAgentTurn(
  grants: AgentTurnGrants,
  identity?: AgentTurnIdentity,
  record?: AgentTurnRecord,
  access?: CallAudience,
): AgentTurn {
  const state: AgentTurnState = {
    grants,
    identity: identity !== undefined ? freezeAgentTurnIdentity(identity) : undefined,
    record: record !== undefined ? freezeAgentTurnRecord(record) : undefined,
    active: true,
    ...(access !== undefined ? { access } : {}),
  };
  return {
    run: (fn) => agentTurnStorage.run(state, fn),
    end: () => {
      state.active = false;
    },
  };
}

/**
 * Runs `fn` outside every agent turn. For the kernel code that lets one
 * agent's turn ask another agent: what the asked agent does before and after
 * its own turn opens is not the asker's.
 */
export function outsideAgentTurn<T>(fn: () => T): T {
  return agentTurnStorage.run(null, fn);
}

/**
 * ADR 0424 — records whom the tool calls of `owner`'s running turn are for,
 * when the turn was opened without it (the subscription-CLI backend opens the
 * turn before it computes the room). The first record stays: a later call
 * cannot replace it.
 */
function publishAgentTurnAccess(owner: AgentTurnGrants, access: CallAudience): void {
  const state = agentTurnStorage.getStore();
  if (state === undefined || state === null || state.grants !== owner || state.access !== undefined) return;
  state.access = access;
}

/** ADR 0424 — whom the running agent turn's tool calls are for, if recorded. */
export function currentAgentTurnAccess(): CallAudience | undefined {
  const state = agentTurnStorage.getStore();
  return state?.active === true ? state.access : undefined;
}

/** The grant check and identity of the agent whose running turn the current call is in. */
export function currentAgentTurn():
  | { readonly grants: AgentTurnGrants; readonly identity: AgentTurnIdentity | undefined }
  | undefined {
  const state = agentTurnStorage.getStore();
  return state?.active === true ? { grants: state.grants, identity: state.identity } : undefined;
}

/**
 * #2578 — the record of the agent turn the current call is in, with that
 * turn's grant check. `undefined` outside every agent turn, once the turn
 * ended, and for a turn opened without a record.
 */
export function currentAgentTurnRecord():
  | { readonly grants: AgentTurnGrants; readonly record: AgentTurnRecord }
  | undefined {
  const state = agentTurnStorage.getStore();
  if (state?.active !== true || state.record === undefined) return undefined;
  return { grants: state.grants, record: state.record };
}

/**
 * #2551 — records the graph read boundary and shield of the agent turn the
 * call runs in, when that turn is `owner`'s (the agent runtime whose memory
 * binding computed them). Any other turn, or none, is left as it is: an
 * agent never writes another agent's boundary.
 *
 * A turn binds its memory more than once (the subscription-CLI path binds
 * again to record the turn, after its tools ran). The boundary is the
 * kernel's computation and is replaced; turn id, chat and privacy
 * handle are kept from the first record, and a shield once recorded stays:
 * a later call cannot carry values a plugin put into the scope since.
 */
function publishAgentTurnGraphRead(owner: AgentTurnGrants, graphRead: AgentTurnGraphRead): void {
  const state = agentTurnStorage.getStore();
  if (state === undefined || state === null || state.grants !== owner) return;
  const before = state.graphRead;
  const nonEmpty = (value: unknown): string | undefined =>
    typeof value === 'string' && value !== '' ? value : undefined;
  const privacyHandle = before ? before.privacyHandle : graphRead.privacyHandle;
  const turnId = before ? before.turnId : nonEmpty(graphRead.turnId);
  const sessionScope = before ? before.sessionScope : nonEmpty(graphRead.sessionScope);
  state.graphRead = Object.freeze({
    boundary: Object.freeze(structuredClone(graphRead.boundary)),
    shielded: before?.shielded === true || graphRead.shielded === true || privacyHandle !== undefined,
    ...(privacyHandle !== undefined ? { privacyHandle } : {}),
    ...(turnId !== undefined ? { turnId } : {}),
    ...(sessionScope !== undefined ? { sessionScope } : {}),
  });
}

/**
 * #2551 — the graph read the kernel recorded for the agent turn the current
 * call was started in, with that turn's grants and identity. Ended turns
 * count: a hook that runs after the answer still reads within the boundary of
 * its turn. `undefined` outside every agent turn and before the binding.
 */
export function agentTurnGraphRead():
  | {
      readonly grants: AgentTurnGrants;
      readonly identity: AgentTurnIdentity | undefined;
      readonly graphRead: AgentTurnGraphRead;
    }
  | undefined {
  const state = agentTurnStorage.getStore();
  if (state === undefined || state === null || state.graphRead === undefined) return undefined;
  return { grants: state.grants, identity: state.identity, graphRead: state.graphRead };
}

/** The writers of the kernel's agent-turn record. */
export interface AgentTurnWriters {
  /** Opens a turn of the agent whose grant check is `grants`, for `identity`. */
  open(grants: AgentTurnGrants, identity?: AgentTurnIdentity, record?: AgentTurnRecord, access?: CallAudience): AgentTurn;
  /** ADR 0424 — records whom the running turn's tool calls are for, once. */
  publishAccess(owner: AgentTurnGrants, access: CallAudience): void;
  /** #2551 — records the running turn's graph read boundary and shield. */
  publishGraphRead(owner: AgentTurnGrants, graphRead: AgentTurnGraphRead): void;
}

/**
 * #2716 / ADR 0442 — the only way to open an agent turn or write its record.
 * Slots: the agent runtime (`agentRuntime`) and the subscription-CLI runtime
 * (`cli`) take theirs when their modules load; `kernel` is the kernel's,
 * closed at boot. A second take throws. Not in the package index, and not a
 * method of the published `turnContext` service.
 *
 * ADR 0447 rule 3 — the `agentRuntime` and `cli` slots are holder slots: they
 * write only for an agent runtime or CLI runtime the kernel built.
 */
export const installAgentTurns = consumerHandles(
  'agent turn',
  ['cli', 'kernel', 'agentRuntime'] as const,
  { open: openAgentTurn, publishAccess: publishAgentTurnAccess, publishGraphRead: publishAgentTurnGraphRead } as AgentTurnWriters,
  { agentRuntime: 'agent runtime', cli: 'CLI runtime' },
);

/**
 * Which agent turn the current call was started in, ended or not: an opaque
 * identity to compare with `===`. `undefined` where no agent turn is on the
 * stack, `null` inside {@link outsideAgentTurn}.
 */
export function currentAgentTurnKey(): object | null | undefined {
  return agentTurnStorage.getStore();
}

/**
 * Whether `key`, a value {@link currentAgentTurnKey} returned, names an agent
 * turn that has ended. `false` for a running turn and for no turn at all
 * (`undefined`, `null`): nothing says those are over.
 */
export function agentTurnKeyEnded(key: object | null | undefined): boolean {
  return key !== undefined && key !== null && (key as AgentTurnState).active === false;
}

/**
 * {@link turnContext.runGenerator} for an agent turn: every advance of the
 * generator runs inside `agentTurn` and inside the turn scope `value`.
 */
export function runGeneratorInAgentTurn<T>(
  agentTurn: AgentTurn,
  value: TurnContextValue,
  makeGenerator: () => AsyncGenerator<T>,
): AsyncGenerator<T> {
  return runGeneratorInContext(value, makeGenerator, agentTurn.run);
}

/**
 * Runs `fn` in the turn scope `value`, or with no turn scope at all when
 * `value` is `undefined` (#2525: a plugin-stated turn must not inherit the
 * identity of the scope the plugin called from). Kernel code only: not a
 * method of the published `turnContext` service.
 */
export function runInTurnScope<T>(value: TurnContextValue | undefined, fn: () => T): T {
  return storage.run(value as TurnContextValue, fn);
}

/** {@link runInTurnScope} for an async generator: every advance runs in `value`. */
export function runGeneratorInTurnScope<T>(
  value: TurnContextValue | undefined,
  makeGenerator: () => AsyncGenerator<T>,
): AsyncGenerator<T> {
  return runGeneratorInContext(value, makeGenerator);
}

export const turnContext = {
  /** Runs `fn` with `value` as the active turn. Use from regular async fns. */
  run<T>(value: TurnContextValue, fn: () => Promise<T>): Promise<T> {
    return storage.run(value, fn);
  },
  /**
   * `run` for any return type (a sync value, a promise, a generator): the
   * subscription-CLI turn wraps every call it makes in its captured context
   * this way (#2194).
   */
  runScoped<T>(value: TurnContextValue, fn: () => T): T {
    return storage.run(value, fn);
  },
  /**
   * Sets the turn context for the current async resource and its descendants.
   *
   * ⚠️ NOT usable from an async generator. `enterWith` binds the store to the
   * async resource that is executing at that instant, but a generator is
   * resumed in the async context of whoever called `.next()` — so the store is
   * gone the moment the generator yields, and every continuation after that
   * point sees either nothing or the CONSUMER's ambient scope. The streaming
   * agent runtime entry point used to do exactly this, which silently broke MCP
   * audit attribution (`callerKind`/`turnId`/`mcpUserKey`) on every streaming
   * turn. Use {@link runGenerator} from generators.
   *
   * Correct uses are plain async functions whose own async chain bounds the
   * scope — e.g. an Express route handler establishing a per-request identity.
   */
  enter(value: TurnContextValue): void {
    storage.enterWith(value);
  },
  /**
   * Establishes `value` for the entire lifetime of an async generator — the
   * `run()` equivalent that composes with `yield`.
   *
   * Every advance of the inner generator is performed inside `storage.run`, so
   * the context is active for exactly the spans that execute generator body
   * code, and is NOT active while the consumer processes a yielded value.
   * `value` is passed by reference on every step, so writes onto the live store
   * (`activeWorkingModeSkillId`, `mcpInputReplayNote`) stay visible to later steps
   * — same semantics `run()` gives a plain async function.
   */
  runGenerator<T>(
    value: TurnContextValue,
    makeGenerator: () => AsyncGenerator<T>,
  ): AsyncGenerator<T> {
    return runGeneratorInContext(value, makeGenerator);
  },
  /**
   * Runs `fn` in an outer scope that only installs a `chatParticipants`
   * provider — turnId/turnDate are left as placeholders the agent runtime
   * will overwrite in its own `run()`. Used by channel adapters (Teams)
   * to hand the tool a way to resolve the roster without needing to know
   * a valid turnId up-front.
   */
  runWithChatParticipants<T>(
    chatParticipants: ChatParticipantsProvider,
    fn: () => Promise<T>,
  ): Promise<T> {
    const prev = storage.getStore();
    return storage.run(
      {
        turnId: prev?.turnId ?? '',
        turnDate: prev?.turnDate ?? today(),
        ...(prev?.turnStartedAt ? { turnStartedAt: prev.turnStartedAt } : {}),
        ...(prev?.turnTimeZone ? { turnTimeZone: prev.turnTimeZone } : {}),
        ...(prev?.agentSlug ? { agentSlug: prev.agentSlug } : {}),
        chatParticipants,
        // W3-A: the caller identity MCP OAuth tokens are keyed to must survive
        // an adapter-established outer scope, or every audited MCP call on a
        // channel turn records `unresolved` and a `per_user` server fails closed.
        ...(prev?.mcpUserKey ? { mcpUserKey: prev.mcpUserKey } : {}),
        ...(prev?.mcpUnattended ? { mcpUnattended: true } : {}),
        ...(prev?.privacyHandle ? { privacyHandle: prev.privacyHandle } : {}),
        ...(prev?.captureRawToolResult
          ? { captureRawToolResult: prev.captureRawToolResult }
          : {}),
        ...(prev?.canvasSentinelSink
          ? { canvasSentinelSink: prev.canvasSentinelSink }
          : {}),
      },
      fn,
    );
  },
  /** Full context object, or undefined when called outside any turn. */
  current(): TurnContextValue | undefined {
    return storage.getStore();
  },
  /** Convenience accessor. Undefined outside any turn context. */
  currentTurnId(): string | undefined {
    return storage.getStore()?.turnId;
  },
  /**
   * The Agent (agent runtime) slug handling the active turn, or undefined
   * outside any turn context. Used for per-agent memory/KG isolation.
   */
  currentAgentSlug(): string | undefined {
    return storage.getStore()?.agentSlug;
  },
  /**
   * The turn's frozen date as `YYYY-MM-DD`. Falls back to a fresh
   * Europe/Berlin date when called outside any turn — keeps tests and
   * ad-hoc invocations correct.
   */
  currentTurnDate(): string {
    return storage.getStore()?.turnDate ?? today();
  },
  /**
   * #2376 — the turn's frozen start instant. Falls back to "now" outside a
   * turn, or in a scope opened without `turnClock()` (tests, ad-hoc calls).
   */
  currentTurnStartedAt(): Date {
    return frozenStartOf(storage.getStore());
  },
  /**
   * #2379 / ADR-0350 — the zone the active turn's date and clock time are read
   * in. {@link instanceTimeZone} outside a turn, or for a scope that froze none
   * (or an invalid one).
   */
  currentTurnTimeZone(): string {
    return resolveTurnTimeZone(storage.getStore()?.turnTimeZone);
  },
  /**
   * #2376 — the date header of the active turn: its frozen date, clock time
   * and zone (`buildDateHeader`). The same text on every model call of a turn.
   * Outside a turn: "now", from one reading. A scope without `turnStartedAt`:
   * its frozen date only, never mixed with a live clock.
   */
  currentDateHeader(): string {
    const store = storage.getStore();
    if (store === undefined) {
      const clock = turnClock();
      return buildDateHeader(clock.turnDate, new Date(clock.turnStartedAt), clock.turnTimeZone);
    }
    const zone = resolveTurnTimeZone(store.turnTimeZone);
    // A scope opened with a frozen date but no start instant names the date
    // only: pairing its frozen date with a live clock would say "Thursday,
    // 00:01" after midnight, and the time would move between model calls.
    if (store.turnStartedAt === undefined) return buildDateHeader(store.turnDate, undefined, zone);
    return buildDateHeader(store.turnDate, frozenStartOf(store), zone);
  },
  /**
   * #904 — the scoped memory handler of the turn delegating to the helper
   * that is executing right now, or `undefined` outside a domain-tool dispatch.
   *
   * Callers MUST treat `undefined` as "refuse the memory call". Falling back to
   * a registry-resolved handler here would restore exactly the bypass this
   * accessor exists to close.
   */
  currentHelperMemoryHandler(): HelperMemoryHandler | undefined {
    return storage.getStore()?.helperMemoryHandler;
  },
};

/**
 * #1098 — the cost-ledger attribution a turn scope can vouch for, or
 * `undefined` for "no turn" (the row then writes NULL ids).
 *
 * Only the agent runtime's OWN turn scope qualifies: it always sets
 * `sessionScope` (`input.sessionScope ?? turnId`), and its nested dispatch
 * scopes spread it along. The outer scopes that routes and adapters open around
 * a turn — `chat.ts`'s `http-chat-<scope>`, `runWithChatParticipants`, the
 * routine runner, the canvas agent runtime — carry a PLACEHOLDER `turnId` (`''`,
 * or one shared by every turn of a session) and no `sessionScope`. Reading those
 * as attribution would stamp plausible-looking wrong ids on the row, which is
 * worse than an honest NULL. Nested scopes that copy fields selectively
 * (`pluginContext.callTool`, skill-bound tools) drop `sessionScope` too and read
 * as "no turn": a plugin `ctx.llm` call made inside them (#1390) is recorded
 * without turn attribution.
 *
 * Structural return type so this module keeps its dependency-free shape; it is
 * assignable to `@idaria/usage-telemetry`'s `UsageContext`.
 */
export function usageContextFromTurn(
  ctx: TurnContextValue | undefined,
): TurnUsageAttribution | undefined {
  if (!ctx || ctx.turnId === '' || ctx.sessionScope === undefined) return undefined;
  return { turnId: ctx.turnId, sessionId: ctx.sessionScope };
}

export interface TurnUsageAttribution {
  readonly turnId: string;
  readonly sessionId: string;
}

/** {@link usageContextFromTurn} for the ambient turn — the provider the
 *  agent runtime registers with `setUsageContextProvider`. */
export function currentUsageContext(): TurnUsageAttribution | undefined {
  return usageContextFromTurn(storage.getStore());
}

/**
 * Spec 2042 §5.10 — the agent turn around the caller as the model gateway's
 * execution context: every model call inside an agent's turn (its helpers,
 * turn hooks, plugin `ctx.llm`, memory and embeddings) runs in that agent's
 * envelope. Only a real turn counts — the placeholder scopes routes open
 * around a turn carry no turn id and no agent.
 */
export function currentAgentTurnExecutionContext():
  | { readonly kind: 'agent_turn'; readonly ownerId: string; readonly agentSlug: string }
  | undefined {
  const ctx = storage.getStore();
  if (!ctx || ctx.turnId === '' || !ctx.agentSlug) return undefined;
  return { kind: 'agent_turn', ownerId: ctx.agentSlug, agentSlug: ctx.agentSlug };
}

/**
 * Implementation of {@link turnContext.runGenerator}. Kept as a module-level
 * generator function (rather than inline) so it can `yield` while still owning
 * the `storage.run` wrapping of every `next()`.
 */
async function* runGeneratorInContext<T>(
  /** `undefined` runs the generator with no turn scope at all. */
  value: TurnContextValue | undefined,
  makeGenerator: () => AsyncGenerator<T>,
  /** An outer scope every advance runs in as well (an agent turn). */
  outer: <R>(fn: () => R) => R = (fn) => fn(),
): AsyncGenerator<T> {
  const inScope = <R>(fn: () => R): R => outer(() => storage.run(value as TurnContextValue, fn));
  // Create inside the scope too: a factory that reads the context eagerly
  // (before its first yield) then behaves the same as one that reads it later.
  const inner = inScope(makeGenerator);
  let exhausted = false;
  try {
    for (;;) {
      const step = await inScope(() => inner.next());
      if (step.done) {
        exhausted = true;
        return;
      }
      yield step.value;
    }
  } finally {
    // The consumer broke out of its loop or threw. Drive the inner generator's
    // own `finally` blocks (steering-bus teardown, privacy finalisation) INSIDE
    // the turn scope — outside it they would run context-less, which is the
    // very bug this helper exists to prevent.
    //
    // Teardown NEVER replaces the exit reason. `inner.return(undefined)` was
    // awaited bare, and a throwing finaliser (privacy finalisation is the
    // realistic one) inside a `finally` block REPLACES the completion of the
    // whole generator: the client abort or upstream error that actually ended
    // the turn was overwritten by a secondary teardown failure, and the real
    // reason — the one worth debugging — was gone. So the teardown failure is
    // caught and reported here instead of being allowed to propagate. It is not
    // swallowed: {@link onTurnTeardownError} always sees it, and the caller
    // still gets the original reason.
    if (!exhausted) {
      try {
        await inScope(async () => {
          await inner.return(undefined);
        });
      } catch (err: unknown) {
        reportTurnTeardownError(value?.turnId ?? '', err);
      }
    }
  }
}

/** Handler for a teardown failure. Overridable so a test can assert the error
 *  is surfaced rather than inferring it from console output. */
let turnTeardownErrorHandler: (turnId: string, err: unknown) => void = (
  turnId,
  err,
) => {
  console.error(
    `[turnContext] teardown of turn '${turnId}' threw while finalising ` +
      `(steering-bus teardown / privacy finalisation). The turn's original exit ` +
      `reason was preserved and is what the caller sees; this is the secondary ` +
      `failure:`,
    err,
  );
};

/**
 * Install a teardown-error handler. Returns a restore function.
 *
 * Exists because a teardown failure is deliberately not thrown (see
 * `runGeneratorInContext`), so without a hook the only evidence would be a log
 * line — which is neither assertable nor routable to real error reporting.
 */
export function onTurnTeardownError(
  handler: (turnId: string, err: unknown) => void,
): () => void {
  const previous = turnTeardownErrorHandler;
  turnTeardownErrorHandler = handler;
  return (): void => {
    turnTeardownErrorHandler = previous;
  };
}

function reportTurnTeardownError(turnId: string, err: unknown): void {
  try {
    turnTeardownErrorHandler(turnId, err);
  } catch {
    /* a reporter that throws must not become the exit reason either */
  }
}

/**
 * The built-in instance zone: what {@link instanceTimeZone} returns until the
 * host sets the configured one with {@link setInstanceTimeZone}.
 */
export const TURN_TIME_ZONE = 'Europe/Berlin';

let configuredInstanceTimeZone: string = TURN_TIME_ZONE;

/**
 * The instance-wide zone a turn's date and clock time are read in when the
 * speaker's zone is not known (ADR-0340, ADR-0350). The kernel sets it at boot
 * to the zone its triggers and routines fall back to, so a turn without a
 * reported zone and the routine it creates read the same clock. The date
 * header names the zone it used, so the model never has to assume one.
 */
export function instanceTimeZone(): string {
  return configuredInstanceTimeZone;
}

/**
 * Sets the instance zone {@link instanceTimeZone} returns. An invalid zone is
 * refused (`false`) and the current one stays.
 */
export function setInstanceTimeZone(zone: string): boolean {
  if (!isTurnTimeZone(zone)) return false;
  configuredInstanceTimeZone = zone;
  return true;
}

/** Longer than any IANA identifier; keeps pathological values away from `Intl`. */
const MAX_ZONE_LENGTH = 64;
/** IANA identifiers: ASCII letters, digits and `/ _ + - :` (`Etc/GMT+5`). */
const ZONE_SHAPE = /^[A-Za-z0-9/_+:-]+$/;

/** Whether `zone` is an IANA zone this runtime can format in. Never throws. */
export function isTurnTimeZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || zone.length === 0 || zone.length > MAX_ZONE_LENGTH) return false;
  if (!ZONE_SHAPE.test(zone)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * #2379 / ADR-0350 — the zone a turn runs in: `candidate` (the speaker's zone)
 * when it is a valid IANA zone, else {@link instanceTimeZone}. An unknown or
 * malformed zone falls back, it is never guessed at or thrown on.
 */
export function resolveTurnTimeZone(candidate?: string | null): string {
  return isTurnTimeZone(candidate) ? candidate : configuredInstanceTimeZone;
}

/**
 * `YYYY-MM-DD` of `at` in `zone` ({@link instanceTimeZone} by default; an
 * invalid zone falls back to it). Single place this computation lives.
 */
export function today(at: Date = new Date(), zone?: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: resolveTurnTimeZone(zone),
  }).format(at);
}

/** The scope's frozen start instant, or "now" when it carries none (or an unreadable one). */
function frozenStartOf(store: TurnContextValue | undefined): Date {
  const parsed = store?.turnStartedAt !== undefined ? new Date(store.turnStartedAt) : undefined;
  return parsed !== undefined && !Number.isNaN(parsed.getTime()) ? parsed : new Date();
}

/** A turn's frozen clock (ADR-0340, ADR-0350): date, start instant and zone. */
export interface TurnClock {
  /** `YYYY-MM-DD` of `turnStartedAt` in `turnTimeZone`. */
  readonly turnDate: string;
  /** ISO 8601, UTC. */
  readonly turnStartedAt: string;
  /** A valid IANA zone: the speaker's, else {@link instanceTimeZone}. */
  readonly turnTimeZone: string;
}

/**
 * #2376 / ADR-0340 — the turn's frozen clock: date and start instant from ONE
 * reading, so a turn that starts at 23:59:59.9 never pairs one day's date
 * with the next day's time. Spread into the value a turn opens its scope with.
 *
 * #2379 / ADR-0350 — `zone` is the speaker's zone when the channel reported
 * one (`ChatTurnInput.userTimeZone`); an absent or invalid zone falls back to
 * {@link instanceTimeZone}. The date is read in the zone that is frozen with it.
 */
export function turnClock(at: Date = new Date(), zone?: string | null): TurnClock {
  const turnTimeZone = resolveTurnTimeZone(zone);
  return { turnDate: today(at, turnTimeZone), turnStartedAt: at.toISOString(), turnTimeZone };
}

/** `HH:mm` (24 h) and the UTC offset (`GMT+01:00`) of `at` in `zone`. */
function clockIn(at: Date, zone: string): { readonly time: string; readonly offset: string } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'longOffset',
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '';
  const offset = part('timeZoneName');
  return { time: `${part('hour')}:${part('minute')}`, offset: offset === 'GMT' ? 'GMT+00:00' : offset };
}

/**
 * The date-grounding preamble the model sees after the stable system prompt.
 * Derived from the turn's frozen date and start instant so every model call
 * of a single turn speaks the same "now", no matter how deep in the tool loop
 * or which helper.
 *
 * #2376 / ADR-0340 — names the clock time (`HH:mm`) and the zone with its UTC
 * offset when the start instant is given. English: it is model-facing text
 * (ADR-0220 leaves those out of scope), and the answer language follows the
 * user through the kernel's answer-language rule, not this block.
 *
 * #2379 / ADR-0350 — `zone` is the turn's frozen zone (the speaker's, else
 * {@link instanceTimeZone}); an invalid one falls back to the instance zone.
 *
 * Packaged as a dedicated system block that is never cached (ADR-0077): the
 * stable prompt next to it stays cache-eligible across turns, and no cached
 * block may carry the clock time or the zone.
 */
export function buildDateHeader(date: string, startedAt?: Date, zone?: string): string {
  const turnZone = resolveTurnTimeZone(zone);
  // The weekday of the calendar date itself, read in UTC: reading noon UTC in
  // the turn's zone would name the next day for zones east of UTC+12.
  const weekday = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    weekday: 'long',
  }).format(new Date(`${date}T12:00:00Z`));
  const clock =
    startedAt !== undefined && !Number.isNaN(startedAt.getTime()) ? clockIn(startedAt, turnZone) : undefined;
  const now = clock
    ? `Current date and time: ${weekday}, ${date}, ${clock.time} (${turnZone}, ${clock.offset}), taken at the start of this turn.`
    : `Today is ${weekday}, ${date} (${turnZone}).`;
  const anchor = clock ? 'this date and time' : 'this date';
  return `${now} Resolve every relative time expression ("the last N months", "this quarter", "yesterday", "in two hours", "Q1") strictly against ${anchor}, never against your training cutoff. If you are unsure about a concrete date, ask instead of guessing.`;
}
