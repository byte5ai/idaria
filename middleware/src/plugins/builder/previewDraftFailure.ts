/**
 * #2735 — the texts of a preview failure the operator may read: what their own
 * draft threw while it started, and what the model call of a preview turn
 * answered. Every other failure (files, stores, vault) stays in the log.
 */

const shownTexts = new WeakMap<object, string>();

/** Notes that `err` may be shown, with `serverDir` removed from its text (ADR-0230). */
export function showToOperator<T>(err: T, serverDir?: string): T {
  if (typeof err !== 'object' || err === null) return err;
  const text = err instanceof Error ? err.message : String(err);
  shownTexts.set(err, serverDir ? text.replaceAll(serverDir, '<draft>') : text);
  return err;
}

/** The text to show for `err`; `undefined` when it must stay in the log. */
export function operatorText(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null ? shownTexts.get(err) : undefined;
}
