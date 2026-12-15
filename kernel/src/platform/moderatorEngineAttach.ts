// #2043 — a moderator gets the moderation engine without an admin
// clicking "grant".
//
// The engine is the one thing a moderator may be granted (and the one thing
// it cannot work without), so the grant is not a decision anyone has to take.
// It is attached in both orders: when a moderator is created and an engine
// is bound, and when an engine is installed or replaced while moderators
// exist. Nothing else is ever attached here.
//
// Insert-if-absent, like every kernel attach: an existing row is the
// administrator's (a disabled engine grant stays disabled). No engine, or more
// than one, attaches nothing.

import type { ConfigStore } from '@idaria/orchestrator';
import { MODERATOR_BLUEPRINT, blueprintOf, isBlueprint, type BlueprintBearer } from '@idaria/orchestrator';

import type { Transaction } from './transaction.js';

import {
  foreignBlueprintGrants,
  resolveModerationEngine,
  type ModerationEngineSources,
} from './moderatorGuard.js';

type AttachStore = Pick<ConfigStore, 'listAgents' | 'listAgentPlugins' | 'upsertAgentPlugin'>;

/** Attach the bound engine to one moderator. Returns the plugin id that was
 *  attached, or `undefined` when nothing changed. `tx` = the step the grant
 *  belongs to (ADR 0482). */
export async function attachEngineToModerator(
  store: Pick<ConfigStore, 'listAgentPlugins' | 'upsertAgentPlugin'>,
  agent: { readonly id: string; readonly slug: string } & BlueprintBearer,
  sources: ModerationEngineSources,
  tx?: Transaction,
): Promise<string | undefined> {
  if (!isBlueprint(agent, MODERATOR_BLUEPRINT)) return undefined;
  const engine = resolveModerationEngine(sources);
  if (engine.state !== 'bound') return undefined;
  const rows = await store.listAgentPlugins(agent.id, tx);
  if (rows.some((row) => row.pluginId === engine.pluginId)) return undefined;
  await store.upsertAgentPlugin(agent.id, { pluginId: engine.pluginId, enabled: true }, tx);
  return engine.pluginId;
}

/** Attach the bound engine to every moderator that has no row for it.
 *  Returns the slugs that changed. */
export async function attachEngineToModerators(
  store: AttachStore,
  sources: ModerationEngineSources,
  log: (message: string) => void = () => undefined,
): Promise<string[]> {
  if (resolveModerationEngine(sources).state !== 'bound') return [];
  const changed: string[] = [];
  for (const agent of await store.listAgents()) {
    try {
      if (await attachEngineToModerator(store, agent, sources)) changed.push(agent.slug);
    } catch (err) {
      log(
        `[moderator] attaching the moderation engine to '${agent.slug}' failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  if (changed.length > 0) {
    log(`[moderator] moderation engine attached to: ${changed.join(', ')}`);
  }
  return changed;
}

/**
 * What the kernel does at boot and whenever installed plugins change: first
 * register which blueprints are delivered, and by whom; then attach the
 * engine to the moderators and rebuild them.
 *
 * The blueprint sync does not depend on the agent runtime. It runs even when
 * there is no config store yet (an instance without LLM access, where the
 * agent runtime does not publish one): the descriptor in force must be the
 * plugin's from the start, not the kernel's seed until the next restart.
 * Attaching needs the config store and is skipped without one. A failed sync
 * attaches nothing: the attach is decided on the registered descriptors.
 */
export async function syncBlueprintsAndAttachEngine<S extends AttachStore>(deps: {
  readonly sync: () => Promise<unknown>;
  readonly getStore: () => S | undefined;
  readonly attach: (store: S) => Promise<unknown>;
  readonly reload: () => Promise<unknown> | undefined;
  readonly log: (message: string) => void;
}): Promise<void> {
  try {
    await deps.sync();
  } catch (err) {
    deps.log(`[kernel] blueprint sync FAILED: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  const store = deps.getStore();
  if (!store) return;
  try {
    await deps.attach(store);
    // Always: the registry rebuilds the moderators whose effective engine
    // grant changed, with or without a new row (boot, grant, revoke).
    await deps.reload();
  } catch (err) {
    deps.log(`[kernel] moderation engine attach FAILED: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** One grant {@link revokeForeignBlueprintGrants} removed. */
export interface RevokedBlueprintGrant {
  readonly agentSlug: string;
  readonly pluginId: string;
  /** The blueprint the plugin delivers (not the agent's own). */
  readonly blueprint: string;
}

/**
 * S3c — remove every grant of a blueprint plugin from an agent of ANOTHER
 * blueprint (for example the moderation engine on a standard agent). Such a
 * grant is never valid (#2088) and is refused on every write path; rows from
 * before the rule stay behind and block the administrator's replace of the
 * agent's grant set. Runs at boot and whenever installed plugins or grants
 * change, before the engine is attached. Logs every removal; a failure on one
 * agent does not stop the others. Returns what it removed.
 */
export async function revokeForeignBlueprintGrants(
  store: Pick<ConfigStore, 'listAgents' | 'listAgentPlugins' | 'removeAgentPlugin'>,
  catalog: ModerationEngineSources['catalog'],
  log: (message: string) => void = () => undefined,
): Promise<RevokedBlueprintGrant[]> {
  if (!catalog) return [];
  const revoked: RevokedBlueprintGrant[] = [];
  for (const agent of await store.listAgents()) {
    try {
      const foreign = foreignBlueprintGrants(agent, await store.listAgentPlugins(agent.id), catalog);
      for (const grant of foreign) {
        await store.removeAgentPlugin(agent.id, grant.pluginId);
        revoked.push({ agentSlug: agent.slug, pluginId: grant.pluginId, blueprint: grant.blueprint });
        log(
          `[blueprint] removed the grant of '${grant.pluginId}' from agent '${agent.slug}': it delivers the blueprint '${grant.blueprint}', the agent is '${blueprintOf(agent)}'`,
        );
      }
    } catch (err) {
      log(
        `[blueprint] checking the grants of '${agent.slug}' for foreign blueprint plugins failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return revoked;
}
