// Blueprint plugins and the blueprint registry (#2088, spec 2042 §5.10).
//
// An installed plugin of kind `blueprint` REGISTERS the blueprint its manifest
// describes: the kernel enforces that descriptor for every agent of the
// blueprint, and `agent_blueprints.source` names the plugin. This module is
// the one place that brings the two registries (the process's descriptors,
// the database's rows) in line with what is installed. It runs at boot and
// after every install, uninstall and grant.
//
// INSTALLED, NOT ACTIVE. A descriptor says what agents of the blueprint must
// never get, and that holds while the plugin is stopped or broken as well, so
// an installed plugin registers its blueprint whatever its status. Only an
// uninstall takes the descriptor away. For `moderator` the kernel's seed
// then comes back (it stays the fallback while engine plugins without a
// descriptor of their own are supported); any other blueprint is left without
// a descriptor, and its agents omit everything.
//
// TWO PLUGINS, ONE BLUEPRINT is not "the first wins": an agent with two
// descriptors has no defined contract. Neither is registered, the previous
// state stays, and the log says which plugins to remove.

import {
  getBlueprint,
  listBlueprints,
  type BlueprintDescriptor,
  type BlueprintRegistrar,
} from '@idaria/orchestrator';

import type { PluginBlueprint } from '../api/admin-v1.js';
import type { InstalledRegistry } from '../plugins/installedRegistry.js';
import type { PluginCatalog } from '../plugins/manifestLoader.js';

export interface BlueprintPluginSources {
  readonly installedRegistry: Pick<InstalledRegistry, 'list'> | undefined;
  readonly catalog: Pick<PluginCatalog, 'get'> | undefined;
}

export interface InstalledBlueprintPlugin {
  readonly pluginId: string;
  readonly status: string;
  readonly blueprint: PluginBlueprint;
}

/** Installed plugins of kind `blueprint`, by plugin id. */
export function installedBlueprintPlugins(sources: BlueprintPluginSources): InstalledBlueprintPlugin[] {
  const { installedRegistry, catalog } = sources;
  if (!installedRegistry || !catalog) return [];
  const out: InstalledBlueprintPlugin[] = [];
  for (const entry of installedRegistry.list()) {
    const plugin = catalog.get(entry.id)?.plugin;
    if (plugin?.kind !== 'blueprint' || !plugin.blueprint) continue;
    out.push({ pluginId: entry.id, status: entry.status, blueprint: plugin.blueprint });
  }
  return out.sort((a, b) => a.pluginId.localeCompare(b.pluginId));
}

/**
 * #2088 — the plugin that delivers `blueprintId` is installed but did not
 * start. Its descriptor still applies (agents of the blueprint stay limited
 * by it), but there is nothing that would run such an agent's processes, so a
 * new one is not created and a disabled one not enabled until the plugin
 * runs. `undefined`: no such plugin, or it is not in that state.
 */
export function erroredBlueprintPlugin(
  sources: BlueprintPluginSources,
  blueprintId: string,
): { pluginId: string; reason: string | undefined } | undefined {
  const plugin = blueprintPluginFor(sources, blueprintId);
  if (!plugin || plugin.status !== 'errored') return undefined;
  const entry = sources.installedRegistry?.list().find((e) => e.id === plugin.pluginId);
  return { pluginId: plugin.pluginId, reason: entry?.last_activation_error };
}

/** The installed plugin that delivers `blueprintId`, when exactly one does. */
export function blueprintPluginFor(
  sources: BlueprintPluginSources,
  blueprintId: string,
): InstalledBlueprintPlugin | undefined {
  const matching = installedBlueprintPlugins(sources).filter((p) => p.blueprint.id === blueprintId);
  return matching.length === 1 ? matching[0] : undefined;
}

function toDescriptor(plugin: InstalledBlueprintPlugin): BlueprintDescriptor {
  const a = plugin.blueprint;
  return {
    id: a.id,
    source: plugin.pluginId,
    omits: a.omits as BlueprintDescriptor['omits'],
    adds: a.adds as NonNullable<BlueprintDescriptor['adds']>,
    requires: a.requires as NonNullable<BlueprintDescriptor['requires']>,
    noun: a.noun,
    ...(a.label !== undefined ? { label: a.label } : {}),
    ...(a.labelPlural !== undefined ? { labelPlural: a.labelPlural } : {}),
    ...(a.description !== undefined ? { description: a.description } : {}),
    ...(a.omissionReasons ? { omissionReasons: a.omissionReasons } : {}),
    ...(a.roleContract !== undefined ? { roleContract: a.roleContract } : {}),
    ...(a.agentSettings && a.agentSettings.length > 0 ? { agentSettings: a.agentSettings } : {}),
  };
}

/** What the database side needs; a `pg.Pool` satisfies it. */
export interface BlueprintRowStore {
  query(text: string, values?: readonly unknown[]): Promise<unknown>;
}

export interface BlueprintRegistrySync {
  /** Bring descriptors and rows in line with what is installed. Never throws. */
  sync(): Promise<{ registered: string[]; removed: string[]; conflicts: string[] }>;
}

export function createBlueprintRegistrySync(deps: {
  readonly sources: () => BlueprintPluginSources;
  /** #2696 — the registry's one writer, the boot handle `src/index.ts` takes. */
  readonly register: BlueprintRegistrar;
  /** Absent = no database (in-memory backend): descriptors only. */
  readonly rows?: () => BlueprintRowStore | undefined;
  readonly log?: (message: string) => void;
}): BlueprintRegistrySync {
  const log = deps.log ?? (() => undefined);
  /** blueprint id → what this sync registered for it. */
  const held = new Map<string, { pluginId: string; signature: string; dispose: () => void }>();

  return {
    async sync() {
      const registered: string[] = [];
      const removed: string[] = [];
      const conflicts: string[] = [];
      const byBlueprint = new Map<string, InstalledBlueprintPlugin[]>();
      for (const plugin of installedBlueprintPlugins(deps.sources())) {
        byBlueprint.set(plugin.blueprint.id, [...(byBlueprint.get(plugin.blueprint.id) ?? []), plugin]);
      }

      // Gone: no plugin delivers the blueprint any more.
      for (const [blueprintId, entry] of held) {
        if (byBlueprint.has(blueprintId)) continue;
        entry.dispose();
        held.delete(blueprintId);
        removed.push(blueprintId);
        const fallback = getBlueprint(blueprintId);
        log(
          `[blueprints] '${blueprintId}' is no longer delivered by '${entry.pluginId}': ${
            fallback ? `the kernel's own descriptor applies again` : 'its agents omit everything until a plugin delivers it again'
          }`,
        );
        if (fallback) await setSource(blueprintId, fallback.source);
      }

      for (const [blueprintId, plugins] of byBlueprint) {
        if (plugins.length > 1) {
          conflicts.push(blueprintId);
          log(
            `[blueprints] more than one installed plugin delivers the blueprint '${blueprintId}' (${plugins
              .map((p) => p.pluginId)
              .join(', ')}); none of them is registered until all but one are removed`,
          );
          continue;
        }
        const plugin = plugins[0]!;
        const signature = JSON.stringify(plugin.blueprint);
        const current = held.get(blueprintId);
        if (current && current.pluginId === plugin.pluginId && current.signature === signature) continue;
        try {
          current?.dispose();
          const dispose = deps.register(toDescriptor(plugin));
          held.set(blueprintId, { pluginId: plugin.pluginId, signature, dispose });
          registered.push(blueprintId);
          log(`[blueprints] '${blueprintId}' registered by '${plugin.pluginId}'`);
        } catch (err) {
          held.delete(blueprintId);
          log(
            `[blueprints] descriptor of '${plugin.pluginId}' for '${blueprintId}' refused: ${err instanceof Error ? err.message : String(err)}`,
          );
          continue;
        }
        await setSource(blueprintId, plugin.pluginId);
      }
      await restoreKernelSources();
      return { registered, removed, conflicts };
    },
  };

  /**
   * The rows of blueprints the kernel itself delivers right now say so. A
   * plugin that was uninstalled while the process was down left its id in
   * `source`, and nothing in this process remembers having registered it.
   */
  async function restoreKernelSources(): Promise<void> {
    const rows = deps.rows?.();
    if (!rows) return;
    const kernelIds = listBlueprints()
      .filter((descriptor) => descriptor.source === 'kernel')
      .map((descriptor) => descriptor.id);
    if (kernelIds.length === 0) return;
    try {
      await rows.query(`UPDATE agent_blueprints SET source = 'kernel' WHERE id = ANY($1::text[]) AND source <> 'kernel'`, [
        kernelIds,
      ]);
    } catch (err) {
      log(`[blueprints] could not reset agent_blueprints.source: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** The row an agent's `blueprint` references, with who delivers it. A
   *  failure is logged: the descriptor in the process is what is enforced. */
  async function setSource(blueprintId: string, source: string): Promise<void> {
    const rows = deps.rows?.();
    if (!rows) return;
    try {
      await rows.query(
        `INSERT INTO agent_blueprints (id, source) VALUES ($1, $2)
         ON CONFLICT (id) DO UPDATE SET source = EXCLUDED.source`,
        [blueprintId, source],
      );
    } catch (err) {
      log(
        `[blueprints] could not record '${blueprintId}' (source '${source}') in agent_blueprints: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
