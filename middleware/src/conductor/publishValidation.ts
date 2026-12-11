import { canonicalTimeZone, isTemplateExpression, validate } from '@idaria/conductor-core';
import type { KnownRefs, ValidationError, ValidationResult, WorkflowGraph } from '@idaria/conductor-core';
import type { PoolClient } from 'pg';

import { isUuid } from '../http/uuidParam.js';
import { checkCronSchedule, UTC_ZONE } from '../scheduler/zonedCron.js';
import type { ConductorRouterDeps } from './routes.js';
import { WEBHOOK_POST_ACTION_ID, webhookPostInputError } from './webhookPostAction.js';
import { workflowTriggerPublishFindings } from './workflowTriggerPublish.js';

export interface PublishKnownRefs extends KnownRefs {
  requiredActionInputs?: ReadonlyMap<string, readonly string[]>;
}

/**
 * #2566 (ADR 0240) — the Conductor polls schedules once a minute, so a pattern that fires more
 * often could never run as written.
 */
export const CONDUCTOR_CRON_MIN_GAP_SECONDS = 60;

/**
 * #2566 — every cron trigger passes the one schedule check of ADR 0240 before the publish stores
 * it. Before, `scheduleStore.reconcileOnClient` dropped a pattern that `isValidCron` refused
 * without a word, and accepted ones the check refuses (`?`, a pattern that fires once).
 */
function cronTriggerErrors(graph: WorkflowGraph, now: Date): ValidationError[] {
  const errors: ValidationError[] = [];
  for (const trigger of graph.triggers ?? []) {
    if (trigger.kind !== 'cron') continue;
    const cron = typeof trigger.cron === 'string' ? trigger.cron.trim() : '';
    if (!cron) {
      errors.push({ code: 'invalid_cron', message: `cron trigger '${trigger.id}' has no cron pattern`, nodeIds: [trigger.id] });
      continue;
    }
    // `validate` already refused an unknown zone; the store keeps the canonical name.
    const zone = trigger.timezone === undefined ? UTC_ZONE : (canonicalTimeZone(trigger.timezone) ?? trigger.timezone);
    const check = checkCronSchedule(cron, zone, now, {
      minGapSeconds: CONDUCTOR_CRON_MIN_GAP_SECONDS,
    });
    if (!check.ok) {
      errors.push({ code: 'invalid_cron', message: `cron trigger '${trigger.id}' (${check.code}): ${check.message}`, nodeIds: [trigger.id] });
    }
  }
  return errors;
}

export async function validatePublishGraph(
  graph: WorkflowGraph,
  deps: Pick<ConductorRouterDeps, 'templateKnownRefs' | 'isOperatorAccountId' | 'publishedWorkflowGraphs'>,
  now: Date = new Date(),
  /** ADR 0435 — the slug being published, for the own-slug and cycle checks of a
   *  `workflow` trigger. Absent (a builder draft, a template preview): those are skipped. */
  opts: { slug?: string } = {},
): Promise<ValidationResult> {
  const knownRefs = await deps.templateKnownRefs?.();
  const result = validate(graph, knownRefs);
  if (!result.ok) return result;
  result.errors.push(...cronTriggerErrors(graph, now));
  const published = graph.triggers?.some((tr) => tr.kind === 'workflow') ? await deps.publishedWorkflowGraphs?.() : undefined;
  const triggerFindings = workflowTriggerPublishFindings(graph, opts.slug, published);
  result.errors.push(...triggerFindings.errors);
  if (triggerFindings.warnings.length > 0) result.warnings = [...(result.warnings ?? []), ...triggerFindings.warnings];

  const accountIds = new Map<string, Promise<boolean>>();
  for (const step of graph.steps) {
    if (step.kind === 'action' && step.actionId === WEBHOOK_POST_ACTION_ID) {
      const url = step.input?.url;
      // A run token may supply the URL later. The action validates that value at dispatch.
      const error = typeof url === 'string' && isTemplateExpression(url) ? null : webhookPostInputError(step.input);
      if (error) {
        result.errors.push({ code: 'invalid_action_input', message: `step '${step.id}': ${error}`, nodeIds: [step.id] });
      }
    }
    if (step.kind === 'action' && step.actionId) {
      const required = knownRefs?.requiredActionInputs?.get(step.actionId) ?? [];
      const missing = required.filter((key) => !Object.hasOwn(step.input ?? {}, key));
      if (missing.length > 0) {
        result.errors.push({
          code: 'invalid_action_input',
          message: `step '${step.id}' is missing required action inputs: ${missing.join(', ')}`,
          nodeIds: [step.id],
        });
      }
    }
    const principal = step.kind === 'human' ? step.human?.principal : undefined;
    if (principal?.kind !== 'user' || !deps.isOperatorAccountId || !isUuid(principal.ref.trim())) continue;
    // A Teams directory object ID can also be a UUID. Only reject IDs from our account table.
    const id = principal.ref.trim().toLowerCase();
    let account = accountIds.get(id);
    if (!account) {
      account = deps.isOperatorAccountId(id);
      accountIds.set(id, account);
    }
    if (await account) {
      result.errors.push({
        code: 'invalid_user_ref',
        message: `human step '${step.id}' uses an operator account ID; choose a person from the channel directory or use their email address`,
        nodeIds: [step.id],
      });
    }
  }
  return { ...result, ok: result.errors.length === 0 };
}

export class PublishGroupUnavailableError extends Error {
  constructor(readonly errors: ValidationError[]) {
    super('a referenced group disappeared during publish');
  }
}

/** Hold referenced groups until the active-version write commits, against group deletion. */
export async function lockPublishedGroups(client: PoolClient, graph: WorkflowGraph): Promise<void> {
  const steps = graph.steps.filter((step) => step.kind === 'human' && step.human?.principal.kind === 'group');
  if (steps.length === 0) return;
  const keys = [...new Set(steps.map((step) => step.human!.principal.ref))];
  const { rows } = await client.query<{ key: string }>(
    'SELECT key FROM conductor_groups WHERE key = ANY($1::text[]) ORDER BY key FOR KEY SHARE',
    [keys],
  );
  const live = new Set(rows.map((row) => row.key));
  const errors = steps.flatMap((step): ValidationError[] => {
    const key = step.human!.principal.ref;
    return live.has(key) ? [] : [{ code: 'unknown_group_ref', message: `step '${step.id}' references unknown group '${key}'`, nodeIds: [step.id] }];
  });
  if (errors.length > 0) throw new PublishGroupUnavailableError(errors);
}
