/**
 * #2735 — the texts of a preview failure the administrator may read: what their own
 * draft threw while it started, and what the model call of a preview turn
 * answered. Every other failure (files, stores, vault) stays in the log.
 */

const shownTexts = new WeakMap<object, string>();

/** Notes that `err` may be shown, with `serverDir` removed from its text (ADR-0230). */
export function showToAdmin<T>(err: T, serverDir?: string): T {
  if (typeof err !== 'object' || err === null) return err;
  const text = err instanceof Error ? err.message : String(err);
  shownTexts.set(err, serverDir ? text.replaceAll(serverDir, '<draft>') : text);
  return err;
}

/** Shown instead of what a service the draft called has answered. */
export const SERVICE_ERROR_TEXT =
  'the preview did not start: a service the plugin calls answered with an error; ' +
  'check the test credentials, the answer is in the server log';

/** An HTTP error in the words of the integration template: `fleet: 401 Unauthorized — …`. */
const HTTP_ERROR_MESSAGE_RE = /(?:\b(?:HTTP(?:\/\d(?:\.\d)?)?|status(?:\s+code)?)\s*:?|:)\s+[45]\d{2}\b/i;

/**
 * Notes what may be shown of an error the draft threw while it started: its own
 * text, but not the answer of a service it called (#3456).
 */
export function showStartFailure<T>(err: T, previewDir: string): T {
  showToAdmin(err, previewDir);
  const fromService =
    httpStatusesOf(err).some((status) => status >= 400) ||
    HTTP_ERROR_MESSAGE_RE.test(adminText(err) ?? '');
  if (fromService && typeof err === 'object' && err !== null) {
    shownTexts.set(err, SERVICE_ERROR_TEXT);
  }
  return err;
}

/** The HTTP statuses an HTTP client left on `err`, its `response` or its `cause`. */
export function httpStatusesOf(err: unknown): number[] {
  return [err, readField(err, 'response'), readField(err, 'cause')]
    .flatMap((source) => [readField(source, 'status'), readField(source, 'statusCode')])
    .filter((status) => typeof status === 'number');
}

function readField(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** The text to show for `err`; `undefined` when it must stay in the log. */
export function adminText(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null ? shownTexts.get(err) : undefined;
}
