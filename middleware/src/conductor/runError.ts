import { isChatTurnError } from '@idaria/channel-sdk';
import type { JsonObject, StuckCode } from '@idaria/conductor-core';
import { conductorActionErrorCode, type ConductorActionErrorCode } from '@idaria/plugin-api';
import { turnFailureDetail } from '@idaria/orchestrator';

import { redactSecrets } from '../services/secretRedaction.js';
import { redactProviderInternals } from '../services/providerInternalsRedaction.js';
import { looksLikeForeignFailureText } from '../channels/channelErrorText.js';
import type { McpActionFailureStatus } from './mcpActionInvoker.js';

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
  | 'no_group_member'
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
  /** The service could not be reached (MCP `failed`, a client throw without a status). */
  | 'action_unreachable'
  /** The request reached the service but no answer came back (MCP `outcome_unknown`):
   *  it may have taken effect. Retrying it is safe only for an idempotent action. */
  | 'action_outcome_unknown'
  /** The call was refused before it reached the service: server disabled, missing, not
   *  set to the shared sign-in, blocked by policy, or it asked for input a run cannot give. */
  | 'action_refused'
  /** The service answered with an error (MCP `tool_error`). */
  | 'action_tool_error'
  /** A plugin's deterministic action threw. */
  | 'action_plugin_error'
  /** An action returned a result that does not match its declared shape
   *  (ADR 0417, `ActionResultInvalidError`). */
  | 'action_result_invalid'
  /** A scheduled start failed before a run existed (no published version, a database error). */
  | 'start_failed'
  // ADR 0435 — a `workflow` trigger's bound held back a follow-up; no run existed.
  /** The target is already in the chain (or is the ending run's own workflow). */
  | 'trigger_cycle'
  /** The ending run is already the last follow-up the depth bound allows. */
  | 'trigger_chain_too_deep'
  /** The (source, target) pair already started its maximum in the rolling window. */
  | 'trigger_rate_limited'
  /** ADR 0438 — the run's discretion labels may not flow where the step sends them
   *  (an agent, an integration, the people of a chat). Label ids only in the detail. */
  | 'discretion_refused';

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
  no_group_member: true,
  await_timed_out: true,
  effect_threw: true,
  step_timeout: true,
  resume_no_current_step: true,
  max_steps_exceeded: true,
  // actions (ADR 0419)
  action_auth_required: true,
  action_unreachable: true,
  action_outcome_unknown: true,
  action_refused: true,
  action_tool_error: true,
  action_plugin_error: true,
  action_result_invalid: true,
  // scheduler (ADR 0419)
  start_failed: true,
  // workflow trigger (ADR 0435)
  trigger_cycle: true,
  trigger_chain_too_deep: true,
  trigger_rate_limited: true,
  // discretion (ADR 0438)
  discretion_refused: true,
};

/**
 * ADR 0419 — the coarse class of a cause, for the administrator surface: what the
 * workflow list highlights and which remedy it offers ("sign in again" for
 * `auth`). Derived from the code, never stored, so a re-classification needs
 * no data migration. Written as an exhaustive record like the vocabulary.
 */
export type ConductorRunErrorCategory =
  /** Sign-in expired or missing — the administrator reconnects the service. */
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
  no_group_member: 'human',
  await_timed_out: 'human',
  effect_threw: 'step_failed',
  step_timeout: 'timeout',
  resume_no_current_step: 'internal',
  max_steps_exceeded: 'workflow',
  action_auth_required: 'auth',
  action_unreachable: 'unreachable',
  action_outcome_unknown: 'unreachable',
  action_refused: 'refused',
  action_tool_error: 'service',
  action_plugin_error: 'plugin',
  action_result_invalid: 'plugin',
  start_failed: 'workflow',
  trigger_cycle: 'workflow',
  trigger_chain_too_deep: 'workflow',
  trigger_rate_limited: 'workflow',
  discretion_refused: 'refused',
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
 * Cap for the persisted message. The column is read by an administrator, not a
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
 * Make a message fit to persist in an administrator-visible column.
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
  return {
    code: 'start_failed',
    message: boundActionMessage(thrownMessage(err), 'start_failed'),
    ...(detail ? { detail } : {}),
  };
}

/**
 * The status an MCP action's failure carries (ADR 0206), read structurally from
 * the thrown value: `McpActionError` lives in `mcpActionInvoker.ts`, which the
 * executor must not import (same reason `StepTimeoutError` is told apart by name).
 * Only a status this build maps counts; anything else is no status.
 */
function mcpActionStatus(err: unknown): McpActionFailureStatus | null {
  try {
    if (!(err instanceof Error) || err.name !== 'McpActionError') return null;
    const status = (err as Error & { mcpStatus?: unknown }).mcpStatus;
    return typeof status === 'string' && Object.hasOwn(MCP_STATUS_CODES, status)
      ? (status as McpActionFailureStatus)
      : null;
  } catch {
    return null;
  }
}

const MCP_STATUS_CODES: Readonly<Record<McpActionFailureStatus, ConductorRunErrorCode>> = {
  auth_required: 'action_auth_required',
  failed: 'action_unreachable',
  outcome_unknown: 'action_outcome_unknown',
  tool_error: 'action_tool_error',
  blocked: 'action_refused',
  input_required: 'action_refused',
  refused: 'action_refused',
};

const PLUGIN_ACTION_CODES: Readonly<Record<ConductorActionErrorCode, ConductorRunErrorCode>> = {
  auth_required: 'action_auth_required',
  unreachable: 'action_unreachable',
  refused: 'action_refused',
  tool_error: 'action_tool_error',
};

/** Longest action failure message the kernel stores (ADR 0406's bound). */
export const ACTION_MESSAGE_MAX = 300;

/** The message of a thrown value, without the MCP invoker's `action '<id>': ` prefix
 *  (the action id is stored on its own). Reading never throws. */
function thrownMessage(err: unknown): string {
  try {
    const raw = err instanceof Error ? err.message : String(err);
    return raw.replace(/^action '[^']*': /, '');
  } catch {
    return '';
  }
}

/**
 * ADR 0419 / ADR 0406 — every action failure message as the kernel stores it on
 * the step row and the incident: credentials redacted, one line, at most
 * {@link ACTION_MESSAGE_MAX} characters, and replaced by the kernel's sentence
 * for the code when it looks like foreign text (an exception or record dump, a
 * URL, a bearer credential, an HTML page). The original is in the server log.
 */
export function boundActionMessage(text: string, code: ConductorRunErrorCode): string {
  const line = redactRunErrorMessage(text);
  if (line === '' || looksLikeForeignFailureText(text)) return runErrorSentence(code);
  return line.length <= ACTION_MESSAGE_MAX ? line : `${line.slice(0, ACTION_MESSAGE_MAX - 1)}…`;
}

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
  // The thrown value may be a plugin's object with throwing getters: reading
  // it must never fail the executor's error path.
  try {
    return classifyActionThrow(err, kind, detail);
  } catch {
    const code: ConductorRunErrorCode =
      kind === 'plugin' ? 'action_plugin_error' : kind === 'mcp' ? 'action_unreachable' : 'effect_threw';
    return runError(code, 'the action threw a value that could not be read', detail);
  }
}

function classifyActionThrow(err: unknown, kind: ActionKind, detail?: JsonObject): ConductorRunError {
  const refused = discretionRefusal(err, detail);
  if (refused) return refused;
  const base = runErrorFromThrow(err, detail);
  // ADR 0417 — a result that fails its declared shape keeps its own code.
  const resultInvalid = err instanceof Error && err.name === 'ActionResultInvalidError';
  const unavailable = err instanceof Error && err.name === 'ActionUnavailableError';
  // The MCP status only for an MCP action, and only a status this build maps.
  const status = kind === 'mcp' ? mcpActionStatus(err) : null;
  // Read by `name`/`code` inside a `try` (plugin-api): the thrown value is the
  // plugin's object, and reading it must never fail this error path.
  const pluginActionCode = kind === 'plugin' ? conductorActionErrorCode(err) : undefined;
  const code: ConductorRunErrorCode =
    base.code === 'step_timeout' ? 'step_timeout'
    : resultInvalid ? 'action_result_invalid'
    : status !== null ? MCP_STATUS_CODES[status]
    : pluginActionCode ? PLUGIN_ACTION_CODES[pluginActionCode]
    : unavailable ? 'action_refused'
    : kind === 'plugin' ? 'action_plugin_error'
    : kind === 'mcp' ? 'action_unreachable'
    : base.code;
  return {
    code,
    // ADR 0406's bound on every action message (MCP `result.text`, a plugin's
    // sentence or exception, the webhook transport error).
    message: boundActionMessage(thrownMessage(err), code),
    detail: {
      ...(base.detail ?? {}),
      ...(status !== null ? { mcpStatus: status } : {}),
      ...(pluginActionCode ? { pluginCode: pluginActionCode } : {}),
    },
  };
}

/**
 * ADR 0419 — the kernel's own sentence for every cause. This, and never the
 * service's or the plugin's text, is what the RUN CONTEXT carries
 * (`steps.<id>.error.message`): the context flows into later agent steps and,
 * through templates, to people. An exhaustive record, so a new code needs its
 * sentence before it builds.
 */
const RUN_ERROR_SENTENCES: Record<ConductorRunErrorCode, string> = {
  unknown_step: 'The workflow named a step it does not contain.',
  postcondition_unmet_no_fallback: "The step's result did not meet its condition and the step has no fallback.",
  no_transition_no_fallback: 'No transition matched and the step has no fallback.',
  ambiguous_guards: 'More than one transition matched.',
  fallback_transition_missing: "The step's fallback transition does not exist.",
  approval_rejected_no_transition: 'The approval was rejected and no transition handles a rejection.',
  step_not_in_graph: 'The run points at a step the published workflow does not contain.',
  timer_misconfigured: 'The timer step has no valid duration or no on-expiry transition.',
  no_group_member: 'The group this step asks has no member.',
  await_timed_out: 'Nobody answered before the deadline.',
  effect_threw: 'The step failed.',
  step_timeout: 'The step took longer than its time budget.',
  resume_no_current_step: 'The run could not be resumed.',
  max_steps_exceeded: 'The run exceeded its step budget.',
  action_auth_required: 'The service needs a new sign-in.',
  action_unreachable: 'The service did not answer.',
  action_outcome_unknown: 'The service did not confirm whether the call took effect.',
  action_refused: 'The call was refused before it reached the service.',
  action_tool_error: 'The service answered with an error.',
  action_plugin_error: 'The plugin action failed.',
  action_result_invalid: 'The action returned a result that does not match its declared shape.',
  start_failed: 'The scheduled start failed.',
  trigger_cycle: 'The workflow was not started: it is already part of the chain of workflows that led here.',
  trigger_chain_too_deep: 'The workflow was not started: the chain of workflows that led here is already at its maximum depth.',
  trigger_rate_limited: 'The workflow was not started: the workflow before it started it too often in the last hour.',
  discretion_refused: 'The step was refused: what the run holds may not go where this step sends it.',
};

export function runErrorSentence(code: ConductorRunErrorCode): string {
  return RUN_ERROR_SENTENCES[code];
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
  const refused = discretionRefusal(err, detail);
  if (refused) return refused;
  const timedOut = err instanceof Error && err.name === 'StepTimeoutError';
  // ADR-0404 — a failed agent turn arrives as a `ChatTurnError` whose message
  // is a fixed sentence. This record is the administrator's, so it keeps the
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

/**
 * ADR 0438 — a refused flow of the run (`RunDiscretionRefusedError`, told apart
 * by name like `StepTimeoutError`). Its detail carries the egress, the target
 * and the label ids with their reasons; never content.
 */
function discretionRefusal(err: unknown, detail?: JsonObject): ConductorRunError | null {
  if (!(err instanceof Error) || err.name !== 'RunDiscretionRefusedError') return null;
  const typed = err as Error & { egress?: unknown; target?: unknown; violations?: unknown };
  const violations = Array.isArray(typed.violations)
    ? typed.violations.filter((v): v is string => typeof v === 'string')
    : [];
  return runError('discretion_refused', runErrorSentence('discretion_refused'), {
    ...(detail ?? {}),
    ...(typeof typed.egress === 'string' ? { egress: typed.egress } : {}),
    ...(typeof typed.target === 'string' ? { target: typed.target } : {}),
    violations,
  });
}
