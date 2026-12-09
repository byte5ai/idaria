// ADR 0417 — reading, storing and expiring the typed result of a workflow action
// (`workflowActionResult@1`, contract in `@idaria/plugin-api`).
//
// A plugin's `structured` value is untrusted data. `parseWorkflowActionResult` checks
// it and builds a FRESH object from the known fields only: a key the contract does
// not name is dropped, never stored, because anything outside the named person
// fields would outlive the retention. `removePersonalData` is what the retention
// sweep writes back; it is idempotent.

import type { JsonObject } from '@idaria/conductor-core';
import {
  WORKFLOW_ACTION_RESULT_KIND,
  WORKFLOW_ITEM_STATUSES,
  WORKFLOW_MESSAGE_OUTCOMES,
  type WorkflowActionResult,
  type WorkflowItemStatus,
  type WorkflowMessageOutcome,
  type WorkflowResultHistoryEntry,
  type WorkflowResultItem,
  type WorkflowResultItemField,
  type WorkflowResultMessage,
  type WorkflowResultSummaryEntry,
  type WorkflowResultText,
} from '@idaria/plugin-api';

export { WORKFLOW_ACTION_RESULT_KIND };

export const MAX_SUMMARY_ENTRIES = 20;
export const MAX_ITEMS = 2000;
export const MAX_MESSAGES = 2000;
export const MAX_ITEM_FIELDS = 20;
export const MAX_HISTORY_ENTRIES = 50;
export const MAX_ITEM_IDS_PER_MESSAGE = 200;
/** Stored size of one result as JSON (ADR 0417): 256 KiB. */
export const MAX_RESULT_BYTES = 256 * 1024;

/** String bounds of ADR 0417: a longer value makes the result invalid, never cut. */
const MAX_ID = 200;
const MAX_LABEL = 120;
const MAX_ADDRESS = 320;
const MAX_SUBJECT = 300;
const MAX_FIELD_VALUE = 500;
const MAX_HISTORY_TEXT = 1000;
const MAX_MESSAGE_TEXT = 8000;
const MAX_URL = 2000;
const MAX_INSTANT = 40;
/** ISO-8601 date or date-time (`Date.parse` alone also takes "Dec 1 2026"). */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

const LOWER_SNAKE = /^[a-z][a-z0-9_]{0,63}$/;
/** A locale key of a label: language, optional script, optional region (`en`, `de`,
 *  `pt-BR`, `zh-Hant-TW`, `es-419`); at most 12 characters, so a key carries no data. */
const LOCALE_KEY = /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?$/;
/** Most locales one display text carries. */
export const MAX_TEXT_LOCALES = 16;
const TONES = ['success', 'warning', 'danger', 'neutral'] as const;
const FIELD_KINDS = ['date', 'money', 'text'] as const;
const MODES = ['report', 'live'] as const;

/** What the kernel stores per action execution in `conductor_run_steps.result`. */
export interface StoredActionResult {
  kind: typeof WORKFLOW_ACTION_RESULT_KIND;
  data: WorkflowActionResult;
}

export type ParseOutcome = { ok: true; value: WorkflowActionResult } | { ok: false; problem: string };

class ResultProblem extends Error {}

function fail(problem: string): never {
  throw new ResultProblem(problem);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown, where: string, max: number): string {
  if (typeof value !== 'string' || value.trim().length === 0) fail(`${where} must be a non-empty string`);
  if (value.length > max) fail(`${where} is longer than ${String(max)} characters`);
  return value;
}

function optionalText(value: unknown, where: string, max: number): string | undefined {
  return value === undefined ? undefined : text(value, where, max);
}

/**
 * ADR 0434 — a label (`WorkflowResultText`): a non-empty string, or a locale map with a
 * non-empty `en` and language-tag keys, every entry within `max`. The map is rebuilt
 * from its entries; a key that is no language tag makes the result invalid instead
 * of being stored, because a free key could carry a name past the retention. The
 * problem never repeats a key or a value.
 */
function displayText(value: unknown, where: string, max: number): WorkflowResultText {
  if (typeof value === 'string') return text(value, where, max);
  if (!isRecord(value)) fail(`${where} must be a string or an { en, ... } locale map`);
  const entries = Object.entries(value);
  if (entries.length > MAX_TEXT_LOCALES) fail(`${where} has more than ${String(MAX_TEXT_LOCALES)} locales`);
  const map: Record<string, string> = {};
  entries.forEach(([locale, entry], index) => {
    if (!LOCALE_KEY.test(locale)) fail(`${where} has a locale key that is no language tag`);
    map[locale] = text(entry, `${where} locale ${String(index + 1)}`, max);
  });
  // Checked on the rebuilt map: a non-enumerable `en` on the input would not be in it.
  if (!Object.hasOwn(map, 'en')) fail(`${where} must carry an 'en' entry`);
  return map as WorkflowResultText;
}

function code(value: unknown, where: string): string {
  if (typeof value !== 'string' || !LOWER_SNAKE.test(value)) fail(`${where} must be a lower_snake code`);
  return value;
}

function instant(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.length > MAX_INSTANT || !ISO_INSTANT.test(value) || Number.isNaN(Date.parse(value))) {
    fail(`${where} must be an ISO-8601 instant`);
  }
  return value;
}

function optionalInstant(value: unknown, where: string): string | undefined {
  return value === undefined ? undefined : instant(value, where);
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], where: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    fail(`${where} must be one of ${allowed.join(', ')}`);
  }
  return value as T;
}

function list(value: unknown, where: string, max: number): unknown[] {
  if (!Array.isArray(value)) fail(`${where} must be an array`);
  if (value.length > max) fail(`${where} has more than ${String(max)} entries`);
  return value;
}

/** Only absolute http(s) links: a `javascript:` URL in an admin view is a script. */
function url(value: unknown, where: string): string {
  const raw = text(value, where, MAX_URL);
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    fail(`${where} must be an absolute URL`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') fail(`${where} must be an http(s) URL`);
  return raw;
}

/** Builds a new object without the keys whose value is `undefined`. */
function compact<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

function parseSummary(value: unknown): WorkflowResultSummaryEntry[] {
  const keys = new Set<string>();
  return list(value, 'summary', MAX_SUMMARY_ENTRIES).map((raw, i) => {
    const where = `summary[${String(i)}]`;
    if (!isRecord(raw)) fail(`${where} must be an object`);
    const key = code(raw.key, `${where}.key`);
    if (keys.has(key)) fail(`${where}.key is not unique`);
    keys.add(key);
    const numeric = raw.value;
    if (typeof numeric !== 'number' || !Number.isFinite(numeric) || numeric < 0) {
      fail(`${where}.value must be a finite number >= 0`);
    }
    return compact({
      key,
      label: displayText(raw.label, `${where}.label`, MAX_LABEL),
      value: numeric,
      tone: raw.tone === undefined ? undefined : oneOf(raw.tone, TONES, `${where}.tone`),
    });
  });
}

function parseField(raw: unknown, where: string): WorkflowResultItemField {
  if (!isRecord(raw)) fail(`${where} must be an object`);
  return compact({
    key: code(raw.key, `${where}.key`),
    label: displayText(raw.label, `${where}.label`, MAX_LABEL),
    value: text(raw.value, `${where}.value`, MAX_FIELD_VALUE),
    kind: raw.kind === undefined ? undefined : oneOf(raw.kind, FIELD_KINDS, `${where}.kind`),
  });
}

function parseHistory(raw: unknown, where: string): WorkflowResultHistoryEntry {
  if (!isRecord(raw)) fail(`${where} must be an object`);
  return compact({
    at: instant(raw.at, `${where}.at`),
    status: raw.status === undefined ? undefined : oneOf(raw.status, WORKFLOW_ITEM_STATUSES, `${where}.status`),
    text: optionalText(raw.text, `${where}.text`, MAX_HISTORY_TEXT),
  });
}

/** An address as the purge compares it (JS and Postgres alike): trimmed, lower case. */
function normalizedAddress(value: string): string {
  return value.trim().toLowerCase();
}

function parsePerson(raw: unknown, where: string): WorkflowResultItem['person'] {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) fail(`${where} must be an object`);
  const email = optionalText(raw.email, `${where}.email`, MAX_ADDRESS);
  return compact({
    name: optionalText(raw.name, `${where}.name`, MAX_ADDRESS),
    email: email === undefined ? undefined : normalizedAddress(email),
  });
}

function parseItem(raw: unknown, i: number): WorkflowResultItem {
  const where = `items[${String(i)}]`;
  if (!isRecord(raw)) fail(`${where} must be an object`);
  const status = oneOf<WorkflowItemStatus>(raw.status, WORKFLOW_ITEM_STATUSES, `${where}.status`);
  const reason = raw.reason === undefined ? undefined : code(raw.reason, `${where}.reason`);
  if (status === 'unreachable' && reason === undefined) fail(`${where}.reason is required for status unreachable`);
  let link: WorkflowResultItem['link'];
  if (raw.link !== undefined) {
    if (!isRecord(raw.link)) fail(`${where}.link must be an object`);
    link = { label: displayText(raw.link.label, `${where}.link.label`, MAX_LABEL), url: url(raw.link.url, `${where}.link.url`) };
  }
  return compact({
    id: text(raw.id, `${where}.id`, MAX_ID),
    subject: text(raw.subject, `${where}.subject`, MAX_SUBJECT),
    status,
    statusAt: optionalInstant(raw.statusAt, `${where}.statusAt`),
    reason,
    person: parsePerson(raw.person, `${where}.person`),
    fields:
      raw.fields === undefined
        ? undefined
        : list(raw.fields, `${where}.fields`, MAX_ITEM_FIELDS).map((f, j) => parseField(f, `${where}.fields[${String(j)}]`)),
    history:
      raw.history === undefined
        ? undefined
        : list(raw.history, `${where}.history`, MAX_HISTORY_ENTRIES).map((h, j) =>
            parseHistory(h, `${where}.history[${String(j)}]`),
          ),
    link,
  });
}

function parseMessage(raw: unknown, i: number): WorkflowResultMessage {
  const where = `messages[${String(i)}]`;
  if (!isRecord(raw)) fail(`${where} must be an object`);
  return compact({
    id: optionalText(raw.id, `${where}.id`, MAX_ID),
    // An address is normalised like `person.email`; a display name keeps its case.
    to: ((to) => (to.includes('@') ? normalizedAddress(to) : to.trim()))(text(raw.to, `${where}.to`, MAX_ADDRESS)),
    channel: code(raw.channel, `${where}.channel`),
    agent: optionalText(raw.agent, `${where}.agent`, MAX_ID),
    at: instant(raw.at, `${where}.at`),
    outcome: oneOf<WorkflowMessageOutcome>(raw.outcome, WORKFLOW_MESSAGE_OUTCOMES, `${where}.outcome`),
    code: raw.code === undefined ? undefined : code(raw.code, `${where}.code`),
    notBefore: optionalInstant(raw.notBefore, `${where}.notBefore`),
    text: optionalText(raw.text, `${where}.text`, MAX_MESSAGE_TEXT),
    itemIds:
      raw.itemIds === undefined
        ? undefined
        : list(raw.itemIds, `${where}.itemIds`, MAX_ITEM_IDS_PER_MESSAGE).map((id, j) =>
            text(id, `${where}.itemIds[${String(j)}]`, MAX_ID),
          ),
  });
}

/** Checks a plugin's `structured.data` against `workflowActionResult@1`. Never throws. */
export function parseWorkflowActionResult(data: unknown): ParseOutcome {
  try {
    if (!isRecord(data)) fail('result must be an object');
    const value = compact<WorkflowActionResult>({
      mode: data.mode === undefined ? undefined : oneOf(data.mode, MODES, 'mode'),
      summary: parseSummary(data.summary),
      items: list(data.items, 'items', MAX_ITEMS).map(parseItem),
      messages: data.messages === undefined ? undefined : list(data.messages, 'messages', MAX_MESSAGES).map(parseMessage),
    });
    const bytes = Buffer.byteLength(JSON.stringify(value), 'utf8');
    if (bytes > MAX_RESULT_BYTES) fail(`result is ${String(bytes)} bytes, more than ${String(MAX_RESULT_BYTES)}`);
    return { ok: true, value };
  } catch (err) {
    if (err instanceof ResultProblem) return { ok: false, problem: err.message };
    throw err;
  }
}

/** `summary` as the `{ key: value }` map that goes into `ctx.steps.<id>.counts`. */
export function summaryCounts(result: WorkflowActionResult): Record<string, number> {
  return Object.fromEntries(result.summary.map((entry) => [entry.key, entry.value]));
}

/** A position without its person fields; its id becomes its number (1-based). */
function strippedItem(item: WorkflowResultItem, index: number): WorkflowResultItem {
  return compact<WorkflowResultItem>({
    id: String(index + 1),
    subject: '',
    status: item.status,
    statusAt: item.statusAt,
    reason: item.reason,
    history: item.history?.map((h) => compact<WorkflowResultHistoryEntry>({ at: h.at, status: h.status })),
  });
}

/** A message without its person fields. */
function strippedMessage(m: WorkflowResultMessage): WorkflowResultMessage {
  return compact<WorkflowResultMessage>({
    to: '',
    channel: m.channel,
    agent: m.agent,
    at: m.at,
    outcome: m.outcome,
    code: m.code,
    notBefore: m.notBefore,
  });
}

/**
 * The result after its retention: `mode`, `summary` and the status of each position
 * and message stay; every person field goes, and a position's id becomes its number.
 */
export function removePersonalData(result: WorkflowActionResult): WorkflowActionResult {
  return compact<WorkflowActionResult>({
    mode: result.mode,
    summary: result.summary,
    items: result.items.map(strippedItem),
    messages: result.messages?.map(strippedMessage),
  });
}

/** What a user purge changed in one result. */
export interface PersonRemoval {
  data: WorkflowActionResult;
  /** Positions whose `person.email` is one of the addresses. */
  positions: number;
  /** Messages sent to one of the addresses or covering one of those positions. */
  messages: number;
}

/**
 * ADR 0186 / ADR 0417 — a user purge: the positions whose `person.email` is one of
 * `emails` (lower-cased) lose their person fields, and so do the messages whose `to`
 * is one of the addresses or that cover one of those positions. Everyone else's
 * entries stay as they are. Nothing changed = the input object, counts 0.
 */
export function removePersonFromResult(result: WorkflowActionResult, emails: ReadonlySet<string>): PersonRemoval {
  const hit = (item: WorkflowResultItem): boolean =>
    typeof item.person?.email === 'string' && emails.has(item.person.email.toLowerCase());
  const hitIds = new Set(result.items.filter(hit).map((item) => item.id));
  const coversHit = (m: WorkflowResultMessage): boolean =>
    m.to !== '' && (emails.has(m.to.toLowerCase()) || (m.itemIds ?? []).some((id) => hitIds.has(id)));
  const positions = hitIds.size === 0 ? 0 : result.items.filter(hit).length;
  const messages = (result.messages ?? []).filter(coversHit).length;
  if (positions === 0 && messages === 0) return { data: result, positions: 0, messages: 0 };
  return {
    data: compact<WorkflowActionResult>({
      mode: result.mode,
      summary: result.summary,
      items: result.items.map((item, i) => (hit(item) ? strippedItem(item, i) : item)),
      messages: result.messages?.map((m) => (coversHit(m) ? strippedMessage(m) : m)),
    }),
    positions,
    messages,
  };
}

/** The stored result as JSON for the `result` column. */
export function storedActionResultJson(result: StoredActionResult): JsonObject {
  return result as unknown as JsonObject;
}
