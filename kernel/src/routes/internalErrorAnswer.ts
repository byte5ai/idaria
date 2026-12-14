/**
 * #2730 — the answer of an admin route to an error it did not expect (a
 * database, store or vault failure): its stable code and a fixed, neutral
 * text. The error's own text stays in the server log; the admin UI shows its
 * help text by code. Same rule as `ConfigChangeRefusedError` (#2728).
 */

import type { Request, Response } from 'express';

/** A read of stored data failed. */
export const READ_FAILED_TEXT = 'the data could not be read; try again later';
/** A write failed and nothing of the change was kept. */
export const WRITE_FAILED_TEXT = 'the change could not be saved; try again later';
/** A change failed at a step where part of it may already be stored (the
 *  write went through, a later reactivation or read-back did not). */
export const CHANGE_FAILED_TEXT = 'the change could not be completed; reload to see what was saved';
/** Anything else the route did not expect. */
export const REQUEST_FAILED_TEXT = 'the request could not be completed; try again later';

/** The answer's request. Express always sets it; a missing one must not keep the route from answering. */
function requestOf(res: Response): Request | undefined {
  return res.req as Request | undefined;
}

/** The text for a catch-all that several routes share: by the request's method. */
export function failedText(res: Response): string {
  const method = requestOf(res)?.method;
  return method === 'GET' || method === 'HEAD' ? READ_FAILED_TEXT : CHANGE_FAILED_TEXT;
}

export interface InternalErrorAnswer {
  /** The route's stable code, e.g. `settings.write_failed`. */
  readonly code: string;
  /** One of the fixed texts above. */
  readonly text: string;
  /** Default 500. */
  readonly status?: 500 | 502;
  /** Fields the route answers next to code and text (never derived from the error). */
  readonly extra?: Readonly<Record<string, unknown>>;
}

/**
 * The log line for `err`: its name, a driver code when there is one (a pg
 * SQLSTATE such as `40P01`), and its message. Deliberately not a pg error's
 * `detail` or `where`, which can quote row values.
 */
export function describeInternalError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const code = (err as { code?: unknown }).code;
  const withCode = typeof code === 'string' && code.length > 0 ? `${err.name}(${code})` : err.name;
  return `${withCode}: ${err.message}`;
}

/** Where it happened: the request's route, the stack frames and the cause's name and code. */
function describeOrigin(res: Response, err: unknown): string {
  const req = requestOf(res);
  const route = (req?.route as { path?: unknown } | undefined)?.path;
  const request = `${req?.method ?? '(no request)'} ${typeof route === 'string' ? route : '(no route)'}`;
  if (!(err instanceof Error)) return request;
  const cause = err.cause;
  const causeCode = (cause as { code?: unknown } | null | undefined)?.code;
  const causedBy =
    cause instanceof Error ? `, caused by ${cause.name}${typeof causeCode === 'string' ? `(${causeCode})` : ''}` : '';
  const frames = (err.stack ?? '').split('\n').filter((line) => /^\s+at /.test(line));
  return [`${request}${causedBy}`, ...frames].join('\n');
}

/** Log `err` under `logTag` and answer `answer` without the error's text. */
export function answerInternalError(res: Response, answer: InternalErrorAnswer, err: unknown, logTag: string): void {
  console.error(`[${logTag}] ${answer.code}: ${describeInternalError(err)} (${describeOrigin(res, err)})`);
  res.status(answer.status ?? 500).json({ ...answer.extra, code: answer.code, message: answer.text });
}
