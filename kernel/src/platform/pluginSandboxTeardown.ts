/**
 * #2522 (ADR-0407) — removing a plugin's own sandbox when it may no longer
 * use it.
 *
 * A plugin that holds the administrator grant for `kernel:sandbox` runs `execute`
 * in its own sandbox scope, `plugin:<id>` (`runInPluginSandbox`). On uninstall,
 * on revoke of that grant (consent surface, or an update that drops or asks
 * anew for it) and on a fresh install under the same id, the kernel tears that
 * container down instead of leaving it to the sandbox's general clean-up. The
 * container name follows from the scope, so a container left over would
 * otherwise be attached to again by a later grant.
 *
 * Best effort and logged: the uninstall or the consent change it follows has
 * already happened and must not fail over a container. A container that could
 * not be removed keeps its registry row, so the admin view (`/admin/sandboxes`)
 * still lists it and can remove it.
 *
 * The sandbox registry needs the database, as the grant store does: without
 * it no plugin can hold the grant, so there is nothing to remove.
 */

import { PLUGIN_SANDBOX_SCOPE_PREFIX } from '@idaria/orchestrator';
import { tearDownScopeSandbox, type DockerExec, type SandboxRegistry } from '@idaria/sandbox';

/** `install`: a fresh install clears what an earlier install under the id left. */
export type PluginSandboxTeardownCause = 'uninstall' | 'revoke' | 'install';

/** Never throws. */
export type PluginSandboxTeardown = (pluginId: string, cause: PluginSandboxTeardownCause) => Promise<void>;

export interface PluginSandboxTeardownDeps {
  /** Resolved per call: the database pool comes up after the kernel wires its routes. */
  readonly registry: () => SandboxRegistry | undefined;
  readonly execDocker?: DockerExec;
  readonly log?: (line: string) => void;
}

export function createPluginSandboxTeardown(deps: PluginSandboxTeardownDeps): PluginSandboxTeardown {
  const log = deps.log ?? ((line: string) => console.log(line));
  return async (pluginId, cause) => {
    const registry = deps.registry();
    if (!registry) return;
    const scopeKey = `${PLUGIN_SANDBOX_SCOPE_PREFIX}${pluginId}`;
    try {
      const outcome = await tearDownScopeSandbox({
        registry,
        scopeKey,
        ...(deps.execDocker ? { execDocker: deps.execDocker } : {}),
      });
      if (outcome === 'removed') {
        log(`[sandbox] removed the own sandbox of plugin '${pluginId}' (${cause})`);
      }
    } catch (err) {
      log(
        `[sandbox] could not remove the own sandbox of plugin '${pluginId}' (${cause}); it stays listed under /admin/sandboxes: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  };
}
