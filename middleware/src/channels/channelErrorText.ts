/**
 * ADR-0406 — the kernel's bound on failure text a channel plugin hands it.
 *
 * A channel plugin answers a send, a reaction, a card update, a roster read, an
 * own-bot request or a co-invite with a code and a sentence. The rule (ADR-0406
 * §1) is that the sentence is the plugin's own, never the text of a platform
 * error. This module is the net behind that rule (§2): every such string passes
 * {@link boundChannelErrorText} before the kernel stores it, shows it or hands
 * it to a model. It cannot tell a secret from a word, so it only limits how much
 * foreign text travels: one line, {@link CHANNEL_ERROR_TEXT_MAX} characters, and
 * nothing that looks like an exception or a record dump (the check ADR-0078 uses
 * for returned tool errors).
 *
 * A provider that THROWS is never quoted: {@link thrownChannelErrorText} gives
 * the kernel's own sentence and logs the error.
 */

import { looksExceptionShaped } from '@idaria/orchestrator';
import type { ChannelReadinessReport } from '@idaria/plugin-api';

/** Longest failure sentence of a channel plugin the kernel passes on. */
export const CHANNEL_ERROR_TEXT_MAX = 300;

/** The code for a failure the kernel words itself (a throw, a missing code). */
export const CHANNEL_ERROR_CODE = 'channel_error';

/**
 * A code a plugin may report (ADR-0406 §1): lower snake case, optionally one
 * namespace segment (`graph.forbidden`). No digits first, no `-` or `:`, so a
 * token or a host name never passes as a code.
 */
const CODE_SHAPE = /^[a-z][a-z0-9_]{0,31}(?:\.[a-z][a-z0-9_]{0,31})?$/;

/**
 * Text a plugin's own sentence never holds (ADR-0406 §1: no URL, no token, no
 * response body): a URL scheme, a bearer credential, an HTML page, a stack
 * frame after a bare carriage return. A cheap net beside the exception shape.
 */
const FOREIGN_TEXT = /:\/\/|\bbearer\s+\S|<\s*(?:!doctype|html|body)\b|\r\s*at\s/i;

/**
 * Whether a plugin's failure sentence is foreign text the kernel withholds:
 * exception-shaped (ADR-0078) or carrying a URL, a bearer credential or an
 * HTML page. Shared with the Conductor's bound on a plugin action's
 * `ConductorActionError` sentence (ADR-0419).
 */
export function looksLikeForeignFailureText(text: string): boolean {
  return looksExceptionShaped(text) || FOREIGN_TEXT.test(text);
}

/** Where the text came from, for the log line: channel type and what was asked. */
export interface ChannelErrorSource {
  readonly channelType: string;
  readonly operation: string;
}

export type ChannelErrorLog = (line: string) => void;

/** The plugin's code when it is identifier-shaped, else {@link CHANNEL_ERROR_CODE}. */
export function boundChannelErrorCode(code: unknown): string {
  return typeof code === 'string' && CODE_SHAPE.test(code) ? code : CHANNEL_ERROR_CODE;
}

/** The sentence the kernel uses in place of a withheld or missing text. */
export function channelReportedNotice(code: string): string {
  return `the channel reported ${code}`;
}

/**
 * A channel plugin's failure text as the kernel may pass it on: one line, at
 * most {@link CHANNEL_ERROR_TEXT_MAX} characters, withheld when it is
 * exception-shaped or carries a URL, a bearer credential or an HTML page. A withheld text is logged with channel type, operation and
 * code, never with the text itself.
 */
export function boundChannelErrorText(
  text: unknown,
  code: unknown,
  source: ChannelErrorSource,
  log?: ChannelErrorLog,
): string {
  const safeCode = boundChannelErrorCode(code);
  if (typeof text !== 'string' || text.trim() === '') return channelReportedNotice(safeCode);
  if (looksLikeForeignFailureText(text)) {
    log?.(
      `[channels] withheld the failure text of the '${source.channelType}' plugin (${source.operation}, code ${safeCode}): it looked like a raw error (ADR-0406)`,
    );
    return channelReportedNotice(safeCode);
  }
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length <= CHANNEL_ERROR_TEXT_MAX ? line : `${line.slice(0, CHANNEL_ERROR_TEXT_MAX - 1)}…`;
}

/**
 * A provider's `unreachable` answer rebuilt from its bounded code and message;
 * any other field the plugin added is dropped. Any other answer passes
 * unchanged.
 */
export function boundUnreachableOutcome<T extends { readonly outcome: string }>(
  outcome: T,
  source: ChannelErrorSource,
  log?: ChannelErrorLog,
): T {
  if (outcome?.outcome !== 'unreachable') return outcome;
  const failed = outcome as T & { code?: unknown; message?: unknown };
  const code = boundChannelErrorCode(failed.code);
  return { outcome: 'unreachable', code, message: boundChannelErrorText(failed.message, code, source, log) } as unknown as T;
}

/**
 * A readiness report as the kernel passes it on: the flags as booleans and
 * every `missing` entry with a bounded code and message. A malformed report
 * is not ready.
 */
export function boundReadinessReport(
  report: unknown,
  source: ChannelErrorSource,
  log?: ChannelErrorLog,
): ChannelReadinessReport {
  if (report === null || typeof report !== 'object') {
    return {
      ready: false,
      installed: false,
      canReadAllMessages: false,
      canPost: false,
      missing: [{ code: CHANNEL_ERROR_CODE, message: 'the channel plugin gave no readiness report' }],
    };
  }
  const r = report as Record<string, unknown>;
  const missing = (Array.isArray(r['missing']) ? r['missing'] : [])
    .filter((entry): entry is Record<string, unknown> => entry !== null && typeof entry === 'object')
    .map((entry) => {
      const code = boundChannelErrorCode(entry['code']);
      return { code, message: boundChannelErrorText(entry['message'], code, source, log) };
    });
  return {
    ready: r['ready'] === true,
    installed: r['installed'] === true,
    canReadAllMessages: r['canReadAllMessages'] === true,
    canPost: r['canPost'] === true,
    missing,
    ...(typeof r['verified'] === 'boolean' ? { verified: r['verified'] } : {}),
  };
}

/**
 * The kernel's sentence for a provider that threw. The error itself goes to the
 * server log; nothing of its message reaches the caller.
 */
export function thrownChannelErrorText(err: unknown, source: ChannelErrorSource, log?: ChannelErrorLog): string {
  const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  log?.(`[channels] the '${source.channelType}' plugin threw (${source.operation}): ${detail}`);
  return `the '${source.channelType}' channel plugin failed (${source.operation}); the server log has the details`;
}
