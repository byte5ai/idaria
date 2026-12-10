/**
 * The failure contract of the non-stream path `ChatAgent.chat()` (ADR-0404).
 *
 * A turn that goes through `chat()` ends in exactly one of three ways, the
 * same three the stream has (ADR-0072):
 *
 *  1. an answer: a `SemanticAnswer`;
 *  2. a DEGRADED answer: a tool call of the turn had committed and a later
 *     step threw. `chat()` resolves with a `SemanticAnswer` whose `degraded`
 *     is `true`, with `committedTools` and `correlationId`; `text` is the
 *     localized turn-incomplete notice. It is never thrown, because a caller
 *     that sees a failure repeats the request and the committed call runs a
 *     second time (#506);
 *  3. a FAILURE: no tool call had committed. `chat()` rejects with a
 *     {@link ChatTurnError} that carries the reference (#641) and the stage.
 *
 * ## What may reach a person
 *
 * Only `correlationId`, `stage` and, on a degraded answer, `committedTools`
 * (tool ids, never inputs or outputs). `cause` is the original failure and is
 * for the server log only: provider messages, stacks, ids and URLs never go
 * into a chat. `message` is a fixed English sentence with the reference; it
 * holds no text of the original failure, so an adapter that prints it by
 * mistake leaks nothing.
 *
 * ## Feature detection
 *
 * A channel plugin resolves this package from the kernel it runs in, so a
 * plugin built against this version can meet a kernel that predates it:
 *
 *  - **Data is detected by shape.** `degraded` on the answer is absent on an
 *    older kernel. A failure is recognised by its {@link CHAT_TURN_ERROR_CODE}
 *    brand, never by `instanceof` (a plugin may hold another copy of this
 *    module; same rule as `ToolRefusalError`, ADR-0078). A plugin that must
 *    load on an older kernel imports the types with `import type` and checks
 *    the brand itself; {@link isChatTurnError} is that check for plugins whose
 *    floor already includes this version.
 *  - **Value exports are optional at run time.** A named value import that the
 *    host lacks fails when the plugin is linked. Read a newer value export
 *    through a namespace import (`import * as sdk`) and test it with `typeof`.
 *  - **Without support** (an unbranded throw) the adapter knows neither a
 *    reference nor whether something already ran: it logs the failure and
 *    posts its fixed "state unconfirmed, check before repeating" notice.
 */

/** The brand every {@link ChatTurnError} carries in `code`. */
export const CHAT_TURN_ERROR_CODE = 'idaria.chat_turn_error';

/**
 * Where a failed turn stopped. A closed set the kernel derives from the place
 * and the class of the failure, never from its message text:
 *
 *  - `model`: the call to the model provider failed (unavailable, overloaded,
 *    rate limited, refused, timed out);
 *  - `limit`: the turn hit one of its own bounds (tool iterations, turn
 *    deadline; ADR-0079);
 *  - `internal`: anything else inside the kernel's turn pipeline.
 *
 * Values may be added in a minor version. An adapter shows its `internal`
 * wording for a value it does not know.
 */
export type ChatTurnErrorStage = 'model' | 'limit' | 'internal';

/** The stages this version knows, for adapters that validate a received value. */
export const CHAT_TURN_ERROR_STAGES: readonly ChatTurnErrorStage[] = Object.freeze([
  'model',
  'limit',
  'internal',
]);

/** The fields of a {@link ChatTurnError}, as an adapter reads them. */
export interface ChatTurnErrorFields {
  readonly code: typeof CHAT_TURN_ERROR_CODE;
  /**
   * The turn id (#641): the token the kernel's `turn failed` log line quotes
   * and the session log and MCP audit key on. Absent only when the failure
   * happened before the turn had an id.
   */
  readonly correlationId?: string;
  readonly stage: ChatTurnErrorStage;
}

export interface ChatTurnErrorInit {
  readonly correlationId?: string;
  readonly stage: ChatTurnErrorStage;
  /** The original failure. Log only. */
  readonly cause?: unknown;
}

/**
 * What `ChatAgent.chat()` rejects with when a turn failed and no tool call of
 * the turn had committed. An adapter may therefore say that no action of this
 * request was completed; it must not say that nothing changed (a tool call
 * that itself failed has an unknown outcome, ADR-0078).
 */
export class ChatTurnError extends Error implements ChatTurnErrorFields {
  readonly code = CHAT_TURN_ERROR_CODE;
  readonly correlationId?: string;
  readonly stage: ChatTurnErrorStage;

  constructor(init: ChatTurnErrorInit) {
    super(
      init.correlationId
        ? `The turn failed (stage ${init.stage}, reference ${init.correlationId}).`
        : `The turn failed (stage ${init.stage}).`,
      init.cause === undefined ? undefined : { cause: init.cause },
    );
    this.name = 'ChatTurnError';
    this.stage = init.stage;
    if (init.correlationId) this.correlationId = init.correlationId;
  }
}

/**
 * True for a failure thrown by a kernel with the ADR-0404 contract. Checks the
 * brand, so it holds across module copies. An unknown `stage` still matches;
 * the adapter treats it as `internal`.
 */
export function isChatTurnError(err: unknown): err is Error & ChatTurnErrorFields {
  if (typeof err !== 'object' || err === null) return false;
  const candidate = err as { code?: unknown; stage?: unknown; correlationId?: unknown };
  return (
    candidate.code === CHAT_TURN_ERROR_CODE &&
    typeof candidate.stage === 'string' &&
    (candidate.correlationId === undefined || typeof candidate.correlationId === 'string')
  );
}
