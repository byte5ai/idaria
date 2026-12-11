// ADR-0420 — the request (`permissions.direct_messages` in a manifest) and the
// administrator's answer to it (the policy of a grant), as the kernel validates
// them.
//
// Three readers, one validator each way:
//   - the manifest loader reads the declaration; a malformed one is dropped
//     with a warning (one capability fewer, never one more);
//   - the consent route reads the administrator's policy in snake_case and refuses
//     anything it cannot validate (400, nothing written);
//   - the send path reads the stored policy back and treats a row it cannot
//     validate as "nothing granted" (fail closed).

import type {
  AdminDirectSendPolicy,
  AdminDirectSendRecipients,
  AdminDirectSendWeekday,
  AdminDirectSendWindow,
} from '@idaria/plugin-api';
import { isTurnTimeZone } from '@idaria/orchestrator';

import { minutesOfWallTime } from './deliveryWindow.js';

/** Delivered messages per recipient, agent and day when the administrator sets none. */
export const DAILY_LIMIT_PER_RECIPIENT_DEFAULT = 1;
/** Highest per-recipient daily limit an administrator can set. */
export const DAILY_LIMIT_PER_RECIPIENT_MAX = 5;
/** Highest total of messages per grant and local day. */
export const DAILY_LIMIT_TOTAL_MAX = 2000;
/** Messages per grant and minute when the administrator sets none. */
export const RATE_PER_MINUTE_DEFAULT = 30;
/** Highest rate an administrator can set (Teams throttles bots well above this). */
export const RATE_PER_MINUTE_MAX = 120;
/** Most people a `list` grant names. */
export const MAX_LISTED_RECIPIENTS = 1000;
/** Most agents one grant names. */
export const MAX_GRANTED_AGENTS = 20;
/** Most channel types one declaration names. */
const MAX_DECLARED_CHANNELS = 8;
/** Longest reason text of a declaration. */
const MAX_REASON_LENGTH = 500;
/** Window used when granting without one: Monday–Friday 09:00–17:00. */
const DEFAULT_WINDOW_HOURS = { from: '09:00', until: '17:00' } as const;
const DEFAULT_WEEKDAYS: readonly AdminDirectSendWeekday[] = [1, 2, 3, 4, 5];

const CHANNEL_TYPE_SHAPE = /^[a-z][a-z0-9_-]{0,63}$/;
const AGENT_SLUG_SHAPE = /^[a-z0-9][a-z0-9_-]{0,99}$/i;
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `permissions.direct_messages` of a manifest, as the loader keeps it. */
export interface DirectMessagesDeclaration {
  readonly channels: readonly string[];
  /** Shown to the administrator next to the policy editor. */
  readonly reason: string;
}

/**
 * The policy of a grant as the kernel applies it: the contract's
 * {@link AdminDirectSendPolicy}, including its two volume bounds (a total
 * per grant and day, a rate per minute).
 */
export type DirectMessagePolicy = AdminDirectSendPolicy;

export function isChannelTypeId(value: unknown): value is string {
  return typeof value === 'string' && CHANNEL_TYPE_SHAPE.test(value);
}

export function isAgentSlug(value: unknown): value is string {
  return typeof value === 'string' && AGENT_SLUG_SHAPE.test(value);
}

export function isPersonId(value: unknown): value is string {
  return typeof value === 'string' && UUID_SHAPE.test(value);
}

/**
 * Shape-validate `permissions.direct_messages`. Anything malformed drops the
 * whole declaration with a warning; a channel entry that is not a channel
 * type id is dropped alone. `null` = the plugin does not ask.
 */
export function parseDirectMessagesDeclaration(
  raw: unknown,
  pluginId: string,
  warn: (line: string) => void = (line) => console.warn(line),
): DirectMessagesDeclaration | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    warn(`[catalog] plugin '${pluginId}': permissions.direct_messages must be an object { channels, reason } — ignored.`);
    return null;
  }
  const block = raw as { channels?: unknown; reason?: unknown };
  const reason = typeof block.reason === 'string' ? block.reason.trim() : '';
  if (reason.length === 0 || reason.length > MAX_REASON_LENGTH) {
    warn(
      `[catalog] plugin '${pluginId}': permissions.direct_messages needs a reason (1..${String(MAX_REASON_LENGTH)} characters) the administrator reads — ignored.`,
    );
    return null;
  }
  if (!Array.isArray(block.channels)) {
    warn(`[catalog] plugin '${pluginId}': permissions.direct_messages.channels must be a list of channel types — ignored.`);
    return null;
  }
  const channels: string[] = [];
  for (const entry of block.channels.slice(0, MAX_DECLARED_CHANNELS)) {
    if (isChannelTypeId(entry)) {
      if (!channels.includes(entry)) channels.push(entry);
      continue;
    }
    warn(`[catalog] plugin '${pluginId}': permissions.direct_messages.channels entry ${JSON.stringify(entry)} is not a channel type — ignored.`);
  }
  if (channels.length === 0) {
    warn(`[catalog] plugin '${pluginId}': permissions.direct_messages names no channel type — ignored.`);
    return null;
  }
  return { channels, reason };
}

/** The window granted when the administrator sets none. */
export function defaultWindow(timezone: string): AdminDirectSendWindow {
  return { timezone, weekdays: [...DEFAULT_WEEKDAYS], ...DEFAULT_WINDOW_HOURS };
}

type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

const fail = <T>(error: string): Parsed<T> => ({ ok: false, error });
const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });

function parseWindow(raw: unknown): Parsed<AdminDirectSendWindow> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fail('window must be an object');
  const w = raw as { timezone?: unknown; weekdays?: unknown; from?: unknown; until?: unknown };
  if (!isTurnTimeZone(w.timezone)) return fail('window.timezone must be an IANA time zone');
  if (!Array.isArray(w.weekdays) || w.weekdays.length === 0) {
    return fail('window.weekdays must name at least one day (1 = Monday … 7 = Sunday)');
  }
  const weekdays: AdminDirectSendWeekday[] = [];
  for (const day of w.weekdays) {
    if (typeof day !== 'number' || !Number.isInteger(day) || day < 1 || day > 7) {
      return fail('window.weekdays must hold integers 1..7');
    }
    if (!weekdays.includes(day as AdminDirectSendWeekday)) weekdays.push(day as AdminDirectSendWeekday);
  }
  weekdays.sort((a, b) => a - b);
  if (typeof w.from !== 'string' || typeof w.until !== 'string') return fail('window.from and window.until must be HH:MM');
  const from = minutesOfWallTime(w.from);
  const until = minutesOfWallTime(w.until);
  if (from === undefined || until === undefined) return fail('window.from and window.until must be HH:MM');
  if (until <= from) return fail('window.until must be later than window.from');
  return ok({ timezone: w.timezone, weekdays, from: w.from, until: w.until });
}

function parseRecipients(raw: unknown, personIdsKey: string): Parsed<AdminDirectSendRecipients> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fail('recipients must be an object');
  const r = raw as Record<string, unknown>;
  if (r['mode'] === 'directory') return ok({ mode: 'directory' });
  if (r['mode'] !== 'list') return fail("recipients.mode must be 'list' or 'directory'");
  const ids = r[personIdsKey];
  if (!Array.isArray(ids)) return fail(`recipients.${personIdsKey} must be a list of directory person ids`);
  if (ids.length > MAX_LISTED_RECIPIENTS) {
    return fail(`recipients.${personIdsKey} names more than ${String(MAX_LISTED_RECIPIENTS)} people; grant the directory instead`);
  }
  const personIds: string[] = [];
  for (const id of ids) {
    if (!isPersonId(id)) return fail(`recipients.${personIdsKey} must hold directory person ids`);
    const lower = id.toLowerCase();
    if (!personIds.includes(lower)) personIds.push(lower);
  }
  return ok({ mode: 'list', personIds });
}

function parseLimit(raw: unknown, name: string, fallback: number | undefined, max: number): Parsed<number | undefined> {
  if (raw === undefined || raw === null) return ok(fallback);
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > max) {
    return fail(`${name} must be an integer 1..${String(max)}`);
  }
  return ok(raw);
}

function parseStringList(raw: unknown, name: string, shape: (v: unknown) => v is string, max: number): Parsed<string[]> {
  if (!Array.isArray(raw)) return fail(`${name} must be a list`);
  if (raw.length > max) return fail(`${name} holds more than ${String(max)} entries`);
  const values: string[] = [];
  for (const entry of raw) {
    if (!shape(entry)) return fail(`${name} holds an entry that is not valid: ${JSON.stringify(entry)}`);
    if (!values.includes(entry)) values.push(entry);
  }
  return ok(values);
}

interface PolicyKeys {
  readonly channelTypes: string;
  readonly agents: string;
  readonly personIds: string;
  readonly dailyLimitPerRecipient: string;
  readonly dailyLimitTotal: string;
  readonly ratePerMinute: string;
}

const BODY_KEYS: PolicyKeys = {
  channelTypes: 'channel_types',
  agents: 'agents',
  personIds: 'person_ids',
  dailyLimitPerRecipient: 'daily_limit_per_recipient',
  dailyLimitTotal: 'daily_limit_total',
  ratePerMinute: 'rate_per_minute',
};

const STORED_KEYS: PolicyKeys = {
  channelTypes: 'channelTypes',
  agents: 'agentSlugs',
  personIds: 'personIds',
  dailyLimitPerRecipient: 'dailyLimitPerRecipient',
  dailyLimitTotal: 'dailyLimitTotal',
  ratePerMinute: 'ratePerMinute',
};

function parsePolicy(raw: unknown, keys: PolicyKeys, defaultTimezone: string | undefined): Parsed<DirectMessagePolicy> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fail('the policy must be an object');
  const body = raw as Record<string, unknown>;
  const channelTypes = parseStringList(body[keys.channelTypes], keys.channelTypes, isChannelTypeId, MAX_DECLARED_CHANNELS);
  if (!channelTypes.ok) return channelTypes;
  const agentSlugs = parseStringList(body[keys.agents], keys.agents, isAgentSlug, MAX_GRANTED_AGENTS);
  if (!agentSlugs.ok) return agentSlugs;
  const recipients =
    body['recipients'] === undefined
      ? ok<AdminDirectSendRecipients>({ mode: 'list', personIds: [] })
      : parseRecipients(body['recipients'], keys.personIds);
  if (!recipients.ok) return recipients;
  const perRecipient = parseLimit(
    body[keys.dailyLimitPerRecipient],
    keys.dailyLimitPerRecipient,
    DAILY_LIMIT_PER_RECIPIENT_DEFAULT,
    DAILY_LIMIT_PER_RECIPIENT_MAX,
  );
  if (!perRecipient.ok) return perRecipient;
  const total = parseLimit(body[keys.dailyLimitTotal], keys.dailyLimitTotal, undefined, DAILY_LIMIT_TOTAL_MAX);
  if (!total.ok) return total;
  if (recipients.value.mode === 'directory' && total.value === undefined) {
    return fail(`${keys.dailyLimitTotal} is required when the recipients are the directory`);
  }
  const perMinute = parseLimit(body[keys.ratePerMinute], keys.ratePerMinute, RATE_PER_MINUTE_DEFAULT, RATE_PER_MINUTE_MAX);
  if (!perMinute.ok) return perMinute;
  let window: AdminDirectSendWindow;
  if (body['window'] === undefined && defaultTimezone !== undefined) {
    window = defaultWindow(defaultTimezone);
  } else {
    const parsed = parseWindow(body['window']);
    if (!parsed.ok) return parsed;
    window = parsed.value;
  }
  return ok({
    channelTypes: channelTypes.value,
    agentSlugs: agentSlugs.value,
    recipients: recipients.value,
    dailyLimitPerRecipient: perRecipient.value ?? DAILY_LIMIT_PER_RECIPIENT_DEFAULT,
    ...(total.value !== undefined ? { dailyLimitTotal: total.value } : {}),
    ratePerMinute: perMinute.value ?? RATE_PER_MINUTE_DEFAULT,
    window,
  });
}

/**
 * The administrator's policy from a `PUT …/grants` body (`direct_messages`),
 * snake_case. Absent limits and an absent window take their defaults; an
 * absent recipient list grants nobody.
 */
export function parsePolicyBody(raw: unknown, defaultTimezone: string): Parsed<DirectMessagePolicy> {
  return parsePolicy(raw, BODY_KEYS, defaultTimezone);
}

/** A stored policy (camelCase JSON), or `undefined` when it is not valid. */
export function readStoredPolicy(raw: unknown): DirectMessagePolicy | undefined {
  const parsed = parsePolicy(raw, STORED_KEYS, undefined);
  return parsed.ok ? parsed.value : undefined;
}

/** The policy as the consent surface shows it (snake_case). */
export interface DirectMessagePolicyView {
  readonly channel_types: readonly string[];
  readonly agents: readonly string[];
  readonly recipients: { readonly mode: 'list'; readonly person_ids: readonly string[] } | { readonly mode: 'directory' };
  readonly daily_limit_per_recipient: number;
  readonly daily_limit_total: number | null;
  readonly rate_per_minute: number;
  readonly window: AdminDirectSendWindow;
}

export function policyView(policy: DirectMessagePolicy): DirectMessagePolicyView {
  return {
    channel_types: [...policy.channelTypes],
    agents: [...policy.agentSlugs],
    recipients:
      policy.recipients.mode === 'directory'
        ? { mode: 'directory' }
        : { mode: 'list', person_ids: [...policy.recipients.personIds] },
    daily_limit_per_recipient: policy.dailyLimitPerRecipient,
    daily_limit_total: policy.dailyLimitTotal ?? null,
    rate_per_minute: policy.ratePerMinute,
    window: { ...policy.window, weekdays: [...policy.window.weekdays] },
  };
}

/** The policy narrowed to the channel types a declaration still names. */
export function narrowToDeclaration(
  policy: DirectMessagePolicy,
  declaration: DirectMessagesDeclaration | null | undefined,
): DirectMessagePolicy | undefined {
  if (!declaration) return undefined;
  const channelTypes = policy.channelTypes.filter((type) => declaration.channels.includes(type));
  return { ...policy, channelTypes };
}
