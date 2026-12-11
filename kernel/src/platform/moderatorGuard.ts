/**
 * #2060 — the kernel-side guard for moderator-kind agents (spec 2043 §2.3).
 *
 * `assertBlueprintAllows` in `@idaria/orchestrator` is the seam; this module
 * adds the two things that need kernel state: WHICH plugin is the instance's
 * moderation engine, and how a refusal is answered over HTTP.
 *
 * THE ENGINE IS FOUND BY WHAT IT DELIVERS, NOT BY ID. The installed plugin of
 * manifest kind `blueprint` whose descriptor delivers the blueprint
 * `moderator` is the engine. No plugin id is written down anywhere in the
 * kernel. More than one is not "pick the first": a moderator with two
 * engines would have two sources of truth about a vote, so every grant is
 * refused until the administrator removes one.
 *
 * THE TRUST STEP IS THE INSTALL. A blueprint plugin is installed, and
 * updated into one, only on the administrator's explicit confirmation of its
 * descriptor (#2088). Until K6 a second form existed (a `provides:
 * moderationEngine@1` line, trusted once the administrator had granted the
 * plugin its database ledger); it is gone, and with it the state `ungranted`.
 * The SQL grant keeps its own job: without it the plugin has no database and
 * does not start, which the status reports as `inactive`.
 */

import type { Response } from 'express';

import {
  ConfigValidationError,
  BlueprintOmissionError,
  MODERATOR_BLUEPRINT,
  blueprintOf,
  blueprintOmits,
  isBlueprint,
  type BlueprintBearer,
} from '@idaria/orchestrator';

import type { InstalledRegistry } from '../plugins/installedRegistry.js';
import type { PluginCatalog } from '../plugins/manifestLoader.js';
import type { ModeratorContractError } from '../services/moderatorContract.js';

export interface ModerationEngineSources {
  readonly installedRegistry: Pick<InstalledRegistry, 'list'> | undefined;
  readonly catalog: Pick<PluginCatalog, 'get'> | undefined;
}

/** Is this plugin the kind that runs moderations: a blueprint plugin that
 *  delivers the blueprint `moderator`? */
export function declaresModerationEngine(
  plugin: { readonly kind?: string; readonly blueprint?: { readonly id: string } } | undefined,
): boolean {
  return plugin?.kind === 'blueprint' && plugin.blueprint?.id === MODERATOR_BLUEPRINT;
}

function declaredEngines(sources: ModerationEngineSources): { id: string; errored: boolean }[] {
  const { installedRegistry, catalog } = sources;
  if (!installedRegistry || !catalog) return [];
  return installedRegistry
    .list()
    .filter((entry) => declaresModerationEngine(catalog.get(entry.id)?.plugin))
    .map((entry) => ({ id: entry.id, errored: entry.status === 'errored' }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * The installed plugins that count as engine candidates.
 *
 * A healthy candidate outranks an errored one, so a broken leftover does not
 * make a working engine ambiguous. But when the ONLY engine plugin is
 * errored, it still counts: dropping it would report "no engine installed"
 * where the administrator has to be told that the installed one did not start.
 */
export function moderationEnginePluginIds(sources: ModerationEngineSources): string[] {
  const declared = declaredEngines(sources);
  const healthy = declared.filter((entry) => !entry.errored);
  return (healthy.length > 0 ? healthy : declared).map((entry) => entry.id);
}

export type ModerationEngineResolution =
  | { readonly state: 'bound'; readonly pluginId: string }
  | { readonly state: 'none' }
  | { readonly state: 'ambiguous'; readonly pluginIds: readonly string[] };

export function resolveModerationEngine(
  sources: ModerationEngineSources,
): ModerationEngineResolution {
  const ids = moderationEnginePluginIds(sources);
  if (ids.length === 0) return { state: 'none' };
  if (ids.length > 1) return { state: 'ambiguous', pluginIds: ids };
  return { state: 'bound', pluginId: ids[0]! };
}

/** The grants a moderator may hold: the engine's, or nothing. */
export function moderatorGrantablePluginIds(sources: ModerationEngineSources): readonly string[] {
  const engine = resolveModerationEngine(sources);
  return engine.state === 'bound' ? [engine.pluginId] : [];
}

/** A plugin grant a moderator was refused, with the reason an administrator can act on. */
export class ModeratorGrantRefusedError extends BlueprintOmissionError {
  constructor(
    agentSlug: string,
    readonly refusedPluginIds: readonly string[],
    readonly engine: ModerationEngineResolution,
    blueprint: string = MODERATOR_BLUEPRINT,
  ) {
    super('plugin_grant', agentSlug, blueprint);
    const detail =
      engine.state === 'bound'
        ? `only '${engine.pluginId}' (the moderation engine) can be granted`
        : engine.state === 'none'
          ? 'no moderation engine plugin is installed, so nothing can be granted yet'
          : `more than one moderation engine is installed (${engine.pluginIds.join(', ')}); remove all but one`;
    this.message = `${this.message}. Refused: ${refusedPluginIds.join(', ')} — ${detail}`;
  }
}

/**
 * Refuse any ENABLED grant to a moderator other than the engine's. A
 * disabled row grants nothing and is allowed through, so an administrator can
 * still switch a stale grant off.
 */
export function assertModeratorPluginGrants(
  agent: { readonly slug: string } & BlueprintBearer,
  grants: readonly { readonly pluginId: string; readonly enabled?: boolean | undefined }[],
  sources: ModerationEngineSources,
): void {
  if (!blueprintOmits(agent, 'plugin_grant')) return;
  // The one grant a blueprint that omits plugin grants may hold is its own
  // engine: today the moderation engine, for a moderator.
  const engine = resolveModerationEngine(sources);
  const allowed =
    engine.state === 'bound' && isBlueprint(agent, MODERATOR_BLUEPRINT) ? engine.pluginId : undefined;
  const refused = grants
    .filter((g) => g.enabled !== false && g.pluginId !== allowed)
    .map((g) => g.pluginId);
  if (refused.length > 0) {
    throw new ModeratorGrantRefusedError(agent.slug, refused, engine, blueprintOf(agent));
  }
}

/**
 * The other direction: the engine's tools are for moderators only. A
 * standard agent that could start and count a vote would be the partial
 * moderator this kind exists to replace.
 */
export function assertEngineOnlyForModerators(
  agent: { readonly slug: string } & BlueprintBearer,
  grants: readonly { readonly pluginId: string; readonly enabled?: boolean | undefined }[],
  sources: ModerationEngineSources,
): void {
  // #2088 — a blueprint plugin belongs to the agents of ITS blueprint and is
  // attached to nobody else (spec 2042 §5.10). The moderation engine is one
  // (the blueprint `moderator`), so this is the whole rule since K6.
  const own = blueprintOf(agent);
  const foreign = foreignBlueprintGrants(agent, grants.filter((g) => g.enabled !== false), sources.catalog);
  if (foreign.length > 0) {
    const named = foreign.map(({ pluginId, blueprint }) => `${pluginId} (blueprint '${blueprint}')`).join(', ');
    throw new ConfigValidationError(
      `agent "${agent.slug}" has the blueprint '${own}': a blueprint plugin can only be granted to agents of its own blueprint — refused: ${named}`,
    );
  }
}

/**
 * S3c — the grants of `agent` that are blueprint plugins of ANOTHER blueprint
 * (for example the moderation engine on a standard agent). Such a grant is
 * never valid (#2088); older instances still hold some from before the rule.
 * Disabled grants count too: the caller decides whether that matters.
 */
export function foreignBlueprintGrants(
  agent: BlueprintBearer,
  grants: readonly { readonly pluginId: string }[],
  catalog: ModerationEngineSources['catalog'],
): { readonly pluginId: string; readonly blueprint: string }[] {
  const own = blueprintOf(agent);
  const out: { pluginId: string; blueprint: string }[] = [];
  for (const g of grants) {
    const plugin = catalog?.get(g.pluginId)?.plugin;
    if (plugin?.kind === 'blueprint' && plugin.blueprint !== undefined && plugin.blueprint.id !== own) {
      out.push({ pluginId: g.pluginId, blueprint: plugin.blueprint.id });
    }
  }
  return out;
}

/**
 * Answer a moderator refusal. Returns `true` when `err` was one and the
 * response was written. 409 like every other domain refusal on these
 * routers; 422 for an identity that conflicts with the neutrality contract,
 * with the findings so the editor can point at them.
 */
export function respondModeratorRefusal(res: Response, err: unknown): boolean {
  // Matched on the stable `code`, not `instanceof`: the agent runtime package
  // can be loaded twice (source and build), and a refusal must not turn into
  // a 500 because the class came from the other copy.
  const code = (err as { code?: unknown } | null)?.code;
  if (code === 'moderator_contract_violation') {
    const violation = err as ModeratorContractError;
    res.status(422).json({
      error: code,
      message: violation.message,
      issues: violation.issues,
    });
    return true;
  }
  if (code === 'blueprint_omission') {
    const refusal = err as BlueprintOmissionError & {
      readonly refusedPluginIds?: readonly string[];
    };
    res.status(409).json({
      error: code,
      omission: refusal.omission,
      ...(refusal.blueprint ? { blueprint: refusal.blueprint } : {}),
      message: refusal.message,
      ...(refusal.refusedPluginIds ? { refused_plugins: refusal.refusedPluginIds } : {}),
    });
    return true;
  }
  return false;
}
