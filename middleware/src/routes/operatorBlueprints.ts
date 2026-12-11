// GET /api/v1/operator/blueprints (#2088) — the blueprints agents can be
// created of on this instance, for the agent directory: one section per
// blueprint instead of a hard-coded one.
//
// The answer is the descriptor the kernel enforces, plus who delivers it.
// Texts of a descriptor are given as the manifest states them (a string or an
// `{ en, de }` map); the web-ui picks the language. `standard` is included:
// it is a blueprint like the others, built in.

import { Router, type Request, type Response } from 'express';

import { listBlueprints, STANDARD_BLUEPRINT, type BlueprintDescriptor } from '@idaria/orchestrator';

import {
  blueprintSettingFields,
  type BlueprintSettingFieldDto,
} from './operatorAgentBlueprintSettings.js';
import {
  installedBlueprintPlugins,
  type BlueprintPluginSources,
} from '../platform/blueprintRegistrySync.js';

export interface OperatorBlueprintDto {
  readonly id: string;
  /** `'kernel'` (built in, or the kernel's own descriptor) or a plugin id. */
  readonly source: string;
  readonly built_in: boolean;
  readonly label: BlueprintDescriptor['label'] | null;
  readonly label_plural: BlueprintDescriptor['labelPlural'] | null;
  readonly description: BlueprintDescriptor['description'] | null;
  readonly omits: readonly string[];
  readonly adds: readonly string[];
  readonly requires: readonly string[];
  /** The installed blueprint plugin that delivers it, when one does. */
  readonly plugin: { readonly id: string; readonly status: string } | null;
  /** Number of agents of this blueprint; `null` without a config store. */
  readonly agent_count: number | null;
  /** #2066 — the per-agent settings the blueprint declares; `[]` = none. */
  readonly agent_settings: readonly BlueprintSettingFieldDto[];
}

export interface OperatorBlueprintsDeps {
  readonly sources: () => BlueprintPluginSources;
  /** Agents with their blueprint, for the counts. Absent = counts are `null`. */
  readonly listAgentBlueprints?: () => Promise<readonly string[] | undefined>;
}

export function buildOperatorBlueprints(
  descriptors: readonly BlueprintDescriptor[],
  plugins: ReturnType<typeof installedBlueprintPlugins>,
  agentBlueprints: readonly string[] | undefined,
): OperatorBlueprintDto[] {
  const rank = (id: string): number => (id === STANDARD_BLUEPRINT ? 0 : 1);
  return [...descriptors]
    .sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id))
    .map((descriptor) => {
      const delivering = plugins.filter((p) => p.blueprint.id === descriptor.id);
      // Only the plugin whose descriptor is the one in force is named.
      const plugin = delivering.find((p) => p.pluginId === descriptor.source);
      return {
        id: descriptor.id,
        source: descriptor.source,
        built_in: descriptor.id === STANDARD_BLUEPRINT,
        label: descriptor.label ?? null,
        label_plural: descriptor.labelPlural ?? null,
        description: descriptor.description ?? null,
        omits: [...descriptor.omits],
        adds: [...(descriptor.adds ?? [])],
        requires: [...(descriptor.requires ?? [])],
        plugin: plugin ? { id: plugin.pluginId, status: plugin.status } : null,
        agent_count: agentBlueprints ? agentBlueprints.filter((a) => a === descriptor.id).length : null,
        agent_settings: blueprintSettingFields(descriptor.agentSettings),
      };
    });
}

export function createOperatorBlueprintsRouter(deps: OperatorBlueprintsDeps): Router {
  const router = Router();
  router.get('/', async (_req: Request, res: Response) => {
    let agentBlueprints: readonly string[] | undefined;
    try {
      agentBlueprints = await deps.listAgentBlueprints?.();
    } catch {
      agentBlueprints = undefined;
    }
    res.json({
      blueprints: buildOperatorBlueprints(listBlueprints(), installedBlueprintPlugins(deps.sources()), agentBlueprints),
    });
  });
  return router;
}
