import type {
  CaptureDisclosure,
  MemoryStore,
  TurnAmend,
  TurnColleagueContribution,
  TurnIdentityGuardVerdict,
  TurnIngest,
} from '@idaria/plugin-api';
import { isNoReply, scopeGraphKey } from '@idaria/channel-sdk';
import {
  appendToMemoryFile,
  qualifyScope,
  turnNodeId,
  type EntityRef,
  type KnowledgeGraph,
  type TurnMaskedView,
} from '@idaria/plugin-api';
import { isValidSessionId, type ChatSessionStore } from './chatSessionStore.js';
import { canWriteIfUnchanged } from './memoryWriteIfUnchanged.js';
import { currentAnswerRecordGate } from './identityGuard/answerRecordGate.js';
import { stripRuntimeNotes } from './userFacingAnswer.js';
import { currentChatMirrorTrace } from './chatMirrorTrace.js';
import { currentLiveTurnStartedAt } from './liveTurns.js';
import type { RunTracePayload } from './runTraceCollector.js';
import {
  recordRunTraceOutcome,
  RunTraceOutcomeStats,
} from './runTraceObservability.js';

export interface SessionLogEntry {
  /** Scope identifier — Teams chat id, 'http', etc. Becomes a safe dir name. */
  scope: string;
  userMessage: string;
  assistantAnswer: string;
  toolCalls?: number;
  iterations?: number;
  /**
   * Structured anchors for entities touched during this turn, captured by the
   * kernel proxies before response summarisation. Serialised as an HTML
   * comment inside the turn block so the Markdown stays human-readable while
   * a downstream graph-ingest has a deterministic JSON payload to parse.
   */
  entityRefs?: EntityRef[];
  /**
   * Stable identity of the human behind the turn — Teams AAD object id or the
   * web session's idaria user id. Propagated to the graph for per-user filtering.
   * Not written into the markdown transcript (privacy/readability).
   */
  userId?: string;
  /**
   * Member-scoped memory — the canonical user ids that own this turn (see
   * `TurnIngest.owners`). Forwarded to the graph; never written into the
   * markdown transcript.
   */
  owners?: readonly string[];
  /**
   * Agentic run-graph payload collected by the agent runtime. When present
   * (and a graph sink is configured) the logger fills in the canonical
   * turn id and calls ingestRun alongside ingestTurn.
   */
  runTrace?: RunTracePayload;
  /**
   * #584 WS I — human speaker of `userMessage` for transcript-ingest turns
   * (one entry per attributed utterance). Rendered as the markdown speaker
   * label in place of the literal `**User:**` and passed through to the graph
   * turn as a queryable property. Absent for ordinary Q&A turns — every
   * existing caller renders byte-identically.
   */
  speaker?: string;
  /**
   * #1983 — `recording`: `userMessage` is a chunk of a transcript
   * (`transcribe_recording`), not something the user said. The markdown
   * labels it `**Recording:**` (with the speaker when known) instead of
   * `**User:**`; the stored text carries the marker line
   * (`recordingTranscript.ts`) that the context builder reads.
   */
  source?: 'recording';
  /**
   * ADR 0424 §10 — the turn read data of an access scope: it is written as a
   * session-continuity record only (no embedding, no cross-session recall, no
   * entity capture). Set by the writer from the discretion state of the turn
   * it writes (`TurnRecordWriter`), never read from whatever scope the write
   * happens to run in: a deferred write (fact check) can run in another one.
   */
  accessScoped?: boolean;
  /**
   * #584 WS I — override for the turn timestamp (ISO). Batch transcript
   * ingestion writes many entries in one tick; `turnNodeId(scope, time)` is
   * millisecond-keyed, so same-ms entries would silently upsert into ONE
   * graph turn. Callers ingesting a recording derive per-utterance times from
   * the segment offsets instead. Absent → the clock, moved past the logger's
   * last stamp when two turns fall into one millisecond (`nextTurnTime`).
   */
  time?: string;
  /**
   * The turn's masked wire texts, for a turn that ran under a privacy handle
   * (`TurnIngest.maskedView`). Handed to the graph only, for a capture
   * decorator that scores the turn with a model of its own; the transcript
   * and the stored turn keep `userMessage` / `assistantAnswer`.
   */
  maskedView?: TurnMaskedView;
  /** #1507 — see `TurnIngest.unprotected`. Handed to the graph only. */
  unprotected?: boolean;
  /**
   * #2582 / ADR-0428 — the agent's automatic memory is off: the turn is kept
   * for the chat's own tail only (`TurnIngest.tailOnly`: no embedding,
   * no cross-session recall, no entity edges, never promoted). Handed to the
   * graph; the transcript block carries only the mark (#2612), so a startup
   * backfill replays the turn tail-only too.
   */
  tailOnly?: boolean;
  /** Spec 2042 — see `TurnIngest.identityGuard`. Handed to the graph only. */
  identityGuard?: TurnIdentityGuardVerdict;
  /**
   * Spec 2042 — what the user saw when it differs from what the agent said:
   * a withheld answer is recorded without text (`assistantAnswer: ''`), and
   * the user-visible web-chat mirror keeps the notice instead.
   */
  transcriptAnswer?: string;
  /**
   * The person stopped the turn: `transcriptAnswer` is the text shown until
   * the stop, `assistantAnswer` the same text with the stop marker
   * (`stoppedTurnMemoryText`). The chat mirror marks its message stopped.
   */
  stopped?: true;
  /**
   * ADR-0390 — see `TurnIngest.colleagueContributions`. Handed to the graph
   * only: the markdown transcript and the chat mirror keep what the agent
   * itself said.
   */
  colleagueContributions?: readonly TurnColleagueContribution[];
}

const USER_MSG_MAX = 1_500;
const ASSISTANT_MSG_MAX = 6_000;
const SCOPE_MAX_LEN = 80;
/**
 * How far the last turn stamp may be ahead of the clock and still push the
 * next turn past it (`SessionLogger.nextTurnTime`). A larger gap is a clock
 * that was set back; it is taken as it is, so stamps follow the clock again.
 */
const TURN_STAMP_MAX_AHEAD_MS = 1_000;

/**
 * Appends chronological Q&A transcripts to the memory store so future turns can
 * look up "what did we discuss before?". The kernel writes these itself — not
 * Claude — so the record survives mid-turn crashes and doesn't cost agent runtime
 * tokens. Claude reads them when a follow-up references prior discussion.
 *
 * Layout: /memories/sessions/<scope>/YYYY-MM-DD.md
 * One file per scope per day; turns are appended chronologically.
 */
export class SessionLogger {
  constructor(
    private readonly store: MemoryStore,
    /** Optional graph sink — when present, each successful log also ingests
     * Session / Turn / Entity nodes. Failures are swallowed so the markdown
     * transcript remains the guaranteed source of truth. */
    private readonly graph?: KnowledgeGraph,
    /** Optional chat-session store. When the scope looks like a chat-tab id
     * (ID_RE-valid, not prefixed with 'http-'/'teams-'), each completed turn
     * is mirrored into the store so a mid-stream reload still recovers the
     * assistant answer without needing the client to PUT. */
    private readonly chatSessionStore?: ChatSessionStore,
    /**
     * Per-agent KG isolation — the Agent (agent runtime) slug owning
     * this logger (= `config.agentId`). When set, every Turn is ingested
     * under the qualified graph scope `<agentSlug>::<scope>` so recall can
     * constrain to this Agent's own turns. The MARKDOWN transcript path is
     * left on the raw (sanitized) scope — it is a shared, chat-keyed
     * human/recovery artifact (decision A3a). When undefined (legacy
     * single-agent boot / tests), the graph scope stays unqualified exactly
     * as before. MUST match the qualification the agent runtime applies to the
     * retriever's `sessionScope` (same `qualifyScope(agentSlug, rawScope)`),
     * so `turnNodeId` agrees on both the write and the recall side.
     */
    private readonly agentSlug?: string,
    /**
     * #684 — run-trace outcome tallies (in production one instance shared by
     * every logger the agent runtime plugin builds, #1082). Public so an administrator
     * surface can read the drop counts without this class growing a reporting
     * responsibility; injectable so two tests in one process cannot read each
     * other's turns. The trace OUTCOMES are only ever written for a turn that
     * actually CARRIED a trace: a turn with no `runTrace` is not a drop, it is
     * a turn the agent runtime collected nothing for. The #1082 tail-only
     * counter is the exception on purpose — it counts turns the capture
     * filter wrote for continuity only, whether or not they carried a trace.
     */
    readonly runTraceStats: RunTraceOutcomeStats = new RunTraceOutcomeStats(),
  ) {}

  /** The stamp of the last turn this logger timed by the clock (epoch ms). */
  private lastTurnStampMs = 0;

  /**
   * The time of a turn that brings none of its own: the clock, or one
   * millisecond past the last stamp when the clock has not moved on since.
   * `turnNodeId(scope, time)` is millisecond-keyed and the graph upserts by
   * it, so two turns of one chat stamped alike would become ONE
   * record: the later turn's text and labels over whatever the earlier turn
   * kept and the later one did not set. Each turn stays its own record.
   */
  private nextTurnTime(): Date {
    const clock = Date.now();
    const ahead = this.lastTurnStampMs - clock;
    const stamp = ahead >= 0 && ahead < TURN_STAMP_MAX_AHEAD_MS ? this.lastTurnStampMs + 1 : clock;
    this.lastTurnStampMs = stamp;
    return new Date(stamp);
  }

  async log(
    entry: SessionLogEntry,
  ): Promise<{ turnExternalId: string; captureDisclosure?: CaptureDisclosure }> {
    // An unparseable `time` override falls back to the clock rather than
    // throwing out of `toISOString()` — this field is public plugin-api
    // surface now, and a bad timestamp must not lose the turn. An override is
    // taken as given: its caller owns the ids (a re-ingest of the same
    // recording lands on the same turns).
    const override = entry.time !== undefined ? new Date(entry.time) : undefined;
    const now =
      override !== undefined && !Number.isNaN(override.getTime())
        ? override
        : this.nextTurnTime();
    const iso = now.toISOString();
    const day = iso.slice(0, 10);
    // Millisecond-precision time so back-to-back turns have unique ids. Trade
    // a few characters of header noise for collision-free graph backfill.
    const time = iso.slice(11, 23);
    // Markdown path: raw (sanitized) chat scope — shared, human/
    // recovery artifact (decision A3a). Graph: agent-qualified so recall is
    // per-agent. `graphScopeFor` is the single source of truth the
    // agent runtime also uses for the retriever's sessionScope/excludeScope.
    const scope = sanitizeScope(entry.scope);
    const gScope = graphScopeFor(this.agentSlug, entry.scope);
    const entityRefs = dedupeEntityRefs(entry.entityRefs ?? []);
    const earlyTurnId = turnNodeId(gScope, iso);

    const startedAt = now.getTime();

    try {
      const virtualPath = `/memories/sessions/${scope}/${day}.md`;
      const turnArgs: TurnBlockArgs = {
        time,
        userMessage: truncate(entry.userMessage, USER_MSG_MAX),
        assistantAnswer: truncate(entry.assistantAnswer, ASSISTANT_MSG_MAX),
        toolCalls: entry.toolCalls,
        iterations: entry.iterations,
        entityRefs,
        ...(entry.speaker !== undefined ? { speaker: entry.speaker } : {}),
        ...(entry.source !== undefined ? { source: entry.source } : {}),
        // #2612 / ADR-0428 — the turn went to the graph tail-only (switch off,
        // or a scoped tool read, ADR 0424 §10): the transcript says so, so the
        // startup backfill does not turn it into recallable knowledge.
        tailOnly: entry.tailOnly === true || entry.accessScoped === true,
      };
      const turn = renderTurn(turnArgs);

      // #1753 (ADR-0322) — append, never read the day's file back: a routine
      // that runs every few minutes made every turn re-read and re-write the
      // whole growing file.
      await serialisedTranscriptWrite(virtualPath, async () => {
        const block = (await this.store.fileExists(virtualPath))
          ? turn
          : renderHeader(scope, day) + turn;
        await appendToMemoryFile(this.store, virtualPath, block);
      });
      // Only a turn with a record gate gets a verdict that may withdraw its
      // answer (a routine or a recording has none); a kept answer is
      // forgotten once its verdict comes.
      const gate = currentAnswerRecordGate();
      if (gate !== undefined && turnArgs.assistantAnswer.length > 0) {
        this.noteWithdrawable(earlyTurnId, virtualPath, turnArgs);
        gate.recorded((verdict) => {
          if (verdict.kept && verdict.factCheckWithheld !== true) this.withdrawable.delete(earlyTurnId);
          return Promise.resolve();
        });
      }
    } catch (err) {
      console.error(
        '[session-log] markdown write failed:',
        err instanceof Error ? err.message : err,
      );
      // Don't try graph ingest if the markdown write fell over — keeps the
      // two surfaces consistent (either both recorded the turn, or neither).
      if (entry.runTrace) {
        recordRunTraceOutcome(this.runTraceStats, 'transcript-failed', err);
      }
      return { turnExternalId: earlyTurnId };
    }

    // Server-side chat-session mirror. Silently skipped for non-chat scopes
    // (http-*, teams-*, and anything that is not a web session id as the
    // client sent it — `routine:<id>`, `@idaria/ui-channel::<user>::<id>`;
    // the RAW scope is checked, since sanitizing would turn those into valid
    // ids) or if no chat store is wired. This is the recovery path for
    // mid-stream reloads — the client's own PUT idempotency dedupes when both
    // paths land; the store appends only to a session the client created.
    if (this.chatSessionStore && isChatSessionScope(entry.scope)) {
      try {
        // #1956 — the user-facing answer: no agent runtime notes, so the
        // client's PUT of the same turn matches and a reload shows no
        // `<!-- agent-runtime:… -->` text. #1896 — a NO_REPLY turn is mirrored
        // as silent and empty, like the stream's `done`.
        const answer = stripRuntimeNotes(entry.transcriptAnswer ?? entry.assistantAnswer);
        const silent = isNoReply({ text: answer });
        // When the turn began, not when it is logged: a turn running while
        // the chat was reset is not written back into it, and the chat shows
        // how long the turn took. A row with a time of its own (a recording's
        // utterance) is not the turn.
        const beganAt = override === undefined ? currentLiveTurnStartedAt() : undefined;
        // Who answered and what ran, as the chat route saw it on the stream.
        const chats = this.chatSessionStore;
        const trace = override === undefined ? currentChatMirrorTrace() : undefined;
        const shown = trace?.shown() ?? {};
        const mirroredAs = await chats.appendTurnFromServer(entry.scope, {
          userMessage: entry.userMessage,
          assistantMessage: silent ? '' : answer,
          ...shown,
          ...(silent ? { silent: true as const } : {}),
          ...(entry.stopped === true ? { stopped: true as const } : {}),
          ...(entry.toolCalls !== undefined && entry.iterations !== undefined
            ? {
                telemetry: {
                  tool_calls: entry.toolCalls,
                  iterations: entry.iterations,
                },
              }
            : {}),
          startedAt,
          ...(beganAt !== undefined ? { beganAt } : {}),
          // Never before `startedAt`, which may be a stamp moved past the clock.
          finishedAt: Math.max(Date.now(), startedAt),
        });
        if (trace !== undefined && mirroredAs !== undefined) {
          trace.mirrored(shown, (later) => chats.completeServerTurn(entry.scope, mirroredAs, later));
        }
      } catch (err) {
        console.error(
          '[session-log] chat-session mirror failed:',
          err instanceof Error ? err.message : err,
        );
      }
    }

    if (this.graph) {
      const turnExternalId = turnNodeId(gScope, iso);
      let captureDisclosure: CaptureDisclosure | undefined;
      try {
        // ADR 0424 §10 — a turn that read a scoped tool is not knowledge: it
        // stays a session-continuity record (no embedding, no cross-session
        // recall, no entity capture), so nothing of it becomes knowledge the
        // graph serves without its label. The writer states it with the row.
        const scoped = entry.accessScoped === true;
        const ingest = turnIngestOf(entry, gScope, iso, scoped ? [] : entityRefs);
        const ingested = await this.graph.ingestTurn(scoped ? { ...ingest, tailOnly: true } : ingest);
        // #1082 — the capture filter wrote this turn for session continuity
        // only. Counted per TURN, with or without a trace: the number of
        // filtered turns is the metric, not a trace outcome. Optional chaining
        // because a graph double may resolve nothing.
        if (ingested?.tailOnly === true) {
          this.runTraceStats.recordCaptureTailOnly();
        }
        captureDisclosure = ingested?.captureDisclosure;
      } catch (err) {
        console.error(
          '[session-log] graph ingest failed:',
          err instanceof Error ? err.message : err,
        );
        // Skip run-trace ingest if the turn write failed — keeps the graph
        // internally consistent (no Run pointing at a missing Turn).
        if (entry.runTrace) {
          recordRunTraceOutcome(this.runTraceStats, 'turn-ingest-failed', err);
        }
        return { turnExternalId };
      }

      if (entry.runTrace) {
        try {
          await this.graph.ingestRun({
            ...entry.runTrace,
            turnId: turnExternalId,
          });
          recordRunTraceOutcome(this.runTraceStats, 'recorded');
        } catch (err) {
          // #684 / #1082 — `ingestRun` can throw for more than one reason: a
          // node it links to is missing (the user's User-Cluster, #684, or the
          // Turn itself), or the pool, connection or an insert failed. The
          // cause is in the error message, and the drop text defers to it
          // rather than guessing. The turn still succeeded and the transcript still
          // holds it; only the trace is missing. Recorded as telemetry loss,
          // not as a turn error.
          recordRunTraceOutcome(this.runTraceStats, 'run-ingest-failed', err);
        }
      }
      return { turnExternalId, ...(captureDisclosure ? { captureDisclosure } : {}) };
    }
    // No graph sink at all. Before #684 this returned in silence, which made a
    // permanently trace-less deployment indistinguishable from a healthy one.
    if (entry.runTrace) {
      recordRunTraceOutcome(this.runTraceStats, 'no-graph-sink');
    }
    return { turnExternalId: turnNodeId(gScope, iso) };
  }

  /**
   * Spec 2042 — patches a turn {@link log} wrote (`KnowledgeGraph.amendTurn`):
   * the identity guard's verdict, and a withheld answer's removal. A withheld
   * answer also leaves the markdown transcript ({@link withdrawTranscriptAnswer});
   * the chat mirror is not touched. No new classification. Best-effort: a
   * graph without `amendTurn` keeps the turn as written.
   */
  async amendTurn(turnExternalId: string, amend: TurnAmend): Promise<void> {
    if (amend.withholdAnswer === true) await this.withdrawTranscriptAnswer(turnExternalId);
    if (!this.graph?.amendTurn) return;
    try {
      await this.graph.amendTurn(turnExternalId, amend);
    } catch (err) {
      console.error('[session-log] turn amend failed:', err instanceof Error ? err.message : err);
    }
  }

  /**
   * TRN-13 — the answer of a turn {@link log} wrote leaves its markdown
   * transcript block, which keeps the user's message (the same as the graph
   * turn of a withheld answer): the `memory` tool reads these transcripts, so
   * a later turn would otherwise repeat a draft the user never saw. The block
   * is rewritten in place; a turn this logger no longer remembers, or a block
   * the file no longer holds as written, is left alone and logged. Where the
   * store can swap a file's content only while it is unchanged (Postgres), the
   * rewrite is such a swap and is retried on a fresh read when another writer,
   * in this process or another kernel instance, changed the file in between;
   * a store without it lives in one process, where the rewrite is serialised
   * with this process's writes to the file. Best-effort: never throws.
   */
  async withdrawTranscriptAnswer(turnExternalId: string): Promise<void> {
    const written = this.withdrawable.get(turnExternalId);
    if (written === undefined) return;
    this.withdrawable.delete(turnExternalId);
    const { virtualPath, args } = written;
    const block = renderTurn(args);
    const withdrawn = renderTurn({ ...args, assistantAnswer: '' });
    const store = this.store;
    try {
      const outcome = await serialisedTranscriptWrite(virtualPath, async () => {
        for (let attempt = 0; attempt < TRANSCRIPT_SWAP_ATTEMPTS; attempt += 1) {
          const content = await store.readFile(virtualPath);
          const at = content.lastIndexOf(block);
          if (at < 0) return 'not-found';
          const next = content.slice(0, at) + withdrawn + content.slice(at + block.length);
          if (!canWriteIfUnchanged(store)) {
            await store.writeFile(virtualPath, next);
            return 'withdrawn';
          }
          if (await store.writeFileIfUnchanged(virtualPath, content, next)) return 'withdrawn';
        }
        return 'contended';
      });
      if (outcome === 'not-found') {
        console.warn(`[session-log] withheld answer not found in ${virtualPath}; the transcript is left as it is`);
      } else if (outcome === 'contended') {
        console.error(
          `[session-log] ${virtualPath} kept changing while a withheld answer was removed; the transcript is left as it is`,
        );
      }
    } catch (err) {
      console.error(
        '[session-log] removing a withheld answer from the transcript failed:',
        err instanceof Error ? err.message : err,
      );
    }
  }

  /** Turns whose answer may still be withdrawn, oldest first. */
  private readonly withdrawable = new Map<string, { virtualPath: string; args: TurnBlockArgs }>();

  private noteWithdrawable(turnExternalId: string, virtualPath: string, args: TurnBlockArgs): void {
    if (this.withdrawable.size >= WITHDRAWABLE_TURNS_CAP) {
      const oldest = this.withdrawable.keys().next().value;
      if (oldest !== undefined) this.withdrawable.delete(oldest);
    }
    this.withdrawable.set(turnExternalId, { virtualPath, args });
  }
}

/**
 * How many written turns one logger remembers for {@link SessionLogger.withdrawTranscriptAnswer}.
 * A verdict comes within its own turn, so only the latest turns of the agent are needed.
 */
const WITHDRAWABLE_TURNS_CAP = 256;

/**
 * How often {@link SessionLogger.withdrawTranscriptAnswer} reads the file again
 * after another writer changed it between the read and the swap.
 */
const TRANSCRIPT_SWAP_ATTEMPTS = 5;

/** Transcript writes in flight, by path: the last one's settled tail. */
const transcriptWrites = new Map<string, Promise<void>>();

/**
 * Runs one write of a transcript file after the writes before it in this
 * process: every agent's logger appends to the chat's shared file, and the
 * in-place rewrite of a withheld answer must not drop a turn appended while
 * it read the file.
 */
async function serialisedTranscriptWrite<T>(virtualPath: string, work: () => Promise<T>): Promise<T> {
  const before = transcriptWrites.get(virtualPath) ?? Promise.resolve();
  const run = before.then(work);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  transcriptWrites.set(virtualPath, tail);
  try {
    return await run;
  } finally {
    if (transcriptWrites.get(virtualPath) === tail) transcriptWrites.delete(virtualPath);
  }
}

/** The graph turn of one session-log row. */
function turnIngestOf(entry: SessionLogEntry, gScope: string, iso: string, entityRefs: EntityRef[]): TurnIngest {
  return {
    scope: gScope,
    time: iso,
    userMessage: entry.userMessage,
    assistantAnswer: entry.assistantAnswer,
    toolCalls: entry.toolCalls,
    iterations: entry.iterations,
    // ADR-0428 — a tail-only turn anchors no entity: entity-anchored recall
    // is a knowledge path (as the capture filter's own tail-only branch).
    entityRefs: entry.tailOnly === true ? [] : entityRefs,
    ...(entry.tailOnly === true ? { tailOnly: true } : {}),
    ...(entry.userId ? { userId: entry.userId } : {}),
    ...(entry.owners !== undefined ? { owners: entry.owners } : {}),
    ...(entry.speaker !== undefined ? { speaker: entry.speaker } : {}),
    ...(entry.maskedView !== undefined ? { maskedView: entry.maskedView } : {}),
    ...(entry.unprotected !== undefined ? { unprotected: entry.unprotected } : {}),
    ...(entry.identityGuard !== undefined ? { identityGuard: entry.identityGuard } : {}),
    ...(entry.colleagueContributions !== undefined && entry.colleagueContributions.length > 0
      ? { colleagueContributions: entry.colleagueContributions }
      : {}),
  };
}

/**
 * The canonical graph scope for a turn — `sanitizeScope`d chat id,
 * agent-qualified when an Agent slug is supplied. Exported so the agent runtime
 * computes the retriever's `sessionScope`/`excludeScope` with the EXACT same
 * formula the logger writes, keeping `turnNodeId` consistent across the
 * write (ingest) and read (recall) sides. `undefined` slug = legacy
 * unqualified scope (single-agent boot / tests), byte-identical to pre-isolation.
 */
export function graphScopeFor(
  agentSlug: string | undefined,
  rawScope: string,
): string {
  const base = injectiveScopeKeysEnabled() ? scopeGraphKey(rawScope) : sanitizeScope(rawScope);
  return agentSlug !== undefined ? qualifyScope(agentSlug, base) : base;
}

/**
 * #575 D3 — opt-in switch for the injective graph key.
 *
 * `sanitizeScope` is not injective (spec §2.3): `teams::c1`, `teams:c1` and
 * `teams-c1` share one partition, as do scopes differing only in case or beyond
 * 80 characters. `scopeGraphKey` fixes that — but for any scope that WAS lossy
 * it necessarily produces a different key, which orphans that scope's existing
 * graph partition. In practice that is every `teams-<conv>`, `telegram:<id>`,
 * `routine:<id>`, `conductor:<run>:<step>` and `channelId::chatId` in a
 * live deployment: their accumulated memory would stop being recalled.
 *
 * So the fix ships DISABLED and a deployment opts in deliberately, rather than
 * discovering the discontinuity after an upgrade. Scopes that were already
 * lossless keep a byte-identical key either way, so enabling it is a no-op for
 * plain chat-tab ids, `'http-default'` and `'teams-unknown'`.
 *
 * Flipping this default to on is a migration, not a patch — it needs a
 * partition rewrite or an accepted recall reset, and that decision is #575
 * Phase 2's, not this PR's.
 */
function injectiveScopeKeysEnabled(): boolean {
  return process.env['IDARIA_INJECTIVE_SCOPE_KEYS'] === '1';
}

/**
 * #1753 — the directory a chat scope's markdown transcripts live in
 * (`/memories/sessions/<sanitized scope>/<day>.md`), so a delete can remove
 * them with the chat. Undefined for a blank scope (never a shared dir).
 */
/**
 * #1753 (ADR-0323) — every unqualified graph key a chat's nodes may
 * carry: the sanitized key and the injective one (`graphScopeFor` picks one
 * per process by flag, and the flag may have changed since the turns were
 * written). For `KnowledgeGraph.purgeChatHistory({ chatScopes })`.
 */
export function graphScopeKeysFor(rawScope: string): string[] {
  if (!rawScope || rawScope.trim().length === 0) return [];
  return [...new Set([sanitizeScope(rawScope), scopeGraphKey(rawScope)])];
}

export function sessionTranscriptDir(scope: string): string | undefined {
  if (!scope || scope.trim().length === 0) return undefined;
  return `/memories/sessions/${sanitizeScope(scope)}`;
}

function sanitizeScope(scope: string): string {
  if (!scope || scope.trim().length === 0) return 'unscoped';
  return scope
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SCOPE_MAX_LEN)
    .toLowerCase();
}

function truncate(value: string, max: number): string {
  const normalised = value.replace(/\r\n/g, '\n');
  if (normalised.length <= max) return normalised;
  return `${normalised.slice(0, max)}\n\n…[gekürzt, Original ${normalised.length} Zeichen]`;
}

function renderHeader(scope: string, day: string): string {
  return [
    `# Session-Transkript — ${scope} — ${day}`,
    '',
    'Chronologisches Protokoll der Q&A-Turns in diesem Scope. Wird von der',
    'Kernel geschrieben, nicht von Claude. Bei wiederkehrenden Themen oder',
    'Rückbezügen auf frühere Gespräche gezielt hier nachschlagen, statt den',
    'gesamten Fach-Werkzeug-Roundtrip zu wiederholen.',
    '',
    '---',
    '',
    '',
  ].join('\n');
}

/** The markdown label of a turn's first half (#1983). */
function speakerLabel(speaker: string | undefined, source: 'recording' | undefined): string {
  if (source === 'recording') return speaker ? `Recording — ${speaker}` : 'Recording';
  return speaker ?? 'User';
}

/**
 * #2612 / ADR-0428 — the transcript mark of a turn the graph holds tail-only.
 * The parser in `@idaria/orchestrator-extras` (`sessionTranscriptParser.ts`)
 * matches the same literal; the two change together.
 */
export const TAIL_ONLY_MARK = '<!-- tail-only -->';

/** What one turn's transcript block is rendered from. */
interface TurnBlockArgs {
  time: string;
  userMessage: string;
  assistantAnswer: string;
  toolCalls?: number;
  iterations?: number;
  entityRefs: EntityRef[];
  speaker?: string;
  source?: 'recording';
  tailOnly?: boolean;
}

function renderTurn(args: TurnBlockArgs): string {
  const telemetry =
    args.toolCalls !== undefined || args.iterations !== undefined
      ? `\n*Telemetrie: tools=${args.toolCalls ?? '?'}, iterations=${args.iterations ?? '?'}*\n`
      : '';
  // Entity anchors ride as an HTML comment so humans reading the .md see a
  // clean transcript while a graph-ingest parser picks them up deterministically.
  // Shape: <!-- entities: [{"s":"odoo","m":"hr.employee","id":42,"n":"Müller"}, …] -->
  const entitiesComment =
    args.entityRefs.length > 0
      ? `\n<!-- entities: ${JSON.stringify(args.entityRefs.map(serialiseRef))} -->\n`
      : '';
  // #2612 — read back by `parseSessionTranscript` (agent-runtime-extras).
  // Right under the heading, before the answer: the parser splits blocks on
  // `---`, which an answer may contain; the heading's fragment always keeps it.
  return [
    `### ${args.time}Z`,
    ...(args.tailOnly === true ? [TAIL_ONLY_MARK] : []),
    '',
    `**${speakerLabel(args.speaker, args.source)}:**`,
    '',
    args.userMessage,
    '',
    '**Assistant:**',
    '',
    args.assistantAnswer,
    telemetry,
    entitiesComment,
    '',
    '---',
    '',
    '',
  ].join('\n');
}

function serialiseRef(ref: EntityRef): Record<string, unknown> {
  // Short keys to keep the inline comment compact; the ingest-side parser
  // maps them back onto the full EntityRef shape.
  const out: Record<string, unknown> = {
    s: ref.system,
    m: ref.model,
    id: ref.id,
  };
  if (ref.displayName) out['n'] = ref.displayName;
  return out;
}

/**
 * A scope is a chat-session id when it's ID_RE-valid and NOT one of the
 * reserved prefixes used by other surfaces (http-*, teams-*). This keeps
 * the server-side chat-session mirror from accidentally creating entries
 * for HTTP smoke tests or Teams chats.
 */
/** Is this scope a persisted chat session (as opposed to an HTTP/channel
 *  transcript scope)? The `ChatSessionStore` is keyed by exactly these ids. */
export function isChatSessionScope(scope: string): boolean {
  if (scope.startsWith('http-') || scope.startsWith('teams-')) return false;
  return isValidSessionId(scope);
}

function dedupeEntityRefs(refs: EntityRef[]): EntityRef[] {
  const seen = new Map<string, EntityRef>();
  for (const ref of refs) {
    const key = `${ref.system}|${ref.model}|${ref.id}`;
    const existing = seen.get(key);
    // Keep the first one that carries a displayName; otherwise whichever came first.
    if (!existing) {
      seen.set(key, ref);
    } else if (!existing.displayName && ref.displayName) {
      seen.set(key, ref);
    }
  }
  return [...seen.values()];
}
