// Start an agent topic discussion in a bound chat.
//
// The `discussion` pattern is generative-but-governed like every other
// ephemeral pattern: the caller fills slots, the kernel owns the graph. What
// this service adds on top is the FLOOR — the ephemeral attachment that makes
// the run's `say` steps authorized to speak into that one chat, and
// nothing else. Without it a discussion would run silently: turns in the run
// context, nothing in the chat.

import type { ConductorEphemeralAttachmentsStore } from './ephemeralAttachmentsStore.js';
import type { ConductorEphemeralRunService, EphemeralRunHandle } from './ephemeralRunService.js';
import { DiscussionNotGrantedError, DiscussionPeerDisabledError } from './discussionHere.js';
import type { AgentBotResolver } from './sayService.js';
import { channelBotKey } from './channelBotOwnership.js';
import type { LabelSet } from '@idaria/orchestrator';

export const DISCUSSION_PATTERN_ID = 'discussion';

/** ADR-0018 — marks a run context as a discussion's, so every utterance
 *  re-checks the participants' mutual consultation grants. */
export const DISCUSSION_AUTHORIZATION = 'mutual_consultation_grants';

/** Default lifetime of a discussion scaffold. Short: a bounded seven-turn
 *  exchange is minutes of work, and a stale scaffold holds the chat's
 *  only attachment slot hostage. */
export const DISCUSSION_DEFAULT_TTL_MS = 2 * 60 * 60 * 1000;

export class DiscussionInvalidInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DiscussionInvalidInputError';
  }
}

/** The chat already carries someone else's live moderation/discussion.
 *  `conductor_ephemeral_attachments` is UNIQUE per chat, and two agents
 *  moderating the same chat was the exact #330 field-report incident. */
export class DiscussionChatBusyError extends Error {
  constructor(readonly workflowId: string, message?: string) {
    super(message ?? `chat is already attached to workflow ${workflowId}`);
    this.name = 'DiscussionChatBusyError';
  }
}

/**
 * An agent without its own provisioned bot cannot appear in the chat as
 * itself. Refused HERE rather than mid-run: a discussion that starts and then
 * goes half-silent, with one side's turns landing and the other's dropped, is
 * worse than one that never started — the humans watching would read the
 * silence as the agent having nothing to say.
 */
export class DiscussionAgentHasNoIdentityError extends Error {
  constructor(readonly agentSlug: string, readonly channelType: string) {
    super(
      `agent '${agentSlug}' has no provisioned ${channelType} identity — it would have to speak through another bot's name, so the discussion is refused`,
    );
    this.name = 'DiscussionAgentHasNoIdentityError';
  }
}

/**
 * #2881 — an agent's bot holds no reference in the chat, so its turns would be
 * generated, charged and then dropped. Refused on every start path, before a
 * run exists, for the same reason as a missing identity.
 */
export class DiscussionAgentNotPresentError extends Error {
  constructor(readonly agentSlug: string, readonly channelType: string) {
    super(
      `agent '${agentSlug}' has no bot in this ${channelType} chat — add its bot to the chat first, or its turns would never be heard`,
    );
    this.name = 'DiscussionAgentNotPresentError';
  }
}

/**
 * Turn ceiling. NOT the expected length — the expected length is "as long as
 * each turn still moves it forward", which the speakers decide by declaring
 * convergence. This is only the answer to "what if they never do".
 *
 * The first cut hard-capped every discussion at seven contributions, which
 * ended exchanges that were still getting better. Generous default, hard
 * maximum, and the caller may ask for less.
 */
export const DISCUSSION_DEFAULT_MAX_TURNS = 16;
export const DISCUSSION_MAX_TURNS_CEILING = 40;

export interface StartDiscussionInput {
  channelType: string;
  chatId: string;
  /**
   * The agents taking part, in speaking order. Two or more. The first opens the
   * discussion and writes the closing summary; the floor then rotates through
   * the list.
   */
  participants: readonly string[];
  topic: string;
  /** The question the exchange should answer; falls back to the topic. */
  guidingQuestion?: string;
  /** Ceiling on contributions. Clamped to [2, DISCUSSION_MAX_TURNS_CEILING]. */
  maxTurns?: number;
  ttlMs?: number;
  /** ADR 0438 — the run's start labels; absent: the starting agent turn's (see `CreateEphemeralRunInput`). */
  discretionLabels?: LabelSet;
}

export interface DiscussionServiceDeps {
  ephemeralRuns: Pick<ConductorEphemeralRunService, 'createEphemeralRun'>;
  attachments: Pick<ConductorEphemeralAttachmentsStore, 'getByChat' | 'upsertPending' | 'attachToWorkflow' | 'delete'>;
  /** Resolves the bot an agent speaks as — the same resolver the say service
   *  uses, so the start gate and the delivery rule cannot drift apart. */
  identityFor?: AgentBotResolver;
  /**
   * #2881 — the channel keys of every bot present in the chat
   * (`teams_chat_refs` for Teams, `agentIdentities@1.presentIn` elsewhere),
   * the configured default bot included. Each participant's speaking identity
   * (`identityFor`) must be among them; a failed lookup refuses.
   * Absent = no check (test harness without a store); production wires it.
   */
  presentBotKeys?: (channelType: string, chatId: string) => Promise<readonly string[]>;
  /**
   * #2090 (spec 2043 §5.3) — the reservation a chat's one running
   * process holds, shared with native moderations. A discussion takes it
   * before it claims the floor and is refused while a moderation holds it.
   * Absent (no database-backed kernel store): the Conductor's own row is the
   * only guard, as before.
   */
  reservations?: DiscussionReservations;
  /**
   * ADR-0018 / spec 2042 §5.4 "One authorization" — every participant must be
   * enabled for agent-to-agent chat here (#1018) and every two of them
   * must hold consultation grants for each other. Checked on EVERY start path
   * (chat capability and administrator route alike), so no entry point starts a
   * discussion the grants do not allow. Absent = no check (test harness
   * without a store); production wires both.
   */
  peerGate?: (channelType: string, chatId: string, agentSlug: string) => Promise<boolean>;
  mutualGrant?: DiscussionMutualGrant;
  now?: () => Date;
  log?: (msg: string) => void;
}

/** Both directions granted (and all switches on) for this channel type. */
export type DiscussionMutualGrant = (agentSlugA: string, agentSlugB: string, channelType: string) => Promise<boolean>;

export interface DiscussionReservations {
  /**
   * `false`: another kind of process (a moderation) holds the chat. Otherwise
   * the id of the reservation THIS start took (`null`: the instance keeps no
   * reservations), which is what a failed start gives back.
   */
  reserve(channelType: string, chatId: string): Promise<string | null | false>;
  /** Releases only the reservation `reservationId` names, never another start's. */
  release(channelType: string, chatId: string, reservationId: string | null, reason: string): Promise<void>;
}

/** The execution store's reservation calls the discussion adapter needs. */
export interface DiscussionReservationStore {
  reserve(input: {
    channelType: string;
    chatId: string;
    holderKind: 'agent_discussion';
    role: 'home';
    processId: string;
  }): Promise<{ ok: boolean; heldBy?: { holderKind: string; processId: string; reservedAt: string } | undefined }>;
  release(input: {
    channelType: string;
    chatId: string;
    holderKind: 'agent_discussion';
    processId?: string;
    reason: string;
  }): Promise<number>;
}

/**
 * How long a discussion start may hold the chat reservation before it binds
 * its floor. A running discussion holds an attached floor and refuses every
 * start before the reservation is touched, so a discussion reservation older
 * than this with no attached floor belongs to a start that died.
 */
export const DISCUSSION_START_RESERVATION_GRACE_MS = 120_000;

/**
 * #2090 — the chat reservation of a discussion start, on the execution store.
 * Each start reserves under its own process id and releases by that id, so a
 * start that loses a race cannot clear the reservation of the one that won.
 * Another discussion's reservation is replaced only when it is stale (older
 * than {@link DISCUSSION_START_RESERVATION_GRACE_MS}); a younger one belongs
 * to a start still in flight, and this start is refused.
 */
export function discussionReservationsOn(
  getStore: () => DiscussionReservationStore | undefined,
  newProcessId: () => string,
  now: () => number = Date.now,
): DiscussionReservations {
  return {
    reserve: async (channelType, chatId) => {
      const store = getStore();
      if (!store) return null;
      const mine = { channelType, chatId, holderKind: 'agent_discussion' as const, role: 'home' as const };
      const processId = newProcessId();
      const first = await store.reserve({ ...mine, processId });
      if (first.ok) return processId;
      const held = first.heldBy;
      if (held?.holderKind !== 'agent_discussion') return false;
      const age = now() - Date.parse(held.reservedAt);
      if (!(age > DISCUSSION_START_RESERVATION_GRACE_MS)) return false;
      // Only that stale holder's reservation, by its process id.
      await store.release({
        channelType,
        chatId,
        holderKind: 'agent_discussion',
        processId: held.processId,
        reason: 'stale discussion reservation',
      });
      return (await store.reserve({ ...mine, processId })).ok ? processId : false;
    },
    release: async (channelType, chatId, reservationId, reason) => {
      if (reservationId === null) return;
      await getStore()?.release({ channelType, chatId, holderKind: 'agent_discussion', processId: reservationId, reason });
    },
  };
}

function requireText(value: unknown, field: string, max = 2000): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new DiscussionInvalidInputError(`${field} is required`);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) {
    throw new DiscussionInvalidInputError(`${field} exceeds ${max} characters`);
  }
  return trimmed;
}

export class ConductorDiscussionService {
  constructor(private readonly deps: DiscussionServiceDeps) {}

  async start(input: StartDiscussionInput): Promise<EphemeralRunHandle> {
    const channelType = requireText(input.channelType, 'channelType', 64);
    const chatId = requireText(input.chatId, 'chatId', 512);
    const topic = requireText(input.topic, 'topic');

    const raw = Array.isArray(input.participants) ? input.participants : [];
    const participants: string[] = [];
    for (const [i, entry] of raw.entries()) {
      const slug = requireText(entry, `participants[${String(i)}]`, 128);
      // De-duplicate rather than reject: asking for the same agent twice is a
      // clumsy request, not a wrong one, and it must not put an agent in a
      // chat with itself.
      if (!participants.includes(slug)) participants.push(slug);
    }
    if (participants.length < 2) {
      throw new DiscussionInvalidInputError(
        'a discussion needs at least two different agents — name the ones that should take part',
      );
    }
    const agentA = participants[0]!;

    const guidingQuestion =
      typeof input.guidingQuestion === 'string' && input.guidingQuestion.trim().length > 0
        ? input.guidingQuestion.trim().slice(0, 2000)
        : topic;

    // The ceiling exists so a discussion that never converges still ends. It is
    // deliberately not the expected length — the speakers end it themselves the
    // moment another round would add nothing.
    const requested = Number.isFinite(input.maxTurns) ? Math.floor(input.maxTurns!) : DISCUSSION_DEFAULT_MAX_TURNS;
    const maxTurns = Math.max(2, Math.min(requested, DISCUSSION_MAX_TURNS_CEILING));

    // Every voice must be able to appear as itself before anything starts.
    for (const slug of participants) {
      if (!this.deps.identityFor?.(slug, channelType, chatId)) {
        throw new DiscussionAgentHasNoIdentityError(slug, channelType);
      }
    }

    // ...and must be heard there: the bot it speaks as is present in the chat.
    // Checked against the same speaking identity delivery uses, so an agent
    // that speaks through the configured default bot counts as present when
    // that bot is.
    if (this.deps.presentBotKeys) {
      const present = new Set(
        (await this.deps.presentBotKeys(channelType, chatId).catch(() => [] as readonly string[])).map(channelBotKey),
      );
      for (const slug of participants) {
        const identity = this.deps.identityFor?.(slug, channelType, chatId);
        if (!identity || !present.has(channelBotKey(identity.channelKey))) {
          throw new DiscussionAgentNotPresentError(slug, channelType);
        }
      }
    }

    await this.assertAuthorized(participants, channelType, chatId);

    const existing = await this.deps.attachments.getByChat(channelType, chatId);
    if (existing?.workflowId) {
      throw new DiscussionChatBusyError(existing.workflowId);
    }

    // The shared reservation, before the floor is claimed: a moderation in
    // this chat refuses the discussion, and a discussion that holds
    // it refuses a moderation.
    const reservationId = this.deps.reservations ? await this.deps.reservations.reserve(channelType, chatId) : null;
    if (reservationId === false) {
      throw new DiscussionChatBusyError('', 'a moderation or another discussion start holds this chat');
    }
    try {
      return await this.claimAndStart({ input, agentA, participants, topic, guidingQuestion, channelType, chatId, maxTurns });
    } catch (err) {
      // Only the reservation this start took: a start that lost the bind to a
      // concurrent one must not free the chat under the discussion that won.
      await this.deps.reservations
        ?.release(channelType, chatId, reservationId, 'discussion did not start')
        .catch(() => undefined);
      throw err;
    }
  }

  /** ADR-0018 — peer gate per participant, mutual grants per pair. A failed
   *  lookup refuses: authorization fails closed. */
  private async assertAuthorized(
    participants: readonly string[],
    channelType: string,
    chatId: string,
  ): Promise<void> {
    const { peerGate, mutualGrant } = this.deps;
    if (peerGate) {
      for (const slug of participants) {
        const enabled = await peerGate(channelType, chatId, slug).catch(() => false);
        if (!enabled) throw new DiscussionPeerDisabledError(slug);
      }
    }
    if (!mutualGrant) return;
    for (const [i, a] of participants.entries()) {
      for (const b of participants.slice(i + 1)) {
        const granted = await mutualGrant(a, b, channelType).catch(() => false);
        if (!granted) throw new DiscussionNotGrantedError(a, b);
      }
    }
  }

  private async claimAndStart(args: {
    input: StartDiscussionInput;
    agentA: string;
    participants: string[];
    topic: string;
    guidingQuestion: string;
    channelType: string;
    chatId: string;
    maxTurns: number;
  }): Promise<EphemeralRunHandle> {
    const { input, agentA, participants, topic, guidingQuestion, channelType, chatId, maxTurns } = args;
    const now = (this.deps.now ?? (() => new Date()))();
    const ttlMs = input.ttlMs && input.ttlMs > 0 ? input.ttlMs : DISCUSSION_DEFAULT_TTL_MS;
    const expiresAt = new Date(now.getTime() + ttlMs);

    // Claim the floor BEFORE the run starts, then bind it to the discussion's
    // own workflow before that workflow's run can speak (#2880): `say` accepts
    // only an attached row whose workflow is the speaking run's, never a
    // pending one. A bind that does not take (the row was re-claimed or is
    // gone) refuses the start; the scaffold is reaped with it.
    await this.deps.attachments.upsertPending({ agentSlug: agentA, channelType, channelKey: chatId, expiresAt });

    let boundId: string | undefined;
    const handle = await this.deps.ephemeralRuns.createEphemeralRun(
      {
        agentId: agentA,
        patternId: DISCUSSION_PATTERN_ID,
        ...(input.discretionLabels ? { discretionLabels: input.discretionLabels } : {}),
        slots: {
          channels: { discussion: channelType },
        },
        // `participants` is the cast the floor rotates through; `speaker` is who
        // holds it right now, advanced by the executor after every utterance;
        // `closer` writes the summary. The graph names none of them — that is how
        // one pattern serves two voices or five.
        payload: {
          topic,
          guidingQuestion,
          chatId,
          channelType,
          participants,
          authorization: DISCUSSION_AUTHORIZATION,
          speaker: agentA,
          closer: agentA,
          maxTurns,
        },
        ttlMs,
      },
      {
        beforeStart: async (workflowId, workflowExpiresAt) => {
          const bound = await this.deps.attachments.attachToWorkflow({
            agentSlug: agentA,
            channelType,
            channelKey: chatId,
            workflowId,
            groupKey: null,
            expiresAt: workflowExpiresAt,
          });
          if (!bound) throw new DiscussionChatBusyError('', 'the chat floor was claimed by another start');
          boundId = bound.id;
        },
      },
    ).catch(async (err: unknown) => {
      // A run that never started must not leave the chat bound to its reaped
      // workflow, or every later start reads the chat as busy until expiry.
      if (boundId) await this.deps.attachments.delete(boundId).catch(() => undefined);
      throw err;
    });

    this.deps.log?.(
      `[conductor] discussion started in ${channelType}/${chatId}: ${participants.join(' × ')} (max ${String(maxTurns)} turns) on "${topic}" (run ${handle.runId})`,
    );
    return handle;
  }
}
