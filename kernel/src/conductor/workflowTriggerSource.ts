import type { JsonObject, JsonValue } from '@idaria/conductor-core';

/**
 * ADR 0435 — the channel origin a chain of follow-ups carries: the channel event that
 * started its first run and the agent that event was addressed to (null when that
 * agent could not be resolved). Resolved once at the first hop, copied unchanged.
 */
export interface WorkflowTriggerOrigin {
  eventId: string;
  addressedAgent: string | null;
}

/**
 * ADR 0435 — `conductor_runs.trigger_source` of a run a `workflow` trigger started.
 * Written by the kernel only (`workflowCompletionRouter.ts`); no payload reaches it.
 */
export interface WorkflowTriggerSource {
  sourceRunId: string;
  sourceWorkflowId: string;
  sourceWorkflowSlug: string;
  /** #2669 — the workflow this follow-up runs; with `sourceRunId` the unique key of
   *  conductor migration 0020. Absent on follow-ups written before it. */
  targetWorkflowId?: string;
  outcome: 'completed' | 'failed';
  triggerId: string;
  /** 1 for the first follow-up of a chain. */
  depth: number;
  /** The workflow ids before this run, first run first. */
  chain: string[];
  origin: WorkflowTriggerOrigin | null;
}

function isObject(value: JsonValue | null | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readOrigin(value: JsonValue | undefined): WorkflowTriggerOrigin | null | undefined {
  if (value === null) return null;
  if (!isObject(value) || typeof value.eventId !== 'string' || value.eventId === '') return undefined;
  const agent = value.addressedAgent;
  if (agent !== null && (typeof agent !== 'string' || agent === '')) return undefined;
  return { eventId: value.eventId, addressedAgent: agent };
}

/**
 * The follow-up record of a `workflow` run, or null when the stored value does not
 * have that shape. Callers treat null as the strictest reading (no further follow-up,
 * no agent step on an unknown origin) — never as "no chain".
 */
export function readWorkflowTriggerSource(value: JsonValue | null): WorkflowTriggerSource | null {
  if (!isObject(value)) return null;
  const { sourceRunId, sourceWorkflowId, sourceWorkflowSlug, targetWorkflowId, outcome, triggerId, depth, chain } = value;
  const origin = readOrigin(value.origin);
  if (
    typeof sourceRunId !== 'string' ||
    typeof sourceWorkflowId !== 'string' ||
    typeof sourceWorkflowSlug !== 'string' ||
    (targetWorkflowId !== undefined && typeof targetWorkflowId !== 'string') ||
    (outcome !== 'completed' && outcome !== 'failed') ||
    typeof triggerId !== 'string' ||
    typeof depth !== 'number' ||
    !Number.isInteger(depth) ||
    depth < 1 ||
    !Array.isArray(chain) ||
    !chain.every((id) => typeof id === 'string') ||
    origin === undefined
  ) {
    return null;
  }
  return {
    sourceRunId,
    sourceWorkflowId,
    sourceWorkflowSlug,
    ...(typeof targetWorkflowId === 'string' ? { targetWorkflowId } : {}),
    outcome,
    triggerId,
    depth,
    chain: chain as string[],
    origin,
  };
}

/**
 * The origin the step rule applies to an agent step of a `workflow` run
 * (`assertChannelOriginAllows`): the stored origin, null for a chain that did not
 * begin on a channel, and — for a record that cannot be read — an origin whose agent
 * is unknown, so every agent step is refused rather than run on a guess (ADR 0127).
 */
export function workflowRunOrigin(triggerSource: JsonValue | null): WorkflowTriggerOrigin | null {
  const source = readWorkflowTriggerSource(triggerSource);
  if (!source) return { eventId: 'unknown', addressedAgent: null };
  return source.origin;
}
