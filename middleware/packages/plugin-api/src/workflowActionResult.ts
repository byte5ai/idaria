/**
 * ADR 0417 — the typed result of a workflow action (`workflowActionResult@1`).
 *
 * A capability that a Conductor workflow calls as an action step
 * (`deterministic_action: true`) can declare in its manifest that its handler
 * reports positions in a fixed form:
 *
 * ```yaml
 * capabilities:
 *   - id: pleo_send_reminders
 *     deterministic_action: true
 *     output_schema: workflowActionResult@1
 * ```
 *
 * The handler then returns `{ output, structured: { kind:
 * WORKFLOW_ACTION_RESULT_KIND, data: WorkflowActionResult } }`. The kernel keeps
 * `structured` with the run step (the run view shows counts, positions and
 * messages) and puts only `mode` and the counts of `summary` into the run
 * context. `output` stays what it always was: the hand-over to later steps
 * (`{{steps.<id>.data.…}}`). It must not carry person data, because the run
 * context feeds later prompts and has no retention.
 *
 * A declared capability that returns no `structured`, another `kind`, or data
 * that breaks this contract fails its step. Without the declaration the kernel
 * ignores `structured`, as before.
 *
 * Person fields (marked below) are removed from stored results after the
 * workflow's retention (`graph.retention.personalDataDays`, default 90 days);
 * `summary` and the status fields stay. There are no free-form fields on an
 * item: anything a plugin adds outside these names would outlive the retention.
 */

/** `structured.kind` of a typed workflow action result, and the manifest value of `output_schema`. */
export const WORKFLOW_ACTION_RESULT_KIND = 'workflowActionResult@1';

/** The closed status vocabulary of a position (ADR 0417). Identifiers, not display
 *  text: the operator UI shows them in the reader's language. */
export const WORKFLOW_ITEM_STATUSES = [
  'open',
  'reminded',
  'second_reminder',
  'escalated',
  'resolved',
  'unreachable',
  'no_receipt',
] as const;

export type WorkflowItemStatus = (typeof WORKFLOW_ITEM_STATUSES)[number];

/** Outcome of a message an action sent or would send; the vocabulary of ADR 0420. */
export const WORKFLOW_MESSAGE_OUTCOMES = [
  'delivered',
  'would_deliver',
  'deferred',
  'refused',
  'unreachable',
] as const;

export type WorkflowMessageOutcome = (typeof WORKFLOW_MESSAGE_OUTCOMES)[number];

/**
 * ADR 0434 — a label in a result, in the shape of ADR-0132's `LocalizedText`: a plain
 * string, which reads as English, or a locale map with a required `en` entry,
 * e.g. `{ en: 'reminded', de: 'erinnert' }`. Keys are language tags of language,
 * optional script and optional region (`de`, `pt-BR`, `zh-Hant-TW`, `es-419`);
 * the operator UI shows the reader's locale and falls back to `en`.
 */
export type WorkflowResultText = string | WorkflowResultTextMap;

/** The locale map of {@link WorkflowResultText}. Every entry is a non-empty string. */
export interface WorkflowResultTextMap {
  readonly en: string;
  readonly [locale: string]: string;
}

/** One count of a step, e.g. `{ key: 'open', label: { en: 'open', de: 'offen' }, value: 3, tone: 'warning' }`. */
export interface WorkflowResultSummaryEntry {
  /** lower_snake; also the key of `ctx.steps.<id>.counts`. */
  readonly key: string;
  /** What the count is called; at most 120 characters per locale. A plain string
   *  is shown in every locale, so a plugin that knows its readers' languages sends
   *  a locale map (ADR 0434). */
  readonly label: WorkflowResultText;
  /** A finite number ≥ 0. */
  readonly value: number;
  readonly tone?: 'success' | 'warning' | 'danger' | 'neutral';
}

/** One labelled value of a position, e.g. the amount. Person field. */
export interface WorkflowResultItemField {
  readonly key: string;
  /** What the value is, e.g. `{ en: 'Amount', de: 'Betrag' }`; at most 120 characters per locale. */
  readonly label: WorkflowResultText;
  readonly value: string;
  readonly kind?: 'date' | 'money' | 'text';
}

/** One past state of a position. `text` is a person field. */
export interface WorkflowResultHistoryEntry {
  /** ISO-8601. */
  readonly at: string;
  readonly status?: WorkflowItemStatus;
  readonly text?: string;
}

/** One position the action looked at, e.g. one expense without a receipt. */
export interface WorkflowResultItem {
  /** Stable across runs (e.g. the expense id). Person field: replaced by the
   *  position number after the retention. */
  readonly id: string;
  /** What a person reads in the row, e.g. "Lufthansa · 412,30 € · 03.12.2026". Person field. */
  readonly subject: string;
  readonly status: WorkflowItemStatus;
  /** ISO-8601 instant the status was reached. */
  readonly statusAt?: string;
  /** lower_snake; required for `unreachable` (e.g. `user_not_found`, `no_email`). */
  readonly reason?: string;
  /** Person field. */
  readonly person?: { readonly name?: string; readonly email?: string };
  /** Person field. At most 20. */
  readonly fields?: readonly WorkflowResultItemField[];
  /** Oldest first. At most 50. */
  readonly history?: readonly WorkflowResultHistoryEntry[];
  /** Person field. `label` at most 120 characters per locale. */
  readonly link?: { readonly label: WorkflowResultText; readonly url: string };
}

/** One message the action sent, or would send in report mode. */
export interface WorkflowResultMessage {
  /** E.g. the send's idempotency key. Person field. */
  readonly id?: string;
  /** Display name or address of the recipient. Person field. */
  readonly to: string;
  /** Channel type, e.g. `teams`. */
  readonly channel: string;
  /** Slug of the agent that speaks. */
  readonly agent?: string;
  /** ISO-8601. */
  readonly at: string;
  readonly outcome: WorkflowMessageOutcome;
  /** lower_snake code of the outcome (ADR 0420 refusal, deferral and unreachable codes). */
  readonly code?: string;
  /** ISO-8601; for `deferred`. */
  readonly notBefore?: string;
  /** The full message text. Person field. */
  readonly text?: string;
  /** Ids of the positions the message covers. Person field. */
  readonly itemIds?: readonly string[];
}

/** `structured.data` of a `workflowActionResult@1` result. */
export interface WorkflowActionResult {
  /** `report`: nothing was sent, messages carry `would_deliver`. */
  readonly mode?: 'report' | 'live';
  /** At most 20 entries, unique keys. */
  readonly summary: readonly WorkflowResultSummaryEntry[];
  /** At most 2000. */
  readonly items: readonly WorkflowResultItem[];
  /** At most 2000. */
  readonly messages?: readonly WorkflowResultMessage[];
}
