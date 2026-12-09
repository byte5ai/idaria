/**
 * #2730 — the answer of an admin route to an error it did not expect (a
 * database, store or vault failure): its stable code and a fixed, neutral
 * text. The error's own text stays in the server log; the admin UI shows its
 * help text by code. Same rule as `ConfigChangeRefusedError` (#2728).
 */

import type { Response } from 'express';

/** A read of stored data failed. */
export const READ_FAILED_TEXT = 'the data could not be read; try again later';
/** A write failed; what the route reports as saved was not. */
export const WRITE_FAILED_TEXT = 'the change could not be saved; try again later';
/** Anything else the route did not expect. */
export const REQUEST_FAILED_TEXT = 'the request could not be completed; try again later';

export interface InternalErrorAnswer {
  /** The route's stable code, e.g. `settings.write_failed`. */
  readonly code: string;
  /** One of the fixed texts above. */
  readonly text: string;
  /** HTTP status; 500 when omitted. */
  readonly status?: number;
  /** Fields the route answers next to code and text (never derived from the error). */
  readonly extra?: Readonly<Record<string, unknown>>;
}

/** Log `err` under `logTag` and answer `answer` without the error's text. */
export function answerInternalError(res: Response, answer: InternalErrorAnswer, err: unknown, logTag: string): void {
  console.error(`[${logTag}] ${answer.code}:`, err instanceof Error ? err.message : String(err));
  res.status(answer.status ?? 500).json({ ...answer.extra, code: answer.code, message: answer.text });
}
