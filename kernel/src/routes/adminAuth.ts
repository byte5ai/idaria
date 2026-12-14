import { Router } from 'express';
import type { Request, Response } from 'express';

import { auditActorFromRequest, type AdminAuditLog } from '../auth/adminAuditLog.js';
import {
  defaultPasswordPolicy,
  describePasswordPolicy,
  type PasswordPolicy,
} from '../auth/passwordPolicy.js';
import type {
  ProviderCatalog,
  ProviderRegistry,
} from '../auth/providerRegistry.js';
import type { PlatformSettingsStore } from '../auth/platformSettings.js';
import { SETTING_AUTH_ACTIVE_PROVIDERS } from '../auth/platformSettings.js';
import { sessionOf } from '../auth/requestIdentity.js';
import { createKeyedMutex } from '../platform/keyedMutex.js';
import type { RunInTransaction } from '../platform/transaction.js';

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
  /** True when the env-var allowed it (= present in the catalog). */
  configured: boolean;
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
 *     admin with a valid session.
 *   - `platform_settings.auth.active_providers` is the **runtime
 *     override** — a subset of the catalog the admin has marked active.
 *     Empty / null, or none of it whitelisted any more (#2619) = "all
 *     whitelisted providers active" (boot default).
 *
 * Toggle persists immediately and mutates the in-memory registry, so
 * the next /api/v1/auth/providers call reflects the new state without
 * a process restart. The stored set and the audit row commit first, in one
 * transaction; the registry changes only after that commit, so a failed
 * write leaves the provider as it was everywhere.
 *
 * Self-lock-out: an admin can never disable the provider their own
 * session was minted by (`sessionOf(req).provider`) — without that gate
 * the admin would log out instantly and have no way back in unless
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

  // ── GET /admin/auth/providers ─────────────────────────────────────────────
  router.get('/providers', async (_req: Request, res: Response) => {
    const rows: ProviderRow[] = deps.catalog.list().map((p) => ({
      id: p.id,
      display_name: p.displayName,
      kind: p.kind,
      configured: true,
      active: deps.registry.has(p.id),
    }));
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
    if (!provider) {
      res.status(409).json({
        code: 'admin_auth.not_in_whitelist',
        message:
          'provider not present in AUTH_PROVIDERS env-var; an administrator must add it before it can be enabled',
      });
      return;
    }
    const outcome = await exclusively(async () => {
      if (deps.registry.has(id)) return 'already_active' as const;
      await deps.transaction(async (tx) => {
        await deps.settings.set(SETTING_AUTH_ACTIVE_PROVIDERS, [...activeIds(deps), id], tx);
        await deps.audit.record(
          {
            actor: auditActorFromRequest(req),
            action: 'auth.provider_enable',
            target: `provider:${id}`,
            after: { id, active: true },
          },
          tx,
        );
      });
      deps.registry.register(provider);
      return 'enabled' as const;
    });
    res.json(outcome === 'already_active' ? { ok: true, already_active: true } : { ok: true });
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
    const outcome = await exclusively(async () => {
      if (!deps.registry.has(id)) return 'already_inactive' as const;
      // Disabling the only active provider would leave no way to log in.
      if (deps.registry.size() === 1) return 'last_active' as const;
      await deps.transaction(async (tx) => {
        await deps.settings.set(
          SETTING_AUTH_ACTIVE_PROVIDERS,
          activeIds(deps).filter((active) => active !== id),
          tx,
        );
        await deps.audit.record(
          {
            actor: auditActorFromRequest(req),
            action: 'auth.provider_disable',
            target: `provider:${id}`,
            after: { id, active: false },
          },
          tx,
        );
      });
      deps.registry.unregister(id);
      return 'disabled' as const;
    });
    if (outcome === 'last_active') {
      res.status(409).json({
        code: 'admin_auth.last_active_provider',
        message:
          'cannot disable the last active provider — at least one must stay active',
      });
      return;
    }
    res.json(outcome === 'already_inactive' ? { ok: true, already_inactive: true } : { ok: true });
  });

  return router;
}

function activeIds(deps: AdminAuthDeps): string[] {
  return deps.registry.list().map((p) => p.id);
}

function readParam(req: Request, key: string): string | undefined {
  const v = (req.params as Record<string, string | string[] | undefined>)[key];
  if (typeof v === 'string' && v.length > 0) return v;
  return undefined;
}
