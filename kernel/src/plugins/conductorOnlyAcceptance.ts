// ADR-0423 — a version that stops declaring a tool `conductor_only` hands
// that tool to the agents holding the plugin. It does not start until an
// administrator confirmed it, on every path that changed the version: upload and
// Hub install confirm in the ingest; a bundled reconcile, an inactive or
// errored plugin and anything added later meet this check at the activation
// of every runtime that builds a plugin context (tool and channel).

import type { Plugin } from '../api/admin-v1.js';

import { removedConductorOnlyTools } from './blueprintUpdateConfirmation.js';
import type { InstalledRegistry } from './installedRegistry.js';

/** The installed version declared tools `conductor_only` this version no longer declares so. */
export class UpdateConfirmationRequiredError extends Error {
  constructor(
    readonly agentId: string,
    readonly tools: readonly string[],
  ) {
    super(
      `'${agentId}' is not started — this version no longer runs ${tools.join(', ')} only as workflow steps; confirm the update (POST /installed/:id/confirm-update) (ADR-0423)`,
    );
    this.name = 'UpdateConfirmationRequiredError';
  }
}

/** Throws {@link UpdateConfirmationRequiredError} before any plugin code runs. */
export function assertConductorOnlyAccepted(
  registry: Pick<InstalledRegistry, 'get'>,
  agentId: string,
  plugin: Pick<Plugin, 'conductor_only_tools'>,
): void {
  const accepted = registry.get(agentId)?.conductor_only_tools;
  const dropped = removedConductorOnlyTools({ conductor_only_tools: accepted }, plugin);
  if (dropped.length > 0) throw new UpdateConfirmationRequiredError(agentId, dropped);
}

/** After a successful activation: what runs now is what the next version is compared with. */
export async function recordConductorOnlyAccepted(
  registry: Pick<InstalledRegistry, 'acceptConductorOnlyTools'>,
  agentId: string,
  plugin: Pick<Plugin, 'conductor_only_tools'>,
): Promise<void> {
  await registry.acceptConductorOnlyTools?.(agentId, plugin.conductor_only_tools ?? []);
}
