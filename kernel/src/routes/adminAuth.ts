import { Router } from 'express';
import type { Request, Response } from 'express';

import { auditActorFromRequest, type AdminAuditLog } from '../auth/adminAuditLog.js';
import {
  defaultPasswordPolicy,
  describePasswordPolicy,
  type PasswordPolicy,
} from '../auth/passwordPolicy.js';
import {
  resolveActiveProviderIds,
  type ProviderCatalog,
  type ProviderRegistry,
} from '../auth/providerRegistry.js';
import type { PlatformSettingsStore } from '../auth/platformSettings.js';
import { SETTING_AUTH_ACTIVE_PROVIDERS } from '../auth/platformSettings.js';
import { sessionOf } from '../auth/requestIdentity.js';
import { createKeyedMutex } from '../platform/keyedMutex.js';
import { CommitOutcomeUnknownError, type RunInTransaction } from '../platform/transaction.js';

interface AdminAuthDeps {
  registry: ProviderRegistry;
  catalog: ProviderCatalog;
  settings: PlatformSettingsStore;
  audit: AdminAuditLog;
  /**
   * ADR 0482 — the stored active set and its audit row commit together; the
   * in-memory registry follows only after the commit.
   */
  transaction: RunInTransaction;
  /** The active password policy (ADR 0396). Absent → the strict policy. */
  passwordPolicy?: PasswordPolicy;
}

interface ProviderRow {
  id: string;
  display_name: string;
  kind: 'password' | 'oidc';
  /**
   * False when `AUTH_PROVIDERS` names the provider but settings it needs are
   * unset; such a provider cannot be enabled until they are set.
   */
  configured: boolean;
  /** Only when `configured` is false: the unset environment variables. */
  missing_settings?: string[];
  /** True when currently active in the registry (= login-router will
   *  dispatch to it). */
  active: boolean;
}

/**
 * Auth-provider toggle endpoints (OB-50).
 *
 * D1=C "Hybrid" semantics:
 *   - the env-var `AUTH_PROVIDERS` is the **whitelist** (catalog) — the
 *     administrator's static decision about which providers are allowed at
 *     all. Anything outside that list cannot be enabled, even by an
 *     admin with a valid session. A provider the list names but whose
 *     settings are unset is not in the catalog either; it is listed as
 *     not configured and refused with the settings it lacks.
 *   - `platform_settings.auth.active_providers` is the **runtime
 *     override** — a subset of the catalog the admin has marked active.
 *     Empty / null, or none of it whitelisted any more (#2619) = "all
 *     whitelisted providers active" (boot default).
 *
 * Toggle persists immediately and mutates the in-memory registry, so
 * the next /api/v1/auth/providers call reflects the new state without
 * a process restart. The stored set and the audit row commit first, in one
 * transaction; the registry changes only after that commit, so a failed
 * write leaves the provider as it was everywhere. A commit whose outcome
 * cannot be read re-reads the stored set and brings the registry to it.
 *
 * Disabling a provider ends the sessions signed in with it: the session
 * evaluation refuses a session whose provider is not in the registry.
 *
 * Self-lock-out: an admin can never disable the provider their own
 * session was minted by (`sessionOf(req).provider`) — without that gate
 * the admin would be signed out at once and have no way back in unless
 * another active provider could authenticate them.
 */
export function createAdminAuthRouter(deps: AdminAuthDeps): Router {
  const router = Router();
  const passwordPolicy = deps.passwordPolicy ?? defaultPasswordPolicy();
  // The last-active check, the stored set and the registry change are one
  // read-modify-write of the live provider set. The step awaits between the
  // check and the registry change, so two toggles that overlapped would both
  // decide on the same set: each could disable the other's provider, and the
  // later write would store a set that undoes the earlier one.
  const withToggleLock = createKeyedMutex();
  const exclusively = <T>(work: () => Promise<T>): Promise<T> => withToggleLock('providers', work);

  // ── GET /admin/auth/password-policy ───────────────────────────────────────
  // ADR 0396 — the active local password policy: its mode, where the mode
  // comes from and the two lengths. The user forms read their limits here
  // and the UI warns while the mode is `relaxed`. Behind the session gate on
  // purpose: the public /health and /auth/providers do not tell a stranger
  // that an instance accepts weak passwords (ADR 0148, ADR 0112).
  router.get('/password-policy', (_req: Request, res: Response) => {
    res.json({ password_policy: describePasswordPolicy(passwordPolicy) });
  });

  // The registry mirrors the stored set. After a commit nobody could confirm
  // and a stored set nobody could read, the mirror may be wrong either way.
  let registryUnverified = false;
  // The check of a toggle whose transaction may still commit. Until it has
  // ended, a read returns the set before that toggle, and where the setting has
  // no row yet there is nothing a later toggle's lock could wait on.
  let openToggleEnded: (() => Promise<boolean>) | undefined;

  /** True once no toggle of this process can still commit. */
  const toggleSettled = async (): Promise<boolean> => {
    if (openToggleEnded && !(await openToggleEnded())) return false;
    openToggleEnded = undefined;
    return true;
  };

  const mirror = (active: readonly string[]): void => {
    deps.registry.replaceActive(
      active.map((id) => deps.catalog.get(id)).filter((p): p is NonNullable<typeof p> => p !== undefined),
    );
    registryUnverified = false;
  };

  /** Bring the registry back to the stored set; an unreadable or unsettled set leaves it marked. */
  const reconcile = async (): Promise<void> => {
    if (!(await toggleSettled())) {
      registryUnverified = true;
      return;
    }
    try {
      mirror(resolveActiveProviderIds(deps.catalog, await deps.settings.get(SETTING_AUTH_ACTIVE_PROVIDERS)));
    } catch (err) {
      registryUnverified = true;
      console.error(
        `[admin-auth] the stored provider set could not be read: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  /**
   * One toggle. The step decides and writes from the stored set it reads and
   * locks itself, never from the registry: a registry that missed a commit
   * cannot put a disabled provider back or drop an enabled one. The registry
   * follows the set the step returns. Answers the request itself (and returns
   * `undefined`) when the outcome of the step is not known.
   */
  const toggle = (
    req: Request,
    res: Response,
    id: string,
    enable: boolean,
  ): Promise<'changed' | 'unchanged' | 'last_active' | undefined> =>
    exclusively(async () => {
      const unverified = registryUnverified;
      if (!(await toggleSettled())) {
        res.status(503).json({
          code: 'admin_auth.provider_set_unverified',
          message: 'an earlier change of the providers may still be stored; try again',
        });
        return undefined;
      }
      try {
        const decided = await deps.transaction(async (tx) => {
          const current = resolveActiveProviderIds(
            deps.catalog,
            await deps.settings.getForUpdate(SETTING_AUTH_ACTIVE_PROVIDERS, tx),
          );
          if (current.includes(id) === enable) return { outcome: 'unchanged' as const, active: current };
          // Disabling the only active provider would leave no way to log in.
          if (!enable && current.length === 1) return { outcome: 'last_active' as const, active: current };
          const active = enable ? [...current, id] : current.filter((other) => other !== id);
          await deps.settings.set(SETTING_AUTH_ACTIVE_PROVIDERS, active, tx);
          await deps.audit.record(
            {
              actor: auditActorFromRequest(req),
              action: enable ? 'auth.provider_enable' : 'auth.provider_disable',
              target: `provider:${id}`,
              after: { id, active: enable },
            },
            tx,
          );
          return { outcome: 'changed' as const, active };
        });
        mirror(decided.active);
        return decided.outcome;
      } catch (err) {
        if (err instanceof CommitOutcomeUnknownError) {
          openToggleEnded = err.hasEnded;
          await reconcile();
          res.status(503).json({
            code: 'admin_auth.outcome_unknown',
            message: 'the change may or may not have been stored; reload the providers before trying again',
          });
          return undefined;
        }
        if (!unverified) throw err;
        // A confirmed rollback, but the registry is still unverified.
        res.status(503).json({
          code: 'admin_auth.provider_set_unverified',
          message: 'the stored provider set could not be read; try again',
        });
        return undefined;
      }
    });

  // ── GET /admin/auth/providers ─────────────────────────────────────────────
  router.get('/providers', async (_req: Request, res: Response) => {
    if (registryUnverified) await exclusively(reconcile);
    const rows: ProviderRow[] = deps.catalog.list().map((p) => ({
      id: p.id,
      display_name: p.displayName,
      kind: p.kind,
      configured: true,
      active: deps.registry.has(p.id),
    }));
    for (const p of deps.catalog.listUnconfigured()) {
      rows.push({
        id: p.id,
        display_name: p.displayName,
        kind: p.kind,
        configured: false,
        missing_settings: [...p.missingSettings],
        active: false,
      });
    }
    res.json({ providers: rows });
  });

  // ── POST /admin/auth/providers/:id/enable ────────────────────────────────
  router.post('/providers/:id/enable', async (req: Request, res: Response) => {
    const id = readParam(req, 'id');
    if (!id) {
      res.status(400).json({ code: 'admin_auth.missing_id' });
      return;
    }
    const provider = deps.catalog.get(id);
    const unconfigured = provider ? undefined : deps.catalog.getUnconfigured(id);
    if (unconfigured) {
      // Allowed in AUTH_PROVIDERS, but never built: name what is missing
      // instead of sending the administrator back to AUTH_PROVIDERS.
      res.status(409).json({
        code: 'admin_auth.not_configured',
        message: `provider is listed in AUTH_PROVIDERS but not configured; an administrator must set ${unconfigured.missingSettings.join(', ')} and restart before it can be enabled`,
        missing_settings: [...unconfigured.missingSettings],
      });
      return;
    }
    if (!provider) {
      res.status(409).json({
        code: 'admin_auth.not_in_whitelist',
        message:
          'provider not present in AUTH_PROVIDERS env-var; an administrator must add it before it can be enabled',
      });
      return;
    }
    const outcome = await toggle(req, res, provider.id, true);
    if (outcome === undefined) return;
    res.json(outcome === 'unchanged' ? { ok: true, already_active: true } : { ok: true });
  });

  // ── POST /admin/auth/providers/:id/disable ───────────────────────────────
  router.post('/providers/:id/disable', async (req: Request, res: Response) => {
    const id = readParam(req, 'id');
    if (!id) {
      res.status(400).json({ code: 'admin_auth.missing_id' });
      return;
    }
    if (!deps.catalog.has(id)) {
      // Disabling a non-whitelisted provider is a no-op — surface 404 so
      // the UI realises the catalog drifted under it.
      res.status(404).json({ code: 'admin_auth.unknown_provider' });
      return;
    }
    if (sessionOf(req)?.provider === id) {
      res.status(409).json({
        code: 'admin_auth.self_lockout',
        message:
          'cannot disable the provider you are currently authenticated with',
      });
      return;
    }
    const outcome = await toggle(req, res, id, false);
    if (outcome === undefined) return;
    if (outcome === 'last_active') {
      res.status(409).json({
        code: 'admin_auth.last_active_provider',
        message:
          'cannot disable the last active provider — at least one must stay active',
      });
      return;
    }
    res.json(outcome === 'unchanged' ? { ok: true, already_inactive: true } : { ok: true });
  });

  return router;
}

function readParam(req: Request, key: string): string | undefined {
  const v = (req.params as Record<string, string | string[] | undefined>)[key];
  if (typeof v === 'string' && v.length > 0) return v;
  return undefined;
}
