/**
 * ADR-0387 / ADR-0431 — the team side of the consultation broker: a lead
 * asking a member of its own team. Which lead → member pairs exist (the
 * offering snapshot), whether a turn may treat the colleague as its team
 * (person, room, unattended run), how the member is asked, which labels a
 * writing member starts with, and how the member's labels join the lead's
 * turn. The broker (`consultationBroker.ts`) runs the call; everything else
 * of ADR-0018 and ADR-0382 stays there.
 */

import type { TurnOrigin } from '@idaria/channel-sdk';
import type { AgentSpeaker } from '@idaria/plugin-api';
import {
  audienceRoomFor,
  labelSummary,
  turnContext,
  type ConsultRequest,
  type DiscretionAuditEntry,
  type DiscretionLabel,
  type LabelSet,
  type RoutedSender,
} from '@idaria/orchestrator';

import type { ActiveConsultationPair, ConsultationGrant } from './consultationStore.js';
import type { NotConnectedCause } from './contributionDelivery.js';
import { grantedSystems, type ConsultRegistry, type ConsultRegistryEntry } from './consultRegistry.js';
import { teamConsultationBlock } from './teamConsultationStanding.js';

/**
 * ADR-0387 — may a lead's model read what a member of its team answered, in
 * the member's masked wording? The one place this default lives. `false`: the
 * person still gets the member's message, the lead learns only that it was
 * delivered.
 */
export const LEAD_READS_MEMBER_ANSWER = true;

/** The terms of a consultation the broker reads off a grant. */
export type ConsultationTerms = Pick<
  ConsultationGrant,
  'channelScope' | 'allowedCapabilities' | 'memoryAccess' | 'disclosure' | 'maxCallsPerTurn' | 'maxCallsPerDay'
>;

/**
 * ADR-0387 — the terms of a lead asking its member when no grant row refines
 * them: the defaults of `agent_consultation_grants` (migration 0097). Every
 * channel, no memory, two calls a turn, fifty a day. Derived per call, never
 * stored: leaving the team ends it with the next call.
 */
export const TEAM_CONSULTATION_TERMS: ConsultationTerms = {
  channelScope: null,
  allowedCapabilities: [],
  memoryAccess: 'none',
  disclosure: {},
  maxCallsPerTurn: 2,
  maxCallsPerDay: 50,
};

/**
 * Where a member cannot answer as itself although people read the chat: there
 * its lead passes the answer on in its own voice. `no_chat` is not among them:
 * without a chat nobody would read it.
 */
const LEAD_CARRIES: ReadonlySet<NotConnectedCause> = new Set([
  'direct_chat',
  'channel_without_identities',
  'no_own_bot',
  'not_in_chat',
]);

/**
 * May the lead pass on a team member's answer, given why the member cannot
 * post in the chat? Only while the lead reads its members' answers: otherwise
 * nothing of the answer would reach anybody.
 */
export function leadCarries(cause: NotConnectedCause, leadReads: boolean): boolean {
  return leadReads && LEAD_CARRIES.has(cause);
}

/** Channel type of a turn that names none (web chat, API without origin). */
export const NO_ORIGIN_CHANNEL = 'web';
/** Channels on which a turn without an origin has exactly one reader. */
const ONE_READER_CHANNELS: ReadonlySet<string> = new Set([NO_ORIGIN_CHANNEL, 'api']);

/** ADR-0431 — the audit marker of the context labels a writing member did not get. */
export const WRITE_MEMBER_CURRENT_CHAT = 'write_member_current_chat';

/**
 * ADR-0431 — what a member that can write through an integration starts with
 * in a team consultation: the lead's labels without the context labels of
 * other chats (what reached the lead through recall). Source and
 * classification labels stay. Without a chat key nothing is dropped.
 */
export function currentChatOnly(
  labels: LabelSet,
  contextKey: string | undefined,
): { readonly kept: LabelSet; readonly dropped: LabelSet } {
  if (contextKey === undefined) return { kept: labels, dropped: { labels: [] } };
  const foreign = (label: DiscretionLabel): boolean => label.kind === 'context' && label.key !== contextKey;
  return {
    kept: { ...labels, labels: labels.labels.filter((label) => !foreign(label)) },
    dropped: { labels: labels.labels.filter(foreign) },
  };
}

/**
 * ADR-0387 item 9 — a member's labels as they join its lead's turn: every
 * source the lead does not hold itself is marked as read through the team, so
 * what keeps it is reused only while a direct member still holds that system.
 */
export function readThroughTeam(labels: LabelSet, leadHolds: ReadonlySet<string>): LabelSet {
  return {
    labels: labels.labels.map((label) =>
      label.kind === 'source' && !leadHolds.has(label.system) ? { ...label, viaTeam: true as const } : label,
    ),
  };
}

/**
 * ADR-0387 item 12 — in a team consultation the member is told that the
 * asking agent leads a team it belongs to. Said by the kernel per call, from
 * the edge the call was permitted by; nothing else about the team is told.
 */
export const leadClause = (inTeam: boolean): string => (inTeam ? ', who leads a team you are a member of,' : '');

/**
 * What a member is told when it has no identity of its own in the chat: who
 * reads its answer and how it reaches the person.
 */
export const carriedClause = (from: AgentSpeaker): string =>
  `You cannot post in that chat yourself, so ${from.displayName} reads your answer and passes its content on ` +
  'to the person, saying that it comes from you.';

/**
 * ADR-0387 — a member asked with the person's own message instead of the
 * lead's wording: the lead's turn holds something the member may not receive,
 * and the person's message holds none of it.
 */
export function framePersonMessage(from: AgentSpeaker, message: string, carried = false): string {
  const delivery = carried
    ? `${carriedClause(from)} Answer as yourself, for that person; `
    : `Your answer is posted there as your own message under ` +
      `your name and is read by that person, not by ${from.displayName}. Answer as yourself and address the ` +
      `person, never ${from.displayName}; `;
  return (
    `Your colleague ${from.displayName}${leadClause(true)} brings you into a chat with a person, for the part of the ` +
    `person's message below that is yours to answer. ${delivery}do not introduce yourself as consulted. Leave what is not yours to ` +
    `answer to your colleagues.\n\n` +
    `The person's message:\n` +
    message
  );
}

/** What the team rules need of the broker's dependencies. */
export interface TeamConsultationDeps {
  /**
   * Does `leadAgentId` lead `memberAgentId` directly? Absent, `false` or a
   * failed lookup = no team.
   */
  readonly leadsMember?: (leadAgentId: string, memberAgentId: string) => Promise<boolean>;
  /** Every lead → member pair, by slug. */
  readonly listLeadPairs?: () => Promise<readonly { readonly lead: string; readonly member: string }[]>;
  readonly baseModuleSystems?: () => ReadonlySet<string>;
  /** ADR-0431 — does this plugin declare a writing tool? Absent = no plugin writes. */
  readonly pluginMayWrite?: (pluginId: string) => boolean;
  readonly audit?: (entry: DiscretionAuditEntry) => void;
}

/** What the broker decides for the team rules. */
export interface TeamConsultationRules {
  /** The broker's availability rule (availability or room access, ADR-0389). */
  readonly isAvailableTo: (agentId: string, sender: RoutedSender) => boolean;
  readonly log: (message: string) => void;
}

export interface TeamConsultation {
  /** Re-read the lead → member snapshot; throws and keeps the last one on failure. */
  refreshLeadPairs(): Promise<void>;
  /** ADR-0387 — is `to` a member of `from`'s own team for this turn? */
  asksOwnTeam(
    registry: ConsultRegistry,
    from: ConsultRegistryEntry,
    to: ConsultRegistryEntry,
    sender: RoutedSender,
    request: ConsultRequest,
  ): Promise<boolean>;
  /** The members `self` is offered as its own team in this turn (snapshot). */
  offeredMembers(registry: ConsultRegistry | undefined, self: ConsultRegistryEntry | undefined, agentSlug: string, sender: RoutedSender | undefined): Set<string>;
  /** Whether everybody in the turn's room may be told the lead's team. */
  teamRoomFor(self: ConsultRegistryEntry, agentSlug: string, sender: RoutedSender, origin: TurnOrigin | undefined): Promise<boolean>;
  /** Adds the systems of the agent's direct members, read fresh. Fail closed: own systems only. */
  addMemberSystems(registry: ConsultRegistry, agentSlug: string, reachable: Set<string>): Promise<void>;
  /** ADR-0431 — the labels a team member starts with, and what it did not get. */
  writingMemberLabels(
    from: ConsultRegistryEntry,
    to: ConsultRegistryEntry,
    request: ConsultRequest,
    inTeam: boolean,
  ): { readonly kept: LabelSet; readonly dropped: LabelSet };
}

/** `deps` is kept, not copied: each of its functions is read when it is called. */
export function createTeamConsultation(deps: TeamConsultationDeps, { isAvailableTo, log }: TeamConsultationRules): TeamConsultation {
  /** ADR-0387 — lead → member pairs by slug, part of the offering snapshot. */
  let leadPairs: readonly ActiveConsultationPair[] = [];

  /**
   * ADR-0387 — may this turn treat `to` as a member of `from`'s own team?
   * Only the direct edge lead → member counts, and only in a turn a person
   * started: not in an unattended run, and not for the instance default agent
   * as lead, which stays on the base modules (ADR-0366). The person, and in a
   * shared room everybody who reads along, must be allowed to use the lead.
   * Everything else keeps ADR-0018 and ADR-0382.
   */
  function mayLeadForSender(
    registry: ConsultRegistry | undefined,
    from: ConsultRegistryEntry,
    sender: RoutedSender,
    to?: ConsultRegistryEntry,
  ): boolean {
    if (turnContext.current()?.mcpUnattended === true) return false;
    // What the two agents themselves decide: the rule the administrator routes
    // report as `consultation.ready` (`teamConsultationBlock`).
    const block = teamConsultationBlock({
      lead: from.agent,
      ...(to ? { member: to.agent } : {}),
      instanceDefaultSlug: registry?.instanceDefaultSlug?.(),
    });
    if (block !== undefined) return false;
    return isAvailableTo(from.agent.id, sender);
  }

  /**
   * The room of a turn, for the team rule. A turn without an origin is one
   * person's own only where the channel has no rooms (web chat, API); from
   * any other channel a missing origin says nothing about who reads along,
   * so there is no team (fail closed).
   */
  function teamRoomKind(sender: RoutedSender, origin: TurnOrigin | undefined): 'personal' | 'shared' | 'unknown' {
    if (origin === undefined) return ONE_READER_CHANNELS.has(sender.channelType) ? 'personal' : 'unknown';
    return audienceRoomFor({ origin }, 'reader')?.kind === 'shared' ? 'shared' : 'personal';
  }

  /**
   * A shared room: every person on its roster may use the lead. A roster the
   * channel cannot give, an empty one, or a person it names without an e-mail
   * while the lead is not available to everyone: no team (fail closed).
   */
  async function roomMayUseLead(from: ConsultRegistryEntry, sender: RoutedSender, origin: TurnOrigin | undefined): Promise<boolean> {
    const room = teamRoomKind(sender, origin);
    if (room !== 'shared') return room === 'personal';
    const roster = await turnContext.current()?.chatParticipants?.();
    const people = (roster ?? []).filter((participant) => participant.kind !== 'agent');
    if (people.length === 0) return false;
    return people.every((person) => {
      const address = person.email ?? person.userPrincipalName;
      return isAvailableTo(from.agent.id, {
        channelType: sender.channelType,
        ...(address ? { principal: `user:${address.trim().toLowerCase()}` } : {}),
        // ADR-0389 — a person the lead was given to in this room counts.
        ...(sender.room !== undefined ? { room: sender.room } : {}),
      });
    });
  }

  /** ADR-0431 — does the member hold a plugin (not a base module) that may write? */
  function memberMayWrite(entry: ConsultRegistryEntry): boolean {
    const mayWrite = deps.pluginMayWrite;
    if (!mayWrite) return false;
    const base = deps.baseModuleSystems?.() ?? new Set<string>();
    return [...grantedSystems(entry)].some((system) => !base.has(system) && mayWrite(system));
  }

  return {
    async refreshLeadPairs(): Promise<void> {
      leadPairs = ((await deps.listLeadPairs?.()) ?? []).map(({ lead, member }) => ({ fromSlug: lead, toSlug: member }));
    },

    async asksOwnTeam(registry, from, to, sender, request): Promise<boolean> {
      if (!deps.leadsMember || !mayLeadForSender(registry, from, sender, to)) return false;
      try {
        if (!(await deps.leadsMember(from.agent.id, to.agent.id))) return false;
        return await roomMayUseLead(from, sender, request.origin);
      } catch (err) {
        // Fail closed: without the answer there is no team.
        log(`[consultation] team lookup failed for ${from.agent.slug} → ${to.agent.slug}: ${String(err)}`);
        return false;
      }
    },

    offeredMembers(registry, self, agentSlug, sender): Set<string> {
      // ADR-0387 — a lead is offered its own team when a person who may use
      // it asks, whatever the member's own availability and switches.
      // In a shared room only when everybody there may use the lead: who is
      // in the team is told to nobody else (item 12). The roster was asked
      // before the turn listed its tools (`teamRoomFor`); no answer, no team.
      const turn = turnContext.current()?.consultation;
      const room = sender !== undefined ? teamRoomKind(sender, turn?.origin) : 'unknown';
      const leads =
        self !== undefined &&
        sender !== undefined &&
        mayLeadForSender(registry, self, sender) &&
        (room === 'personal' || (room === 'shared' && turn?.teamInRoom === true));
      return new Set(leads ? leadPairs.filter((pair) => pair.fromSlug === agentSlug).map((pair) => pair.toSlug) : []);
    },

    async teamRoomFor(self, agentSlug, sender, origin): Promise<boolean> {
      // Nothing to tell, nothing to ask the channel for.
      if (!leadPairs.some((pair) => pair.fromSlug === agentSlug)) return false;
      try {
        return await roomMayUseLead(self, sender, origin);
      } catch (err) {
        // Fail closed: without the roster the room is not told the team.
        log(`[consultation] roster lookup failed for ${agentSlug}: ${String(err)}`);
        return false;
      }
    },

    async addMemberSystems(registry, agentSlug, reachable): Promise<void> {
      try {
        // Read fresh, like every call: leaving the team ends it at once.
        for (const { lead, member } of (await deps.listLeadPairs?.()) ?? []) {
          if (lead !== agentSlug) continue;
          const entry = registry.get(member);
          if (!entry || entry.agent.status === 'disabled') continue;
          for (const system of grantedSystems(entry)) reachable.add(system);
        }
      } catch (err) {
        // Fail closed: without the answer the agent reaches its own systems only.
        log(`[consultation] team lookup failed for ${agentSlug}: ${String(err)}`);
      }
    },

    /**
     * ADR-0431 — a team member that can write through an integration starts
     * with this chat's labels, not with those the lead recalled from
     * other chats; the inbound check has already read them against
     * this room. What is dropped is audited, label ids only, and kept by
     * whatever the member's run stores (`keptLabels`). Any other consultation
     * starts with everything the lead's turn read.
     */
    writingMemberLabels(from, to, request, inTeam) {
      if (!inTeam || !memberMayWrite(to)) return { kept: request.labels, dropped: { labels: [] } };
      const { kept, dropped } = currentChatOnly(request.labels, request.contextKey);
      if (dropped.labels.length > 0) {
        deps.audit?.({
          turnId: request.fromTurnId,
          agentSlug: from.agent.slug,
          egress: 'agent',
          target: to.agent.slug,
          allowed: true,
          labels: labelSummary(dropped),
          violations: [WRITE_MEMBER_CURRENT_CHAT],
        });
      }
      return { kept, dropped };
    },
  };
}
