/**
 * Why a plugin's Conductor action failed, as a closed code (ADR 0419).
 *
 * A plugin action that cannot do its work throws. A plain `Error` tells the
 * Conductor only that the plugin failed (`action_plugin_error`). An error
 * with one of these codes tells it why, so the run's cause, the workflow
 * incident and the operator's next step are the right ones: a lapsed sign-in
 * is repaired by connecting again, not by reading a stack trace.
 *
 * The message is shown to operators. It carries no secret, no token and no
 * personal data.
 */

/** The causes a plugin action can name. */
export type ConductorActionErrorCode =
  /** The system the action calls wants a new sign-in or a new credential. */
  | 'auth_required'
  /** The system did not answer, or the outcome of the call is unknown. */
  | 'unreachable'
  /** The call was not allowed: a missing grant, a disabled server, a policy. */
  | 'refused'
  /** The system answered with an error of its own. */
  | 'tool_error';

/** Every {@link ConductorActionErrorCode}, for validation. */
export const CONDUCTOR_ACTION_ERROR_CODES: readonly ConductorActionErrorCode[] = [
  'auth_required',
  'unreachable',
  'refused',
  'tool_error',
];

/** The `name` the kernel recognises the error by. */
export const CONDUCTOR_ACTION_ERROR_NAME = 'ConductorActionError';

/** Thrown by a plugin's Conductor action to name the cause of its failure. */
export class ConductorActionError extends Error {
  readonly code: ConductorActionErrorCode;

  constructor(code: ConductorActionErrorCode, message: string) {
    super(message);
    this.name = CONDUCTOR_ACTION_ERROR_NAME;
    this.code = code;
  }
}

/**
 * The code of a thrown value, or `undefined` when it names none. Reads `name`
 * and `code` instead of `instanceof`, so an error built by another copy of
 * this package is still recognised; an unknown code is no code.
 */
export function conductorActionErrorCode(err: unknown): ConductorActionErrorCode | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const candidate = err as { name?: unknown; code?: unknown };
  if (candidate.name !== CONDUCTOR_ACTION_ERROR_NAME) return undefined;
  return CONDUCTOR_ACTION_ERROR_CODES.find((code) => code === candidate.code);
}
