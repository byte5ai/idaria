/**
 * ADR 0420 — `operatorDirectSend@1`: an operator process (a Conductor action
 * or a job of a plugin) lets an agent write a first private message to a
 * person of the directory, as that agent's own channel identity.
 *
 * `targetedSend` with `asAgentSlug` stays what it is: a facilitator writes to
 * people of a conversation it moderates. This service is the other ground: the
 * operator granted the calling plugin a policy (which agents, which people,
 * how many messages per person and day, in which hours), and the kernel
 * applies that policy to every send. Nothing in a request widens it.
 *
 * The kernel publishes the service; no plugin provides it. Declare it as
 * `optional_requires` and ask for the grant with `permissions.direct_messages`
 * in the manifest. A call from inside a model turn is refused
 * (`in_model_turn`): who is written to is decided by deterministic code.
 *
 * Every outcome is a value; `send` never throws for a refusal, a deferral or
 * an unreachable person. The closed code unions are what a run view or a
 * register view shows, so a new code is a contract change.
 */

/** Service name of the operator direct send (`operatorDirectSend@1`). */
export const OPERATOR_DIRECT_SEND_SERVICE_NAME = 'operatorDirectSend';

/** Longest message text, in characters. Longer text is `invalid_request`. */
export const OPERATOR_DIRECT_SEND_MAX_TEXT_LENGTH = 4000;

/** Longest idempotency key, in characters. */
export const OPERATOR_DIRECT_SEND_MAX_IDEMPOTENCY_KEY_LENGTH = 200;

/**
 * Where the send came from, as the caller states it. Shown beside the send in
 * the operator's views and stored with it; never read for a decision.
 */
export interface OperatorDirectSendCorrelation {
  /** Conductor run the send belongs to. */
  readonly runId?: string;
  /** Step of that run. */
  readonly stepId?: string;
  /** What the message is about, in the caller's own terms (for example
   *  `reminder` or `escalation`). At most 64 characters. */
  readonly purpose?: string;
}

export interface OperatorDirectSendRequest {
  /** Slug of the agent that writes. It must be named in the grant and have an
   *  identity of its own on `channelType`; no other bot ever stands in. */
  readonly agentSlug: string;
  /** The `channel_bindings.channel_type` to deliver on (for example `teams`). */
  readonly channelType: string;
  /** The recipient: `DirectoryPersonRef.personId` of `directoryPeople@1`.
   *  Never a channel user id, a mail address or a principal string. */
  readonly personId: string;
  readonly message: {
    /** Plain text, 1..{@link OPERATOR_DIRECT_SEND_MAX_TEXT_LENGTH} characters. */
    readonly text: string;
  };
  /**
   * A key the caller derives from what the message is about (for example
   * `<workflow>:<person>:<day>`). A second request of the same plugin with the
   * same key sends nothing and answers the first request's outcome with
   * `replayed: true`, as long as that outcome was `delivered`. Required: a
   * run that is repeated after a restart must not write twice.
   */
  readonly idempotencyKey: string;
  /**
   * `true` = decide, but send nothing and count nothing: the answer is
   * `would_deliver`, or the refusal or deferral a real send would get from the
   * policy. What only the channel can tell (`app_not_installed`, `blocked`) is
   * not known to a dry run.
   */
  readonly dryRun?: boolean;
  readonly correlation?: OperatorDirectSendCorrelation;
}

/** Why the kernel sent nothing and a later, unchanged request would not help. */
export type OperatorDirectSendRefusalCode =
  /** The plugin holds no `direct_messages` grant, or the grant is not in
   *  effect for `channelType`. */
  | 'not_granted'
  /** The grant does not name this agent. */
  | 'agent_not_allowed'
  /** The grant's recipient list does not contain this person. */
  | 'recipient_not_allowed'
  /** The agent has no identity of its own on the channel, or the channel
   *  plugin does not declare that it sends as a named identity. */
  | 'no_identity'
  /** The call ran inside a model turn. */
  | 'in_model_turn'
  /** A field is missing, too long or malformed. */
  | 'invalid_request'
  /** The same `idempotencyKey` was used with another recipient, agent or
   *  text. */
  | 'idempotency_conflict'
  /** No directory, no database or no channel plugin for `channelType`. */
  | 'unavailable';

/** Why the kernel sent nothing now; the same request may succeed later. */
export type OperatorDirectSendDeferralCode =
  /** Outside the hours and days of the grant's delivery window. */
  | 'outside_window'
  /** The person already got as many messages today as the grant allows. */
  | 'daily_limit';

/** Why the message could not reach the person. */
export type OperatorDirectSendUnreachableCode =
  /** The person is unknown to the directory under this id. */
  | 'person_not_found'
  /** The person is deprovisioned or their account is disabled. */
  | 'person_inactive'
  /** The channel does not know the person (Teams: no such user). */
  | 'user_not_found'
  /** A first contact is impossible: the person never installed the agent's
   *  app. */
  | 'app_not_installed'
  /** The person blocked the agent's bot. */
  | 'blocked'
  /** The channel failed or refused for another reason. */
  | 'channel_error';

export type OperatorDirectSendOutcome =
  | {
      readonly outcome: 'delivered';
      /** Platform id of the sent message when the channel reports it. A reply
       *  of the person carries it as `replyToMessageId`. */
      readonly messageId?: string;
      /** The private conversation the message went into, when reported. */
      readonly conversationId?: string;
      /** ISO-8601 instant of the delivery. */
      readonly deliveredAt: string;
      /** `true` = an earlier request with this `idempotencyKey` delivered;
       *  this one sent nothing. */
      readonly replayed: boolean;
    }
  /** Answer of a dry run that would have sent. */
  | { readonly outcome: 'would_deliver' }
  | {
      readonly outcome: 'deferred';
      readonly code: OperatorDirectSendDeferralCode;
      /** ISO-8601 instant from which the same request is not deferred for
       *  this reason any more. */
      readonly notBefore: string;
      readonly message: string;
    }
  | {
      readonly outcome: 'refused';
      readonly code: OperatorDirectSendRefusalCode;
      /** Operator-readable; never shown to the recipient. */
      readonly message: string;
    }
  | {
      readonly outcome: 'unreachable';
      readonly code: OperatorDirectSendUnreachableCode;
      readonly message: string;
    };

/** One day of the week in a delivery window, ISO-8601: 1 = Monday … 7 = Sunday. */
export type OperatorDirectSendWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** When the kernel delivers. Outside of it a send is `deferred`. */
export interface OperatorDirectSendWindow {
  /** IANA time zone the hours are read in (for example `Europe/Berlin`). */
  readonly timezone: string;
  readonly weekdays: readonly OperatorDirectSendWeekday[];
  /** Local wall time `HH:MM`, inclusive. */
  readonly from: string;
  /** Local wall time `HH:MM`, exclusive; later than `from`. */
  readonly until: string;
}

/** Whom the plugin may let an agent write to. */
export type OperatorDirectSendRecipients =
  /** Exactly these directory people (a pilot group, an escalation contact). */
  | { readonly mode: 'list'; readonly personIds: readonly string[] }
  /** Every active person of the directory. */
  | { readonly mode: 'directory' };

/**
 * The policy the operator granted the calling plugin, as the kernel applies
 * it. Read-only for the plugin: it shows what a send will be measured against
 * (a report, a setup check), it is not a way to ask for more.
 */
export interface OperatorDirectSendPolicy {
  /** Channel types the grant covers. */
  readonly channelTypes: readonly string[];
  /** Agents the plugin may send as. */
  readonly agentSlugs: readonly string[];
  readonly recipients: OperatorDirectSendRecipients;
  /** Delivered messages per recipient, agent and local day of `window`. */
  readonly dailyLimitPerRecipient: number;
  readonly window: OperatorDirectSendWindow;
}

/** One stored send, as the operator's views list it. Carries no message text. */
export interface OperatorDirectSendRecord {
  readonly id: string;
  readonly agentSlug: string;
  readonly channelType: string;
  readonly personId: string;
  /** ISO-8601 instant the request was decided. */
  readonly at: string;
  readonly outcome: 'delivered' | 'deferred' | 'refused' | 'unreachable';
  /** The outcome's code; absent for `delivered`. */
  readonly code?:
    | OperatorDirectSendDeferralCode
    | OperatorDirectSendRefusalCode
    | OperatorDirectSendUnreachableCode;
  readonly messageId?: string;
  readonly correlation?: OperatorDirectSendCorrelation;
}

export interface OperatorDirectSendService {
  /** Send one message to one person, or say why not. Never throws for an
   *  outcome named in {@link OperatorDirectSendOutcome}. */
  send(request: OperatorDirectSendRequest): Promise<OperatorDirectSendOutcome>;
  /** The calling plugin's policy; `undefined` = nothing granted. */
  policy(): Promise<OperatorDirectSendPolicy | undefined>;
}
