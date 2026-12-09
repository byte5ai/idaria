// ADR-0420 — `operatorDirectSend@1`: an operator process lets an agent write
// a first private message to a person of the directory, as that agent's own
// channel identity, inside the policy the operator granted the plugin.
//
// One instance per calling plugin (the facade is per caller, ADR-0408): the
// plugin id comes from the kernel, never from the request. Every check is a
// typed outcome and nothing here throws for one. The order is the ADR's,
// with the security review's two changes: in `list` mode the list is checked
// before the directory (a plugin cannot probe who is active), and a real send
// reserves its log row under a lock before the channel is called (no double
// send, no limit overrun, no automatic resend after a crash).
//
// What this path never does: subscribe the agent to the conversation, open
// an execution scope or make the person a member of a process. A follow-up
// message goes through `send` and the policy again (security review #13).

import { createHash } from 'node:crypto';

import type { ChannelUserRef, TargetedDeliveryOutcome } from '@idaria/channel-sdk';
import {
  OPERATOR_DIRECT_SEND_MAX_IDEMPOTENCY_KEY_LENGTH,
  OPERATOR_DIRECT_SEND_MAX_TEXT_LENGTH,
  OPERATOR_DIRECT_SEND_PURPOSE_PATTERN,
  type OperatorDirectSendCorrelation,
  type OperatorDirectSendOutcome,
  type OperatorDirectSendPolicy,
  type OperatorDirectSendRequest,
} from '@idaria/plugin-api';

import { boundUnreachableOutcome, thrownChannelErrorText } from '../channelErrorText.js';
import { markOwnIdentityMessage, type OwnIdentityDisclosure } from '../ownIdentitySend.js';
import type { TargetedSendRegistry } from '../targetedSendRegistry.js';
import { isInsideWindow, nextWindowStart, startOfLocalDay, startOfNextLocalDay } from './deliveryWindow.js';
import type { DirectMessageGrantStore } from './grantStore.js';
import {
  isAgentSlug,
  isChannelTypeId,
  isPersonId,
  type DirectMessagePolicy,
  type DirectMessagesDeclaration,
} from './policy.js';
import type { HeldSend, NewSendRow, SendCounts, SendLogStore } from './sendLog.js';

/** A `sending` reservation older than this never reported back: its outcome
 *  is unknown and it is not sent again. Longer than any channel call. */
export const SENDING_STALE_MS = 10 * 60_000;
const MINUTE_MS = 60_000;
const PURPOSE_SHAPE = new RegExp(OPERATOR_DIRECT_SEND_PURPOSE_PATTERN);
/** Control characters except tab and line feed. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b-\u001f\u007f]/g;
/**
 * Invisible and reordering characters: soft hyphen (U+00AD), Arabic letter
 * mark (U+061C), Mongolian vowel separator (U+180E), zero-width and
 * directional marks (U+200B–200F), line/paragraph separators and
 * bidirectional embeddings (U+2028–202E), word joiner and invisible operators
 * (U+2060–2064), bidirectional isolates (U+2066–2069), tag characters
 * (U+E0000–E007F).
 */
const INVISIBLE_FORMATTING =
  /[\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\u{e0000}-\u{e007f}]/gu;
/** What Markdown could read as formatting (HTML is handled by entities). */
const MARKDOWN_CHARACTERS = /[\\`*_~[\]()#|!]/g;
/** HTML that Teams may read before Markdown (`<at>` mentions, tags). */
const HTML_ENTITIES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
/** A bare web address, left as typed so it stays a working link. No `<`,
 *  `>`, `[` or `]`: those end it and are encoded like any other text. */
const BARE_URL = /https?:\/\/[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+/g;

type RefusalCode = Extract<OperatorDirectSendOutcome, { outcome: 'refused' }>['code'];
type UnreachableCode = Extract<OperatorDirectSendOutcome, { outcome: 'unreachable' }>['code'];
type DeferralCode = Extract<OperatorDirectSendOutcome, { outcome: 'deferred' }>['code'];

/**
 * The service as the kernel builds it: {@link OperatorDirectSendService} with
 * the outcome union widened by the review codes above. Published to plugins
 * as the contract type.
 */
export interface KernelOperatorDirectSendService {
  send(request: OperatorDirectSendRequest): Promise<OperatorDirectSendOutcome>;
  policy(): Promise<OperatorDirectSendPolicy | undefined>;
}

/** A directory person as far as this service reads one. */
export interface DirectSendPerson {
  readonly id: string;
  readonly externalId: string;
  readonly status: 'active' | 'deprovisioned';
  readonly accountEnabled: boolean;
}

export interface OperatorDirectSendDeps {
  readonly grants: DirectMessageGrantStore | undefined;
  readonly sendLog: SendLogStore | undefined;
  /** `permissions.direct_messages` of the INSTALLED manifest. */
  readonly declarationOf: (pluginId: string) => DirectMessagesDeclaration | null | undefined;
  /** `undefined` = no directory on this instance. */
  readonly findPerson: ((personId: string) => Promise<DirectSendPerson | null>) | undefined;
  readonly providers: TargetedSendRegistry;
  /** The agent's OWN identity on a channel; never the default bot. */
  readonly identityFor: (agentSlug: string, channelType: string) => { channelKey: string } | undefined;
  readonly disclosure?: OwnIdentityDisclosure;
  readonly lookupConversationRefs?: (principalIds: string[], channelType: string) => Promise<Map<string, unknown>>;
  /** Whether the call runs inside a model turn (ADR-0393/0409: the kernel's
   *  turn register, never the plugin's scope). */
  readonly inModelTurn: () => boolean;
  /** Run and step of the Conductor action the call runs for, set by the kernel. */
  readonly conductorAction: () => { readonly runId: string; readonly stepId: string } | undefined;
  readonly now?: () => Date;
  readonly log: (line: string) => void;
}

const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

/** The hash a conflict is decided on: agent, channel, person and text. */
export function requestHashOf(request: {
  readonly agentSlug: string;
  readonly channelType: string;
  readonly personId: string;
  readonly text: string;
}): string {
  return sha256(JSON.stringify([request.agentSlug, request.channelType, request.personId.toLowerCase(), request.text]));
}

const refused = (code: RefusalCode, message: string): OperatorDirectSendOutcome => ({ outcome: 'refused', code, message });
const unreachable = (code: UnreachableCode, message: string): OperatorDirectSendOutcome => ({
  outcome: 'unreachable',
  code,
  message,
});
const deferred = (code: DeferralCode, notBefore: Date, message: string): OperatorDirectSendOutcome => ({
  outcome: 'deferred',
  code,
  notBefore: notBefore.toISOString(),
  message,
});

interface ValidRequest {
  readonly agentSlug: string;
  readonly channelType: string;
  readonly personId: string;
  readonly text: string;
  readonly idempotencyKey: string;
  readonly dryRun: boolean;
  readonly correlation: OperatorDirectSendCorrelation | undefined;
}

/** Plain text as the kernel sends it: no control characters, no
 *  bidirectional overrides or zero-width characters (which could hide or
 *  reorder what the person reads), no mentions, no attachments, no card;
 *  line breaks stay. */
function plainText(text: string): string {
  return text.replace(CONTROL_CHARACTERS, '').replace(INVISIBLE_FORMATTING, '');
}

/**
 * The text as the channel gets it: `&`, `<` and `>` as HTML entities (no
 * `<at>` mention, no tag) and every Markdown character escaped, so the
 * channel shows the text as written — no masked link, no emphasis, no
 * mention — even where it renders Markdown or HTML by default. A bare web
 * address stays as typed, so it remains a working link.
 */
export function escapeMarkup(text: string): string {
  const escapeSegment = (segment: string): string =>
    segment
      .replace(/[&<>]/g, (character) => HTML_ENTITIES[character] ?? character)
      .replace(MARKDOWN_CHARACTERS, (character) => `\\${character}`);
  let out = '';
  let last = 0;
  for (const match of text.matchAll(BARE_URL)) {
    out += escapeSegment(text.slice(last, match.index)) + match[0];
    last = match.index + match[0].length;
  }
  return out + escapeSegment(text.slice(last));
}

function validate(
  raw: unknown,
  kernelCorrelation: { readonly runId: string; readonly stepId: string } | undefined,
): ValidRequest | { readonly error: string } {
  if (typeof raw !== 'object' || raw === null) return { error: 'the request must be an object' };
  const r = raw as Partial<Record<keyof OperatorDirectSendRequest, unknown>>;
  if (!isAgentSlug(r.agentSlug)) return { error: 'agentSlug must be an agent slug' };
  if (!isChannelTypeId(r.channelType)) return { error: 'channelType must be a channel type' };
  if (!isPersonId(r.personId)) return { error: 'personId must be a directory person id' };
  const message = r.message as { text?: unknown } | null | undefined;
  const text = typeof message?.text === 'string' ? plainText(message.text) : undefined;
  if (text === undefined || text.trim().length === 0 || text.length > OPERATOR_DIRECT_SEND_MAX_TEXT_LENGTH) {
    return { error: `message.text must be 1..${String(OPERATOR_DIRECT_SEND_MAX_TEXT_LENGTH)} characters of text` };
  }
  const key = r.idempotencyKey;
  if (typeof key !== 'string' || key.length === 0 || key.length > OPERATOR_DIRECT_SEND_MAX_IDEMPOTENCY_KEY_LENGTH) {
    return {
      error: `idempotencyKey is required, 1..${String(OPERATOR_DIRECT_SEND_MAX_IDEMPOTENCY_KEY_LENGTH)} characters`,
    };
  }
  if (r.dryRun !== undefined && typeof r.dryRun !== 'boolean') return { error: 'dryRun must be a boolean' };
  const purpose = r.purpose;
  if (purpose !== undefined && (typeof purpose !== 'string' || !PURPOSE_SHAPE.test(purpose))) {
    return { error: 'purpose must be 1..64 characters of a-z, 0-9, _ and -' };
  }
  // Run and step come from the kernel only (security review #12): what the
  // plugin states there is not read.
  const correlation: OperatorDirectSendCorrelation | undefined =
    kernelCorrelation || purpose
      ? {
          ...(kernelCorrelation ? { runId: kernelCorrelation.runId, stepId: kernelCorrelation.stepId } : {}),
          ...(purpose ? { purpose } : {}),
        }
      : undefined;
  return {
    agentSlug: r.agentSlug,
    channelType: r.channelType,
    personId: r.personId.toLowerCase(),
    text,
    idempotencyKey: key,
    dryRun: r.dryRun === true,
    correlation,
  };
}

/** The channel's reference for a person. v1 delivers on Teams only, where the
 *  directory's object id is the channel user id. */
function channelUserRefOf(person: DirectSendPerson, channelType: string): ChannelUserRef | undefined {
  if (channelType === 'teams') return { kind: 'teams-aad', id: person.externalId };
  return undefined;
}

/** The answer to a repeat of a key that is held. */
function answerHeld(held: HeldSend, requestHash: string, now: Date): OperatorDirectSendOutcome | 'stale' {
  if (held.requestHash !== requestHash) {
    return refused(
      'idempotency_conflict',
      'this idempotency key was used before with another recipient, agent or text — nothing was sent',
    );
  }
  if (held.outcome === 'delivered') {
    return {
      outcome: 'delivered',
      ...(held.messageId ? { messageId: held.messageId } : {}),
      ...(held.conversationId ? { conversationId: held.conversationId } : {}),
      deliveredAt: held.decidedAt.toISOString(),
      replayed: true,
    };
  }
  if (held.outcome === 'sending') {
    if (now.getTime() - held.decidedAt.getTime() >= SENDING_STALE_MS) return 'stale';
    return refused('in_flight', 'a send with this idempotency key is still in progress — nothing was sent twice');
  }
  return unreachable(
    'outcome_unknown',
    'an earlier send with this idempotency key never reported its outcome; it is not sent again',
  );
}

const OUTCOME_UNKNOWN_TEXT =
  'the channel did not report whether the message arrived; it is not sent again with this key';

/** Deferral by window and limits, or `undefined` when the send may go now. */
function limitDecision(policy: DirectMessagePolicy, counts: SendCounts, now: Date): OperatorDirectSendOutcome | undefined {
  const window = policy.window;
  if (!isInsideWindow(now, window)) {
    const opens = nextWindowStart(now, window);
    if (!opens) return refused('not_granted', 'the grant’s delivery window never opens');
    return deferred('outside_window', opens, 'outside the delivery window of the grant');
  }
  const nextDay = (): Date => nextWindowStart(startOfNextLocalDay(now, window.timezone), window) ?? startOfNextLocalDay(now, window.timezone);
  if (counts.recipientToday >= policy.dailyLimitPerRecipient) {
    return deferred('daily_limit', nextDay(), 'the person already got as many messages today as the grant allows');
  }
  if (policy.dailyLimitTotal !== undefined && counts.totalToday >= policy.dailyLimitTotal) {
    return deferred('daily_limit_total', nextDay(), 'the grant’s total of messages for today is reached');
  }
  if (counts.lastMinute >= policy.ratePerMinute) {
    const later = new Date(now.getTime() + MINUTE_MS);
    return deferred('rate_limit', nextWindowStart(later, window) ?? later, 'the grant’s messages per minute are reached');
  }
  return undefined;
}

/** What the plugin may use from its grant: the policy narrowed to the
 *  channel types its installed manifest still declares. */
export function effectivePolicy(
  policy: DirectMessagePolicy | undefined,
  declaration: DirectMessagesDeclaration | null | undefined,
): DirectMessagePolicy | undefined {
  if (!policy || !declaration) return undefined;
  return { ...policy, channelTypes: policy.channelTypes.filter((type) => declaration.channels.includes(type)) };
}

export function createOperatorDirectSendService(
  deps: OperatorDirectSendDeps,
  pluginId: string,
): KernelOperatorDirectSendService {
  const now = (): Date => deps.now?.() ?? new Date();

  async function readPolicy(): Promise<{ policy: DirectMessagePolicy | undefined } | 'unavailable'> {
    const declaration = deps.declarationOf(pluginId);
    if (!declaration) return { policy: undefined };
    if (!deps.grants) return 'unavailable';
    try {
      const grant = await deps.grants.get(pluginId);
      if (grant && grant.policy === undefined) {
        // A grant exists but its stored policy is not valid: the operator meant
        // something, the kernel cannot tell what. Not `not_granted`.
        deps.log(`[operator-direct-send] the stored policy of '${pluginId}' is not readable — answering unavailable`);
        return 'unavailable';
      }
      return { policy: effectivePolicy(grant?.policy, declaration) };
    } catch (err) {
      deps.log(
        `[operator-direct-send] grant read for '${pluginId}' failed — answering unavailable: ${err instanceof Error ? err.message : String(err)}`,
      );
      return 'unavailable';
    }
  }

  async function record(request: ValidRequest, outcome: OperatorDirectSendOutcome): Promise<void> {
    // A first delivery is the reservation row itself; a replay is logged.
    if (!deps.sendLog || (outcome.outcome === 'delivered' && !outcome.replayed)) return;
    const row: NewSendRow = {
      pluginId,
      agentSlug: request.agentSlug,
      channelType: request.channelType,
      personId: request.personId,
      outcome: outcome.outcome,
      ...('code' in outcome ? { code: outcome.code } : {}),
      ...(request.correlation ? { correlation: request.correlation } : {}),
      idempotencyKeyHash: sha256(request.idempotencyKey),
      requestHash: requestHashOf(request),
      dryRun: request.dryRun,
      keyHeld: false,
    };
    try {
      await deps.sendLog.record(row);
    } catch (err) {
      deps.log(
        `[operator-direct-send] could not log a ${outcome.outcome} request of '${pluginId}': ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** Checks 2–4: turn, grant, agent, identity, recipient, person. */
  async function decideReach(
    request: ValidRequest,
  ): Promise<{ readonly outcome: OperatorDirectSendOutcome } | { readonly policy: DirectMessagePolicy; readonly userRef: ChannelUserRef; readonly person: DirectSendPerson; readonly channelKey: string }> {
    if (deps.inModelTurn()) {
      return {
        outcome: refused(
          'in_model_turn',
          'operatorDirectSend cannot be called from inside a model turn; an agent answers in the conversation it is in',
        ),
      };
    }
    const read = await readPolicy();
    if (read === 'unavailable') return { outcome: refused('unavailable', 'the grant could not be read or is not valid; nothing was sent') };
    const policy = read.policy;
    if (!policy || !policy.channelTypes.includes(request.channelType)) {
      return { outcome: refused('not_granted', `the plugin holds no direct-message grant for '${request.channelType}'`) };
    }
    if (!policy.agentSlugs.includes(request.agentSlug)) {
      return { outcome: refused('agent_not_allowed', `the grant does not name agent '${request.agentSlug}'`) };
    }
    const identity = deps.identityFor(request.agentSlug, request.channelType);
    if (!identity) {
      return {
        outcome: refused(
          'no_identity',
          `agent '${request.agentSlug}' has no ${request.channelType} identity of its own — it does not write through another agent's bot`,
        ),
      };
    }
    const provider = deps.providers.get(request.channelType);
    if (!provider) {
      return { outcome: refused('unavailable', `no channel plugin sends on '${request.channelType}'`) };
    }
    if (provider.supports?.asChannelKey !== true) {
      return {
        outcome: refused(
          'no_identity',
          `the '${request.channelType}' channel plugin does not declare that it sends as a named identity`,
        ),
      };
    }
    // `list` mode: the list first, so a dry run cannot tell who is active.
    if (policy.recipients.mode === 'list' && !policy.recipients.personIds.includes(request.personId)) {
      return { outcome: refused('recipient_not_allowed', 'the grant’s recipient list does not name this person') };
    }
    if (!deps.findPerson) return { outcome: refused('unavailable', 'this instance has no directory') };
    let person: DirectSendPerson | null;
    try {
      person = await deps.findPerson(request.personId);
    } catch (err) {
      deps.log(
        `[operator-direct-send] directory read failed for '${pluginId}': ${err instanceof Error ? err.message : String(err)}`,
      );
      return { outcome: refused('unavailable', 'the directory could not be read; nothing was sent') };
    }
    if (!person) return { outcome: unreachable('person_not_found', 'the directory holds no person with this id') };
    if (person.status !== 'active' || !person.accountEnabled) {
      return { outcome: unreachable('person_inactive', 'the person is deprovisioned or their account is disabled') };
    }
    const userRef = channelUserRefOf(person, request.channelType);
    if (!userRef) {
      return {
        outcome: unreachable('user_not_found', `the directory holds no ${request.channelType} identity for this person`),
      };
    }
    return { policy, userRef, person, channelKey: identity.channelKey };
  }

  async function dryRun(request: ValidRequest, policy: DirectMessagePolicy): Promise<OperatorDirectSendOutcome> {
    const store = deps.sendLog;
    if (!store) return refused('unavailable', 'the send log is not available; nothing was decided');
    const at = now();
    const held = await store.findHeld(pluginId, sha256(request.idempotencyKey));
    if (held) {
      const answer = answerHeld(held, requestHashOf(request), at);
      return answer === 'stale' ? unreachable('outcome_unknown', OUTCOME_UNKNOWN_TEXT) : answer;
    }
    const counts = await store.counts({
      pluginId,
      agentSlug: request.agentSlug,
      personId: request.personId,
      dayStart: startOfLocalDay(at, policy.window.timezone),
      minuteStart: new Date(at.getTime() - MINUTE_MS),
    });
    return limitDecision(policy, counts, at) ?? { outcome: 'would_deliver' };
  }

  type Reservation = { readonly outcome: OperatorDirectSendOutcome; readonly recorded: boolean } | { readonly reservedId: string };

  async function reserve(request: ValidRequest, policy: DirectMessagePolicy): Promise<Reservation> {
    const store = deps.sendLog;
    if (!store) return { outcome: refused('unavailable', 'the send log is not available; nothing was sent'), recorded: false };
    const keyHash = sha256(request.idempotencyKey);
    const requestHash = requestHashOf(request);
    return store.withPluginLock(pluginId, async (tx): Promise<Reservation> => {
      const at = now();
      const held = await tx.findHeld(pluginId, keyHash);
      if (held) {
        const answer = answerHeld(held, requestHash, at);
        // A replay, `in_flight` or `idempotency_conflict` gets a row of its
        // own (no key held), so the operator sees every request.
        if (answer !== 'stale') return { outcome: answer, recorded: false };
        await tx.markOutcomeUnknown(held.id, 'outcome_unknown');
        deps.log(
          `[operator-direct-send] '${pluginId}': a reservation from ${held.decidedAt.toISOString()} never reported back — marked outcome_unknown, not resent`,
        );
        return { outcome: unreachable('outcome_unknown', OUTCOME_UNKNOWN_TEXT), recorded: true };
      }
      const counts = await tx.counts({
        pluginId,
        agentSlug: request.agentSlug,
        personId: request.personId,
        dayStart: startOfLocalDay(at, policy.window.timezone),
        minuteStart: new Date(at.getTime() - MINUTE_MS),
      });
      const decision = limitDecision(policy, counts, at);
      if (decision) return { outcome: decision, recorded: false };
      const reservedId = await tx.insert({
        pluginId,
        agentSlug: request.agentSlug,
        channelType: request.channelType,
        personId: request.personId,
        outcome: 'sending',
        ...(request.correlation ? { correlation: request.correlation } : {}),
        idempotencyKeyHash: keyHash,
        requestHash,
        dryRun: false,
        keyHeld: true,
      });
      return { reservedId };
    });
  }

  async function deliver(
    request: ValidRequest,
    reach: { readonly userRef: ChannelUserRef; readonly person: DirectSendPerson; readonly channelKey: string },
    reservedId: string,
  ): Promise<OperatorDirectSendOutcome> {
    const provider = deps.providers.get(request.channelType);
    const principalId = reach.person.externalId;
    let outcome: OperatorDirectSendOutcome;
    if (!provider) {
      outcome = unreachable('channel_error', `no channel plugin sends on '${request.channelType}' any more`);
    } else {
      const refs = deps.lookupConversationRefs
        ? await deps.lookupConversationRefs([principalId], request.channelType).catch(() => new Map<string, unknown>())
        : new Map<string, unknown>();
      const conversationRef = refs.get(principalId);
      const marked = markOwnIdentityMessage(
        deps.disclosure,
        { agentSlug: request.agentSlug, channelType: request.channelType, target: `user:${principalId}` },
        { text: escapeMarkup(request.text) },
        provider.supports,
      );
      try {
        const answered: TargetedDeliveryOutcome = boundUnreachableOutcome(
          await provider.sendToUser(
            { principalId, userRef: reach.userRef, ...(conversationRef !== undefined ? { conversationRef } : {}) },
            marked.message,
            { asChannelKey: reach.channelKey },
          ),
          { channelType: request.channelType, operation: 'operator direct send' },
          deps.log,
        );
        if (answered.outcome === 'delivered') {
          marked.delivered();
          outcome = {
            outcome: 'delivered',
            ...(answered.messageId ? { messageId: answered.messageId } : {}),
            ...(answered.conversationId ? { conversationId: answered.conversationId } : {}),
            deliveredAt: now().toISOString(),
            replayed: false,
          };
        } else {
          const code: UnreachableCode =
            answered.code === 'user_not_found' || answered.code === 'app_not_installed' || answered.code === 'blocked'
              ? answered.code
              : 'channel_error';
          outcome = unreachable(code, answered.message);
        }
      } catch (err) {
        // A throw does not say the message did not go out (a timeout after
        // delivery). The key stays held and nothing is sent again.
        thrownChannelErrorText(err, { channelType: request.channelType, operation: 'operator direct send' }, deps.log);
        outcome = unreachable('outcome_unknown', OUTCOME_UNKNOWN_TEXT);
      }
    }
    await settle(reservedId, outcome);
    return outcome;
  }

  async function settle(reservedId: string, outcome: OperatorDirectSendOutcome): Promise<void> {
    if (!deps.sendLog) return;
    try {
      if (outcome.outcome === 'delivered') {
        await deps.sendLog.settle(reservedId, {
          outcome: 'delivered',
          ...(outcome.messageId ? { messageId: outcome.messageId } : {}),
          ...(outcome.conversationId ? { conversationId: outcome.conversationId } : {}),
          keyHeld: true,
        });
      } else if (outcome.outcome === 'unreachable') {
        await deps.sendLog.settle(reservedId, {
          outcome: 'unreachable',
          code: outcome.code,
          // Only an unknown outcome keeps the key; a person the channel
          // refused may be asked again with the same request.
          keyHeld: outcome.code === 'outcome_unknown',
        });
      }
    } catch (err) {
      // The row stays `sending` and turns into `outcome_unknown` after the
      // stale bound: never a resend.
      deps.log(
        `[operator-direct-send] could not settle reservation ${reservedId} of '${pluginId}': ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async function send(raw: OperatorDirectSendRequest): Promise<OperatorDirectSendOutcome> {
    const request = validate(raw, deps.conductorAction());
    if ('error' in request) return refused('invalid_request', request.error);
    const reach = await decideReach(request);
    if ('outcome' in reach) {
      if (deps.declarationOf(pluginId)) await record(request, reach.outcome);
      return reach.outcome;
    }
    try {
      if (request.dryRun) {
        const answer = await dryRun(request, reach.policy);
        if (answer.outcome !== 'delivered') await record(request, answer);
        return answer;
      }
      const reservation = await reserve(request, reach.policy);
      if ('outcome' in reservation) {
        if (!reservation.recorded) await record(request, reservation.outcome);
        return reservation.outcome;
      }
      const outcome = await deliver(request, reach, reservation.reservedId);
      deps.log(
        `[operator-direct-send] '${pluginId}' as '${request.agentSlug}' (${request.channelType}) → person ${request.personId}: ${outcome.outcome}${'code' in outcome ? ` (${outcome.code})` : ''}`,
      );
      return outcome;
    } catch (err) {
      deps.log(
        `[operator-direct-send] send of '${pluginId}' failed before the channel was called: ${err instanceof Error ? err.message : String(err)}`,
      );
      return refused('unavailable', 'the send log could not be written; nothing was sent');
    }
  }

  // ADR-0408 — a frozen facade with exactly the contract's members.
  return Object.freeze({
    send: (request: OperatorDirectSendRequest) => send(request),
    async policy(): Promise<OperatorDirectSendPolicy | undefined> {
      const read = await readPolicy();
      if (read === 'unavailable' || !read.policy || read.policy.channelTypes.length === 0) return undefined;
      return structuredClone(read.policy);
    },
  });
}
