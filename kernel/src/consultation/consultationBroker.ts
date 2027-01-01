/**
 * Spec 2042 §5.4 / ADR-0018 (#2047) — the consultation broker: the kernel side
 * of the harness tool `consult(agent, request)`.
 *
 * Consulting adds a colleague's skill and judgement, never access. On every
 * call, fresh from the database:
 *  1. both agents exist, neither blueprint omits consultation (moderators);
 *  2. A's `may_consult`, B's `consultable`, the directed grant A→B, its
 *     channel scope, and B's own identity in A's chat (ADR-0379:
 *     without one there is no consultation);
 *  3. the audience floor is active for A's turn;
 *  4. the per-turn and per-day budgets (the day budget atomically with the
 *     call ledger), depth 1.
 * Then B runs its ordinary turn inside the consultation scope: tools only from
 * `grant.allowed_capabilities ∩ B's grants ∩ A's grants`, memory only when
 * `discreet` (and then bounded by A's audience), nothing written, no further
 * consultation, a timeout. A's request is checked first: B starts with A's
 * labels and receives them only when B's grants and the room cover them.
 * B's output is checked by the discretion rule for A and A's audience and
 * capped by the grant's disclosure levels (§5.11); a contribution capped at
 * `none` is regenerated from permitted context only (no memory, no tools),
 * so the visible answer cannot tell "withheld" from "does not exist".
 * What passed goes out as B's own message (`contributionDelivery.ts`); the
 * agent egress rule it passed is at least as strict as the people egress of
 * that room (same readers, and no classification at all).
 *
 * ADR-0387 — inside a team (A leads B directly, and a person who may use A
 * asks) the team assignment is the permission: no switch and no grant row is
 * needed, B's own availability is not asked, B uses its own grants, and A's
 * model reads B's answer in B's masked wording. Where B has no identity of its
 * own in A's chat, B is asked all the same and nothing is posted for it: A
 * passes on what it could read, in its own voice. Everything else above holds.
 *
 * Cost: B's model calls are recorded under B's own turn id; the call ledger
 * links it to A's turn.
 */

import { randomUUID } from 'node:crypto';

import type { AgentSpeaker, Contribution } from '@idaria/plugin-api';
import { isChatTurnError, withoutFoldedAiDisclosure, type ChatTurnInput, type SemanticAnswer, type TurnOrigin } from '@idaria/channel-sdk';
import {
  blueprintOmits,
  checkFlow,
  currentConsultation,
  currentLiveTurnId,
  currentCallAudience,
  currentRoutedSender,
  scopeEgressFor,
  type CallAudience,
  decideDisclosure,
  existenceText,
  labelSummary,
  LIVE_TURN_MAX_AGE_MS,
  MAX_READABLE_CONTRIBUTION_CHARS,
  outsideAgentTurn,
  turnContext,
  unionLabels,
  violationSummary,
  type ConsultationRunner,
  type ConsultOutcome,
  type ConsultRefusalReason,
  type ConsultRequest,
  type ConsultTarget,
  type ContributionModelView,
  type ConsultationPort,
  type ConsultationRunScope,
  type DiscretionAuditEntry,
  type LabelSet,
  type RoutedSender,
  today,
} from '@idaria/orchestrator';

import type {
  ActiveConsultationPair,
  ConsultationGrant,
  ConsultationStore,
} from './consultationStore.js';
import { COLLEAGUE_HIDDEN_MESSAGE, notConnectedMessage, type ColleagueIdentity, type ContributionDelivery } from './contributionDelivery.js';
import {
  grantedSystems,
  heldSystems as heldSystemsOf,
  speakerOf,
  type ConsultRegistry,
  type ConsultRegistryEntry,
} from './consultRegistry.js';
import {
  failedText,
  frameRequest,
  incompleteText,
  ownFailedText,
  ownIncompleteText,
  partialText,
} from './consultationTexts.js';
import {
  createTeamConsultation,
  framePersonMessage,
  LEAD_READS_MEMBER_ANSWER,
  leadCarries,
  NO_ORIGIN_CHANNEL,
  readThroughTeam,
  TEAM_CONSULTATION_TERMS,
  type ConsultationTerms,
} from './teamConsultation.js';

import { installCallAudiences } from '@idaria/orchestrator/dist/toolAccessScope.js';

/** #2716 / ADR 0442 — this module's slot of the call-audience opener, taken when it loads. */
const runWithCallAudience = installCallAudiences('consultation');

// The broker stays the one entry point of the consultation module: what
// moved to its parts is still reachable here.
export type { ConsultRegistry, ConsultRegistryEntry } from './consultRegistry.js';
export {
  currentChatOnly,
  LEAD_READS_MEMBER_ANSWER,
  readThroughTeam,
  TEAM_CONSULTATION_TERMS,
  WRITE_MEMBER_CURRENT_CHAT,
} from './teamConsultation.js';

/** ADR 0424 §8 — readers that cannot be established: nothing is held. */
const NO_AUDIENCE: CallAudience = { kind: 'readers', readers: () => Promise.resolve(undefined) };

export type ConsultationBrokerStore = Pick<
  ConsultationStore,
  'getSwitches' | 'getGrant' | 'startCall' | 'finishCall' | 'listActivePairs'
> &
  Partial<Pick<ConsultationStore, 'failStaleCalls'>>;

export interface ConsultationBrokerDeps {
  readonly store: ConsultationBrokerStore;
  /** #2697 / ADR 0442 — the one opener of consultation runs, the boot handle
   *  `src/index.ts` takes (`installConsultationRuns`). */
  readonly consultationRuns: ConsultationRunner;
  readonly getRegistry: () => ConsultRegistry | undefined;
  /** ADR-0379 — where B speaks for itself. `undefined` (not wired yet) = nowhere. */
  readonly getDelivery: () => ContributionDelivery | undefined;
  /**
   * May this sender address the agent (its availability)? With a routed
   * sender, B is offered and consulted only when this holds (ADR-0382); it
   * also decides what a refusal tells. Absent = no.
   */
  readonly isAvailableTo?: (agentId: string, sender: RoutedSender) => boolean;
  /**
   * ADR-0389 item 6 — was the agent given to this sender in the room the
   * turn was routed in (`sender.room`), by a giver who may still use it?
   * Asked only with a room; counts wherever the broker asks whether a person
   * may use an agent: the sender, and every person on a shared room's
   * roster. Absent = nobody has room access.
   */
  readonly hasRoomAccess?: (agentId: string, sender: RoutedSender) => boolean;
  /**
   * ADR-0387 — does `leadAgentId` lead `memberAgentId` directly (one edge of
   * the org chart, this direction)? Read fresh on every call. Absent, `false`
   * or a failed lookup = no team: ADR-0018 and ADR-0382 apply unchanged.
   */
  readonly leadsMember?: (leadAgentId: string, memberAgentId: string) => Promise<boolean>;
  /** ADR-0387 — every lead → member pair, by slug, for offering `consult`. */
  readonly listLeadPairs?: () => Promise<readonly { readonly lead: string; readonly member: string }[]>;
  /**
   * The plugins that own a base-module tool (`memory`, …). Every standard
   * agent holds the base modules without a grant row (ADR-0366), so a source
   * label of such a system is covered for every agent a consultation reaches.
   */
  readonly baseModuleSystems?: () => ReadonlySet<string>;
  /**
   * ADR-0431 — does this plugin's manifest declare a tool with
   * `side_effects: write`? Read per call. A plugin that declares nothing does
   * not count. Absent = no plugin writes: a member keeps every label its lead
   * carried (the stricter rule).
   */
  readonly pluginMayWrite?: (pluginId: string) => boolean;
  /** Overrides {@link LEAD_READS_MEMBER_ANSWER} (tests). */
  readonly leadReadsMemberAnswer?: boolean;
  readonly audit?: (entry: DiscretionAuditEntry) => void;
  /** Deadline of B's run. Default 120 s. */
  readonly timeoutMs?: number;
  readonly log?: (message: string) => void;
}

export interface ConsultationBroker extends ConsultationPort {
  /** Re-read the offering snapshot (after a grant or switch change, at boot). */
  refresh(): Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 120_000;
/**
 * #3104 — how long past B's deadline a ledger row may stay `running` before
 * {@link ConsultationBroker.refresh} closes it as failed. B's run ends at the
 * deadline (`timeoutMs`); after it come only the post through B's own bot,
 * which has no deadline of its own, and the ledger update. A's turn waits for
 * all of it, and the kernel takes a turn that runs longer than
 * `LIVE_TURN_MAX_AGE_MS` (an hour) for abandoned, so a row older than the
 * deadline plus that hour belongs to no consultation still running.
 */
const STALE_CALL_GRACE_MS = LIVE_TURN_MAX_AGE_MS;
/** How long the offering snapshot is trusted before a background refresh. */
const SNAPSHOT_TTL_MS = 30_000;
class ConsultTimeoutError extends Error {}

/** What B says in the end, and how the call ledger records it. */
interface Said {
  readonly text: string;
  /** What B's own bot posts, when it differs from `text` (a line about B). */
  readonly ownText?: string;
  readonly status: Contribution['status'];
  readonly labels: LabelSet;
  /** ADR-0387 — what A's model gets instead of `text`, inside a team. */
  readonly modelView?: ContributionModelView;
  readonly ledger: {
    readonly status: 'delivered' | 'withheld' | 'failed';
    readonly outcome: string;
    readonly toTurnId: string | undefined;
  };
}

/**
 * B's identity guard or fact check refused its text, or the turn ended in an
 * error notice: what came back is the harness's, never B's words, and the
 * masked view still holds what was refused.
 */
function isNotColleaguesAnswer(answer: SemanticAnswer): boolean {
  return answer.speaker?.kind === 'system' || answer.answerIsError === true;
}

/** `grant.allowed_capabilities ∩ B's grants ∩ A's grants`. */
export function consultationEnvelope(
  grant: Pick<ConsultationGrant, 'allowedCapabilities'>,
  from: ConsultRegistryEntry,
  to: ConsultRegistryEntry,
): Set<string> {
  const fromSystems = grantedSystems(from);
  const toSystems = grantedSystems(to);
  return new Set(grant.allowedCapabilities.filter((id) => fromSystems.has(id) && toSystems.has(id)));
}

export function createConsultationBroker(deps: ConsultationBrokerDeps): ConsultationBroker {
  const log = deps.log ?? (() => undefined);
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const leadReads = deps.leadReadsMemberAnswer ?? LEAD_READS_MEMBER_ANSWER;
  let pairs: readonly ActiveConsultationPair[] = [];
  let refreshedAt = 0;
  let refreshing: Promise<void> | undefined;

  const refused = (reason: ConsultRefusalReason, message: string): ConsultOutcome => ({
    kind: 'refused',
    reason,
    message,
  });

  // ADR-0389 — in the room the turn was routed in, room access counts like
  // availability; outside it (no room) nothing changes.
  const isAvailableTo = (agentId: string, sender: RoutedSender): boolean =>
    deps.isAvailableTo?.(agentId, sender) === true ||
    (sender.room !== undefined && deps.hasRoomAccess?.(agentId, sender) === true);

  const team = createTeamConsultation(deps, { isAvailableTo, log });

  /** What an agent holds for the flow rule: its grants and the base modules. */
  const heldSystems = (entry: ConsultRegistryEntry): Set<string> => heldSystemsOf(entry, deps.baseModuleSystems);

  async function finishCall(callId: string, { status, outcome, toTurnId }: Said['ledger']): Promise<void> {
    await deps.store
      .finishCall(callId, { status, outcome, ...(toTurnId ? { toTurnId } : {}) })
      .catch((err: unknown) => log(`[consultation] ledger update failed for ${callId}: ${String(err)}`));
  }

  async function runColleague(
    entry: ConsultRegistryEntry,
    scope: ConsultationRunScope,
    request: ConsultRequest,
    from: AgentSpeaker,
    personMessage: string | undefined,
    inTeam: boolean,
    carried: boolean,
  ): Promise<SemanticAnswer> {
    const parent = turnContext.current();
    const turn: ChatTurnInput = {
      userMessage:
        personMessage !== undefined
          ? framePersonMessage(from, personMessage, carried)
          : frameRequest(from, request.request, inTeam, carried),
      // B runs in A's chat and for A's audience. No `sessionScope`:
      // nothing of the run is logged, ingested or promoted. The user id only
      // with `discreet` memory, where recall needs it.
      ...(request.origin ? { origin: request.origin } : {}),
      // #2379 / ADR-0350 — B answers A's user, so its own frozen clock reads in
      // that person's zone, as A's did.
      ...(parent?.userTimeZone ? { userTimeZone: parent.userTimeZone } : {}),
      ...(scope.memoryAccess === 'discreet' && request.userId ? { userId: request.userId } : {}),
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // B's run cannot be aborted: from now on it gets no tool, and its
        // answer is discarded (see `consultationAllowsTool`).
        scope.result.expired = true;
        reject(new ConsultTimeoutError());
      }, timeoutMs);
      timer.unref?.();
    });
    // A clean outer scope: A's roster and MCP caller identity carry over (B
    // answers in A's room, for A's user); A's raw-result taps (canvas sink,
    // routine capture) do not, so none of B's raw data leaves its shield.
    const outer = {
      turnId: '',
      // #2379 — outside a turn, today in the turn zone, never a UTC date.
      turnDate: parent?.turnDate ?? today(),
      ...(parent?.chatParticipants ? { chatParticipants: parent.chatParticipants } : {}),
      ...(parent?.mcpUserKey ? { mcpUserKey: parent.mcpUserKey } : {}),
      // ADR-0206 — a consultation inside an unattended run is unattended too.
      ...(parent?.mcpUnattended ? { mcpUnattended: true } : {}),
      ...(parent?.audienceFloor ? { audienceFloor: parent.audienceFloor } : {}),
    };
    // ADR 0424 §8 — the consulted agent answers to whom the asking turn
    // answers: its audience is taken from the KERNEL's record of the asking
    // turn here, before that turn is left, and stated for the consulted
    // agent's turn. No record: nobody, never one computed from the request.
    const askerAudience: CallAudience = currentCallAudience() ?? NO_AUDIENCE;
    try {
      return await Promise.race([
        // ADR-0393 — the consulted agent's work is its own from the first
        // step, never the asker's: its turn opens inside, as its own.
        runWithCallAudience(askerAudience, () => outsideAgentTurn(() =>
          turnContext.run(outer, () =>
            deps.consultationRuns(scope, () => entry.built.bundle.agent.chat(turn)),
          ),
        )),
        deadline,
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  async function check(
    request: ConsultRequest,
  ): Promise<
    | { ok: false; outcome: ConsultOutcome }
    | {
        ok: true;
        from: ConsultRegistryEntry;
        to: ConsultRegistryEntry;
        grant: ConsultationTerms;
        channelType: string;
        /**
         * Where B speaks for itself. Undefined: B is a member of A's team
         * without an identity of its own in this chat; nothing is posted for
         * it and A passes on what it could read.
         */
        identity: ColleagueIdentity | undefined;
        delivery: ContributionDelivery;
        /** ADR-0387 — A leads B directly and a person who may use A is asking. */
        inTeam: boolean;
        /**
         * ADR-0387 — set when B gets the person's own message instead of A's
         * request, and starts with the chat's labels only.
         */
        personMessage: string | undefined;
      }
  > {
    // Depth 1, enforced here as well as by the tool: no consultation starts
    // inside a consultation run, whichever agent runtime asks.
    if (currentConsultation()) {
      return { ok: false, outcome: refused('depth', 'a consultation cannot start inside another consultation.') };
    }
    const registry = deps.getRegistry();
    if (!registry) return { ok: false, outcome: refused('unavailable', 'the agent registry is not available.') };
    const from = registry.get(request.fromAgentSlug);
    const to = registry.get(request.toAgentSlug);
    if (!from) return { ok: false, outcome: refused('unavailable', 'your own agent is not active.') };
    // ADR-0382 — whether a colleague exists, or is a moderator, is told to
    // nobody: the same text as for one the person may not address.
    if (!to || to.agent.status === 'disabled') {
      return { ok: false, outcome: refused('unknown_agent', COLLEAGUE_HIDDEN_MESSAGE) };
    }
    if (from.agent.id === to.agent.id) {
      return { ok: false, outcome: refused('no_grant', 'an agent cannot consult itself.') };
    }
    if (blueprintOmits(from.agent, 'consultation') || blueprintOmits(to.agent, 'consultation')) {
      return { ok: false, outcome: refused('blueprint', COLLEAGUE_HIDDEN_MESSAGE) };
    }
    // ADR-0382 — a routed turn consults only colleagues available to its
    // sender, before anything about B is looked up; an unknown sender (trigger,
    // routine, API) leaves it to the grant. ADR-0387 — a member of A's own
    // team is reached through A: there the people in the room must be allowed
    // to use A, and B's own availability is not asked.
    const sender = currentRoutedSender();
    const inTeam = sender !== undefined && (await team.asksOwnTeam(registry, from, to, sender, request));
    const isAvailable = inTeam || (sender !== undefined && isAvailableTo(to.agent.id, sender));
    if (sender !== undefined && !isAvailable) {
      return { ok: false, outcome: refused('not_available', COLLEAGUE_HIDDEN_MESSAGE) };
    }
    const [fromSwitches, toSwitches, storedGrant] = await Promise.all([
      deps.store.getSwitches(from.agent.id),
      deps.store.getSwitches(to.agent.id),
      deps.store.getGrant(from.agent.id, to.agent.id),
    ]);
    // ADR-0387 — the team assignment is the permission: neither switch is
    // needed, and without a grant row the default terms apply. A grant row of
    // the administrator's still sets the terms (channels, memory, budgets).
    if (!inTeam && !fromSwitches?.mayConsult) {
      return { ok: false, outcome: refused('may_not_consult', 'you are not allowed to consult colleagues.') };
    }
    // ADR-0379 — what a refusal tells about B: an unknown sender learns no
    // name and no cause.
    const refusedAbout = (reason: ConsultRefusalReason, message: string) =>
      ({ ok: false, outcome: refused(reason, isAvailable ? message : COLLEAGUE_HIDDEN_MESSAGE) }) as const;
    if (!inTeam && !toSwitches?.consultable) {
      return refusedAbout('not_consultable', `${to.agent.slug} does not take consultations.`);
    }
    const grant: ConsultationTerms | undefined = storedGrant ?? (inTeam ? TEAM_CONSULTATION_TERMS : undefined);
    if (!grant) {
      return refusedAbout('no_grant', `you have no grant to consult ${to.agent.slug}.`);
    }
    const channelType = request.origin?.channelType ?? NO_ORIGIN_CHANNEL;
    if (grant.channelScope !== null && !grant.channelScope.includes(channelType)) {
      return refusedAbout('channel_not_granted', `you may not consult ${to.agent.slug} in this channel.`);
    }
    // ADR-0379 — B answers as itself in this chat, or is not asked.
    const delivery = deps.getDelivery();
    const connection = await delivery?.connect({
      agentSlug: to.agent.slug,
      ...(request.origin ? { origin: request.origin } : {}),
      ...(request.userId !== undefined ? { userId: request.userId } : {}),
      unattended: turnContext.current()?.mcpUnattended === true,
    });
    // Inside a team the lead carries the result instead: the person asked
    // the lead, and a member without a bot of its own is still its team.
    const carried = inTeam && connection?.connected === false && leadCarries(connection.cause, leadReads);
    if (!delivery || (connection?.connected !== true && !carried)) {
      const cause = connection?.connected === false ? connection.cause : 'no_chat';
      return refusedAbout('not_connected', notConnectedMessage(cause, speakerOf(to).displayName));
    }
    // Spec §5.4 step 5 — no consultation without an active audience floor.
    if (!turnContext.current()?.audienceFloor) {
      return {
        ok: false,
        outcome: refused('no_audience_floor', 'the audience floor is not active, so no consultation can run.'),
      };
    }
    if (request.callsThisTurn >= grant.maxCallsPerTurn) {
      return {
        ok: false,
        outcome: refused('turn_budget', `you reached the limit of consultations of ${to.agent.slug} for this turn.`),
      };
    }
    // Spec §5.11 — the request carries everything A's turn has read: B may
    // receive it only when B's own grants cover it and the room may know it.
    const inbound = checkFlow(request.labels, {
      kind: 'agent',
      agentId: to.agent.id,
      grantedSystems: heldSystems(to),
      ...(request.contextKey !== undefined ? { contextKey: request.contextKey } : {}),
      readers: request.readers,
      // ADR 0424 §10 — B answers into the asking chat: its readers
      // (or, in an unattended run, its originator) must hold every scope.
      ...(await scopeEgressFor(request.labels)),
    });
    // ADR-0387 — inside a team, sources the member does not hold do not end
    // the consultation: the member is asked with the person's own message,
    // which holds nothing the lead's turn read. Anything else (knowledge from
    // another chat, a classified field) refuses as before.
    const personMessage =
      !inbound.allowed &&
      inTeam &&
      request.personMessage?.trim() &&
      inbound.violations.every((violation) => violation.reason === 'agent_lacks_grant')
        ? request.personMessage
        : undefined;
    if (!inbound.allowed) {
      deps.audit?.({
        turnId: request.fromTurnId,
        agentSlug: from.agent.slug,
        egress: 'agent',
        target: to.agent.slug,
        allowed: false,
        labels: labelSummary(request.labels),
        violations: violationSummary(inbound),
      });
    }
    if (!inbound.allowed && personMessage === undefined) {
      return {
        ok: false,
        outcome: refused(
          'discretion',
          `this turn holds information ${to.agent.slug} may not receive, so it cannot be consulted here.`,
        ),
      };
    }
    const identity = connection?.connected === true ? connection.identity : undefined;
    return { ok: true, from, to, grant, channelType, identity, delivery, inTeam, personMessage };
  }

  return {
    targetsFor(agentSlug: string): readonly ConsultTarget[] {
      // The snapshot only decides whether `consult` is offered; every call
      // re-checks fresh. Stale → refresh in the background, answer from the
      // last snapshot now (a tool list is built synchronously).
      if (Date.now() - refreshedAt > SNAPSHOT_TTL_MS && !refreshing) {
        refreshing = this.refresh().finally(() => {
          refreshing = undefined;
        });
      }
      const registry = deps.getRegistry();
      // ADR-0382 — per turn: a routed sender sees only colleagues available
      // to it; without one the grant alone decides.
      const sender = currentRoutedSender();
      // ADR-0387 — a lead is offered its own team (`teamConsultation.ts`).
      const members = team.offeredMembers(registry, registry?.get(agentSlug), agentSlug, sender);
      const granted = pairs.filter((pair) => pair.fromSlug === agentSlug && !members.has(pair.toSlug)).map((pair) => pair.toSlug);
      const targets: ConsultTarget[] = [];
      for (const toSlug of [...granted, ...members]) {
        const entry = registry?.get(toSlug);
        if (!entry || blueprintOmits(entry.agent, 'consultation')) continue;
        if (!members.has(toSlug) && sender !== undefined && !isAvailableTo(entry.agent.id, sender)) continue;
        const description = entry.agent.identityShortDescription?.trim();
        targets.push({
          slug: entry.agent.slug,
          displayName: speakerOf(entry).displayName,
          ...(description ? { description } : {}),
          ...(members.has(toSlug) ? { teamMember: true as const } : {}),
        });
      }
      return targets;
    },

    async teamRoomFor(agentSlug: string, origin: TurnOrigin | undefined): Promise<boolean> {
      const self = deps.getRegistry()?.get(agentSlug);
      const sender = currentRoutedSender();
      if (!self || !sender) return false;
      return team.teamRoomFor(self, agentSlug, sender, origin);
    },

    async reachableSystemsFor(agentSlug: string): Promise<ReadonlySet<string>> {
      const registry = deps.getRegistry();
      const self = registry?.get(agentSlug);
      if (!registry || !self) return new Set<string>();
      const reachable = heldSystems(self);
      await team.addMemberSystems(registry, agentSlug, reachable);
      return reachable;
    },

    async refresh(): Promise<void> {
      try {
        pairs = await deps.store.listActivePairs();
        await team.refreshLeadPairs();
        refreshedAt = Date.now();
      } catch (err) {
        refreshedAt = Date.now();
        // Keep the last snapshot: offering is a hint, every call re-checks.
        log(`[consultation] refresh failed, keeping ${String(pairs.length)} pair(s): ${String(err)}`);
      }
      // #3104 — rows a failed finish or a crash left `running`.
      try {
        const closed = (await deps.store.failStaleCalls?.(timeoutMs + STALE_CALL_GRACE_MS)) ?? 0;
        if (closed > 0) log(`[consultation] closed ${String(closed)} stale call(s) as failed`);
      } catch (err) {
        log(`[consultation] closing stale calls failed: ${String(err)}`);
      }
    },

    async consult(request: ConsultRequest): Promise<ConsultOutcome> {
      const checked = await check(request);
      if (!checked.ok) {
        log(`[consultation] ${request.fromAgentSlug} → ${request.toAgentSlug} refused: ${checked.outcome.kind === 'refused' ? checked.outcome.reason : ''}`);
        return checked.outcome;
      }
      const { from, to, grant, channelType, identity, delivery, inTeam, personMessage } = checked;
      const fromSpeaker = speakerOf(from);
      const toSpeaker = speakerOf(to);
      const locale = to.agent.identityLanguage ?? undefined;
      const callId = randomUUID();
      const id = `c${String(request.sequence)}`;
      // ADR 0376 — the listed turn of A that asks, stated for B's turn here
      // and never derived afterwards.
      const askedByTurn = currentLiveTurnId();
      const started = await deps.store.startCall({
        id: callId,
        fromAgentId: from.agent.id,
        toAgentId: to.agent.id,
        fromTurnId: request.fromTurnId,
        channelType,
        maxCallsPerDay: grant.maxCallsPerDay,
      });
      if (!started) {
        return refused('day_budget', `you reached today's limit of consultations of ${to.agent.slug}.`);
      }

      // ADR-0387 — inside a team the member's own systems count as covered
      // for the way back: the member reads for the person, and what the lead's
      // model gets of it is decided below (`modelView`).
      const fromSystems = inTeam ? new Set([...heldSystems(from), ...grantedSystems(to)]) : heldSystems(from);
      // Asked with the person's message, B starts with what the chat
      // itself holds, not with what A's turn read.
      const writing = personMessage === undefined ? team.writingMemberLabels(from, to, request, inTeam) : undefined;
      const initialLabels: LabelSet =
        writing !== undefined
          ? writing.kept
          : { ...request.labels, labels: request.labels.labels.filter((l) => l.kind === 'context' && l.key === request.contextKey) };
      const attempt = async (allowed: ReadonlySet<string>, memoryAccess: 'none' | 'discreet') => {
        const scope: ConsultationRunScope = {
          agentSlug: to.agent.slug,
          fromAgentSlug: from.agent.slug,
          fromTurnId: request.fromTurnId,
          ...(askedByTurn !== undefined ? { askedByTurn } : {}),
          callId,
          allowedPluginIds: allowed,
          memoryAccess,
          initialLabels,
          ...(writing !== undefined && writing.dropped.labels.length > 0 ? { keptLabels: writing.dropped } : {}),
          readers: request.readers,
          result: {},
        };
        const answer = await runColleague(to, scope, request, fromSpeaker, personMessage, inTeam, identity === undefined);
        // Fail closed: a run that reported no labels counts as unreadable.
        const labels: LabelSet =
          scope.result.labels ?? { labels: [{ kind: 'context', key: 'unreadable', readers: { kind: 'unknown' } }] };
        const flow = checkFlow(labels, {
          kind: 'agent',
          agentId: from.agent.id,
          grantedSystems: fromSystems,
          ...(request.contextKey !== undefined ? { contextKey: request.contextKey } : {}),
          readers: request.readers,
          // ADR 0424 §10 — the contribution reaches the asker's readers.
          ...(await scopeEgressFor(labels)),
        });
        const outcome = decideDisclosure({
          contribution: labels,
          requester: request.labels,
          requesterSystems: fromSystems,
          policy: grant.disclosure,
          flow,
        });
        deps.audit?.({
          turnId: request.fromTurnId,
          agentSlug: to.agent.slug,
          egress: 'agent',
          target: from.agent.slug,
          allowed: flow.allowed,
          labels: labelSummary(labels),
          violations: violationSummary(flow),
        });
        const turnId = (answer as { turnId?: unknown }).turnId;
        return {
          answer,
          labels,
          outcome,
          // The masked view exists only when B's shield masked the answer.
          wireAnswer: scope.result.shielded === true ? scope.result.wireAnswer : undefined,
          wireSurrogateFree: scope.result.shielded === true && scope.result.wireSurrogateFree === true,
          toTurnId: typeof turnId === 'string' ? turnId : undefined,
        };
      };

      const failure = (status: 'withheld' | 'failed', outcome: string, toTurnId: string | undefined): Said => ({
        text: failedText(toSpeaker, locale),
        ownText: ownFailedText(locale),
        status: 'failed',
        labels: request.labels,
        ledger: { status, outcome, toTurnId },
      });
      /** A learns only that B can help: nothing of B's labels joins A's turn. */
      const existence = (toTurnId: string | undefined): Said => ({
        text: existenceText(locale),
        status: 'delivered',
        labels: request.labels,
        ledger: { status: 'withheld', outcome: 'existence', toTurnId },
      });

      const ask = async (): Promise<Said> => {
        const envelope = inTeam ? grantedSystems(to) : consultationEnvelope(grant, from, to);
        let run = await attempt(envelope, grant.memoryAccess);
        // ADR-0404 — B's turn ended degraded: a tool of B committed, a later
        // step threw. The notice is no contribution, and no second attempt
        // runs (it could repeat what committed). Shown as failed.
        if (run.answer.degraded === true) {
          log(
            `[consultation] ${from.agent.slug} → ${to.agent.slug} incomplete after committed tools` +
              `${run.answer.correlationId ? ` (correlationId=${run.answer.correlationId})` : ''}`,
          );
          const tools = run.answer.committedTools ?? [];
          return {
            ...failure('failed', 'incomplete', run.toTurnId),
            text: incompleteText(toSpeaker, locale, tools),
            ownText: ownIncompleteText(locale, tools),
          };
        }
        if (run.outcome.kind === 'none') {
          // Regenerate from permitted context only: no memory and no tools.
          // Without tools the second run cannot repeat a write the first one
          // made, and it sees nothing beyond A's request.
          run = await attempt(new Set<string>(), 'none');
          if (run.outcome.kind !== 'deliver') return failure('withheld', 'none', run.toTurnId);
        }
        if (run.outcome.kind === 'existence') return existence(run.toTurnId);
        if (run.outcome.kind !== 'deliver') return failure('failed', 'undeliverable', run.toTurnId);
        if (isNotColleaguesAnswer(run.answer)) return failure('withheld', 'guard', run.toTurnId);
        // No masked view (B ran without a shield): `redacted` must not become
        // `full`, so A learns only that B can help.
        if (run.outcome.view === 'redacted' && run.wireAnswer === undefined) return existence(run.toTurnId);
        // The contribution carries B's words, not B's AI-disclosure sentence:
        // a web contribution is marked by A's disclosure (spec §5.14), B's own
        // post by the rule of own-bot posts.
        const text =
          run.outcome.view === 'redacted'
            ? (run.wireAnswer ?? '')
            : withoutFoldedAiDisclosure(run.answer.text, run.answer.aiDisclosure);
        if (!text.trim()) return failure('failed', 'empty', run.toTurnId);
        const ledger = { status: 'delivered', outcome: run.outcome.view, toTurnId: run.toTurnId } as const;
        if (inTeam && !leadReads) {
          // The lead's model reads nothing of it, so nothing of B's labels
          // joins its turn.
          return { text, status: 'delivered', labels: request.labels, modelView: { kind: 'withheld' }, ledger };
        }
        // The readable view is B's answer as B's own model wrote it: it never
        // held a value B's shield kept from that model. Without a shield there
        // is no such wording, and A's shield interns the text whole as before.
        // The same when the wording holds a surrogate of B's shield (item 13):
        // a surrogate amount or date reads like a real figure, and the lead
        // would calculate with it.
        const readable = inTeam && run.wireSurrogateFree && run.wireAnswer?.trim() ? run.wireAnswer : undefined;
        return {
          text,
          status: 'delivered',
          // ADR-0387 item 9 — what the member read for a lead that does not
          // hold the system itself stays bound to the team.
          labels: unionLabels(request.labels, inTeam ? readThroughTeam(run.labels, heldSystems(from)) : run.labels),
          ...(readable !== undefined ? { modelView: { kind: 'readable', text: readable } as const } : {}),
          ledger,
        };
      };

      const stopTyping = identity ? delivery.startTyping(identity) : () => undefined;
      let said: Said;
      try {
        said = await ask();
      } catch (err) {
        const reason = err instanceof ConsultTimeoutError ? 'timeout' : 'error';
        // ADR-0404 — the reference joins this line to B's `turn failed` line.
        const reference = isChatTurnError(err) && err.correlationId ? ` (correlationId=${err.correlationId})` : '';
        log(`[consultation] ${from.agent.slug} → ${to.agent.slug} ${reason}: ${err instanceof Error ? err.name : 'unknown'}${reference}`);
        // A failed run is shown as failed, never dropped (spec §5.4 step 4).
        said = failure('failed', reason, undefined);
      } finally {
        stopTyping();
      }

      // ADR-0379 — B's words go out as B's own message: in the web chat with
      // A's answer, where the UI shows them as B's, elsewhere through B's bot
      // now. A post that fails takes them back entirely: A gets neither the
      // text nor its labels, and the person sees that B could not answer.
      // Without an identity of B's nothing is posted: only what A's model may
      // read can reach the person, in A's own answer. Anything else (a kernel
      // line in B's name, wording A's shield would intern whole) would have to
      // go out under A as B's words, so it counts as B not answering.
      const carried = identity === undefined;
      const carries =
        said.modelView?.kind === 'readable' && said.modelView.text.length <= MAX_READABLE_CONTRIBUTION_CHARS;
      if (carried && said.status === 'delivered') {
        said = carries
          ? // Handed to A, not delivered to the person: whether it reaches them is A's answer.
            { ...said, ledger: { ...said.ledger, outcome: 'carried' } }
          : failure('withheld', 'unreadable', said.ledger.toTurnId);
      }
      const post = identity?.kind === 'channel' ? await delivery.post(identity, toSpeaker, said.ownText ?? said.text) : undefined;
      if (post === 'failed') said = failure('failed', 'undelivered', said.ledger.toTurnId);
      if (post === 'partial') {
        said = { ...failure('failed', 'undelivered_part', said.ledger.toTurnId), text: partialText(toSpeaker, locale) };
      }
      await finishCall(callId, said.ledger);
      return {
        kind: 'answered',
        contribution: { id, speaker: toSpeaker, text: said.text, status: said.status },
        labels: said.labels,
        ...(said.modelView ? { modelView: said.modelView } : {}),
        via: carried && said.status === 'delivered' ? 'lead' : post === 'delivered' ? 'own_message' : 'answer',
      };
    },
  };
}
