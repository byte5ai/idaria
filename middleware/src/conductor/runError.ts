import { isChatTurnError } from '@idaria/channel-sdk';
import type { JsonObject, StuckCode } from '@idaria/conductor-core';
import { turnFailureDetail } from '@idaria/orchestrator';

import { redactSecrets } from '../services/secretRedaction.js';
import { redactProviderInternals } from '../services/providerInternalsRedaction.js';

/**
 * #1699 — why a run (or a recovered step) did not complete normally.
 *
 * ONE closed vocabulary for every site in `runExecutor.ts` that records a
 * non-normal outcome, and the single source of truth for the `error_code`
 * column added in `migrations/0013_conductor_run_error.sql` (deliberately
 * CHECK-less — see that file). The code is decided AT the site, never parsed
 * back out of a sentence: the sentence is free to be reworded, the code is not.
 *
 * The engine's own `StuckCode` values are reused unchanged rather than
 * flattened into one `postcondition_stuck`: `@idaria/conductor-core` already
 * classifies why advancement failed (ambiguous guards vs. no fallback vs. a
 * dangling fallback id), and that classification was simply being dropped on
 * the floor.
 */
export type ConductorRunErrorCode =
  | StuckCode
  /** The run's `current_step_id` names a step the published graph does not contain. */
  | 'step_not_in_graph'
  /** A timer step reached at runtime without a parsable duration or without its on-expiry edge. */
  | 'timer_misconfigured'
  /** A human step's principal resolved to nobody who could answer (FR-024). */
  | 'no_role_holder'
  /** A human await passed its deadline unanswered. */
  | 'await_timed_out'
  /** An agent/action effect threw. */
  | 'effect_threw'
  /** An effect blew the per-step budget (`stepTimeoutMs`). */
  | 'step_timeout'
  /** A resume found a `running` run with no next step — an inconsistent state. */
  | 'resume_no_current_step'
  /** The drive (or a preview) hit the engine's hard step budget with work left. */
  | 'max_steps_exceeded'
  // ADR 0419 — why an ACTION step failed, typed at the source (the MCP call's
  // status, ADR 0206; the action's kind), never parsed out of its text.
  /** The service wants a (new) sign-in: an MCP `auth_required` (expired or revoked token). */
  | 'action_auth_required'
  /** The service could not be reached or did not answer (MCP `failed`, `outcome_unknown`). */
  | 'action_unreachable'
  /** The call was refused before it reached the service: server disabled, missing, not
   *  service-delegated, blocked by policy, or it asked for input a run cannot give. */
  | 'action_refused'
  /** The service answered with an error (MCP `tool_error`). */
  | 'action_tool_error'
  /** A plugin's deterministic action threw. */
  | 'action_plugin_error'
  /** A scheduled start failed before a run existed (no published version, a database error). */
  | 'start_failed';

/**
 * The vocabulary as a value, written as an exhaustive record so adding a member
 * to the union above (or to the engine's `StuckCode`) fails the build here
 * instead of silently producing a code no reader accepts.
 */
const RUN_ERROR_CODES: Record<ConductorRunErrorCode, true> = {
  // engine (`StuckCode`)
  unknown_step: true,
  postcondition_unmet_no_fallback: true,
  no_transition_no_fallback: true,
  ambiguous_guards: true,
  fallback_transition_missing: true,
  approval_rejected_no_transition: true,
  // executor
  step_not_in_graph: true,
  timer_misconfigured: true,
  no_role_holder: true,
  await_timed_out: true,
  effect_threw: true,
  step_timeout: true,
  resume_no_current_step: true,
  max_steps_exceeded: true,
  // actions (ADR 0419)
  action_auth_required: true,
  action_unreachable: true,
  action_refused: true,
  action_tool_error: true,
  action_plugin_error: true,
  // scheduler (ADR 0419)
  start_failed: true,
};

/**
 * ADR 0419 — the coarse class of a cause, for the operator surface: what the
 * workflow list highlights and which remedy it offers ("sign in again" for
 * `auth`). Derived from the code, never stored, so a re-classification needs
 * no data migration. Written as an exhaustive record like the vocabulary.
 */
export type ConductorRunErrorCategory =
  /** Sign-in expired or missing — the operator reconnects the service. */
  | 'auth'
  /** The service did not answer. */
  | 'unreachable'
  /** Refused by configuration or policy before the call went out. */
  | 'refused'
  /** The service answered with an error. */
  | 'service'
  /** A plugin action failed. */
  | 'plugin'
  /** A step blew its time budget. */
  | 'timeout'
  /** A human step: nobody to ask, no answer in time, an unrouted rejection. */
  | 'human'
  /** The graph cannot go on: stuck guards, a misconfigured step, a failed start. */
  | 'workflow'
  /** An agent turn (or another effect) failed. */
  | 'step_failed'
  /** The run reached a state the executor cannot continue from. */
  | 'internal';

const RUN_ERROR_CATEGORIES: Record<ConductorRunErrorCode, ConductorRunErrorCategory> = {
  unknown_step: 'workflow',
  postcondition_unmet_no_fallback: 'workflow',
  no_transition_no_fallback: 'workflow',
  ambiguous_guards: 'workflow',
  fallback_transition_missing: 'workflow',
  approval_rejected_no_transition: 'human',
  step_not_in_graph: 'workflow',
  timer_misconfigured: 'workflow',
  no_role_holder: 'human',
  await_timed_out: 'human',
  effect_threw: 'step_failed',
  step_timeout: 'timeout',
  resume_no_current_step: 'internal',
  max_steps_exceeded: 'workflow',
  action_auth_required: 'auth',
  action_unreachable: 'unreachable',
  action_refused: 'refused',
  action_tool_error: 'service',
  action_plugin_error: 'plugin',
  start_failed: 'workflow',
};

export function runErrorCategory(code: ConductorRunErrorCode): ConductorRunErrorCategory {
  return RUN_ERROR_CATEGORIES[code];
}

/**
 * Validate a stored value against the vocabulary. An unknown code is dropped —
 * a code this build cannot interpret must never be rendered as if it could be
 * (a newer middleware, or a hand-edited row, is the realistic source), so the
 * reader shows "cause not recorded" where the code would go. The stored
 * message is NOT dropped with it: it was redacted and truncated on the way in,
 * and it is the only thing left that can still help. It renders as supporting
 * detail, never as the label.
 */
export function asRunErrorCode(value: unknown): ConductorRunErrorCode | null {
  return typeof value === 'string' && Object.hasOwn(RUN_ERROR_CODES, value)
    ? (value as ConductorRunErrorCode)
    : null;
}

/**
 * Cap for the persisted message. The column is read by an operator, not a
 * debugger: a provider can answer with kilobytes of JSON, and the first lines
 * are the only ones that ever carry the cause.
 */
export const RUN_ERROR_MESSAGE_MAX = 2_000;

export interface ConductorRunError {
  code: ConductorRunErrorCode;
  /** Redacted + truncated. Null only when a site genuinely has no sentence to offer. */
  message: string | null;
  /** The code's typed arguments (engine `nodeIds`, the agent/action ref, the blown budget). */
  detail?: JsonObject | null;
}

/**
 * Make a message fit to persist in an operator-visible column.
 *
 * `redactSecrets` strips credentials (bearer tokens, `"api_key": …` fields,
 * auth headers, secret-ish query params) and `redactProviderInternals` strips
 * provider correlation handles (`request_id`, `cf-ray`, `sk-…`) — the exact
 * pair of leaks a raw provider error carries, and the reason the reported 429
 * could not simply be stored verbatim.
 *
 * It removes CREDENTIALS, not PII: an upstream error quoting a customer name
 * still lands in the column. That is the same boundary `redactAuditError` draws
 * for `mcp_call_log`, and the run trace already renders the full run context
 * next to this field.
 */
export function redactRunErrorMessage(raw: string): string {
  const clean = redactProviderInternals(redactSecrets(raw));
  const flat = clean.replace(/\s+/g, ' ').trim();
  return flat.length > RUN_ERROR_MESSAGE_MAX
    ? `${flat.slice(0, RUN_ERROR_MESSAGE_MAX - 1)}…`
    : flat;
}

/**
 * The two causes raised from more than one site (the drive loop and the dry
 * run), so the code, the sentence and the detail keys cannot drift apart
 * between them.
 */
export function stepNotInGraphError(stepId: string): ConductorRunError {
  return runError('step_not_in_graph', `step '${stepId}' is not in the published graph`);
}

export function timerMisconfiguredError(
  stepId: string,
  /** Which half of the timer contract is missing — `validate()` rejects both at
   *  publish time, so reaching either at runtime is the loud-failure case. */
  missing: 'duration' | 'fallback',
  timer: { duration?: string | null; fallbackTransitionId?: string | null },
): ConductorRunError {
  const cause =
    missing === 'fallback'
      ? 'no on-expiry fallback transition'
      : `no parsable duration ('${timer.duration ?? ''}')`;
  return runError('timer_misconfigured', `timer step '${stepId}' has ${cause}`, {
    duration: timer.duration ?? null,
    fallbackTransitionId: timer.fallbackTransitionId ?? null,
  });
}

/** A cause the executor states itself (ids and graph refs, no exception involved). */
export function runError(
  code: ConductorRunErrorCode,
  message: string,
  detail?: JsonObject,
): ConductorRunError {
  return {
    code,
    message: redactRunErrorMessage(message),
    ...(detail ? { detail } : {}),
  };
}

/** A scheduled start that failed before any run row existed (ADR 0419). */
export function startFailedError(err: unknown, detail?: JsonObject): ConductorRunError {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return runError('start_failed', `scheduled start failed: ${raw}`, detail);
}

/**
 * The status an MCP action's failure carries (ADR 0206), read structurally from
 * the thrown value: `McpActionError` lives in `mcpActionInvoker.ts`, which the
 * executor must not import (same reason `StepTimeoutError` is told apart by name).
 */
function mcpActionStatus(err: unknown): string | null {
  if (!(err instanceof Error) || err.name !== 'McpActionError') return null;
  const status = (err as Error & { mcpStatus?: unknown }).mcpStatus;
  return typeof status === 'string' ? status : null;
}

const MCP_STATUS_CODES: Readonly<Record<string, ConductorRunErrorCode>> = {
  auth_required: 'action_auth_required',
  failed: 'action_unreachable',
  outcome_unknown: 'action_unreachable',
  tool_error: 'action_tool_error',
  blocked: 'action_refused',
  input_required: 'action_refused',
  refused: 'action_refused',
};

/**
 * ADR 0419 — a plugin action may say why it failed by throwing plugin-api's
 * `ConductorActionError` (`code`: `auth_required`, `unreachable`, `refused`,
 * `tool_error`). Read structurally by `name` and `code`, like the MCP status:
 * the class lives in the plugin's own copy of plugin-api.
 */
function pluginActionCode(err: unknown): ConductorRunErrorCode | null {
  if (!(err instanceof Error) || err.name !== 'ConductorActionError') return null;
  const code = (err as Error & { code?: unknown }).code;
  return typeof code === 'string' ? (PLUGIN_ACTION_CODES[code] ?? null) : null;
}

const PLUGIN_ACTION_CODES: Readonly<Record<string, ConductorRunErrorCode>> = {
  auth_required: 'action_auth_required',
  unreachable: 'action_unreachable',
  refused: 'action_refused',
  tool_error: 'action_tool_error',
};

/** Where an action id points; decides the code of a throw that carries no type. */
export type ActionKind = 'mcp' | 'webhook' | 'plugin';

/**
 * ADR 0419 — the cause of a throwing ACTION step. A blown budget stays
 * `step_timeout`; a typed MCP failure maps its status, a plugin's
 * `ConductorActionError` its code; an action the host could
 * not run at all (`ActionUnavailableError`) is `action_refused`; any other throw
 * is classified by where the action id points: a plugin action is
 * `action_plugin_error`, an MCP call that failed without a status (the client
 * threw) `action_unreachable`, and `webhook.post` (a guard rejection, an
 * oversized body, a transport error — ADR 0125) keeps `effect_threw`.
 */
export function actionRunError(err: unknown, kind: ActionKind, detail?: JsonObject): ConductorRunError {
  const base = runErrorFromThrow(err, detail);
  if (base.code === 'step_timeout') return base;
  const status = mcpActionStatus(err);
  const mcpCode = status !== null ? MCP_STATUS_CODES[status] : undefined;
  const unavailable = err instanceof Error && err.name === 'ActionUnavailableError';
  const pluginCode = kind === 'plugin' ? pluginActionCode(err) : null;
  const code: ConductorRunErrorCode | undefined = mcpCode
    ?? pluginCode
    ?? (unavailable ? 'action_refused' : undefined)
    ?? (kind === 'plugin' ? 'action_plugin_error' : kind === 'mcp' ? 'action_unreachable' : undefined);
  if (!code) return base;
  return {
    ...base,
    code,
    detail: { ...(base.detail ?? {}), ...(status !== null ? { mcpStatus: status } : {}) },
  };
}

/**
 * A cause carried by a thrown value.
 *
 * `StepTimeoutError` is told apart by `name` rather than `instanceof` on
 * purpose: the class lives in `realStepEffects.ts`, and the executor must stay
 * free of the real effects implementation (a `StubStepEffects` deployment, or a
 * second copy of the class across a bundle boundary, would silently fall
 * through an `instanceof` check). The stack is deliberately never read.
 */
export function runErrorFromThrow(err: unknown, detail?: JsonObject): ConductorRunError {
  const timedOut = err instanceof Error && err.name === 'StepTimeoutError';
  // ADR-0404 — a failed agent turn arrives as a `ChatTurnError` whose message
  // is a fixed sentence. This record is the operator's, so it keeps the
  // original (from `cause`, redacted below) beside the reference that joins
  // it to the kernel's `turn failed` log line.
  if (isChatTurnError(err)) {
    const reference = err.correlationId;
    return runError('effect_threw', `agent turn failed (stage ${err.stage}): ${turnFailureDetail(err)}`, {
      ...(detail ?? {}),
      turnStage: err.stage,
      ...(reference ? { correlationId: reference } : {}),
    });
  }
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return runError(timedOut ? 'step_timeout' : 'effect_threw', raw, detail);
}
