import type { PluginCatalog } from './manifestLoader.js';
import type { InstalledRegistry } from './installedRegistry.js';
import { activationErrorCodeOf } from './activationFailure.js';
import { retiredKindInstalledMessage, retiredManifestKind } from './retiredPluginKinds.js';

/**
 * Spec 2042 §5.10, ADR-0014, ADR 0458 — the kernel has no runtime for a
 * plugin of a retired kind: `agent`, whose manifest it still reads, and the
 * kinds that are gone altogether (`retiredPluginKinds.ts`), whose manifest
 * the loader rejects. A new one is refused at upload and install
 * (`package.retired_kind`, `install.retired_kind`); this covers a package
 * that was installed before the kind was retired and is still in the
 * registry.
 *
 * Such a plugin starts no code. It is left `errored` with the code
 * `kind_retired` and a message that says what to do, so the store shows it
 * like any other plugin that did not start and the operator can update or
 * uninstall it (`routes/store.ts` lists a package without a catalog entry
 * from what the loader kept of it). This block touches no config, secret or
 * grant. The update to a version of a current kind takes over config and
 * secrets and keeps the grants both versions declare
 * (`PackageUploadService`, which also lifts this block).
 */
export class RetiredPluginKindError extends Error {
  constructor(
    readonly pluginId: string,
    readonly kind: string = 'agent',
  ) {
    const gone = retiredManifestKind(kind);
    super(
      gone
        ? retiredKindInstalledMessage(pluginId, gone)
        : `'${pluginId}' is of the retired kind 'agent'. The kernel runs no agent plugins: ` +
            `update it to a version of a capability or template kind, or uninstall it.`,
    );
    this.name = 'RetiredPluginKindError';
  }
}

/**
 * Why a plugin the kernel has no runtime for (`pluginRuntimeOf` → `none`) did
 * not start: a retired kind, or no package at all (missing from every store).
 * Only the first is `kind_retired`.
 *
 * `kind` is the catalog entry's kind, or, for a plugin without an entry, the
 * retired kind its rejected manifest declares (`PluginCatalog.retiredKindOf`).
 */
export function noRuntimeError(pluginId: string, kind: string | undefined): Error {
  return kind === 'agent' || retiredManifestKind(kind) !== undefined
    ? new RetiredPluginKindError(pluginId, kind)
    : new Error(`'${pluginId}' is not in the plugin catalog: no package of it was found, so nothing was started`);
}

/**
 * At boot: every installed plugin of a retired kind is recorded as `errored`
 * with `kind_retired`. Never throws, so a registry write that fails for one
 * entry neither crashes the boot nor stops the others. Returns the ids it
 * recorded.
 *
 * An entry that is `inactive` is left as it is. An administrator (or a
 * provider switch) stood it down, and the block would lose that: the update
 * to a current version lifts `kind_retired` to `active` and starts the plugin
 * (`PackageUploadService.liftRetiredKindBlock`). It starts nothing while it
 * is inactive, an activation still ends in `kind_retired`
 * (`noRuntimeError`), and the store shows it as retired from its kind, not
 * from this record (`readiness.ts`, `retiredKindReadiness`).
 *
 * An entry that is already `errored` with another code (a block such as
 * `provider_conflict`, or a breaker latched by failed starts) keeps that
 * record for the same reason: written over with `kind_retired`, it would be
 * lifted by the update although its own cause still stands. So an entry
 * carries `kind_retired` only when this function or a refused activation of
 * the retired package wrote it, and that is the one block
 * `liftRetiredKindBlock` ends.
 */
export async function blockRetiredAgentPlugins(deps: {
  readonly registry: Pick<InstalledRegistry, 'list' | 'markActivationBlocked'>;
  readonly catalog: Pick<PluginCatalog, 'get' | 'retiredKindOf'>;
  readonly log: (message: string) => void;
}): Promise<string[]> {
  const blocked: string[] = [];
  for (const entry of deps.registry.list()) {
    const kind =
      deps.catalog.get(entry.id)?.plugin.kind === 'agent' ? 'agent' : deps.catalog.retiredKindOf(entry.id)?.kind;
    if (kind === undefined) continue;
    const error = new RetiredPluginKindError(entry.id, kind);
    if (entry.status === 'inactive') {
      deps.log(`[plugins] ${error.message} It is inactive and stays inactive.`);
      continue;
    }
    if (entry.status === 'errored' && activationErrorCodeOf(entry) !== 'kind_retired') {
      deps.log(
        `[plugins] ${error.message} Its earlier block '${activationErrorCodeOf(entry)}' stays as it is.`,
      );
      continue;
    }
    try {
      await deps.registry.markActivationBlocked(entry.id, { message: error.message, code: 'kind_retired' });
      blocked.push(entry.id);
      deps.log(`[plugins] ${error.message}`);
    } catch (err) {
      deps.log(
        `[plugins] could not record '${entry.id}' as retired: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return blocked;
}
