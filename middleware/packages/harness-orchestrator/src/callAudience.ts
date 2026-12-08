/**
 * ADR 0424 §8/§9 — whom a tool call is for, as the KERNEL records it.
 *
 * Every scoped tool call is decided against one of two answers:
 *
 *  - `readers`: a person's message started the work, and the people who read
 *    its answer are enumerated again at every call (the conversation's
 *    roster, the web account, the sender of a one-to-one chat);
 *  - `unattended`: no person's message started it (a routine, a trigger
 *    firing, a workflow run, an API key call), and the run's originator must
 *    hold the scope.
 *
 * Nothing else is an answer: work with neither on record (a plugin job, a
 * plugin route, work a turn left running) holds no scope.
 *
 * The record lives with the kernel's agent-turn record (`openAgentTurn`) or
 * is stated by a kernel entry point around a run that opens no agent turn
 * (`runWithCallAudience`). Neither is part of the turn scope plugins read.
 */

/** What started an unattended run (plugin-api `UnattendedRunKind`). */
export type UnattendedRunKind = 'schedule' | 'trigger' | 'workflow' | 'api_key';

/** A person the kernel can name, by the keys it holds itself. */
export interface ReaderIdentity {
  /** Availability form: `user:<e-mail>` or `user:<channel user kind>:<id>`. */
  readonly principal?: string;
  /** The idaria account (`users.id`) of a web chat turn. */
  readonly accountUserId?: string;
  /** A Teams participant's Entra object id, with the tenant the Teams channel
   *  verified for the activity (absent until the channel states it). */
  readonly entraObjectId?: string;
  readonly entraTenantId?: string;
}

/** The originator of an unattended run: a person, or the key whose owner is. */
export type RunOriginator = ReaderIdentity | { readonly apiKeyId: string };

export type CallAudience =
  | {
      readonly kind: 'readers';
      /** Enumerated per call. Throws, or answers `undefined`, when the readers
       *  cannot be established in full: then nothing is held. */
      readonly readers: () => Promise<readonly ReaderIdentity[] | undefined>;
      /** The person whose message started the work: the originator of a
       *  routine or trigger this turn creates. Absent: not known. */
      readonly sender?: ReaderIdentity;
    }
  | {
      readonly kind: 'unattended';
      readonly run: UnattendedRunKind;
      /** Id of the routine, trigger, workflow run or key. */
      readonly ref?: string;
      /** Absent: not on record, so no scope is held. */
      readonly originator?: RunOriginator;
    }
  | {
      /** Work where no scope may be held, for a reason the kernel states
       *  (`why`, for the log): a workflow run while its state carries no labels. */
      readonly kind: 'closed';
      readonly why: string;
    };
