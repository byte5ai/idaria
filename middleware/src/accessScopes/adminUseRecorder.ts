/**
 * ADR 0424 §12 — `access_scope.admin_use`: an administrator's access to a
 * scope rested on their status alone (no binding covered them). One row per
 * account, scope and UTC day; the "already written today" set is kept in
 * memory, so a restart may write a second row for a day. Best-effort and loud
 * (ADR-0100): the administrator's reach never depends on the row.
 */

import type { AdminAuditLog, AuditActor } from '../auth/adminAuditLog.js';

export type AccessScopeSurface = 'route' | 'tool';

export interface AdminUse {
  /** The administrator's account (`users.id`, e-mail). */
  readonly account: AuditActor;
  readonly pluginId: string;
  readonly scopeId: string;
  readonly surface: AccessScopeSurface;
}

export interface AdminUseRecorder {
  record(use: AdminUse): void;
}

/** Keys kept per day before the set is cleared anyway (a bound on memory). */
const MAX_KEYS_PER_DAY = 50_000;

/** Writes tried per account, scope and day: a failing store is not asked on
 *  every request. */
const MAX_ATTEMPTS_PER_DAY = 3;

export function createAdminUseRecorder(deps: {
  readonly audit: () => Pick<AdminAuditLog, 'record'> | undefined;
  readonly now?: () => Date;
  readonly log?: (line: string) => void;
}): AdminUseRecorder {
  let day = '';
  let written = new Set<string>();
  let attempts = new Map<string, number>();
  const log = deps.log ?? ((line: string) => console.error(line));
  return {
    record(use) {
      const today = (deps.now?.() ?? new Date()).toISOString().slice(0, 10);
      if (today !== day || written.size >= MAX_KEYS_PER_DAY) {
        day = today;
        written = new Set();
        attempts = new Map();
      }
      const who = use.account.id ?? use.account.email ?? '';
      if (who === '') return;
      const key = `${who}\u0000${use.pluginId}\u0000${use.scopeId}`;
      if (written.has(key)) return;
      const attempt = (attempts.get(key) ?? 0) + 1;
      if (attempt > MAX_ATTEMPTS_PER_DAY) return;
      attempts.set(key, attempt);
      written.add(key);
      const audit = deps.audit();
      if (!audit) return;
      void audit
        .record({
          actor: use.account,
          action: 'access_scope.admin_use',
          target: `plugin:${use.pluginId}`,
          after: { plugin: use.pluginId, scope: use.scopeId, surface: use.surface, day: today },
        })
        .catch((err: unknown) => {
          // Not written: a later use of the day tries again, a few times.
          written.delete(key);
          log(
            `[access-scopes] admin_use audit write failed for ${use.pluginId}:${use.scopeId}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        });
    },
  };
}
