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

/** Longest failure sentence of a channel plugin the kernel passes on. */
export const CHANNEL_ERROR_TEXT_MAX = 300;

/** The code for a failure the kernel words itself (a throw, a missing code). */
export const CHANNEL_ERROR_CODE = 'channel_error';

/** A code a plugin may report: a short identifier, never prose (ADR-0406 §1). */
const CODE_SHAPE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;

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
 * exception-shaped. A withheld text is logged with channel type, operation and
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
  if (looksExceptionShaped(text)) {
    log?.(
      `[channels] withheld the failure text of the '${source.channelType}' plugin (${source.operation}, code ${safeCode}): it looked like a raw error (ADR-0406)`,
    );
    return channelReportedNotice(safeCode);
  }
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length <= CHANNEL_ERROR_TEXT_MAX ? line : `${line.slice(0, CHANNEL_ERROR_TEXT_MAX - 1)}…`;
}

/**
 * A provider's `unreachable` answer with its code and message bounded. Any
 * other answer passes unchanged.
 */
export function boundUnreachableOutcome<T extends { readonly outcome: string }>(
  outcome: T,
  source: ChannelErrorSource,
  log?: ChannelErrorLog,
): T {
  if (outcome?.outcome !== 'unreachable') return outcome;
  const failed = outcome as T & { code?: unknown; message?: unknown };
  const code = boundChannelErrorCode(failed.code);
  return { ...failed, code, message: boundChannelErrorText(failed.message, code, source, log) };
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
