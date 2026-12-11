// Kernel-guarded uninstall of a blueprint plugin (#2088, spec 2042 §5.10).
//
// Before a blueprint plugin is unloaded, the kernel itself takes every agent
// of its blueprint out of service, independently of the plugin's own
// `onUninstall` (whose failure is caught and would otherwise leave the
// agents running without the plugin that defines them):
//
//   - each enabled agent goes through the end-of-service procedure
//     (`agentEndOfService.ts`) with the reason "blueprint plugin removed",
//     while the plugin is still installed, so it can close its processes;
//   - the agent is then DISABLED. Its record, identity and settings stay;
//     it is never converted to another blueprint and never deleted.
//
// What the plugin stored (its process tables) keeps its last state for the
// administrator; the kernel does not touch it.

import { blueprintOf } from '@idaria/orchestrator';

import { systemAuditActor, type AuditEntryInput } from '../auth/adminAuditLog.js';
import type { AgentEndOfService, EndOfServiceAgent, EndOfServiceReport } from './agentEndOfService.js';
import { installedBlueprintPlugins, type BlueprintPluginSources } from './blueprintRegistrySync.js';

export interface BlueprintUninstallAgent extends EndOfServiceAgent {
  readonly status: string;
}

export interface BlueprintUninstallGuardDeps {
  readonly sources: () => BlueprintPluginSources;
  /** Live agents, and the switch that disables one. Absent = no config store. */
  readonly agents: () =>
    | {
        list(): Promise<readonly BlueprintUninstallAgent[]>;
        disable(agentId: string): Promise<void>;
      }
    | undefined;
  readonly endOfService: AgentEndOfService;
  readonly audit?: (entry: AuditEntryInput) => Promise<void>;
  /** After the agents changed: rebuild the registry. */
  readonly reload?: () => Promise<unknown>;
  /**
   * #2090 — end every execution scope and release every reservation the
   * plugin still holds, independent of the plugin and of which agents were
   * enabled. Absent = no database.
   */
  readonly revokeExecutionOfPlugin?: (pluginId: string, reason: string) => Promise<{ scopesEnded: number }>;
  readonly log?: (message: string) => void;
}

export interface BlueprintUninstallOutcome {
  readonly blueprintId: string;
  readonly agents: readonly { readonly slug: string; readonly disabled: boolean; readonly report: EndOfServiceReport }[];
}

const ACTOR = systemAuditActor('system:blueprint-plugin-uninstall');

/**
 * Take the agents of `pluginId`'s blueprint out of service. `undefined` when
 * the plugin is not an installed blueprint plugin (nothing to guard). Never
 * throws: the uninstall goes on, and what could not be done is logged.
 */
export async function guardBlueprintPluginUninstall(
  pluginId: string,
  deps: BlueprintUninstallGuardDeps,
): Promise<BlueprintUninstallOutcome | undefined> {
  const log = deps.log ?? (() => undefined);
  const plugin = installedBlueprintPlugins(deps.sources()).find((p) => p.pluginId === pluginId);
  if (!plugin) return undefined;
  const blueprintId = plugin.blueprint.id;
  const store = deps.agents();
  if (!store) {
    log(`[blueprints] '${pluginId}' is being removed and no agent store is available: agents of '${blueprintId}' were not disabled`);
    return { blueprintId, agents: [] };
  }
  const outcome: { slug: string; disabled: boolean; report: EndOfServiceReport }[] = [];
  let agents: readonly BlueprintUninstallAgent[] = [];
  try {
    agents = (await store.list()).filter((agent) => blueprintOf(agent) === blueprintId && agent.status === 'enabled');
  } catch (err) {
    log(`[blueprints] listing the agents of '${blueprintId}' failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  for (const agent of agents) {
    const report = await deps.endOfService.run(agent, 'blueprint_plugin_removed', ACTOR);
    let disabled = false;
    try {
      await store.disable(agent.id);
      disabled = true;
      await deps.audit?.({
        actor: ACTOR,
        action: 'agent.disable',
        target: `agent:${agent.id}`,
        before: { status: 'enabled' },
        after: { status: 'disabled', slug: agent.slug, blueprint: blueprintId, reason: 'blueprint_plugin_removed', plugin: pluginId },
      });
    } catch (err) {
      log(`[blueprints] disabling '${agent.slug}' failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    outcome.push({ slug: agent.slug, disabled, report });
  }
  if (outcome.length > 0) {
    log(
      `[blueprints] '${pluginId}' is being removed: ${String(outcome.filter((a) => a.disabled).length)} of ${String(outcome.length)} agents of '${blueprintId}' disabled, their records kept`,
    );
    try {
      await deps.reload?.();
    } catch (err) {
      log(`[blueprints] registry reload after disabling failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  try {
    const revoked = await deps.revokeExecutionOfPlugin?.(pluginId, 'blueprint plugin removed');
    if (revoked && revoked.scopesEnded > 0) {
      log(`[blueprints] '${pluginId}' is being removed: ${String(revoked.scopesEnded)} further execution scope(s) ended`);
    }
  } catch (err) {
    log(`[blueprints] revoking the execution scopes of '${pluginId}' failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { blueprintId, agents: outcome };
}
