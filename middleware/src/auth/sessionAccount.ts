/**
 * The account (`users.id`) a session was minted for: claim `uid`, when it is
 * a uuid (the type of `users.id`), else nobody. Not `idaria_user_id`, the
 * knowledge-graph User-Cluster id, and not `sub`, which is an e-mail address
 * for local accounts.
 *
 * Read by the web chat routes (ADR 0424 §4, the reader of a web chat turn)
 * and by the workflow publisher (ADR 0424 §9, the originator of a workflow's
 * unattended runs).
 */

import type { Request } from 'express';

// Pulls in the `declare module 'express-serve-static-core'` augmentation that
// puts `session?: SessionClaims` on `Request`.
import './requireAuth.js';
import { isUuid } from '../http/uuidParam.js';

export function sessionAccountIdOf(req: Request): string | undefined {
  const uid = req.session?.uid;
  return typeof uid === 'string' && isUuid(uid) ? uid : undefined;
}
