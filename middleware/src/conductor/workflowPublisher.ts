/**
 * ADR 0424 §9 — the account that saves a workflow version: the session's
 * `users.id` when it is a uuid (the column's type), else nobody (null).
 * The originator of the workflow's unattended runs.
 */

import type { Request } from 'express';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function publisherOf(req: Request): string | null {
  const uid = req.session?.uid;
  return typeof uid === 'string' && UUID.test(uid) ? uid : null;
}
