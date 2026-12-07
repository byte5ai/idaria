/**
 * ADR-0398 (#2464) — what this instance can do, for the operator UI.
 *
 * The Microsoft features of the operator UI (Directory, tenant Teams sign-in,
 * the Teams identity of an agent, Entra sign-in hints) come from different
 * plugins and settings. Without this summary every screen asked its own
 * route, got a refusal code back and rendered a warning, so an instance
 * without any Microsoft plugin looked half-configured. The UI loads this once
 * in the shell and gates nav entries, tabs and sections on it.
 *
 * Every flag is derived from the same check the feature's own routes use, so
 * the summary cannot say "available" where the route would refuse:
 *
 *   teamsChannel      an installed channel plugin acts for the `teams` type
 *                     (the `channel_types` of `GET /plugin-catalog`)
 *   teamsProvisioner  `teamsProvisioner@1` is published (M365 connector);
 *                     the agent Teams identity routes answer 503 without it
 *   teamsSignIn       that provisioner also publishes the delegated sign-in
 *                     (`supportsDelegatedCatalogUpload`), as the tenant sign-in
 *                     route requires
 *   entraDirectory    a directory source is registered, or a tenant was synced
 *                     before (stored people stay readable after the plugin goes)
 *   entraSignIn       the Entra auth provider is active
 *
 * The flags only decide what the UI shows. Every route keeps its own check
 * and refusal; nothing here grants access.
 */

import { Router } from 'express';
import type { Request, Response } from 'express';

import { TEAMS_CHANNEL_TYPE } from '../agentTeams/teamsCoInviteProvider.js';

/** The capability summary `GET /api/v1/operator/capabilities` answers with. */
export interface OperatorCapabilities {
  readonly teamsChannel: boolean;
  readonly teamsProvisioner: boolean;
  readonly teamsSignIn: boolean;
  readonly entraDirectory: boolean;
  readonly entraSignIn: boolean;
}

export interface OperatorCapabilitiesDeps {
  /** The channel types of the installed channel plugins; `undefined` = not wired. */
  readonly channelTypes: () => ReadonlySet<string> | undefined;
  /** Whether `teamsProvisioner@1` is published. */
  readonly hasTeamsProvisioner: () => boolean;
  /** Whether the published provisioner supports the delegated tenant sign-in. */
  readonly supportsTeamsSignIn: () => boolean;
  /** Whether a directory source is registered or a tenant was synced before. */
  readonly hasDirectory: () => Promise<boolean>;
  /** Whether the Entra auth provider is active; `false` when auth is not wired. */
  readonly isEntraSignInActive: () => boolean;
}

export async function computeOperatorCapabilities(
  deps: OperatorCapabilitiesDeps,
): Promise<OperatorCapabilities> {
  const teamsProvisioner = deps.hasTeamsProvisioner();
  return {
    teamsChannel: deps.channelTypes()?.has(TEAMS_CHANNEL_TYPE) ?? false,
    teamsProvisioner,
    teamsSignIn: teamsProvisioner && deps.supportsTeamsSignIn(),
    entraDirectory: await deps.hasDirectory(),
    entraSignIn: deps.isEntraSignInActive(),
  };
}

export function createOperatorCapabilitiesRouter(deps: OperatorCapabilitiesDeps): Router {
  const router = Router();

  // ── GET /operator/capabilities ────────────────────────────────────────────
  router.get('/', async (_req: Request, res: Response) => {
    try {
      const capabilities = await computeOperatorCapabilities(deps);
      // Plugins are installed and removed while the process runs; a cached
      // answer would keep a removed feature visible (or hide a new one).
      res.setHeader('Cache-Control', 'no-store');
      res.json({ capabilities });
    } catch (err) {
      console.error('[operator/capabilities] summary failed:', err);
      res.status(500).json({ code: 'capabilities.unavailable' });
    }
  });

  return router;
}
