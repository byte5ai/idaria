/**
 * ADR 0424 §9 — the account that saves a workflow version: the session's
 * `users.id` when it is a uuid (the column's type), else nobody (null).
 * The originator of the workflow's unattended runs.
 */

import type { Request } from 'express';

import { sessionAccountIdOf } from '../auth/sessionAccount.js';

export function publisherOf(req: Request): string | null {
  return sessionAccountIdOf(req) ?? null;
}
